import asyncio
import sys
import types
from unittest.mock import Mock
from urllib.parse import parse_qs, unquote, urlsplit

import pytest

from control import RateLimiter
from core.api_client import DouyinAPIClient


def test_default_query_uses_existing_ms_token():
    client = DouyinAPIClient({"msToken": "token-1"})
    params = asyncio.run(client._default_query())
    assert params["msToken"] == "token-1"


def test_default_query_matches_user_agent_and_abogus_browser_info():
    from utils.abogus_v2 import decode, structure_error

    client = DouyinAPIClient({"msToken": "token-1"})
    params = asyncio.run(client._default_query())

    assert params["browser_version"] in client.headers["User-Agent"]
    assert params["engine_version"] == params["browser_version"]
    assert params["browser_platform"] == "Win32"
    assert params["os_name"] == "Windows"
    assert params["screen_width"] == "1920"
    assert params["screen_height"] == "1080"

    signed_url, signed_ua = client.build_signed_path(
        "/aweme/v1/web/aweme/detail/", params
    )
    encoded_signature = parse_qs(urlsplit(signed_url).query)["a_bogus"][0]
    signature = unquote(encoded_signature)
    assert signed_ua == client.headers["User-Agent"]
    assert structure_error(signature) is None
    assert decode(signature)["browser_info"] == client._browser_info


def test_build_signed_path_fallbacks_to_xbogus_when_abogus_disabled():
    client = DouyinAPIClient({"msToken": "token-1"})
    client._abogus_enabled = False
    signed_url, _ua = client.build_signed_path("/aweme/v1/web/aweme/detail/", {"a": 1})
    assert "X-Bogus=" in signed_url


def test_build_signed_path_prefers_abogus(monkeypatch):
    class _FakeABogus:
        def __init__(self, user_agent, browser_info):
            self.user_agent = user_agent
            self.browser_info = browser_info

        def get_value(self, params):
            assert params == "a=1"
            return "fake/ab="

    import core.api_client as api_module

    monkeypatch.setattr(api_module, "ABogus", _FakeABogus)

    client = DouyinAPIClient({"msToken": "token-1"})
    client._abogus_enabled = True

    signed_url, _ua = client.build_signed_path("/aweme/v1/web/aweme/detail/", {"a": 1})
    assert "a_bogus=fake%2Fab%3D" in signed_url


def test_build_signed_request_adds_web_signature_after_abogus(monkeypatch):
    client = DouyinAPIClient(
        {
            "msToken": "token-1",
            "UIFID_TEMP": "visitor-1",
            "s_v_web_id": "verify-1",
        }
    )
    monkeypatch.setattr(
        client,
        "build_signed_path",
        lambda _path, _params: (
            "https://www.douyin.com/aweme/v1/web/aweme/detail/?aid=6383&a_bogus=bogus",
            "test-ua",
        ),
    )
    monkeypatch.setattr("utils.websign.time.time", lambda: 1_700_000_000)

    signed_url, headers = client.build_signed_request(
        "/aweme/v1/web/aweme/detail/", {"aid": "6383"}
    )

    assert signed_url.index("a_bogus=") < signed_url.index("verifyFp=")
    assert signed_url.index("verifyFp=") < signed_url.index("uifid=")
    assert "fp=verify-1" in signed_url
    assert "uifid=visitor-1" in signed_url
    assert "timestamp=1700000000" in signed_url
    assert f"x-secsdk-web-signature={headers['x-secsdk-web-signature']}" in signed_url
    assert headers["User-Agent"] == "test-ua"
    assert headers["uifid"] == "visitor-1"
    assert headers["x-secsdk-web-expire"] == "1700000000"


def test_build_signed_request_leaves_unprotected_endpoint_unsigned(monkeypatch):
    client = DouyinAPIClient({"UIFID_TEMP": "visitor-1", "msToken": "token-1"})
    monkeypatch.setattr(
        client,
        "build_signed_path",
        lambda _path, _params: (
            "https://www.douyin.com/aweme/v1/web/user/profile/other/?sec_user_id=user-1",
            "test-ua",
        ),
    )

    signed_url, headers = client.build_signed_request(
        "/aweme/v1/web/user/profile/other/", {"sec_user_id": "user-1"}
    )

    assert "x-secsdk-web-signature" not in signed_url
    assert "x-secsdk-web-signature" not in headers


def test_browser_fallback_caps_warmup_wait(monkeypatch):
    class _FakeMouse:
        async def wheel(self, _x, _y):
            return

    class _FakePage:
        def __init__(self):
            self.mouse = _FakeMouse()
            self.wait_calls = 0
            self._response_handler = None

        def on(self, event_name, callback):
            if event_name == "response":
                self._response_handler = callback

        async def goto(self, *_args, **_kwargs):
            return

        async def title(self):
            return "抖音"

        def is_closed(self):
            return False

        async def wait_for_timeout(self, _ms):
            self.wait_calls += 1

    class _FakeContext:
        def __init__(self, page):
            self._page = page

        async def add_cookies(self, _cookies):
            return

        async def new_page(self):
            return self._page

        async def cookies(self, _base_url):
            return []

        async def close(self):
            return

    class _FakeBrowser:
        def __init__(self, context):
            self._context = context

        async def new_context(self, **_kwargs):
            return self._context

        async def close(self):
            return

    class _FakeChromium:
        def __init__(self, browser):
            self._browser = browser

        async def launch(self, **_kwargs):
            return self._browser

    class _FakePlaywright:
        def __init__(self, chromium):
            self.chromium = chromium

    class _FakePlaywrightManager:
        def __init__(self, playwright):
            self._playwright = playwright

        async def __aenter__(self):
            return self._playwright

        async def __aexit__(self, *_args):
            return

    page = _FakePage()
    context = _FakeContext(page)
    browser = _FakeBrowser(context)
    chromium = _FakeChromium(browser)
    playwright = _FakePlaywright(chromium)
    manager = _FakePlaywrightManager(playwright)

    fake_playwright_pkg = types.ModuleType("playwright")
    fake_async_api = types.ModuleType("playwright.async_api")
    fake_async_api.async_playwright = lambda: manager
    monkeypatch.setitem(sys.modules, "playwright", fake_playwright_pkg)
    monkeypatch.setitem(sys.modules, "playwright.async_api", fake_async_api)

    client = DouyinAPIClient({"msToken": "token-1"})

    async def _fake_extract(_page):
        return []

    monkeypatch.setattr(client, "_extract_aweme_ids_from_page", _fake_extract)

    ids = asyncio.run(
        client.collect_user_post_ids_via_browser(
            "sec_uid_x",
            expected_count=0,
            headless=False,
            max_scrolls=240,
            idle_rounds=3,
            wait_timeout_seconds=600,
        )
    )

    assert ids == []
    # warmup should be capped instead of waiting full wait_timeout_seconds
    # and scrolling should stop after idle rounds even when no id is found
    assert page.wait_calls <= 30
    stats = client.pop_browser_post_stats()
    assert stats["selected_ids"] == 0
    assert client.pop_browser_post_stats() == {}


@pytest.mark.asyncio
async def test_get_user_post_returns_normalized_dto(monkeypatch):
    client = DouyinAPIClient({"msToken": "token-1"})
    captured_params = {}

    async def _fake_request_json(path, params, suppress_error=False):
        assert path == "/aweme/v1/web/aweme/post/"
        captured_params.update(params)
        return {
            "status_code": 0,
            "aweme_list": [{"aweme_id": "111"}],
            "has_more": 1,
            "max_cursor": 9,
        }

    monkeypatch.setattr(client, "_request_json", _fake_request_json)
    data = await client.get_user_post("sec-1", max_cursor=0, count=20)

    assert data["items"] == [{"aweme_id": "111"}]
    assert data["aweme_list"] == [{"aweme_id": "111"}]
    assert data["has_more"] is True
    assert data["max_cursor"] == 9
    assert data["status_code"] == 0
    assert data["source"] == "api"
    assert isinstance(data["raw"], dict)
    assert captured_params["show_live_replay_strategy"] == "1"
    assert captured_params["need_time_list"] == "1"
    assert captured_params["time_list_query"] == "0"


@pytest.mark.asyncio
async def test_live_replay_endpoints_use_episode_paths(monkeypatch):
    client = DouyinAPIClient({"msToken": "token-1"})
    called_requests = []

    async def _fake_request_json(path, params, suppress_error=False):
        called_requests.append((path, dict(params), suppress_error))
        if path == "/aweme/v1/web/show/episode/enter/":
            return {"status_code": 0, "data": {"episode": {"attach_room_id_str": "room-1"}}}
        if path == "/aweme/v1/web/show/episode/replay_list/":
            return {
                "status_code": 0,
                "data": {
                    "all_replay": [
                        {"info_list": [{"episode_id_str": "ep-1", "replay_id": "rp-1", "title": "回放"}]}
                    ]
                },
            }
        return {}

    monkeypatch.setattr(client, "_request_json", _fake_request_json)

    episode = await client.get_live_replay_episode("ep-1")
    replay = await client.get_live_replay_info("ep-1", "room-1", replay_id="rp-1")

    assert episode == {"attach_room_id_str": "room-1"}
    assert replay["episode_id_str"] == "ep-1"
    assert [call[0] for call in called_requests] == [
        "/aweme/v1/web/show/episode/enter/",
        "/aweme/v1/web/show/episode/replay_list/",
    ]
    assert called_requests[0][1]["episode_id"] == "ep-1"
    assert called_requests[0][1]["channel"] == ""
    assert called_requests[0][2] is True
    assert called_requests[1][1]["episode_id"] == "ep-1"
    assert called_requests[1][1]["room_id"] == "room-1"
    assert called_requests[1][1]["replay_id"] == "rp-1"
    assert called_requests[1][1]["channel"] == ""
    assert called_requests[1][2] is True


@pytest.mark.asyncio
async def test_live_replay_info_accepts_response_variants(monkeypatch):
    client = DouyinAPIClient({"msToken": "token-1"})

    responses = [
        {"status_code": 0, "data": {"info_list": [{"replay_id": "rp-1", "title": "flat"}]}},
        {"status_code": 0, "data": {"replay_list": [{"id": "rp-2", "title": "list"}]}},
        {"status_code": 0, "data": {"replay": {"episode_id_str": "ep-3", "title": "single"}}},
    ]

    async def _fake_request_json(path, params, suppress_error=False):
        return responses.pop(0)

    monkeypatch.setattr(client, "_request_json", _fake_request_json)

    assert (await client.get_live_replay_info("ep-1", "room-1", replay_id="rp-1"))["title"] == "flat"
    assert (await client.get_live_replay_info("ep-2", "room-1", replay_id="rp-2"))["title"] == "list"
    assert (await client.get_live_replay_info("ep-3", "room-1"))["title"] == "single"


@pytest.mark.asyncio
async def test_live_replay_info_uses_strict_replay_id_match(monkeypatch):
    client = DouyinAPIClient({"msToken": "token-1"})

    async def _fake_request_json(path, params, suppress_error=False):
        return {
            "status_code": 0,
            "data": {
                "info_list": [
                    {"episode_id_str": "ep-1", "replay_id": "wrong", "title": "wrong"},
                    {"episode_id_str": "ep-1", "replay_id": "rp-1", "title": "right"},
                ]
            },
        }

    monkeypatch.setattr(client, "_request_json", _fake_request_json)

    replay = await client.get_live_replay_info("ep-1", "room-1", replay_id="rp-1")

    assert replay is not None
    assert replay["title"] == "right"


@pytest.mark.asyncio
async def test_live_replay_info_rejects_single_candidate_with_wrong_replay_id(monkeypatch):
    client = DouyinAPIClient({"msToken": "token-1"})

    async def _fake_request_json(path, params, suppress_error=False):
        return {
            "status_code": 0,
            "data": {
                "replay": {"episode_id_str": "ep-1", "replay_id": "wrong", "title": "wrong"}
            },
        }

    monkeypatch.setattr(client, "_request_json", _fake_request_json)

    assert await client.get_live_replay_info("ep-1", "room-1", replay_id="rp-1") is None


@pytest.mark.asyncio
async def test_user_mode_endpoints_use_shared_paged_normalization(monkeypatch):
    client = DouyinAPIClient({"msToken": "token-1"})
    called_requests = []

    async def _fake_request_json(path, params, suppress_error=False):
        called_requests.append((path, dict(params)))
        return {"status_code": 0, "aweme_list": [], "has_more": 0, "max_cursor": 0}

    monkeypatch.setattr(client, "_request_json", _fake_request_json)

    like_data = await client.get_user_like("sec-1", max_cursor=0, count=20)
    mix_data = await client.get_user_mix("sec-1", max_cursor=0, count=20)
    music_data = await client.get_user_music("sec-1", max_cursor=0, count=20)

    assert [path for path, _params in called_requests] == [
        "/aweme/v1/web/aweme/favorite/",
        "/aweme/v1/web/mix/list/",
        "/aweme/v1/web/music/list/",
    ]
    mix_params = called_requests[1][1]
    music_params = called_requests[2][1]
    for forbidden_key in (
        "show_live_replay_strategy",
        "need_time_list",
        "time_list_query",
    ):
        assert forbidden_key not in mix_params
        assert forbidden_key not in music_params
    assert like_data["items"] == []
    assert mix_data["items"] == []
    assert music_data["items"] == []


@pytest.mark.asyncio
async def test_collect_endpoints_use_expected_paths_and_normalization(monkeypatch):
    client = DouyinAPIClient({"msToken": "token-1"})
    called_requests = []

    async def _fake_request_json(path, params, suppress_error=False):
        called_requests.append((path, dict(params)))
        if path == "/aweme/v1/web/collects/list/":
            return {
                "status_code": 0,
                "collects_list": [{"collects_id_str": "collect-1"}],
                "has_more": 1,
                "cursor": 9,
            }
        if path == "/aweme/v1/web/collects/video/list/":
            return {
                "status_code": 0,
                "aweme_list": [{"aweme_id": "aweme-1"}],
                "has_more": 0,
                "cursor": 0,
            }
        if path == "/aweme/v1/web/mix/listcollection/":
            return {
                "status_code": 0,
                "mix_infos": [{"mix_id": "mix-1"}],
                "has_more": 0,
                "cursor": 0,
            }
        return {"status_code": 0, "has_more": 0, "cursor": 0}

    monkeypatch.setattr(client, "_request_json", _fake_request_json)

    collects_data = await client.get_user_collects("self", max_cursor=0, count=10)
    collect_aweme_data = await client.get_collect_aweme("collect-1", max_cursor=0, count=10)
    collect_mix_data = await client.get_user_collect_mix("self", max_cursor=0, count=12)

    assert [path for path, _params in called_requests] == [
        "/aweme/v1/web/collects/list/",
        "/aweme/v1/web/collects/video/list/",
        "/aweme/v1/web/mix/listcollection/",
    ]
    assert called_requests[0][1]["count"] == 10
    assert called_requests[0][1]["version_code"] == "170400"
    assert called_requests[1][1]["collects_id"] == "collect-1"
    assert called_requests[1][1]["count"] == 10
    assert called_requests[2][1]["count"] == 12
    assert collects_data["items"] == [{"collects_id_str": "collect-1"}]
    assert collects_data["has_more"] is True
    assert collects_data["max_cursor"] == 9
    assert collect_aweme_data["items"] == [{"aweme_id": "aweme-1"}]
    assert collect_mix_data["items"] == [{"mix_id": "mix-1"}]


@pytest.mark.asyncio
async def test_mix_and_music_endpoints_are_normalized(monkeypatch):
    client = DouyinAPIClient({"msToken": "token-1"})

    async def _fake_request_json(path, _params, suppress_error=False):
        if path == "/aweme/v1/web/mix/detail/":
            return {"mix_info": {"mix_id": "mix-1"}}
        if path == "/aweme/v1/web/mix/aweme/":
            return {"status_code": 0, "aweme_list": [{"aweme_id": "a-1"}], "has_more": 0}
        if path == "/aweme/v1/web/music/detail/":
            return {"music_info": {"id": "music-1"}}
        if path == "/aweme/v1/web/music/aweme/":
            return {"status_code": 0, "aweme_list": [{"aweme_id": "a-2"}], "has_more": 0}
        raise AssertionError(f"unexpected path: {path}")

    monkeypatch.setattr(client, "_request_json", _fake_request_json)

    mix_detail = await client.get_mix_detail("mix-1")
    mix_page = await client.get_mix_aweme("mix-1", cursor=0, count=20)
    music_detail = await client.get_music_detail("music-1")
    music_page = await client.get_music_aweme("music-1", cursor=0, count=20)

    assert mix_detail == {"mix_id": "mix-1"}
    assert music_detail == {"id": "music-1"}
    assert mix_page["items"] == [{"aweme_id": "a-1"}]
    assert music_page["items"] == [{"aweme_id": "a-2"}]


class _FakeRedirectResp:
    def __init__(self, status: int, final_url: str):
        self.status = status
        self.url = final_url

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False


class _FakeSession:
    def __init__(self, status: int, final_url: str):
        self._status = status
        self._final_url = final_url
        self.closed = False

    def get(self, url, allow_redirects=True, timeout=None, proxy=None):
        return _FakeRedirectResp(self._status, self._final_url)

    async def close(self):
        self.closed = True


class _FakeApiResponse:
    def __init__(self, status: int, body: bytes, json_data=None):
        self.status = status
        self._body = body
        self._json_data = json_data

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def read(self):
        return self._body

    async def json(self, content_type=None):
        if self._json_data is None:
            raise ValueError("no JSON fixture")
        return self._json_data


class _FakeApiSession:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.closed = False
        self.get_count = 0
        self.urls = []

    def get(self, url, *_args, **_kwargs):
        self.get_count += 1
        self.urls.append(url)
        return self.responses.pop(0)

    async def close(self):
        self.closed = True


@pytest.fixture
def paced_detail(monkeypatch):
    limiter = Mock(spec=RateLimiter)
    client = DouyinAPIClient({"msToken": "test"}, detail_limiter=limiter)
    monkeypatch.setattr(
        client, "build_signed_request", lambda *_: ("https://example.invalid", {})
    )
    return client


@pytest.mark.parametrize("status,body", [(200, b""), (200, b"<html>"), (403, b""), (429, b"")])
async def test_paced_detail_refusal_defers_all_workers_without_retry(paced_detail, status, body):
    client = paced_detail
    client._session = _FakeApiSession(_FakeApiResponse(status, body))
    assert await client.get_video_detail("123") is None
    assert client._session.get_count == 1
    assert client.last_http_status == status
    assert client.last_body_len == len(body)
    assert client.last_error_kind == "anti_bot"
    client.detail_limiter.acquire.assert_awaited_once()
    client.detail_limiter.defer.assert_called_once_with(60)


@pytest.mark.parametrize("network_error", [False, True])
async def test_paced_detail_transient_errors_share_one_retry_budget(paced_detail, network_error):
    client = paced_detail
    client._session = _FakeApiSession(*[_FakeApiResponse(503, b"") for _ in range(3)])
    if network_error:
        client._session.get = Mock(side_effect=TimeoutError())
    assert await client.get_video_detail("123") is None
    assert client.detail_limiter.acquire.await_count == 3
    assert [call.args[0] for call in client.detail_limiter.defer.call_args_list] == [2, 4]
    assert client.last_http_status == (None if network_error else 503)
    assert client.last_error_kind == ("network" if network_error else "http_error")
    if network_error:
        assert client.last_error == "TimeoutError"


async def test_paced_detail_filter_fallback_is_spaced_and_can_succeed(paced_detail):
    client = paced_detail
    detail = {"aweme_id": "123"}
    client._session = _FakeApiSession(
        _FakeApiResponse(200, b"{}", {"filter_detail": {"filter_reason": "images_base"}}),
        _FakeApiResponse(200, b"{}", {"aweme_detail": detail}),
    )
    assert await client.get_video_detail("123") == detail
    assert client.detail_limiter.acquire.await_count == 2
    client.detail_limiter.defer.assert_not_called()


@pytest.mark.asyncio
async def test_resolve_short_url_returns_final_url_on_200():
    client = DouyinAPIClient({"msToken": "t"})
    client._session = _FakeSession(200, "https://www.douyin.com/video/123")
    resolved = await client.resolve_short_url("https://v.douyin.com/abc")
    assert resolved == "https://www.douyin.com/video/123"
    await client.close()


@pytest.mark.asyncio
async def test_resolve_short_url_returns_none_on_404():
    """HTTP 4xx 不应把错误 URL 继续传给 parser。"""
    client = DouyinAPIClient({"msToken": "t"})
    client._session = _FakeSession(404, "https://www.douyin.com/error")
    resolved = await client.resolve_short_url("https://v.douyin.com/deadbeef")
    assert resolved is None
    await client.close()


@pytest.mark.asyncio
async def test_resolve_short_url_returns_none_on_500():
    client = DouyinAPIClient({"msToken": "t"})
    client._session = _FakeSession(502, "https://www.douyin.com/error")
    resolved = await client.resolve_short_url("https://v.douyin.com/xyz")
    assert resolved is None
    await client.close()


@pytest.mark.asyncio
async def test_request_json_preserves_argus_403_as_antibot_error(monkeypatch):
    client = DouyinAPIClient({"msToken": "t"})
    client._session = _FakeApiSession(
        _FakeApiResponse(403, b"Blocked by ArgusSecurityPlugin Uifid Not Found")
    )
    monkeypatch.setattr(client, "build_signed_path", lambda _path, _params: ("https://example.invalid", "ua"))

    result = await client._request_json(
        "/aweme/v1/web/aweme/detail/",
        {"aweme_id": "123", "aid": "6383"},
        max_retries=1,
    )

    assert result == {}
    assert client.last_error_kind == "anti_bot"
    assert "ArgusSecurityPlugin Uifid Not Found" in client.last_error
    await client.close()


@pytest.mark.asyncio
async def test_request_json_preserves_web_signature_query_bytes(monkeypatch):
    client = DouyinAPIClient({"msToken": "t"})
    detail = {"aweme_detail": {"aweme_id": "123"}, "status_code": 0}
    session = _FakeApiSession(
        _FakeApiResponse(200, b'{"aweme_detail":{"aweme_id":"123"}}', detail)
    )
    client._session = session
    signed_url = (
        "https://example.invalid/aweme/v1/web/aweme/detail/"
        "?a_bogus=part%2Fpart&x-secsdk-web-signature=abc"
    )
    monkeypatch.setattr(client, "build_signed_path", lambda _path, _params: (signed_url, "ua"))

    result = await client._request_json(
        "/aweme/v1/web/aweme/detail/",
        {"aweme_id": "123", "aid": "6383"},
        max_retries=1,
    )

    assert result == detail
    assert session.urls[0].raw_query_string == (
        "a_bogus=part%2Fpart&x-secsdk-web-signature=abc"
    )
    await client.close()


@pytest.mark.asyncio
async def test_request_json_retries_argus_403_with_fresh_signature(monkeypatch):
    client = DouyinAPIClient({"msToken": "t"})
    detail = {"aweme_detail": {"aweme_id": "123"}, "status_code": 0}
    session = _FakeApiSession(
        _FakeApiResponse(403, b"Blocked by ArgusSecurityPlugin Signature Not Found"),
        _FakeApiResponse(200, b'{"aweme_detail":{"aweme_id":"123"}}', detail),
    )
    client._session = session
    monkeypatch.setattr(client, "build_signed_path", lambda _path, _params: ("https://example.invalid", "ua"))

    async def _no_sleep(_seconds):
        return None

    monkeypatch.setattr("core.api_client.asyncio.sleep", _no_sleep)

    result = await client._request_json(
        "/aweme/v1/web/aweme/detail/",
        {"aweme_id": "123", "aid": "6383"},
        max_retries=2,
    )

    assert result == detail
    assert session.get_count == 2
    assert client.last_error == ""
    assert client.last_error_kind == ""
    await client.close()


@pytest.mark.asyncio
async def test_get_video_detail_retries_with_different_aid_on_filter():
    """When the first aid candidate returns filter_reason, get_video_detail
    should retry with the next candidate and return the detail."""
    client = DouyinAPIClient({"msToken": "t"})
    call_count = 0

    async def _fake_request_json(path, params, **kwargs):
        nonlocal call_count
        call_count += 1
        aid = params.get("aid")
        if aid == client._DETAIL_AID_CANDIDATES[0]:
            # Simulate filter on the first candidate
            return {
                "aweme_detail": None,
                "filter_detail": {
                    "filter_reason": "images_base",
                    "aweme_id": "123",
                },
                "status_code": 0,
            }
        # Second candidate returns the detail successfully
        return {
            "aweme_detail": {
                "aweme_id": "123",
                "aweme_type": 68,
                "images": [{"url_list": ["https://example.com/img.webp"]}],
            },
            "status_code": 0,
        }

    client._request_json = _fake_request_json

    detail = await client.get_video_detail("123")

    assert detail is not None
    assert detail["aweme_id"] == "123"
    assert detail["aweme_type"] == 68
    assert call_count == 2  # first call filtered, second succeeded


@pytest.mark.asyncio
async def test_get_video_detail_returns_on_first_success():
    """When the first aid candidate returns valid detail, no retry happens."""
    client = DouyinAPIClient({"msToken": "t"})
    call_count = 0

    async def _fake_request_json(path, params, **kwargs):
        nonlocal call_count
        call_count += 1
        return {
            "aweme_detail": {"aweme_id": "456", "aweme_type": 4},
            "status_code": 0,
        }

    client._request_json = _fake_request_json

    detail = await client.get_video_detail("456")

    assert detail is not None
    assert detail["aweme_id"] == "456"
    assert call_count == 1  # no retry needed


@pytest.mark.asyncio
async def test_get_video_detail_marks_status_self_see_as_content_unavailable():
    client = DouyinAPIClient({"msToken": "t"})
    call_count = 0

    async def _fake_request_json(path, params, **kwargs):
        nonlocal call_count
        call_count += 1
        return {
            "aweme_detail": None,
            "filter_detail": {
                "filter_reason": "status_self_see",
                "aweme_id": "789",
            },
            "status_code": 0,
        }

    client._request_json = _fake_request_json

    detail = await client.get_video_detail("789")

    assert detail is None
    assert call_count == 1
    assert client.last_error_kind == "content_unavailable"
    assert client.last_error == "作品已不可用（作者可能已删除作品或更改可见权限）"

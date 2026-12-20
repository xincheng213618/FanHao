from __future__ import annotations

import asyncio
import time
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote, urlencode

import aiohttp
from yarl import URL

from auth import MsTokenManager
from control import RateLimiter
from utils.cookie_utils import sanitize_cookies
from utils.logger import setup_logger
from utils.timing import elapsed_ms, timing_event
from utils.websign import add_web_signature, requires_web_signature
from utils.xbogus import XBogus

try:
    from utils.abogus_v2 import ABogus, browser_info_from_screen
except Exception:  # pragma: no cover - optional dependency
    ABogus = None
    browser_info_from_screen = None

logger = setup_logger("APIClient")

_LOGIN_REQUIRED_STATUS_CODES = {2483}
DETAIL_ENDPOINT = "/aweme/v1/web/aweme/detail/"
RISK_STATUSES = {401, 403, 405, 412, 429, 444}
# Allow the supervisor to stop the worker pool and persist its longer cooldown.
_DETAIL_REFUSAL_PAUSE_SECONDS = 60


class LoginRequiredError(Exception):
    """Raised when Douyin rejects a request because the session is not logged in.

    Signalled by ``status_code == 2483`` (or a ``status_msg`` asking to log in).
    Higher layers (CLI) catch this to trigger an interactive re-login + retry.
    """

    def __init__(self, status_code: int, status_msg: str, path: str):
        self.status_code = status_code
        self.status_msg = status_msg
        self.path = path
        super().__init__(
            f"login required (status_code={status_code}) at {path}: {status_msg}"
        )


def _is_login_required(data: object) -> bool:
    if not isinstance(data, dict):
        return False
    code = data.get("status_code")
    msg = str(data.get("status_msg") or "")
    return code in _LOGIN_REQUIRED_STATUS_CODES or "请先登录" in msg


_BROWSER_PROFILE = {
    "user_agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36"
    ),
    "pc_libra_divert": "Windows",
    "browser_platform": "Win32",
    "browser_name": "Chrome",
    "browser_version": "146.0.0.0",
    "engine_name": "Blink",
    "engine_version": "146.0.0.0",
    "os_name": "Windows",
    "os_version": "10",
    "screen_width": 1920,
    "screen_height": 1080,
}


class DouyinAPIClient:
    BASE_URL = "https://www.douyin.com"
    _BROWSER_COOKIE_BLOCKLIST = {
        "sessionid",
        "sessionid_ss",
        "sid_tt",
        "sid_guard",
        "uid_tt",
        "uid_tt_ss",
        "passport_auth_status",
        "passport_auth_status_ss",
        "passport_assist_user",
        "passport_auth_mix_state",
        "passport_mfa_token",
        "login_time",
    }

    def __init__(
        self,
        cookies: Dict[str, str],
        proxy: Optional[str] = None,
        *,
        detail_limiter: RateLimiter | None = None,
    ):
        self.cookies = sanitize_cookies(cookies or {})
        self.proxy = str(proxy or "").strip()
        self.detail_limiter = detail_limiter
        self.last_http_status: int | None = None
        self.last_body_len: int | None = None
        self._session: Optional[aiohttp.ClientSession] = None
        self._browser_post_aweme_items: Dict[str, Dict[str, Any]] = {}
        self._browser_post_stats: Dict[str, int] = {}
        self.last_error = ""
        self.last_error_kind = ""
        selected_ua = _BROWSER_PROFILE["user_agent"]
        self.headers = {
            "User-Agent": selected_ua,
            "Referer": "https://www.douyin.com/?recommend=1",
            "Accept": "*/*",
            "Accept-Encoding": "gzip, deflate",
            "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
        }
        self._signer = XBogus(self.headers["User-Agent"])
        self._ms_token_manager = MsTokenManager(user_agent=self.headers["User-Agent"])
        self._ms_token = (self.cookies.get("msToken") or "").strip()
        self._browser_info = (
            browser_info_from_screen(
                int(_BROWSER_PROFILE["screen_width"]),
                int(_BROWSER_PROFILE["screen_height"]),
                str(_BROWSER_PROFILE["browser_platform"]),
            )
            if browser_info_from_screen is not None
            else ""
        )
        self._abogus_signer = (
            ABogus(selected_ua, browser_info=self._browser_info)
            if ABogus is not None and self._browser_info
            else None
        )
        self._abogus_enabled = self._abogus_signer is not None

    async def __aenter__(self) -> "DouyinAPIClient":
        await self._ensure_session()
        return self

    async def __aexit__(self, exc_type, exc, tb):
        await self.close()

    async def _ensure_session(self):
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession(
                headers=self.headers,
                cookies=self.cookies,
                timeout=aiohttp.ClientTimeout(total=30),
                raise_for_status=False,
            )

    async def close(self):
        if self._session and not self._session.closed:
            await self._session.close()

    async def get_session(self) -> aiohttp.ClientSession:
        await self._ensure_session()
        if self._session is None:
            raise RuntimeError("Failed to create aiohttp session")
        return self._session

    async def _ensure_ms_token(self) -> str:
        if self._ms_token:
            return self._ms_token

        token = await asyncio.to_thread(
            self._ms_token_manager.ensure_ms_token,
            self.cookies,
        )
        self._ms_token = token.strip()
        if self._ms_token:
            self.cookies["msToken"] = self._ms_token
            if self._session and not self._session.closed:
                self._session.cookie_jar.update_cookies({"msToken": self._ms_token})
        return self._ms_token

    async def _default_query(self) -> Dict[str, Any]:
        ms_token = await self._ensure_ms_token()
        return {
            "device_platform": "webapp",
            "aid": "6383",
            "channel": "channel_pc_web",
            "update_version_code": "170400",
            "pc_client_type": "1",
            "pc_libra_divert": _BROWSER_PROFILE["pc_libra_divert"],
            "version_code": "290100",
            "version_name": "29.1.0",
            "cookie_enabled": "true",
            "screen_width": str(_BROWSER_PROFILE["screen_width"]),
            "screen_height": str(_BROWSER_PROFILE["screen_height"]),
            "browser_language": "zh-CN",
            "browser_platform": _BROWSER_PROFILE["browser_platform"],
            "browser_name": _BROWSER_PROFILE["browser_name"],
            "browser_version": _BROWSER_PROFILE["browser_version"],
            "browser_online": "true",
            "engine_name": _BROWSER_PROFILE["engine_name"],
            "engine_version": _BROWSER_PROFILE["engine_version"],
            "os_name": _BROWSER_PROFILE["os_name"],
            "os_version": _BROWSER_PROFILE["os_version"],
            "cpu_core_num": "16",
            "device_memory": "8",
            "platform": "PC",
            "downlink": "10",
            "effective_type": "4g",
            "round_trip_time": "200",
            "support_h265": "1",
            "support_dash": "1",
            "msToken": ms_token,
        }

    def sign_url(self, url: str) -> Tuple[str, str]:
        signed_url, _xbogus, ua = self._signer.build(url)
        return signed_url, ua

    def build_signed_path(self, path: str, params: Dict[str, Any]) -> Tuple[str, str]:
        query = urlencode(params)
        base_url = f"{self.BASE_URL}{path}"
        ab_signed = self._build_abogus_url(base_url, query)
        if ab_signed:
            return ab_signed
        return self.sign_url(f"{base_url}?{query}")

    def build_signed_request(
        self, path: str, params: Dict[str, Any]
    ) -> Tuple[str, Dict[str, str]]:
        """Build a URL and matching headers for one Douyin API request.

        Protected endpoints need a second signature after ``a_bogus``.  It is
        bound to visitor cookies and covers the final query order, so it must be
        the last URL-building step.
        """

        signed_url, ua = self.build_signed_path(path, params)
        headers = {**self.headers, "User-Agent": ua}
        if requires_web_signature(path):
            signed_url, web_headers = add_web_signature(signed_url, self.cookies)
            headers.update(web_headers)
        return signed_url, headers

    def _build_abogus_url(self, base_url: str, query: str) -> Optional[Tuple[str, str]]:
        if not self._abogus_enabled or self._abogus_signer is None:
            return None

        started = time.monotonic()
        try:
            signature = self._abogus_signer.get_value(query)
            separator = "&" if query else ""
            params_with_ab = f"{query}{separator}a_bogus={quote(signature, safe='')}"
            timing_event("api_sign_abogus", elapsed_ms=elapsed_ms(started), ok=True)
            return f"{base_url}?{params_with_ab}", self.headers["User-Agent"]
        except Exception as exc:
            timing_event("api_sign_abogus", elapsed_ms=elapsed_ms(started), ok=False, error=str(exc)[:300])
            logger.warning("Failed to generate a_bogus, fallback to X-Bogus: %s", exc)
            return None

    async def _request_json(
        self,
        path: str,
        params: Dict[str, Any],
        *,
        suppress_error: bool = False,
        max_retries: int = 3,
    ) -> Dict[str, Any]:
        await self._ensure_session()
        self.last_error = ""
        self.last_error_kind = ""
        limiter = self.detail_limiter if path == DETAIL_ENDPOINT else None
        delays = (2, 4, 8) if limiter else (1, 2, 5)
        last_exc: Optional[Exception] = None
        aweme_id = str(params.get("aweme_id") or "")
        aid = str(params.get("aid") or "")

        for attempt in range(max_retries):
            self.last_http_status = None
            self.last_body_len = None
            if limiter:
                # Each retry and each detail fallback is a real API request.
                await limiter.acquire()
            sign_started = time.monotonic()
            signed_url, request_headers = self.build_signed_request(path, params)
            timing_event(
                "api_request_signed",
                path=path,
                aweme_id=aweme_id,
                aid=aid,
                attempt=attempt + 1,
                max_retries=max_retries,
                elapsed_ms=elapsed_ms(sign_started),
            )
            request_started = time.monotonic()
            try:
                async with self._session.get(
                    URL(signed_url, encoded=True),
                    headers=request_headers,
                    proxy=self.proxy or None,
                ) as response:
                    status = self.last_http_status = response.status
                    if response.status == 200:
                        body = await response.read()
                        self.last_body_len = len(body)
                        if not body:
                            timing_event(
                                "api_request_attempt",
                                path=path,
                                aweme_id=aweme_id,
                                aid=aid,
                                attempt=attempt + 1,
                                status=status,
                                body_len=0,
                                elapsed_ms=elapsed_ms(request_started),
                                result="empty_200",
                            )
                            self.last_error_kind = "anti_bot"
                            self.last_error = f"Empty 200 response for {path} (anti-bot)"
                            if limiter:
                                limiter.defer(_DETAIL_REFUSAL_PAUSE_SECONDS)
                                return {}
                            logger.warning(
                                "Empty 200 response for %s (attempt %d/%d)",
                                path,
                                attempt + 1,
                                max_retries,
                            )
                            last_exc = RuntimeError(self.last_error)
                            if attempt < max_retries - 1:
                                delay = delays[min(attempt, len(delays) - 1)]
                                await asyncio.sleep(delay)
                            continue
                        try:
                            data = await response.json(content_type=None)
                        except Exception:
                            import json as _json

                            try:
                                data = _json.loads(body)
                            except Exception:
                                timing_event(
                                    "api_request_attempt",
                                    path=path,
                                    aweme_id=aweme_id,
                                    aid=aid,
                                    attempt=attempt + 1,
                                    status=status,
                                    body_len=len(body),
                                    elapsed_ms=elapsed_ms(request_started),
                                    result="non_json",
                                )
                                logger.warning(
                                    "Non-JSON 200 response for %s, length=%d",
                                    path,
                                    len(body),
                                )
                                self.last_error = f"Non-JSON 200 response for {path}"
                                self.last_error_kind = "anti_bot"
                                if limiter:
                                    limiter.defer(_DETAIL_REFUSAL_PAUSE_SECONDS)
                                return {}
                        result = data if isinstance(data, dict) else {}
                        if _is_login_required(result):
                            timing_event(
                                "api_request_attempt",
                                path=path,
                                aweme_id=aweme_id,
                                aid=aid,
                                attempt=attempt + 1,
                                status=status,
                                body_len=len(body),
                                elapsed_ms=elapsed_ms(request_started),
                                result="login_required",
                                status_code=result.get("status_code"),
                            )
                            raise LoginRequiredError(
                                int(result.get("status_code") or 0),
                                str(result.get("status_msg") or ""),
                                path,
                            )
                        self.last_error = ""
                        self.last_error_kind = ""
                        timing_event(
                            "api_request_attempt",
                            path=path,
                            aweme_id=aweme_id,
                            aid=aid,
                            attempt=attempt + 1,
                            status=status,
                            body_len=len(body),
                            elapsed_ms=elapsed_ms(request_started),
                            result="ok",
                            has_aweme_detail=bool(result.get("aweme_detail")),
                            status_code=result.get("status_code"),
                        )
                        return result
                    if response.status < 500 and (response.status != 429 or limiter):
                        body = await response.read()
                        self.last_body_len = len(body)
                        body_text = " ".join(body.decode("utf-8", errors="replace").split())[:300]
                        self.last_error = f"HTTP {response.status}"
                        if body_text:
                            self.last_error = f"{self.last_error}: {body_text}"
                        is_antibot = (limiter is not None and status in RISK_STATUSES) or status == 403 or any(
                            marker in body_text.lower()
                            for marker in ("argussecurityplugin", "uifid not found", "anti-bot")
                        )
                        if is_antibot:
                            self.last_error_kind = "anti_bot"
                        else:
                            self.last_error_kind = "http_error"
                        timing_event(
                            "api_request_attempt",
                            path=path,
                            aweme_id=aweme_id,
                            aid=aid,
                            attempt=attempt + 1,
                            status=status,
                            body_len=len(body),
                            elapsed_ms=elapsed_ms(request_started),
                            result="risk_status" if limiter and is_antibot else (
                                "retry_antibot_status" if is_antibot else "non_retry_status"
                            ),
                        )
                        log_fn = logger.debug if suppress_error else logger.error
                        log_fn(
                            "Request failed: path=%s, status=%s, detail=%s",
                            path,
                            response.status,
                            body_text,
                        )
                        if not is_antibot:
                            return {}
                        if limiter:
                            limiter.defer(_DETAIL_REFUSAL_PAUSE_SECONDS)
                            return {}
                        last_exc = RuntimeError(self.last_error)
                    else:
                        timing_event(
                            "api_request_attempt",
                            path=path,
                            aweme_id=aweme_id,
                            aid=aid,
                            attempt=attempt + 1,
                            status=status,
                            elapsed_ms=elapsed_ms(request_started),
                            result="retry_status",
                        )
                        last_exc = RuntimeError(f"HTTP {response.status} for {path}")
                        if limiter:
                            self.last_error_kind = "http_error"
            except LoginRequiredError:
                raise
            except Exception as exc:
                timing_event(
                    "api_request_attempt",
                    path=path,
                    aweme_id=aweme_id,
                    aid=aid,
                    attempt=attempt + 1,
                    elapsed_ms=elapsed_ms(request_started),
                    result="exception",
                    error_type=type(exc).__name__,
                    error=str(exc)[:500],
                )
                last_exc = exc
                if limiter:
                    self.last_error_kind = "network"

            if attempt < max_retries - 1:
                delay = delays[min(attempt, len(delays) - 1)]
                timing_event(
                    "api_request_retry_sleep",
                    path=path,
                    aweme_id=aweme_id,
                    aid=aid,
                    attempt=attempt + 1,
                    delay_seconds=delay,
                )
                logger.debug(
                    "Request retry %d/%d for %s in %ds",
                    attempt + 1,
                    max_retries,
                    path,
                    delay,
                )
                if limiter:
                    limiter.defer(delay)
                else:
                    await asyncio.sleep(delay)

        log_fn = logger.debug if suppress_error else logger.error
        log_fn("Request failed after %d attempts: path=%s, error=%s", max_retries, path, last_exc)
        self.last_error = (str(last_exc) or type(last_exc).__name__) if last_exc else ""
        if self.last_error and not self.last_error_kind:
            self.last_error_kind = "network"
        return {}

    @staticmethod
    def _normalize_paged_response(
        raw_data: Any,
        *,
        item_keys: Optional[List[str]] = None,
        source: str = "api",
    ) -> Dict[str, Any]:
        raw = raw_data if isinstance(raw_data, dict) else {}
        keys = item_keys or []
        keys = ["items", *keys, "aweme_list", "mix_list", "music_list"]

        items: List[Dict[str, Any]] = []
        for key in keys:
            value = raw.get(key)
            if isinstance(value, list):
                items = value
                break

        has_more_value = raw.get("has_more", False)
        try:
            has_more = bool(int(has_more_value))
        except (TypeError, ValueError):
            has_more = bool(has_more_value)

        max_cursor_value = raw.get("max_cursor")
        if max_cursor_value is None:
            max_cursor_value = raw.get("cursor", 0)
        try:
            max_cursor = int(max_cursor_value or 0)
        except (TypeError, ValueError):
            max_cursor = 0

        status_code_value = raw.get("status_code", 0)
        try:
            status_code = int(status_code_value or 0)
        except (TypeError, ValueError):
            status_code = 0

        risk_flags = {
            "login_tip": bool(
                ((raw.get("not_login_module") or {}).get("guide_login_tip_exist"))
                if isinstance(raw.get("not_login_module"), dict)
                else False
            ),
            "verify_page": bool(raw.get("verify_ticket")),
        }

        normalized = {
            "items": items,
            "aweme_list": items,  # 兼容旧调用方
            "has_more": has_more,
            "max_cursor": max_cursor,
            "status_code": status_code,
            "source": source,
            "risk_flags": risk_flags,
            "raw": raw,
        }
        for key, value in raw.items():
            if key not in normalized:
                normalized[key] = value
        return normalized

    async def _build_user_page_params(
        self, sec_uid: str, max_cursor: int, count: int
    ) -> Dict[str, Any]:
        params = await self._default_query()
        params.update(
            {
                "sec_user_id": sec_uid,
                "max_cursor": max_cursor,
                "count": count,
                "locate_query": "false",
            }
        )
        return params

    # aid=1128 works for videos but filters out image/note content;
    # aid=6383 works for notes/gallery but may miss some video content.
    _DETAIL_AID_CANDIDATES = ("6383", "1128")
    CONTENT_UNAVAILABLE_ERROR = "作品已不可用（作者可能已删除作品或更改可见权限）"

    async def get_video_detail(
        self, aweme_id: str, *, suppress_error: bool = False
    ) -> Optional[Dict[str, Any]]:
        self.last_error = ""
        self.last_error_kind = ""
        for aid in self._DETAIL_AID_CANDIDATES:
            params = await self._default_query()
            params.update(
                {
                    "aweme_id": aweme_id,
                    "aid": aid,
                }
            )

            data = await self._request_json(
                DETAIL_ENDPOINT,
                params,
                suppress_error=(suppress_error or aid != self._DETAIL_AID_CANDIDATES[-1]),
            )
            if not data:
                # A refused or exhausted request must not restart the retry budget
                # on another candidate. Explicit content filters still fall through.
                if self.detail_limiter and self.last_error_kind:
                    return None
                continue

            detail = data.get("aweme_detail")
            if detail:
                return detail

            # API returned data but aweme_detail is null — check if content was
            # filtered (e.g. filter_reason="images_base" for note/gallery).
            filter_info = data.get("filter_detail")
            if isinstance(filter_info, dict) and filter_info.get("filter_reason"):
                filter_reason = str(filter_info["filter_reason"])
                if filter_reason == "status_self_see":
                    self.last_error = self.CONTENT_UNAVAILABLE_ERROR
                    self.last_error_kind = "content_unavailable"
                    logger.info("Aweme %s is unavailable (%s)", aweme_id, filter_reason)
                    return None
                logger.info(
                    "Aweme %s filtered with aid=%s (reason=%s), retrying",
                    aweme_id,
                    aid,
                    filter_reason,
                )
                continue

            # aweme_detail is null without a filter reason — no retry needed
            self.last_error = "详情接口未返回作品信息"
            self.last_error_kind = "detail_missing"
            break

        return None

    async def get_user_post(
        self, sec_uid: str, max_cursor: int = 0, count: int = 18
    ) -> Dict[str, Any]:
        params = await self._build_user_page_params(sec_uid, max_cursor, count)
        params.update(
            {
                "show_live_replay_strategy": "1",
                "need_time_list": "1",
                "time_list_query": "0",
                "whale_cut_token": "",
                "cut_version": "1",
                "publish_video_strategy_type": "2",
            }
        )
        raw = await self._request_json("/aweme/v1/web/aweme/post/", params)
        return self._normalize_paged_response(raw, item_keys=["aweme_list"])

    async def get_user_like(
        self, sec_uid: str, max_cursor: int = 0, count: int = 20
    ) -> Dict[str, Any]:
        params = await self._build_user_page_params(sec_uid, max_cursor, count)
        raw = await self._request_json("/aweme/v1/web/aweme/favorite/", params)
        return self._normalize_paged_response(raw, item_keys=["aweme_list"])

    async def get_user_mix(
        self, sec_uid: str, max_cursor: int = 0, count: int = 20
    ) -> Dict[str, Any]:
        params = await self._build_user_page_params(sec_uid, max_cursor, count)
        raw = await self._request_json("/aweme/v1/web/mix/list/", params)
        return self._normalize_paged_response(raw, item_keys=["mix_list"])

    async def get_user_music(
        self, sec_uid: str, max_cursor: int = 0, count: int = 20
    ) -> Dict[str, Any]:
        params = await self._build_user_page_params(sec_uid, max_cursor, count)
        raw = await self._request_json("/aweme/v1/web/music/list/", params)
        return self._normalize_paged_response(raw, item_keys=["music_list"])

    async def get_following_page(
        self,
        sec_uid: str,
        *,
        max_time: int = 0,
        count: int = 20,
    ) -> Dict[str, Any]:
        """Fetch a single page of the logged-in account's following list.

        Desktop-only: used by ``core/following.FollowingService`` to sync the
        "My Following" tab. Douyin's web endpoint paginates via time-based
        cursoring: the response contains ``min_time`` which must be passed as
        ``max_time`` in the next request to get the next page. The ``count``
        parameter is capped at 20 by the server regardless of what we send.

        Returns a normalized dict with ``items``, ``has_more``, ``min_time``,
        ``max_time``, ``status_code``, and ``raw`` (the full response).
        """
        params = await self._default_query()
        params.update(
            {
                "user_id": sec_uid,
                "sec_user_id": sec_uid,
                "offset": 0,
                "count": count,
                "source_type": "1",
                "gps_access": "0",
                "address_book_access": "0",
                "min_change": "0",
            }
        )
        if max_time > 0:
            params["max_time"] = max_time
        raw = await self._request_json("/aweme/v1/web/user/following/list/", params)
        normalized = self._normalize_paged_response(
            raw,
            item_keys=["followings", "follow_list", "user_list"],
        )
        # Expose the time-based pagination fields for the sync loop.
        normalized["min_time"] = int(raw.get("min_time") or 0) if isinstance(raw, dict) else 0
        normalized["max_time_resp"] = int(raw.get("max_time") or 0) if isinstance(raw, dict) else 0
        return normalized

    async def _build_collect_page_params(self, max_cursor: int, count: int) -> Dict[str, Any]:
        params = await self._default_query()
        params.update(
            {
                "cursor": max_cursor,
                "count": count,
                "version_code": "170400",
                "version_name": "17.4.0",
            }
        )
        return params

    async def get_user_collects(
        self, sec_uid: str, max_cursor: int = 0, count: int = 10
    ) -> Dict[str, Any]:
        if sec_uid and sec_uid != "self":
            logger.warning("Collect folders currently require self sec_uid, got=%s", sec_uid)
            return self._normalize_paged_response({}, item_keys=["collects_list"], source="api")

        params = await self._build_collect_page_params(max_cursor, count)
        raw = await self._request_json("/aweme/v1/web/collects/list/", params)
        return self._normalize_paged_response(raw, item_keys=["collects_list"])

    async def get_collect_aweme(
        self, collects_id: str, max_cursor: int = 0, count: int = 10
    ) -> Dict[str, Any]:
        params = await self._build_collect_page_params(max_cursor, count)
        params.update({"collects_id": collects_id})
        raw = await self._request_json("/aweme/v1/web/collects/video/list/", params)
        return self._normalize_paged_response(raw, item_keys=["aweme_list"])

    async def get_user_collect_mix(
        self, sec_uid: str, max_cursor: int = 0, count: int = 12
    ) -> Dict[str, Any]:
        if sec_uid and sec_uid != "self":
            logger.warning("Collect mix currently require self sec_uid, got=%s", sec_uid)
            return self._normalize_paged_response({}, item_keys=["mix_infos"], source="api")

        params = await self._build_collect_page_params(max_cursor, count)
        raw = await self._request_json("/aweme/v1/web/mix/listcollection/", params)
        return self._normalize_paged_response(raw, item_keys=["mix_infos"])

    async def get_user_info(self, sec_uid: str) -> Optional[Dict[str, Any]]:
        params = await self._default_query()
        params.update({"sec_user_id": sec_uid})

        data = await self._request_json("/aweme/v1/web/user/profile/other/", params)
        if data:
            return data.get("user")
        return None

    async def get_self_info(self) -> Optional[Dict[str, Any]]:
        """Fetch the logged-in user's own profile.

        Uses the ``/aweme/v1/web/user/profile/self/`` endpoint which
        identifies the user from the session cookies — no ``sec_uid``
        parameter needed. Returns the ``user`` dict (containing
        ``sec_uid``, ``uid``, ``nickname``, etc.) or ``None`` on failure.

        Desktop-only: used by the Following sync to resolve the
        logged-in user's ``sec_uid`` before calling
        ``get_following_page``.
        """
        params = await self._default_query()
        data = await self._request_json("/aweme/v1/web/user/profile/self/", params)
        if data:
            return data.get("user")
        return None

    async def get_mix_detail(self, mix_id: str) -> Optional[Dict[str, Any]]:
        params = await self._default_query()
        params.update({"mix_id": mix_id})
        data = await self._request_json("/aweme/v1/web/mix/detail/", params)
        if not data:
            return None
        return data.get("mix_info") or data.get("mix_detail") or data

    async def get_mix_aweme(self, mix_id: str, cursor: int = 0, count: int = 20) -> Dict[str, Any]:
        params = await self._default_query()
        params.update({"mix_id": mix_id, "cursor": cursor, "count": count})
        raw = await self._request_json("/aweme/v1/web/mix/aweme/", params)
        return self._normalize_paged_response(raw, item_keys=["aweme_list"])

    async def get_music_detail(self, music_id: str) -> Optional[Dict[str, Any]]:
        params = await self._default_query()
        params.update({"music_id": music_id})
        data = await self._request_json("/aweme/v1/web/music/detail/", params)
        if not data:
            return None
        return data.get("music_info") or data.get("music_detail") or data

    async def get_music_aweme(
        self, music_id: str, cursor: int = 0, count: int = 20
    ) -> Dict[str, Any]:
        params = await self._default_query()
        params.update({"music_id": music_id, "cursor": cursor, "count": count})
        raw = await self._request_json("/aweme/v1/web/music/aweme/", params)
        return self._normalize_paged_response(raw, item_keys=["aweme_list"])

    async def get_live_room_info(
        self, room_id: str, *, sec_user_id: str = ""
    ) -> Optional[Dict[str, Any]]:
        """通过房间号（web_rid）拉取直播间信息。

        返回包含 room_info + stream_url 的 dict；若房间不在直播中或接口失败返回 None。
        """
        params = await self._default_query()
        params.update(
            {
                "web_rid": room_id,
                "room_id_str": room_id,
                "enter_source": "",
                "is_need_double_stream": "false",
                "cookie_enabled": "true",
            }
        )
        if sec_user_id:
            params["sec_user_id"] = sec_user_id

        raw = await self._request_json(
            "/webcast/room/web/enter/",
            params,
            suppress_error=True,
        )
        if not raw:
            return None

        data_section = raw.get("data") if isinstance(raw.get("data"), dict) else raw
        if not isinstance(data_section, dict):
            return None

        room_list = data_section.get("data")
        room = None
        if isinstance(room_list, list) and room_list:
            first = room_list[0]
            if isinstance(first, dict):
                room = first
        elif isinstance(data_section.get("room"), dict):
            room = data_section.get("room")
        elif isinstance(raw.get("room"), dict):
            room = raw.get("room")

        if not isinstance(room, dict):
            return None

        user = data_section.get("user") if isinstance(data_section, dict) else None
        return {
            "room": room,
            "user": user if isinstance(user, dict) else {},
            "raw": raw,
        }

    async def get_live_replay_episode(self, episode_id: str) -> Optional[Dict[str, Any]]:
        """获取直播回放入口信息，包含回放对应的 room_id。"""
        params = await self._default_query()
        params.update({"channel": "", "episode_id": episode_id})
        raw = await self._request_json(
            "/aweme/v1/web/show/episode/enter/",
            params,
            suppress_error=True,
        )
        data = raw.get("data") if isinstance(raw, dict) else None
        if isinstance(data, dict):
            for key in ("episode", "episode_info", "show_episode"):
                episode = data.get(key)
                if isinstance(episode, dict):
                    return episode
        episode = raw.get("episode") if isinstance(raw, dict) else None
        return episode if isinstance(episode, dict) else None

    async def get_live_replay_info(
        self, episode_id: str, room_id: str, replay_id: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        """获取直播回放条目，包含可播放的 video/audio URL 列表。"""
        params = await self._default_query()
        params.update({"channel": "", "episode_id": episode_id, "room_id": room_id})
        if replay_id:
            params["replay_id"] = replay_id
        raw = await self._request_json(
            "/aweme/v1/web/show/episode/replay_list/",
            params,
            suppress_error=True,
        )
        data = raw.get("data") if isinstance(raw, dict) else None
        candidates = self._live_replay_candidates(data)
        if not candidates:
            return None

        for item in candidates:
            if self._live_replay_matches(item, episode_id, replay_id):
                return item

        if replay_id:
            return None
        if len(candidates) == 1:
            return candidates[0]
        return None

    @staticmethod
    def _live_replay_candidates(data: Any) -> List[Dict[str, Any]]:
        candidates: List[Dict[str, Any]] = []

        def add_item(item: Any) -> None:
            if isinstance(item, dict):
                candidates.append(item)

        def add_list(items: Any) -> None:
            if isinstance(items, list):
                for item in items:
                    add_item(item)

        if not isinstance(data, dict):
            return candidates
        for key in ("replay", "replay_info", "current_replay"):
            add_item(data.get(key))
        for key in ("info_list", "replay_list", "replays"):
            add_list(data.get(key))
        groups = data.get("all_replay")
        if isinstance(groups, list):
            for group in groups:
                if not isinstance(group, dict):
                    continue
                for key in ("info_list", "replay_list", "replays"):
                    add_list(group.get(key))
        if "video_info" in data:
            add_item(data)
        return candidates

    @staticmethod
    def _live_replay_matches(
        item: Dict[str, Any], episode_id: str, replay_id: Optional[str] = None
    ) -> bool:
        replay_keys = ("replay_id", "id", "replay_id_str")
        episode_keys = ("episode_id_str", "episode_id")
        if replay_id:
            return any(str(item.get(key) or "") == str(replay_id) for key in replay_keys)
        return any(str(item.get(key) or "") == str(episode_id) for key in episode_keys)

    async def get_hot_search_board(self) -> Dict[str, Any]:
        """获取抖音热搜榜。返回归一化 dict，items 为热搜词条列表。"""
        params = await self._default_query()
        params.update({"detail_list": "1", "source": "6"})
        raw = await self._request_json(
            "/aweme/v1/web/hot/search/list/", params, suppress_error=True
        )
        # 热榜返回结构中数据在 data.word_list 或 word_list
        data_root = raw.get("data") if isinstance(raw.get("data"), dict) else raw
        word_list = data_root.get("word_list") if isinstance(data_root, dict) else None
        status_code = int(raw.get("status_code") or 0)
        items = word_list if isinstance(word_list, list) else []
        # 响应为空 + 非正常状态码时显式告警，方便排查 cookie 失效/签名失败
        if not items and (status_code or not raw):
            logger.warning(
                "Hot search board returned no items (status_code=%s). "
                "Check cookies / signature; Douyin may be rejecting the request.",
                status_code,
            )
        return {
            "items": items,
            "has_more": False,
            "max_cursor": 0,
            "status_code": status_code,
            "raw": raw,
        }

    async def search_aweme(
        self,
        keyword: str,
        *,
        offset: int = 0,
        count: int = 10,
        sort_type: int = 0,
        publish_time: int = 0,
    ) -> Dict[str, Any]:
        """搜索作品。

        Args:
            sort_type: 0 综合 / 1 最多点赞 / 2 最新发布
            publish_time: 0 不限 / 1 一天内 / 7 一周内 / 182 半年内
        """
        params = await self._default_query()
        params.update(
            {
                "keyword": keyword,
                "search_channel": "aweme_video_web",
                "sort_type": sort_type,
                "publish_time": publish_time,
                "search_source": "normal_search",
                "query_correct_type": "1",
                "is_filter_search": 1 if (sort_type or publish_time) else 0,
                "offset": offset,
                "count": count,
            }
        )
        raw = await self._request_json(
            "/aweme/v1/web/general/search/single/", params, suppress_error=True
        )
        # 搜索结果每条在 data[].aweme_info；需要拍平
        data_list = raw.get("data") if isinstance(raw.get("data"), list) else []
        items: List[Dict[str, Any]] = []
        for entry in data_list:
            if not isinstance(entry, dict):
                continue
            aweme_info = entry.get("aweme_info")
            if isinstance(aweme_info, dict):
                items.append(aweme_info)

        has_more_value = raw.get("has_more", 0)
        try:
            has_more = bool(int(has_more_value))
        except (TypeError, ValueError):
            has_more = bool(has_more_value)

        cursor_value = raw.get("cursor") or raw.get("offset") or 0
        try:
            next_offset = int(cursor_value)
        except (TypeError, ValueError):
            next_offset = 0

        status_code = int(raw.get("status_code") or 0)
        if not items and (status_code or not raw):
            logger.warning(
                "Search returned no items for keyword=%r (status_code=%s, offset=%s). "
                "Possible causes: cookies expired, signature rejected, or query blocked.",
                keyword,
                status_code,
                offset,
            )

        return {
            "items": items,
            "has_more": has_more,
            "max_cursor": next_offset,
            "status_code": status_code,
            "raw": raw,
        }

    async def get_aweme_comments(
        self,
        aweme_id: str,
        *,
        cursor: int = 0,
        count: int = 20,
        include_replies: bool = False,
    ) -> Dict[str, Any]:
        """获取作品评论列表（一页）。

        Args:
            aweme_id: 作品 ID
            cursor: 分页游标（首次传 0）
            count: 每页数量（抖音上限一般为 20）
            include_replies: 是否拉取每条评论的二级回复（额外请求）
        Returns:
            归一化后的分页响应 dict，items 为评论列表。
        """
        params = await self._default_query()
        params.update(
            {
                "aweme_id": aweme_id,
                "cursor": cursor,
                "count": count,
                "item_type": "0",
                "insert_ids": "",
                "whale_cut_token": "",
                "cut_version": "1",
                "rcFT": "",
            }
        )
        raw = await self._request_json("/aweme/v1/web/comment/list/", params)
        normalized = self._normalize_paged_response(raw, item_keys=["comments"])

        if include_replies:
            comments = normalized.get("items") or []
            for comment in comments:
                if not isinstance(comment, dict):
                    continue
                comment_id = comment.get("cid") or comment.get("comment_id")
                if not comment_id or int(comment.get("reply_comment_total") or 0) <= 0:
                    continue
                try:
                    reply_page = await self.get_aweme_comment_replies(
                        aweme_id=aweme_id, comment_id=str(comment_id), count=count
                    )
                    comment["_replies"] = reply_page.get("items") or []
                except Exception as exc:  # noqa: BLE001
                    logger.debug("Fetch reply for comment %s failed: %s", comment_id, exc)
        return normalized

    async def get_aweme_comment_replies(
        self,
        *,
        aweme_id: str,
        comment_id: str,
        cursor: int = 0,
        count: int = 20,
    ) -> Dict[str, Any]:
        """获取某条评论的二级回复列表。"""
        params = await self._default_query()
        params.update(
            {
                "item_id": aweme_id,
                "comment_id": comment_id,
                "cursor": cursor,
                "count": count,
            }
        )
        raw = await self._request_json("/aweme/v1/web/comment/list/reply/", params)
        return self._normalize_paged_response(raw, item_keys=["comments"])

    async def resolve_short_url(
        self, short_url: str, *, timeout_seconds: float = 10.0
    ) -> Optional[str]:
        """跟随短链 302，返回最终 URL。失败时返回 None。

        单独设置较短超时（默认 10s），避免被目标站挂死后拖慢整轮下载。
        HTTP 状态码 ≥ 400 时视为解析失败，返回 None 以避免把错误页 URL
        继续喂给下游 parser，从而在下游触发更隐晦的 "Unsupported URL" 噪声。
        """
        try:
            await self._ensure_session()
            async with self._session.get(
                short_url,
                allow_redirects=True,
                timeout=aiohttp.ClientTimeout(total=timeout_seconds),
                proxy=self.proxy or None,
            ) as response:
                final_url = str(response.url)
                if response.status >= 400:
                    logger.warning(
                        "Short URL resolved with HTTP %s (treated as failure): %s -> %s",
                        response.status,
                        short_url,
                        final_url,
                    )
                    return None
                return final_url
        except asyncio.TimeoutError:
            logger.error(
                "Timeout resolving short URL after %.1fs: %s",
                timeout_seconds,
                short_url,
            )
            return None
        except Exception as e:
            logger.error("Failed to resolve short URL: %s, error: %s", short_url, e)
            return None

    async def collect_user_post_ids_via_browser(
        self,
        sec_uid: str,
        *,
        expected_count: int = 0,
        headless: bool = False,
        max_scrolls: int = 240,
        idle_rounds: int = 8,
        wait_timeout_seconds: int = 600,
    ) -> List[str]:
        try:
            from playwright.async_api import async_playwright
        except Exception as exc:
            logger.warning("Playwright not available, browser fallback disabled: %s", exc)
            return []

        target_url = f"{self.BASE_URL}/user/{sec_uid}"
        timeout_ms = max(30, int(wait_timeout_seconds)) * 1000
        ids: List[str] = []
        seen: set[str] = set()
        post_api_ids: List[str] = []
        post_api_seen: set[str] = set()
        post_api_aweme_items: Dict[str, Dict[str, Any]] = {}
        post_api_page_hits = 0
        self._browser_post_aweme_items = {}
        self._browser_post_stats = {}

        def _merge(new_ids: List[str]):
            for aweme_id in new_ids:
                if aweme_id and aweme_id not in seen:
                    seen.add(aweme_id)
                    ids.append(aweme_id)

        logger.warning(
            "API翻页受限，启动浏览器兜底采集（可在弹出页面手动通过验证码/登录）：%s",
            target_url,
        )

        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(
                headless=headless,
                args=[
                    "--disable-blink-features=AutomationControlled",
                    "--disable-dev-shm-usage",
                    "--no-sandbox",
                ],
            )
            context = await browser.new_context(
                user_agent=self.headers.get("User-Agent", ""),
                locale="zh-CN",
                viewport={"width": 1600, "height": 900},
            )
            cookies = self._browser_cookie_payload()
            if cookies:
                await context.add_cookies(cookies)

            page = await context.new_page()
            pending_response_tasks: List[asyncio.Task] = []

            async def _handle_response(response):
                nonlocal post_api_page_hits
                url = response.url or ""
                if "/aweme/v1/web/aweme/post/" not in url:
                    return
                try:
                    data = await response.json()
                except Exception:
                    return
                aweme_items = data.get("aweme_list") if isinstance(data, dict) else None
                if isinstance(aweme_items, list):
                    post_api_page_hits += 1
                    extracted: List[str] = []
                    for item in aweme_items:
                        if not isinstance(item, dict):
                            continue
                        aweme_id = item.get("aweme_id")
                        if not aweme_id:
                            continue
                        aweme_id_str = str(aweme_id)
                        extracted.append(aweme_id_str)
                        if aweme_id_str not in post_api_aweme_items:
                            post_api_aweme_items[aweme_id_str] = item
                    _merge(extracted)
                    for aweme_id in extracted:
                        if aweme_id not in post_api_seen:
                            post_api_seen.add(aweme_id)
                            post_api_ids.append(aweme_id)

            def _on_response(response):
                pending_response_tasks.append(asyncio.create_task(_handle_response(response)))

            page.on("response", _on_response)

            try:
                try:
                    await page.goto(target_url, wait_until="domcontentloaded", timeout=timeout_ms)
                except Exception as exc:
                    logger.warning(
                        "Browser goto timeout or error, continue with current page state: %s",
                        exc,
                    )

                title = ""
                try:
                    title = await page.title()
                except Exception:
                    pass
                if "验证码" in title:
                    if headless:
                        logger.warning(
                            "检测到验证码页面且当前为 headless 模式，无法人工验证。"
                            "请将 browser_fallback.headless 设为 false。"
                        )
                        return []
                    logger.warning("检测到验证码页面，请在浏览器中完成验证，程序会自动继续采集。")
                    await self._wait_for_manual_verification(
                        page, wait_timeout_seconds=wait_timeout_seconds
                    )
                    if not page.is_closed():
                        try:
                            await page.goto(
                                target_url,
                                wait_until="domcontentloaded",
                                timeout=timeout_ms,
                            )
                        except Exception as exc:
                            logger.warning("Reload user page after verification failed: %s", exc)

                try:
                    warmup_seconds = min(20, max(3, int(wait_timeout_seconds)))
                    for _ in range(warmup_seconds):
                        if page.is_closed():
                            logger.warning("Browser page closed during warmup")
                            break
                        _merge(await self._extract_aweme_ids_from_page(page))
                        if ids:
                            break
                        await page.wait_for_timeout(1000)

                    stable_rounds = 0
                    max_scroll_rounds = max(1, int(max_scrolls))
                    idle_stop_rounds = max(1, int(idle_rounds))

                    for _ in range(max_scroll_rounds):
                        if page.is_closed():
                            logger.warning("Browser page closed during scrolling")
                            break
                        await page.mouse.wheel(0, 3800)
                        await page.wait_for_timeout(1200)

                        before = len(ids)
                        _merge(await self._extract_aweme_ids_from_page(page))
                        if len(ids) == before:
                            stable_rounds += 1
                        else:
                            stable_rounds = 0

                        if expected_count > 0 and len(ids) >= expected_count:
                            break
                        if expected_count <= 0 and stable_rounds >= idle_stop_rounds:
                            break
                except Exception as exc:
                    logger.warning(
                        "Browser collection interrupted, use collected ids so far: %s",
                        exc,
                    )
            finally:
                if pending_response_tasks:
                    await asyncio.gather(*pending_response_tasks, return_exceptions=True)
                try:
                    browser_cookies = await context.cookies(self.BASE_URL)
                    self._sync_browser_cookies(browser_cookies)
                except Exception as exc:
                    logger.debug("Sync browser cookies skipped: %s", exc)
                await context.close()
                await browser.close()

        selected_ids: List[str] = []
        selected_seen: set[str] = set()
        for aweme_id in post_api_ids + ids:
            if aweme_id and aweme_id not in selected_seen:
                selected_seen.add(aweme_id)
                selected_ids.append(aweme_id)
        self._browser_post_aweme_items = post_api_aweme_items
        self._browser_post_stats = {
            "merged_ids": len(ids),
            "post_api_ids": len(post_api_ids),
            "selected_ids": len(selected_ids),
            "post_items": len(post_api_aweme_items),
            "post_pages": post_api_page_hits,
        }
        logger.warning(
            "浏览器兜底采集 aweme_id: merged=%s, from_post_api=%s, selected=%s, post_items=%s",
            len(ids),
            len(post_api_ids),
            len(selected_ids),
            len(post_api_aweme_items),
        )
        return selected_ids

    def pop_browser_post_aweme_items(self) -> Dict[str, Dict[str, Any]]:
        items = self._browser_post_aweme_items
        self._browser_post_aweme_items = {}
        return items

    def pop_browser_post_stats(self) -> Dict[str, int]:
        stats = self._browser_post_stats
        self._browser_post_stats = {}
        return stats

    def _browser_cookie_payload(self) -> List[Dict[str, str]]:
        payload: List[Dict[str, str]] = []
        for name, value in self.cookies.items():
            if not name:
                continue
            if name in self._BROWSER_COOKIE_BLOCKLIST:
                continue
            payload.append(
                {
                    "name": str(name),
                    "value": str(value or ""),
                    "url": f"{self.BASE_URL}/",
                }
            )
        return payload

    async def _extract_aweme_ids_from_page(self, page) -> List[str]:
        script = """
() => {
  const result = [];
  const seen = new Set();
  const push = (id) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    result.push(id);
  };

  const collectFrom = (text, pattern) => {
    if (!text) return;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      push(match[1]);
    }
  };

  const links = document.querySelectorAll("a[href]");
  for (const node of links) {
    const href = node.getAttribute("href") || "";
    collectFrom(href, /\\/video\\/(\\d{15,20})/g);
    collectFrom(href, /\\/note\\/(\\d{15,20})/g);
  }

  const html = document.documentElement ? document.documentElement.innerHTML : "";
  collectFrom(html, /"aweme_id":"(\\d{15,20})"/g);
  collectFrom(html, /"group_id":"(\\d{15,20})"/g);

  return result;
}
"""
        try:
            data = await page.evaluate(script)
            if isinstance(data, list):
                return [str(x) for x in data if x]
        except Exception as exc:
            logger.debug("Extract aweme_id from page failed: %s", exc)
        return []

    async def _wait_for_manual_verification(self, page, *, wait_timeout_seconds: int) -> None:
        deadline = asyncio.get_running_loop().time() + max(30, int(wait_timeout_seconds))
        while asyncio.get_running_loop().time() < deadline:
            if page.is_closed():
                logger.warning("Browser page closed while waiting manual verification")
                return
            title = ""
            try:
                title = await page.title()
            except Exception:
                pass
            if "验证码" not in title:
                logger.warning("验证码页面已退出，继续采集。")
                return
            await page.wait_for_timeout(1000)

        logger.warning("等待手动验证超时（%ss），继续按当前页面状态采集。", wait_timeout_seconds)

    def _sync_browser_cookies(self, browser_cookies: List[Dict[str, Any]]) -> None:
        merged: Dict[str, str] = {}
        for cookie in browser_cookies or []:
            if not isinstance(cookie, dict):
                continue
            name = str(cookie.get("name") or "").strip()
            value = str(cookie.get("value") or "").strip()
            domain = str(cookie.get("domain") or "")
            if not name or not value:
                continue
            if "douyin.com" not in domain:
                continue
            merged[name] = value

        if not merged:
            return

        self.cookies.update(merged)
        if self._session and not self._session.closed:
            self._session.cookie_jar.update_cookies(merged)
        logger.warning("Synced %s browser cookie(s) back to API client", len(merged))

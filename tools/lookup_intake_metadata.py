"""Read intake metadata through the same JavDB client as metadata backfill."""

import argparse
from copy import copy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from time import sleep

from selenium.common.exceptions import SessionNotCreatedException

from backfill_javdb_metadata import AccessBlockedError, JavDbClient, configure_stdout, load_scraper_config, parse_args, parse_detail_page, pause


def read_metadata(client, code, detail_url):
    if detail_url:
        driver = client.get_driver()
        for attempt in range(2):
            driver.get(detail_url)
            status = driver.execute_script("return performance.getEntriesByType('navigation')[0]?.responseStatus")
            if status not in (502, 503, 504) or attempt == 1:
                break
            sleep(1.5)
        if isinstance(status, int) and 400 <= status <= 599:
            return {"upstreamStatus": status}
        # The page must supply its own code for the intake service to compare.
        metadata = parse_detail_page(client.wait_for_detail_page(), driver.current_url, driver.title or "",
                                     fallback_code="", config=client.scraper_config)
    else:
        metadata = client.fetch_by_code(code)
    return None if metadata is None else {
        "code": metadata.code, "title": metadata.title,
        "actors": metadata.actors or [], "tags": metadata.tags or [],
        "date": metadata.release_date, "durationMinutes": metadata.duration_minutes,
        "rating": metadata.rating, "maker": metadata.maker, "series": metadata.series,
        "director": metadata.director, "imageUrl": metadata.image_url,
        "detailUrl": metadata.detail_url,
    }


def lookup_in_profile(args, codes, detail_url, emit, retry_login=False):
    client = JavDbClient(args)
    try:
        while codes:
            code = codes[0]
            try:
                result = read_metadata(client, code, detail_url)
            except AccessBlockedError as error:
                reason = str(error)
                result = {"accessBlocked": "login" if "登录" in reason or "登入" in reason else "blocked"}
            blocked = result and result.get("accessBlocked")
            if retry_login and blocked == "login":
                return
            emit(codes.pop(0), result)
            if blocked:
                for code in codes:
                    emit(code, result)
                codes.clear()
            if codes:
                pause(args)
    finally:
        client.close()


def lookup_metadata(args, detail_url, emit):
    codes = list(dict.fromkeys(args.code))
    # The dedicated Chrome profile can reuse its own login while 115Chrome locks its database.
    if (args.profile_dir / "Local State").is_file() and args.profile_dir.resolve() != args.cookie_profile_dir.resolve():
        shared = copy(args)
        shared.cookie_profile_dir = None
        try:
            lookup_in_profile(shared, codes, detail_url, emit, retry_login=True)
        except SessionNotCreatedException:
            pass  # Another JavDB tool may already be using the shared profile.
        if not codes:
            return

    with TemporaryDirectory(prefix="fanhao-intake-") as profile:
        temporary = copy(args)
        temporary.profile_dir = Path(profile)
        lookup_in_profile(temporary, codes, detail_url, emit)


def main():
    configure_stdout()
    parser = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    parser.add_argument("--detail-url", default="")
    parser.add_argument("--batch", action="store_true")
    options, remaining = parser.parse_known_args()
    args = parse_args(remaining)
    if not args.cookie_profile_dir or not (1 <= len(args.code) <= 120) or (
        options.batch and options.detail_url or not options.batch and len(args.code) != 1
    ):
        raise SystemExit("Expected codes and the 115Chrome profile")
    args.scraper_config_data = load_scraper_config(args.scraper_config)
    args.headless = True

    def emit(code, result):
        payload = {"code": code, "result": result} if options.batch else result
        print("FANHAO_INTAKE_METADATA=" + json.dumps(payload, ensure_ascii=False), flush=True)

    lookup_metadata(args, options.detail_url, emit)


if __name__ == "__main__":
    main()

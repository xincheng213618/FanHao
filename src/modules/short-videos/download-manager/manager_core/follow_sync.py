"""Apply desired follow states from the local library, at most once per revision."""

from __future__ import annotations

import hashlib
import os
import re
import sqlite3
from typing import Any

from .common import now_iso
from .config import DB_PATH
from .database import db


def apply_library_follow(payload: dict[str, Any]) -> tuple[dict[str, Any], int]:
    invalid = ({"ok": False, "message": "关注同步参数无效"}, 400)
    if not isinstance(payload, dict):
        return invalid
    operation = payload.get("operationId")
    sec_uid = payload.get("secUid")
    active = payload.get("active")
    match = re.fullmatch(r"([a-f0-9]{32}):([1-9][0-9]{0,15})", operation) if isinstance(operation, str) else None
    if (not match or not isinstance(active, bool) or not isinstance(sec_uid, str)
            or not 0 < len(sec_uid) <= 256 or sec_uid != sec_uid.strip() or "\x00" in sec_uid):
        return invalid
    # Guard against a port pointing at another installation. This is a routing
    # check, not an authentication token. Never accept a file path from HTTP.
    target = os.path.normcase(os.path.abspath(DB_PATH))
    if payload.get("managerId") != hashlib.sha256(target.encode("utf-8")).hexdigest():
        return {"ok": False, "message": "下载数据库与关注同步目标不一致"}, 409
    source, revision = match[1], int(match[2])
    try:
        with db(timeout=0.2) as conn:
            conn.execute("BEGIN IMMEDIATE")
            previous = conn.execute(
                "SELECT revision, active, matched FROM library_follow_receipts WHERE source_id=? AND sec_uid=?",
                (source, sec_uid),
            ).fetchone()
            if previous and previous["revision"] >= revision:
                if previous["revision"] != revision or previous["active"] != active:
                    return {"ok": False, "message": "关注操作已过期或与回执冲突"}, 409
                matched = bool(previous["matched"])
            else:
                now = now_iso()
                matched = conn.execute(
                    """UPDATE profiles SET is_following=?,
                         following_discovered_at=CASE WHEN ? THEN COALESCE(following_discovered_at, ?)
                                                      ELSE following_discovered_at END,
                         updated_at=?
                       WHERE sec_uid=? AND tab='post'""",
                    (active, active, now, now, sec_uid),
                ).rowcount > 0
                # Remember a missing profile as well. A retry after its later
                # creation must not apply an operation meant for an old profile.
                conn.execute(
                    """INSERT INTO library_follow_receipts (source_id, sec_uid, revision, active, matched)
                       VALUES (?, ?, ?, ?, ?)
                       ON CONFLICT(source_id, sec_uid) DO UPDATE SET
                         revision=excluded.revision, active=excluded.active, matched=excluded.matched""",
                    (source, sec_uid, revision, active, matched),
                )
    except sqlite3.Error:
        return {"ok": False, "message": "关注同步暂时不可用"}, 503
    return {"ok": True, "operationId": operation, "secUid": sec_uid, "active": active,
            "status": "synced" if matched else "unmatched"}, 200

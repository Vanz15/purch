"""Per-user AI ask limits for chat.

Sliding windows kept in process memory (same single-instance approach as
the chat reply cache): 50 asks per rolling 5 hours AND 200 asks per rolling
24 hours. A blocked ask is not recorded. Restarts/redeploys start empty.
"""

from __future__ import annotations

import threading
import time

LIMIT_5H = 50
LIMIT_DAY = 200
WINDOW_5H = 5 * 60 * 60
WINDOW_DAY = 24 * 60 * 60

_lock = threading.Lock()
_asks: dict[str, list[float]] = {}


def _prune(events: list[float], now: float) -> list[float]:
    cutoff = now - WINDOW_DAY
    return [ts for ts in events if ts > cutoff]


def _snapshot_locked(events: list[float], now: float) -> dict:
    last_5h = [ts for ts in events if ts > now - WINDOW_5H]
    used_5h = len(last_5h)
    used_day = len(events)
    remaining_5h = max(LIMIT_5H - used_5h, 0)
    remaining_day = max(LIMIT_DAY - used_day, 0)
    blocked_by = ""
    if remaining_5h <= 0:
        blocked_by = "5h"
    if remaining_day <= 0:
        blocked_by = "day" if not blocked_by else "both"
    return {
        "used_5h": used_5h,
        "limit_5h": LIMIT_5H,
        "remaining_5h": remaining_5h,
        "reset_5h": (last_5h[0] + WINDOW_5H) if last_5h else None,
        "used_day": used_day,
        "limit_day": LIMIT_DAY,
        "remaining_day": remaining_day,
        "reset_day": (events[0] + WINDOW_DAY) if events else None,
        "blocked": bool(blocked_by),
        "blocked_by": blocked_by,
    }


def _persistent():
    """Persistent per-account ledger (Postgres chat_asks) when available, else None."""
    try:
        from app.services import chat_store

        if chat_store.available():
            return chat_store
    except Exception:
        pass
    return None


def snapshot(user_id: str, now: float | None = None) -> dict:
    """Current usage without spending an ask."""
    now = time.time() if now is None else now
    store = _persistent()
    if store is not None:
        try:
            return store.asks_snapshot(user_id, now)
        except Exception:
            pass
    with _lock:
        events = _prune(_asks.get(user_id, []), now)
        if events:
            _asks[user_id] = events
        else:
            _asks.pop(user_id, None)
        return _snapshot_locked(events, now)


def consume(user_id: str, now: float | None = None) -> tuple[bool, dict]:
    """Record one ask if both windows still have room.

    Returns (allowed, usage snapshot). When blocked nothing is recorded and
    the snapshot's reset_* fields say when the next slot opens.
    """
    now = time.time() if now is None else now
    store = _persistent()
    if store is not None:
        try:
            return store.asks_consume(user_id, now)
        except Exception:
            pass
    with _lock:
        events = _prune(_asks.get(user_id, []), now)
        before = _snapshot_locked(events, now)
        if before["blocked"]:
            _asks[user_id] = events
            return False, before
        events.append(now)
        _asks[user_id] = events
        return True, _snapshot_locked(events, now)


def humanize_wait(seconds: float) -> str:
    total = max(int(round(seconds)), 1)
    hours, rem = divmod(total, 3600)
    minutes = rem // 60
    if hours and minutes:
        return f"{hours}h {minutes}m"
    if hours:
        return f"{hours}h"
    if minutes:
        return f"{minutes}m"
    return f"{total}s"


def blocked_message(usage: dict, now: float | None = None) -> str:
    """Plain-text reason for a 429 response, with how long until the next ask."""
    now = time.time() if now is None else now
    by = usage.get("blocked_by") or "day"
    if by == "5h":
        reset = usage.get("reset_5h") or now + 60
        wait = humanize_wait(reset - now)
        return (
            f"You've reached the 5-hour AI ask limit ({LIMIT_5H} asks per 5 hours). "
            f"Next ask opens in about {wait}."
        )
    reset = usage.get("reset_day") or now + 60
    wait = humanize_wait(reset - now)
    if by == "both":
        reset_5h = usage.get("reset_5h") or reset
        wait = humanize_wait(min(reset_5h, reset) - now)
        return (
            f"You've reached your AI ask limits ({LIMIT_5H} per 5 hours, {LIMIT_DAY} per day). "
            f"Next ask opens in about {wait}."
        )
    return (
        f"You've reached the daily AI ask limit ({LIMIT_DAY} asks per day). "
        f"Next ask opens in about {wait}."
    )


def reset_all() -> None:
    """Test helper: forget every recorded ask."""
    with _lock:
        _asks.clear()

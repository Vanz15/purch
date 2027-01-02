"""No-Spend Day check-in rules and persistence.

A No-Spend Day can be confirmed only:
- for today after 8:00 PM local time,
- for yesterday (1-day grace) anytime today before midnight,
- when the day has no logged transaction and no existing check-in/no-spend mark.
"""

from __future__ import annotations

import logging
from datetime import date, datetime, timedelta

from sqlalchemy import text

from app.services.local_calendar import (
    NO_SPEND_OPEN_HOUR,
    date_bounds_utc,
    local_now,
    no_spend_is_open,
)

logger = logging.getLogger("purch.no_spend")
MAX_DAYS = 400


class NoSpendError(ValueError):
    def __init__(self, detail: str, status_code: int = 400):
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


def parse_target_date(value: object) -> date:
    try:
        return date.fromisoformat(str(value or "").strip())
    except ValueError:
        raise NoSpendError("date must be YYYY-MM-DD.")


def _has_transaction(conn, user_id: str, target: date, tz_name: str | None) -> bool:
    start, end = date_bounds_utc(target, tz_name)
    row = conn.execute(
        text(
            "SELECT 1 FROM transactions WHERE user_id = :uid "
            "AND tx_timestamp >= :start AND tx_timestamp < :end LIMIT 1"
        ),
        {"uid": user_id, "start": start, "end": end},
    ).first()
    return row is not None


def has_transaction_on_date(engine, user_id: str, target: date, tz_name: str | None = "Asia/Manila") -> bool:
    with engine.connect() as conn:
        return _has_transaction(conn, user_id, target, tz_name)


def check_no_spend_request(
    data: dict,
    target: date,
    now_utc: datetime | None = None,
    has_transaction: bool = False,
) -> date:
    tz_name = str((data or {}).get("timezone") or "Asia/Manila")
    now_local = local_now(tz_name, now_utc)
    today = now_local.date()
    yesterday = today - timedelta(days=1)
    if target not in (today, yesterday):
        raise NoSpendError("No-Spend Day can only be confirmed for today or yesterday.")
    if target == today and not no_spend_is_open(now_local):
        raise NoSpendError("No-Spend Day check-in opens at 8:00 PM.")
    iso = target.isoformat()
    no_spend_days = {str(x) for x in (data or {}).get("no_spend_days") or []}
    checkins = {str(x) for x in (data or {}).get("checkins") or []}
    if iso in no_spend_days:
        raise NoSpendError("No-Spend Day is already confirmed for this day.", 409)
    if has_transaction:
        raise NoSpendError("Transactions are already logged for this day; No-Spend Day cannot be confirmed.", 409)
    if iso in checkins:
        raise NoSpendError("This day already has a check-in.", 409)
    return target


def mark_no_spend_day(user_id: str, target_value: object, now_utc: datetime | None = None) -> dict:
    from app.services import profile_store

    target = parse_target_date(target_value)

    def mutate(data: dict, conn) -> dict:
        tz_name = str(data.get("timezone") or "Asia/Manila")
        has_tx = _has_transaction(conn, user_id, target, tz_name)
        check_no_spend_request(data, target, now_utc=now_utc, has_transaction=has_tx)
        iso = target.isoformat()
        checkins = sorted({str(x) for x in data.get("checkins") or []} | {iso})[-MAX_DAYS:]
        no_spend_days = sorted({str(x) for x in data.get("no_spend_days") or []} | {iso})[-MAX_DAYS:]
        data["checkins"] = checkins
        data["no_spend_days"] = no_spend_days
        return {"ok": True, "date": iso, "checkins": checkins, "no_spend_days": no_spend_days}

    try:
        return profile_store.mutate_profile(user_id, mutate)  # type: ignore[return-value]
    except LookupError:
        raise NoSpendError("Profile not found.", 404)

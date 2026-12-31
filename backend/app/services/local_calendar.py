"""Single owner for the user's local calendar, timezone and daily cutoffs."""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

DEFAULT_TIMEZONE = "Asia/Manila"
NO_SPEND_OPEN_HOUR = 20


def timezone_for(name: str | None = None) -> ZoneInfo:
    candidate = (name or "").strip() or DEFAULT_TIMEZONE
    try:
        return ZoneInfo(candidate)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo(DEFAULT_TIMEZONE)


def local_now(tz_name: str | None = DEFAULT_TIMEZONE, now_utc: datetime | None = None) -> datetime:
    if now_utc is None:
        now_utc = datetime.now(timezone.utc)
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=timezone.utc)
    return now_utc.astimezone(timezone_for(tz_name))


def today_local(tz_name: str | None = DEFAULT_TIMEZONE, now_utc: datetime | None = None) -> date:
    return local_now(tz_name, now_utc).date()


def date_bounds_utc(target: date, tz_name: str | None = DEFAULT_TIMEZONE) -> tuple[str, str]:
    """UTC-naive [start, end) strings for one local calendar day."""
    tz = timezone_for(tz_name)
    start_local = datetime.combine(target, time.min, tzinfo=tz)
    end_local = datetime.combine(target + timedelta(days=1), time.min, tzinfo=tz)
    start = start_local.astimezone(timezone.utc).replace(tzinfo=None)
    end = end_local.astimezone(timezone.utc).replace(tzinfo=None)
    return start.strftime("%Y-%m-%d %H:%M:%S"), end.strftime("%Y-%m-%d %H:%M:%S")


def local_day_bounds_utc(target: date, tz_name: str | None = DEFAULT_TIMEZONE) -> tuple[datetime, datetime]:
    tz = timezone_for(tz_name)
    start_local = datetime.combine(target, time.min, tzinfo=tz)
    end_local = datetime.combine(target + timedelta(days=1), time.min, tzinfo=tz)
    return (
        start_local.astimezone(timezone.utc).replace(tzinfo=None),
        end_local.astimezone(timezone.utc).replace(tzinfo=None),
    )


def month_bounds_utc(tz_name: str | None = DEFAULT_TIMEZONE, now_utc: datetime | None = None) -> tuple[str, str]:
    today = today_local(tz_name, now_utc)
    first = today.replace(day=1)
    next_month = date(today.year + (today.month == 12), (today.month % 12) + 1, 1)
    start, _ = local_day_bounds_utc(first, tz_name)
    # End is local midnight of next month's first day.
    tz = timezone_for(tz_name)
    end_local = datetime.combine(next_month, time.min, tzinfo=tz)
    end = end_local.astimezone(timezone.utc).replace(tzinfo=None)
    return start.strftime("%Y-%m-%d %H:%M:%S"), end.strftime("%Y-%m-%d %H:%M:%S")


def no_spend_is_open(now_local: datetime) -> bool:
    return now_local.hour >= NO_SPEND_OPEN_HOUR

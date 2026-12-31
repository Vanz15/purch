"""Single owner for user_profiles persistence and server-owned history."""

from __future__ import annotations

import json
import logging
from datetime import datetime
from typing import Callable

from sqlalchemy import text

from app.services.local_calendar import today_local

logger = logging.getLogger("purch.profile_store")
MAX_DAYS = 400
HISTORY_KEYS = ("checkins", "no_spend_days")


def _engine():
    from app.services import db_backend

    return db_backend.get_engine()


def _parse(raw: object) -> dict:
    if isinstance(raw, dict):
        return dict(raw)
    if isinstance(raw, str):
        try:
            data = json.loads(raw)
        except ValueError:
            return {}
        return data if isinstance(data, dict) else {}
    return {}


def read_raw_profile(conn, user_id: str, *, for_update: bool = False) -> dict | None:
    """Read the profile JSON inside an existing transaction; None when absent."""
    lock = " FOR UPDATE" if for_update and conn.dialect.name == "postgresql" else ""
    row = conn.execute(
        text(f"SELECT data FROM user_profiles WHERE user_id = :uid{lock}"),
        {"uid": user_id},
    ).first()
    if not row or row[0] is None:
        return None
    return _parse(row[0])


def write_profile(conn, user_id: str, data: dict) -> None:
    """Write profile JSON inside the caller's transaction."""
    payload = json.dumps(data)
    if conn.dialect.name == "postgresql":
        conn.execute(
            text(
                "UPDATE user_profiles SET data = CAST(:data AS jsonb), "
                "updated_at = now() WHERE user_id = :uid"
            ),
            {"uid": user_id, "data": payload},
        )
    else:
        conn.execute(
            text(
                "UPDATE user_profiles SET data = :data, "
                "updated_at = CURRENT_TIMESTAMP WHERE user_id = :uid"
            ),
            {"uid": user_id, "data": payload},
        )


def read_profile(user_id: str) -> dict:
    from app.services import db_backend

    with db_backend.get_engine().connect() as conn:
        return read_raw_profile(conn, user_id) or {}


def mutate_profile(user_id: str, mutator: Callable[[dict, object], object]) -> object:
    """Atomic read-modify-write for named profile mutations."""
    from app.services import db_backend

    engine = db_backend.get_engine()
    with engine.begin() as conn:
        data = read_raw_profile(conn, user_id, for_update=True)
        if data is None:
            raise LookupError("Profile not found.")
        result = mutator(data, conn)
        write_profile(conn, user_id, data)
        return result


def save_profile(user_id: str, clean_data: dict, onboarding_complete: bool | None = None) -> bool:
    """Save client-editable profile fields; server-owned history is preserved."""
    from app.services import db_backend

    engine = db_backend.get_engine()
    data = dict(clean_data)
    set_flag = onboarding_complete is not None
    flag = bool(onboarding_complete)
    with engine.begin() as conn:
        existing = read_raw_profile(conn, user_id, for_update=True)
        if existing is not None:
            for key in HISTORY_KEYS:
                data[key] = existing.get(key, [])
        params = {"uid": user_id, "data": json.dumps(data), "flag": flag, "set_flag": set_flag}
        if conn.dialect.name == "postgresql":
            row = conn.execute(
                text(
                    "INSERT INTO user_profiles (user_id, data, onboarding_complete) "
                    "VALUES (:uid, CAST(:data AS jsonb), :flag) "
                    "ON CONFLICT (user_id) DO UPDATE SET "
                    "data = EXCLUDED.data, "
                    "onboarding_complete = CASE WHEN CAST(:set_flag AS boolean) THEN EXCLUDED.onboarding_complete "
                    "ELSE user_profiles.onboarding_complete END, "
                    "updated_at = now() "
                    "RETURNING onboarding_complete"
                ),
                params,
            ).first()
            result_flag = bool(row[0]) if row else flag
        else:
            conn.execute(
                text(
                    "INSERT INTO user_profiles (user_id, data, onboarding_complete) "
                    "VALUES (:uid, :data, :flag) "
                    "ON CONFLICT (user_id) DO UPDATE SET "
                    "data = EXCLUDED.data, "
                    "onboarding_complete = CASE WHEN :set_flag = 1 THEN :flag "
                    "ELSE user_profiles.onboarding_complete END"
                ),
                params,
            )
            current = conn.execute(
                text("SELECT onboarding_complete FROM user_profiles WHERE user_id = :uid"),
                {"uid": user_id},
            ).first()
            result_flag = bool(current[0]) if current else flag
        from app.services.category_budgets import sync_from_categories

        sync_from_categories(conn, user_id, data.get("categories") or [])
        return result_flag


def record_transaction_checkin(user_id: str, now_utc: datetime | None = None) -> dict:
    """Server-owned check-in for a day with a logged transaction."""
    def mutate(data: dict, _conn) -> dict:
        tz_name = str(data.get("timezone") or "Asia/Manila")
        iso = today_local(tz_name, now_utc).isoformat()
        before_checkins = {str(x) for x in data.get("checkins") or []}
        checkins = sorted(before_checkins | {iso})[-MAX_DAYS:]
        no_spend = [str(x) for x in data.get("no_spend_days") or [] if str(x) != iso]
        data["checkins"] = checkins
        data["no_spend_days"] = no_spend
        return {"ok": True, "date": iso, "checkins": checkins, "no_spend_days": no_spend, "changed": iso not in before_checkins}

    return mutate_profile(user_id, mutate)  # type: ignore[return-value]

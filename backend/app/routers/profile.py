"""Per-user finance profile (/api/profile).

One JSON document per authenticated user, validated here and stored in
user_profiles.data. Every query filters by the verified user_id from
get_current_user_id; RLS mirrors the same rule.
"""
import json
import logging
from datetime import date
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import text

from app.deps import get_current_user_id
from app.services import bootstrap as backend
from app.services.db_backend import get_engine

logger = logging.getLogger("purch.profile")

router = APIRouter(prefix="/api/profile", tags=["profile"])

CATEGORY_KINDS = ("need", "want", "giving")
COMMITMENT_KINDS = ("debt", "bill", "giving")
MAX_ITEMS = 40

DEFAULT_PROFILE: dict = {
    "display_name": "",
    "currency": "PHP",
    "timezone": "Asia/Manila",
    "monthly_income": 0.0,
    "paydays": [15, 30],
    "ef_current": 0.0,
    "ef_target": 0.0,
    "crypto_cap_pct": 5.0,
    "rules_accepted": False,
    "categories": [],
    "commitments": [],
}


def _number(value: object, field: str, *, minimum: float = 0.0, maximum: float | None = None) -> float:
    if isinstance(value, bool) or value is None:
        raise ValueError(f"{field} must be a number")
    try:
        n = float(str(value).replace(",", "").strip()) if isinstance(value, str) else float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{field} must be a number")
    if n != n or n in (float("inf"), float("-inf")):
        raise ValueError(f"{field} must be a finite number")
    if n < minimum:
        raise ValueError(f"{field} must be at least {minimum}")
    if maximum is not None and n > maximum:
        raise ValueError(f"{field} must be at most {maximum}")
    return round(n, 2)


def _text(value: object, field: str, max_len: int) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{field} must be text")
    cleaned = " ".join(value.split())[:max_len]
    return cleaned


def _paydays(value: object) -> list[int]:
    if value is None:
        return [15, 30]
    if not isinstance(value, list) or len(value) != 2:
        raise ValueError("paydays must be two days of the month")
    out: list[int] = []
    for item in value:
        if isinstance(item, bool) or not isinstance(item, (int, float)) or int(item) != item:
            raise ValueError("paydays must be whole numbers 1-31")
        if not 1 <= int(item) <= 31:
            raise ValueError("paydays must be whole numbers 1-31")
        out.append(int(item))
    return out


def clean_profile(payload: object) -> dict:
    """Validate an incoming profile document. Unknown keys are dropped."""
    if not isinstance(payload, dict):
        raise ValueError("profile must be an object")

    out = dict(DEFAULT_PROFILE)
    out["display_name"] = _text(payload.get("display_name", ""), "display_name", 60)
    currency = _text(payload.get("currency", "PHP"), "currency", 3).upper()
    out["currency"] = currency if len(currency) == 3 and currency.isalpha() else "PHP"
    tz = _text(payload.get("timezone", "Asia/Manila"), "timezone", 60) or "Asia/Manila"
    try:
        ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError):
        tz = "Asia/Manila"
    out["timezone"] = tz
    out["monthly_income"] = _number(payload.get("monthly_income", 0), "monthly_income")
    out["paydays"] = _paydays(payload.get("paydays"))
    out["ef_current"] = _number(payload.get("ef_current", 0), "ef_current")
    out["ef_target"] = _number(payload.get("ef_target", 0), "ef_target")
    out["crypto_cap_pct"] = _number(payload.get("crypto_cap_pct", 5), "crypto_cap_pct", maximum=100)
    out["rules_accepted"] = bool(payload.get("rules_accepted", False))

    categories = payload.get("categories") or []
    if not isinstance(categories, list) or len(categories) > MAX_ITEMS:
        raise ValueError(f"categories must be a list of at most {MAX_ITEMS} items")
    clean_categories = []
    seen: set[str] = set()
    for i, item in enumerate(categories):
        if not isinstance(item, dict):
            raise ValueError(f"categories[{i}] must be an object")
        name = _text(item.get("name", ""), f"categories[{i}].name", 40).strip()
        if not name:
            raise ValueError(f"categories[{i}].name is required")
        if name.lower() in seen:
            raise ValueError(f"category '{name}' is duplicated")
        seen.add(name.lower())
        kind = str(item.get("kind", "need")).strip().lower()
        if kind not in CATEGORY_KINDS:
            raise ValueError(f"categories[{i}].kind must be need, want or giving")
        clean_categories.append({
            "name": name,
            "kind": kind,
            "monthly_limit": _number(item.get("monthly_limit", 0), f"categories[{i}].monthly_limit"),
        })
    out["categories"] = clean_categories

    commitments = payload.get("commitments") or []
    if not isinstance(commitments, list) or len(commitments) > MAX_ITEMS:
        raise ValueError(f"commitments must be a list of at most {MAX_ITEMS} items")
    clean_commitments = []
    for i, item in enumerate(commitments):
        if not isinstance(item, dict):
            raise ValueError(f"commitments[{i}] must be an object")
        name = _text(item.get("name", ""), f"commitments[{i}].name", 40).strip()
        if not name:
            raise ValueError(f"commitments[{i}].name is required")
        kind = str(item.get("kind", "debt")).strip().lower()
        if kind not in COMMITMENT_KINDS:
            raise ValueError(f"commitments[{i}].kind must be debt, bill or giving")
        due_day = item.get("due_day", 1)
        if isinstance(due_day, bool) or not isinstance(due_day, (int, float)) or int(due_day) != due_day or not 1 <= int(due_day) <= 31:
            raise ValueError(f"commitments[{i}].due_day must be a whole number 1-31")
        end_date = item.get("end_date") or None
        if end_date is not None:
            try:
                end_date = date.fromisoformat(str(end_date)).isoformat()
            except ValueError:
                raise ValueError(f"commitments[{i}].end_date must be YYYY-MM-DD")
        clean_commitments.append({
            "name": name,
            "amount": _number(item.get("amount", 0), f"commitments[{i}].amount"),
            "due_day": int(due_day),
            "kind": kind,
            "end_date": end_date,
        })
    out["commitments"] = clean_commitments
    return out


def _merge_defaults(stored: object) -> dict:
    merged = dict(DEFAULT_PROFILE)
    if isinstance(stored, dict):
        merged.update(stored)
    return merged


def _storage_error(exc: Exception) -> HTTPException:
    logger.exception(f"profile storage failed: {exc}")
    return HTTPException(
        status_code=503,
        detail="Profile storage is not ready. Apply docs/migrations/2026-12-28_profiles_and_rls.sql.",
    )


@router.get("")
async def get_profile(user_id: str = Depends(get_current_user_id)):
    if not backend.is_postgres():
        raise HTTPException(status_code=503, detail="Profile storage is unavailable right now.")
    try:
        with get_engine().connect() as conn:
            row = conn.execute(
                text("SELECT data, onboarding_complete FROM user_profiles WHERE user_id = :uid"),
                {"uid": user_id},
            ).first()
    except Exception as exc:
        raise _storage_error(exc)
    if row is None:
        return {"profile": dict(DEFAULT_PROFILE), "onboarding_complete": False, "exists": False}
    stored = row[0]
    if isinstance(stored, str):
        try:
            stored = json.loads(stored)
        except ValueError:
            stored = {}
    return {"profile": _merge_defaults(stored), "onboarding_complete": bool(row[1]), "exists": True}


class ProfileSave(BaseModel):
    data: dict
    onboarding_complete: bool | None = None


@router.put("")
async def save_profile(body: ProfileSave, user_id: str = Depends(get_current_user_id)):
    if not backend.is_postgres():
        raise HTTPException(status_code=503, detail="Profile storage is unavailable right now.")
    try:
        clean = clean_profile(body.data)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    set_flag = body.onboarding_complete is not None
    flag = bool(body.onboarding_complete)
    try:
        with get_engine().begin() as conn:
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
                {"uid": user_id, "data": json.dumps(clean), "flag": flag, "set_flag": set_flag},
            ).first()
    except Exception as exc:
        raise _storage_error(exc)
    return {"ok": True, "onboarding_complete": bool(row[0]) if row else flag}

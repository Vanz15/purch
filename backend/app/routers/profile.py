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
RISK_REACTIONS = ("", "hold", "sell_some", "sell_all", "not_invested")
ALLOWED_INVESTMENTS = ("index", "stocks", "bonds", "reits", "crypto", "gold", "business", "other")
MAX_ITEMS = 40
TOLERANCE = 0.005

DEFAULT_PROFILE: dict = {
    "display_name": "",
    "currency": "PHP",
    "timezone": "Asia/Manila",
    "age": 0,
    "living_with": "",
    "dependents": 0,
    "income_type": "",
    "income_sources": [],
    "monthly_income": 0.0,
    "paydays": [15, 30],
    "essential_spending": 0.0,
    "wants_spending": 0.0,
    "giving_spending": 0.0,
    "ef_current": 0.0,
    "ef_target": 0.0,
    "crypto_enabled": False,
    "crypto_cap_pct": 0.0,
    "fi_age": 0,
    "risk_reaction": "",
    "investments": [],
    "risk_cap_pct": 0.0,
    "checkins": [],
    "no_spend_days": [],
    "rules_accepted": False,
    "categories": [],
    "commitments": [],
    "reminder_times": [],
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


def _int(value: object, field: str, minimum: int, maximum: int) -> int:
    if isinstance(value, bool) or value is None:
        value = 0
    try:
        n = float(str(value).strip()) if isinstance(value, str) else float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{field} must be a whole number")
    if n != n or int(n) != n or not minimum <= int(n) <= maximum:
        raise ValueError(f"{field} must be a whole number between {minimum} and {maximum}")
    return int(n)


def _text(value: object, field: str, max_len: int) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ValueError(f"{field} must be text")
    return " ".join(value.split())[:max_len]


def _day(value: object, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or int(value) != value:
        raise ValueError(f"{field} must be whole numbers 1-31")
    if not 1 <= int(value) <= 31:
        raise ValueError(f"{field} must be whole numbers 1-31")
    return int(value)


def _paydays(value: object) -> list[int]:
    if value is None:
        return [15, 30]
    if not isinstance(value, list) or len(value) > 5:
        raise ValueError("paydays must be a list of at most 5 days of the month")
    return sorted({_day(item, "paydays") for item in value})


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
    out["age"] = _int(payload.get("age", 0), "age", 0, 120)
    out["living_with"] = _text(payload.get("living_with", ""), "living_with", 30)
    out["dependents"] = _int(payload.get("dependents", 0), "dependents", 0, 20)
    out["income_type"] = _text(payload.get("income_type", ""), "income_type", 30)
    out["monthly_income"] = _number(payload.get("monthly_income", 0), "monthly_income")
    out["paydays"] = _paydays(payload.get("paydays"))
    raw_sources = payload.get("income_sources") or []
    if not isinstance(raw_sources, list) or len(raw_sources) > 12:
        raise ValueError("income_sources must be a list of at most 12 items")
    sources = []
    for i, item in enumerate(raw_sources):
        if not isinstance(item, dict):
            raise ValueError(f"income_sources[{i}] must be an object")
        sname = _text(item.get("name", ""), f"income_sources[{i}].name", 40).strip()
        if not sname:
            raise ValueError(f"income_sources[{i}].name is required")
        raw_days = item.get("paydays")
        if raw_days is None:
            raw_days = [item.get("payday")] if item.get("payday") else []
        if not isinstance(raw_days, list) or len(raw_days) > 5:
            raise ValueError(f"income_sources[{i}].paydays must be a list of at most 5 days")
        days = sorted({_day(d, f"income_sources[{i}].paydays") for d in raw_days if d not in (None, 0)})
        freq = str(item.get("frequency") or "").strip().lower()
        if freq not in ("monthly", "semimonthly", "weekly"):
            freq = "semimonthly" if len(days) >= 2 else "monthly"
        if freq == "weekly":
            days = []
        sources.append({
            "name": sname,
            "amount": _number(item.get("amount", 0), f"income_sources[{i}].amount"),
            "payday": days[0] if days else 0,
            "paydays": days,
            "frequency": freq,
        })
    out["income_sources"] = sources
    if sources:
        # Multiple income sources: the sum is the take-home pay; paydays come from the sources.
        out["monthly_income"] = round(sum(s["amount"] for s in sources), 2)
        days = sorted({d for s in sources for d in s["paydays"]})
        out["paydays"] = days[:5] if days else []
    out["essential_spending"] = _number(payload.get("essential_spending", 0), "essential_spending")
    out["wants_spending"] = _number(payload.get("wants_spending", 0), "wants_spending")
    out["giving_spending"] = _number(payload.get("giving_spending", 0), "giving_spending")
    out["ef_current"] = _number(payload.get("ef_current", 0), "ef_current")
    out["ef_target"] = _number(payload.get("ef_target", 0), "ef_target")
    out["fi_age"] = _int(payload.get("fi_age", 0), "fi_age", 0, 120)
    risk = _text(payload.get("risk_reaction", ""), "risk_reaction", 20).lower()
    out["risk_reaction"] = risk if risk in RISK_REACTIONS else ""
    raw_inv = payload.get("investments") or []
    if not isinstance(raw_inv, list) or len(raw_inv) > 8:
        raise ValueError("investments must be a list of at most 8 items")
    inv: list[str] = []
    for value in raw_inv:
        if not isinstance(value, str) or value not in ALLOWED_INVESTMENTS:
            raise ValueError("investments contains an unknown option")
        if value not in inv:
            inv.append(value)
    out["investments"] = inv
    out["risk_cap_pct"] = _number(payload.get("risk_cap_pct", 0), "risk_cap_pct", maximum=100)
    raw_checkins = payload.get("checkins") or []
    if not isinstance(raw_checkins, list) or len(raw_checkins) > 400:
        raise ValueError("checkins must be a list of at most 400 dates")
    checkins: set[str] = set()
    for value in raw_checkins:
        try:
            checkins.add(date.fromisoformat(str(value)).isoformat())
        except ValueError:
            raise ValueError("checkins must contain YYYY-MM-DD dates")
    out["checkins"] = sorted(checkins)
    raw_no_spend = payload.get("no_spend_days") or []
    if not isinstance(raw_no_spend, list) or len(raw_no_spend) > 400:
        raise ValueError("no_spend_days must be a list of at most 400 dates")
    no_spend_days: set[str] = set()
    for value in raw_no_spend:
        try:
            no_spend_days.add(date.fromisoformat(str(value)).isoformat())
        except ValueError:
            raise ValueError("no_spend_days must contain YYYY-MM-DD dates")
    out["no_spend_days"] = sorted(no_spend_days)
    out["rules_accepted"] = bool(payload.get("rules_accepted", False))

    # Optional daily log reminders (24-hour HH:MM, multiple times allowed).
    raw_reminders = payload.get("reminder_times") or []
    if not isinstance(raw_reminders, list) or len(raw_reminders) > 12:
        raise ValueError("reminder_times must be a list of at most 12 times")
    reminder_times: set[str] = set()
    for i, value in enumerate(raw_reminders):
        text_value = str(value if value is not None else "").strip()
        parts = text_value.split(":")
        if len(parts) != 2 or not parts[0].isdigit() or not parts[1].isdigit():
            raise ValueError(f"reminder_times[{i}] must be HH:MM (24-hour)")
        hour, minute = int(parts[0]), int(parts[1])
        if not (0 <= hour <= 23 and 0 <= minute <= 59):
            raise ValueError(f"reminder_times[{i}] must be a valid time")
        reminder_times.add(f"{hour:02d}:{minute:02d}")
    out["reminder_times"] = sorted(reminder_times)

    # Crypto is opt-in. Legacy payloads without crypto_enabled count as enabled when they set a cap.
    cap_value = _number(payload.get("crypto_cap_pct", 0), "crypto_cap_pct", maximum=100)
    enabled = bool(payload.get("crypto_enabled")) if "crypto_enabled" in payload else cap_value > 0
    out["crypto_enabled"] = enabled
    out["crypto_cap_pct"] = cap_value if enabled else 0.0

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
        due_day = _int(item.get("due_day", 0), f"commitments[{i}].due_day", 1, 31)
        end_date = item.get("end_date") or None
        if end_date is not None:
            try:
                end_date = date.fromisoformat(str(end_date)).isoformat()
            except ValueError:
                raise ValueError(f"commitments[{i}].end_date must be YYYY-MM-DD")
        clean_commitments.append({
            "name": name,
            "amount": _number(item.get("amount", 0), f"commitments[{i}].amount"),
            "due_day": due_day,
            "kind": kind,
            "end_date": end_date,
        })
    out["commitments"] = clean_commitments

    if not out["crypto_enabled"]:
        out["crypto_cap_pct"] = 0.0
    elif out["crypto_cap_pct"] <= 0:
        raise ValueError("crypto_cap_pct must be greater than 0 when crypto is enabled")

    # Plan limits can never exceed take-home pay; debt/bill dues share the same ceiling.
    income = out["monthly_income"]
    if income > 0:
        cat_total = sum(c["monthly_limit"] for c in clean_categories)
        dues = sum(c["amount"] for c in clean_commitments if c["kind"] in ("debt", "bill"))
        if cat_total > income + TOLERANCE:
            raise ValueError(
                f"Category limits ({cat_total:.2f}) cannot exceed monthly take-home pay ({income:.2f})."
            )
        if cat_total + dues > income + TOLERANCE:
            raise ValueError(
                f"Category limits plus debt/bill dues ({cat_total + dues:.2f}) cannot exceed monthly take-home pay ({income:.2f})."
            )
    return out


def _merge_defaults(stored: object) -> dict:
    merged = dict(DEFAULT_PROFILE)
    if isinstance(stored, dict):
        merged.update(stored)
        if "crypto_enabled" not in stored:
            merged["crypto_enabled"] = float(merged.get("crypto_cap_pct") or 0) > 0
        if "investments" not in stored and merged.get("crypto_enabled"):
            merged["investments"] = ["crypto"]
            merged["risk_cap_pct"] = float(merged.get("crypto_cap_pct") or 0)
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


class NoSpendRequest(BaseModel):
    date: str


@router.post("/no-spend")
async def mark_no_spend(body: NoSpendRequest, user_id: str = Depends(get_current_user_id)):
    if not backend.is_postgres():
        raise HTTPException(status_code=503, detail="Profile storage is unavailable right now.")
    from app.services.no_spend import NoSpendError, mark_no_spend_day

    try:
        return mark_no_spend_day(user_id, body.date)
    except NoSpendError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception(f"no-spend update failed: {exc}")
        raise HTTPException(status_code=503, detail="Could not update No-Spend Day right now.")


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
            # Keep the budgets table in lockstep with monthly categories so
            # manual Log categories and budget alerts use the same limits.
            cat_names = {c["name"] for c in clean["categories"]}
            existing_budgets = conn.execute(
                text("SELECT id, category FROM budgets WHERE user_id = :uid AND period = 'monthly'"),
                {"uid": user_id},
            ).all()
            for bid, bcat in existing_budgets:
                if str(bcat) not in cat_names:
                    conn.execute(
                        text("DELETE FROM budgets WHERE id = :id AND user_id = :uid"),
                        {"id": int(bid), "uid": user_id},
                    )
            for cat in clean["categories"]:
                limit = float(cat["monthly_limit"] or 0)
                if limit > 0:
                    conn.execute(
                        text(
                            "INSERT INTO budgets (user_id, category, limit_amount, period) "
                            "VALUES (:uid, :cat, :amt, 'monthly') "
                            "ON CONFLICT (user_id, category, period) "
                            "DO UPDATE SET limit_amount = EXCLUDED.limit_amount"
                        ),
                        {"uid": user_id, "cat": cat["name"], "amt": limit},
                    )
                else:
                    conn.execute(
                        text(
                            "DELETE FROM budgets WHERE user_id = :uid AND category = :cat AND period = 'monthly'"
                        ),
                        {"uid": user_id, "cat": cat["name"]},
                    )
    except Exception as exc:
        raise _storage_error(exc)
    return {"ok": True, "onboarding_complete": bool(row[0]) if row else flag}

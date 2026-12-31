"""One owner for monthly category budgets across the budgets table and profile."""

from __future__ import annotations

import html
import math

from sqlalchemy import text

from app.services import profile_store
from app.services.profile_store import read_raw_profile, write_profile

TOLERANCE = 0.005


class CategoryBudgetError(ValueError):
    def __init__(self, detail: str, status_code: int = 400):
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


def _category_name(value: object) -> str:
    name = " ".join(html.unescape(str(value or "")).split()).strip()
    if not name:
        raise CategoryBudgetError("Category name is required")
    return name[:40]


def _limit(value: object) -> float:
    try:
        amount = float(value)
    except (TypeError, ValueError):
        raise CategoryBudgetError("Limit must be a number")
    if not math.isfinite(amount) or amount <= 0:
        raise CategoryBudgetError("Limit must be greater than 0")
    return round(amount, 2)


def _find_category(categories: list, category: str) -> dict | None:
    target = category.lower()
    for item in categories:
        if isinstance(item, dict) and html.unescape(str(item.get("name") or "")).strip().lower() == target:
            return item
    return None


def _set_profile_category(data: dict, category: str, amount: float) -> str:
    """Apply monthly_limit in profile JSON; append unknown categories when setting."""
    categories = data.get("categories")
    if not isinstance(categories, list):
        categories = []
        data["categories"] = categories
    found = _find_category(categories, category)
    if found is not None:
        canonical = html.unescape(str(found.get("name") or "")).strip() or category
        found["monthly_limit"] = float(amount)
        return canonical
    if amount > 0:
        categories.append({"name": category, "kind": "want", "monthly_limit": float(amount)})
    return category


def _validate_cap(data: dict) -> None:
    income = float(data.get("monthly_income") or 0)
    if income <= 0:
        return
    categories = [c for c in (data.get("categories") or []) if isinstance(c, dict)]
    cat_total = sum(float(c.get("monthly_limit") or 0) for c in categories)
    dues = sum(
        float(c.get("amount") or 0)
        for c in (data.get("commitments") or [])
        if isinstance(c, dict) and str(c.get("kind") or "debt") in ("debt", "bill")
    )
    if cat_total > income + TOLERANCE:
        raise CategoryBudgetError(
            f"Category limits ({cat_total:.2f}) cannot exceed monthly take-home pay ({income:.2f})."
        )
    if cat_total + dues > income + TOLERANCE:
        raise CategoryBudgetError(
            f"Category limits plus debt/bill dues ({cat_total + dues:.2f}) cannot exceed monthly take-home pay ({income:.2f})."
        )


def _upsert_row(conn, user_id: str, category: str, amount: float, period: str) -> None:
    conn.execute(
        text(
            "INSERT INTO budgets (user_id, category, limit_amount, period) "
            "VALUES (:uid, :cat, :limit, :period) "
            "ON CONFLICT (user_id, category, period) DO UPDATE SET limit_amount = EXCLUDED.limit_amount"
        ),
        {"uid": user_id, "cat": category, "limit": float(amount), "period": period},
    )


def set_limit(user_id: str, category: str, limit_amount: float, period: str = "monthly") -> str:
    category = _category_name(category)
    amount = _limit(limit_amount)
    engine = profile_store._engine()
    with engine.begin() as conn:
        if period == "monthly":
            data = read_raw_profile(conn, user_id, for_update=True)
            if data is not None:
                category = _set_profile_category(data, category, amount)
                _validate_cap(data)
        _upsert_row(conn, user_id, category, amount, period)
        if period == "monthly" and data is not None:
            write_profile(conn, user_id, data)
    return category


def clear_limit(user_id: str, category: str, period: str = "monthly") -> None:
    category = _category_name(category)
    engine = profile_store._engine()
    with engine.begin() as conn:
        data = read_raw_profile(conn, user_id, for_update=True) if period == "monthly" else None
        if data is not None:
            category = _set_profile_category(data, category, 0.0)
        _upsert_row(conn, user_id, category, 0.0, period)
        if data is not None:
            write_profile(conn, user_id, data)


def delete_category(user_id: str, category: str, period: str = "monthly") -> bool:
    category = _category_name(category)
    engine = profile_store._engine()
    with engine.begin() as conn:
        result = conn.execute(
            text("DELETE FROM budgets WHERE user_id = :uid AND category = :cat AND period = :period"),
            {"uid": user_id, "cat": category, "period": period},
        )
        data = read_raw_profile(conn, user_id, for_update=True) if period == "monthly" else None
        if data is not None:
            _set_profile_category(data, category, 0.0)
            write_profile(conn, user_id, data)
        return result.rowcount > 0


def create_budget(user_id: str, category: str, limit_amount: float, period: str = "monthly") -> dict:
    category = _category_name(category)
    amount = _limit(limit_amount)
    engine = profile_store._engine()
    with engine.begin() as conn:
        duplicate = conn.execute(
            text("SELECT id FROM budgets WHERE user_id = :uid AND category = :cat AND period = :period"),
            {"uid": user_id, "cat": category, "period": period},
        ).fetchone()
        if duplicate:
            raise CategoryBudgetError(f"A budget for '{category}' already exists", 409)
        data = read_raw_profile(conn, user_id, for_update=True) if period == "monthly" else None
        if data is not None:
            category = _set_profile_category(data, category, amount)
            _validate_cap(data)
        row = conn.execute(
            text(
                "INSERT INTO budgets (user_id, category, limit_amount, period) "
                "VALUES (:uid, :cat, :limit, :period) RETURNING id"
            ),
            {"uid": user_id, "cat": category, "limit": amount, "period": period},
        ).first()
        if data is not None:
            write_profile(conn, user_id, data)
        return {"id": int(row[0]), "category": category, "limit_amount": amount, "period": period}


def update_budget(user_id: str, budget_id: int, category: str | None = None, limit_amount: float | None = None) -> dict:
    engine = profile_store._engine()
    with engine.begin() as conn:
        existing = conn.execute(
            text("SELECT id, category, limit_amount, period FROM budgets WHERE id = :id AND user_id = :uid"),
            {"id": budget_id, "uid": user_id},
        ).first()
        if not existing:
            raise CategoryBudgetError("Budget not found", 404)
        old_category = html.unescape(str(existing[1])).strip()
        old_limit = float(existing[2] or 0)
        period = str(existing[3] or "monthly")
        new_category = _category_name(category) if category is not None else old_category
        new_limit = _limit(limit_amount) if limit_amount is not None else old_limit
        if limit_amount is None and old_limit <= 0:
            raise CategoryBudgetError("Limit must be greater than 0")
        if new_category.lower() != old_category.lower():
            duplicate = conn.execute(
                text(
                    "SELECT id FROM budgets WHERE user_id = :uid AND category = :cat "
                    "AND period = :period AND id != :id"
                ),
                {"uid": user_id, "cat": new_category, "period": period, "id": budget_id},
            ).fetchone()
            if duplicate:
                raise CategoryBudgetError(f"A budget for '{new_category}' already exists", 409)
        data = read_raw_profile(conn, user_id, for_update=True) if period == "monthly" else None
        if data is not None:
            if new_category.lower() != old_category.lower():
                _set_profile_category(data, old_category, 0.0)
            new_category = _set_profile_category(data, new_category, new_limit)
            _validate_cap(data)
        conn.execute(
            text("UPDATE budgets SET category = :cat, limit_amount = :limit WHERE id = :id"),
            {"cat": new_category, "limit": new_limit, "id": budget_id},
        )
        if data is not None:
            write_profile(conn, user_id, data)
        return {"id": budget_id, "category": new_category, "limit_amount": new_limit, "period": period}


def delete_budget(user_id: str, budget_id: int) -> None:
    engine = profile_store._engine()
    with engine.begin() as conn:
        existing = conn.execute(
            text("SELECT category, period FROM budgets WHERE id = :id AND user_id = :uid"),
            {"id": budget_id, "uid": user_id},
        ).first()
        if not existing:
            raise CategoryBudgetError("Budget not found", 404)
        conn.execute(
            text("DELETE FROM budgets WHERE id = :id AND user_id = :uid"),
            {"id": budget_id, "uid": user_id},
        )
        if str(existing[1] or "monthly") == "monthly":
            data = read_raw_profile(conn, user_id, for_update=True)
            if data is not None:
                _set_profile_category(data, html.unescape(str(existing[0])), 0.0)
                write_profile(conn, user_id, data)


def sync_from_categories(conn, user_id: str, categories: list) -> None:
    """Mirror profile monthly categories into the budgets table inside a transaction."""
    names: set[str] = set()
    for cat in categories or []:
        if not isinstance(cat, dict):
            continue
        name = html.unescape(str(cat.get("name") or "")).strip()
        if not name:
            continue
        names.add(name)
        limit = float(cat.get("monthly_limit") or 0)
        if limit > 0:
            _upsert_row(conn, user_id, name, limit, "monthly")
        else:
            conn.execute(
                text("DELETE FROM budgets WHERE user_id = :uid AND category = :cat AND period = 'monthly'"),
                {"uid": user_id, "cat": name},
            )
    existing = conn.execute(
        text("SELECT id, category FROM budgets WHERE user_id = :uid AND period = 'monthly'"),
        {"uid": user_id},
    ).all()
    for bid, category in existing:
        if str(category) not in names:
            conn.execute(
                text("DELETE FROM budgets WHERE id = :id AND user_id = :uid"),
                {"id": int(bid), "uid": user_id},
            )

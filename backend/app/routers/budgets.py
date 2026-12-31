"""Budgets routes: thin callers over the category-budget module."""
import logging

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import text

from app.deps import get_current_user_id
from app.routers.analytics import _cache, _cache_times
from app.services import category_budgets
from app.services.db_backend import get_engine

logger = logging.getLogger("purch.budgets")


def _invalidate_analytics_cache(user_id: str):
    for key in [k for k in _cache if k[0] == user_id]:
        _cache.pop(key, None)
        _cache_times.pop(key, None)


def _raise_http(exc: category_budgets.CategoryBudgetError):
    raise HTTPException(status_code=exc.status_code, detail=exc.detail)


router = APIRouter(prefix="/api/budgets", tags=["budgets"])


class BudgetCreate(BaseModel):
    category: str
    limit_amount: float
    period: str = "monthly"


class BudgetUpdate(BaseModel):
    category: str | None = None
    limit_amount: float | None = None


class BudgetOut(BaseModel):
    id: int
    category: str
    limit_amount: float
    period: str


@router.get("")
async def list_budgets(user_id: str = Depends(get_current_user_id)):
    engine = get_engine()
    with engine.begin() as conn:
        rows = conn.execute(
            text(
                "SELECT id, category, limit_amount, period "
                "FROM budgets WHERE user_id = :uid ORDER BY category"
            ),
            {"uid": user_id},
        ).fetchall()
    return [BudgetOut(id=r[0], category=r[1], limit_amount=r[2], period=r[3]) for r in rows]


@router.post("")
async def create_budget(body: BudgetCreate, user_id: str = Depends(get_current_user_id)):
    try:
        out = category_budgets.create_budget(user_id, body.category, body.limit_amount, body.period)
    except category_budgets.CategoryBudgetError as exc:
        _raise_http(exc)
    _invalidate_analytics_cache(user_id)
    return BudgetOut(**out)


@router.put("/{budget_id}")
async def update_budget(budget_id: int, body: BudgetUpdate, user_id: str = Depends(get_current_user_id)):
    try:
        out = category_budgets.update_budget(
            user_id, budget_id, category=body.category, limit_amount=body.limit_amount
        )
    except category_budgets.CategoryBudgetError as exc:
        _raise_http(exc)
    _invalidate_analytics_cache(user_id)
    return BudgetOut(**out)


@router.delete("/{budget_id}")
async def delete_budget(budget_id: int, user_id: str = Depends(get_current_user_id)):
    try:
        category_budgets.delete_budget(user_id, budget_id)
    except category_budgets.CategoryBudgetError as exc:
        _raise_http(exc)
    _invalidate_analytics_cache(user_id)
    return {"ok": True}

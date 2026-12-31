"""Transactions API — list with category filter + free-text search.

Read-only. Mirrors the spending-log view from the old AnalyticsState.
"""
import logging
import math
from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import text

from app.deps import get_current_user_id
from app.services import bootstrap as backend
from app.services import wallet_backend as wallet_service
from app.services.db_backend import (
    VALID_TRANSACTION_TYPES,
    get_engine,
    supports_fee_column,
    supports_transaction_type,
    supports_wallet_column,
)
from app.routers.analytics import _cache, _cache_times

logger = logging.getLogger("purch.transactions")


def _invalidate_analytics_cache(user_id: str):
    """Clear analytics cache entries for a user after a DB write."""
    stale_keys = [k for k in _cache if k[0] == user_id]
    for k in stale_keys:
        _cache.pop(k, None)
        _cache_times.pop(k, None)

router = APIRouter(prefix="/api/transactions", tags=["transactions"])


class TransactionRow(BaseModel):
    transaction_id: int | None = None
    item: str = ""
    amount: float = 0.0
    amount_display: str = ""
    category: str = ""
    transaction_type: str = "purchase"
    tx_timestamp: str = ""
    wallet: str = ""
    fee_pct: float = 0.0


@router.get("")
async def list_transactions(
    category: str | None = Query(None, description="Exact category filter"),
    q: str | None = Query(None, description="Free-text search on item/category"),
    limit: int = Query(200, ge=1, le=1000),
    user_id: str = Depends(get_current_user_id),
):
    if not backend.is_postgres():
        raise HTTPException(status_code=503, detail="Transaction storage is unavailable right now.")

    engine = get_engine()
    clauses = ["user_id = :uid"]
    params: dict = {"uid": user_id, "lim": limit}
    if category:
        clauses.append("category = :cat")
        params["cat"] = category
    if q:
        clauses.append("(item ILIKE :q OR category ILIKE :q)")
        params["q"] = f"%{q}%"

    where = " AND ".join(clauses)
    type_expr = "COALESCE(transaction_type, 'purchase')" if supports_transaction_type(engine) else "'purchase'"
    fee_expr = "COALESCE(fee_pct, 0)" if supports_fee_column(engine) else "0"
    rows = []
    try:
        with engine.connect() as conn:
            # Try with wallet first; fall back if column doesn't exist
            try:
                rows = conn.execute(
                    text(
                        f"SELECT id, item, amount, category, COALESCE(wallet, '') as wallet, "
                        f"{type_expr} as transaction_type, tx_timestamp, {fee_expr} as fee_pct "
                        f"FROM transactions WHERE {where} "
                        f"ORDER BY tx_timestamp DESC LIMIT :lim"
                    ),
                    params,
                ).all()
            except Exception:
                rows = None
        # Retry on fresh connection without wallet column
        if not rows:
            with engine.connect() as conn:
                rows = conn.execute(
                    text(
                        f"SELECT id, item, amount, category, '' as wallet, "
                        f"{type_expr} as transaction_type, tx_timestamp, {fee_expr} as fee_pct "
                        f"FROM transactions WHERE {where} "
                        f"ORDER BY tx_timestamp DESC LIMIT :lim"
                    ),
                    params,
                ).all()

        # Distinct categories for the filter dropdown.
        with engine.connect() as conn:
            cats = conn.execute(
                text(
                    "SELECT DISTINCT category FROM transactions "
                    "WHERE user_id = :uid ORDER BY category"
                ),
                {"uid": user_id},
            ).all()
    except Exception as e:  # pragma: no cover - defensive
        logger.exception(f"transaction list failed: {e}")
        raise HTTPException(status_code=500, detail="Could not load transactions.")

    def _fmt(v) -> str:
        if v is None:
            return ""
        if hasattr(v, "strftime"):
            return (v + __import__("datetime").timedelta(hours=8)).strftime("%Y-%m-%d %H:%M")
        try:
            return str(v)
        except Exception:
            return str(v)

    out = []
    for r in rows:
        amt = float(r[2] or 0)
        out.append(
            TransactionRow(
                transaction_id=int(r[0]) if r[0] is not None else None,
                item=str(r[1] or ""),
                amount=amt,
                amount_display=backend.money(amt) if hasattr(backend, "money") else f"₱{amt:.2f}",
                category=str(r[3] or ""),
                wallet=str(r[4] or ""),
                transaction_type=str(r[5] or "purchase"),
                tx_timestamp=_fmt(r[6]),
                fee_pct=float(r[7] or 0) if len(r) > 7 else 0.0,
            )
        )
    return {
        "transactions": out,
        "categories": [str(c[0]) for c in cats],
        "total": len(out),
    }


class TransactionSplit(BaseModel):
    wallet_id: int
    amount: float


class TransactionCreate(BaseModel):
    item: str = ""
    amount: float
    category: str = ""
    # purchase | given | received | lent | borrowed | transfer
    transaction_type: str = "purchase"
    wallet_id: int | None = None
    to_wallet_id: int | None = None
    # Income / borrowed only: extra wallets to split this amount into.
    splits: list[TransactionSplit] | None = None
    tx_date: str | None = None
    # Transfer only: fee percentage added on top (destination gets `amount`).
    fee_pct: float = 0.0


@router.post("")
async def create_transaction(
    body: TransactionCreate,
    background_tasks: BackgroundTasks = None,
    user_id: str = Depends(get_current_user_id),
):
    """Manual Log entry, delegated to the single money-movement module."""
    if not backend.is_postgres():
        raise HTTPException(status_code=503, detail="Transaction storage is unavailable right now.")
    tx_type = (body.transaction_type or "purchase").strip().lower()
    if tx_type not in VALID_TRANSACTION_TYPES:
        raise HTTPException(status_code=400, detail="Unsupported transaction type.")
    raw_item = " ".join((body.item or "").split())
    category = " ".join((body.category or "").split())
    if tx_type != "transfer" and not raw_item:
        raise HTTPException(status_code=400, detail="Add a short description.")
    if tx_type != "transfer" and not category:
        raise HTTPException(status_code=400, detail="Pick a category.")
    if tx_type == "transfer":
        category = "Transfer"
    try:
        amount = round(float(body.amount), 2)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Amount must be a number.")
    if not math.isfinite(amount) or amount <= 0:
        raise HTTPException(status_code=400, detail="Amount must be greater than zero.")
    try:
        fee_pct = round(float(body.fee_pct or 0), 2)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Transfer fee must be a number.")
    if not math.isfinite(fee_pct) or fee_pct < 0 or fee_pct > 100:
        raise HTTPException(status_code=400, detail="Transfer fee must be between 0 and 100 percent.")
    tx_date = None
    if body.tx_date:
        try:
            tx_date = date.fromisoformat(body.tx_date).isoformat()
        except ValueError:
            raise HTTPException(status_code=400, detail="tx_date must be YYYY-MM-DD.")

    from app.services import money_movement as mm

    try:
        if tx_type == "transfer":
            out = mm.record_transfer(
                user_id,
                amount=amount,
                fee_pct=fee_pct,
                from_wallet_id=body.wallet_id,
                to_wallet_id=body.to_wallet_id,
                item=raw_item,
                tx_date=tx_date,
            )
        elif body.splits:
            out = mm.record_split(
                user_id,
                amount=amount,
                tx_type=tx_type,
                item=raw_item,
                category=category,
                tx_date=tx_date,
                wallet_id=body.wallet_id,
                splits=body.splits,
            )
        else:
            out = mm.record_single(
                user_id,
                item=raw_item,
                amount=amount,
                category=category,
                tx_type=tx_type,
                raw_text=raw_item,
                tx_date=tx_date,
                wallet_id=body.wallet_id,
            )
    except mm.MoneyMovementError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)

    _invalidate_analytics_cache(user_id)
    if tx_type != "transfer" and background_tasks is not None and tx_type in ("purchase", "given", "lent"):
        try:
            from app.services import push_notifications

            background_tasks.add_task(push_notifications.notify_budget_alert, user_id, category)
        except Exception:
            pass
    if tx_type == "transfer" or body.splits:
        return out
    return {
        "ok": True,
        "transaction_id": out["transaction_id"],
        "transaction_ids": out["transaction_ids"],
        "transaction_type": tx_type,
        "wallet_balance": out.get("wallet_balance"),
    }


class TransactionUpdate(BaseModel):
    item: str | None = None
    amount: float | None = None
    category: str | None = None
    # Single-wallet entries: positive = move to this wallet, 0 = no wallet,
    # None = leave unchanged. Transfers use wallet_id as the new From wallet
    # together with to_wallet_id.
    wallet_id: int | None = None
    to_wallet_id: int | None = None
    fee_pct: float | None = None


@router.put("/{transaction_id}")
async def update_transaction(
    transaction_id: int,
    body: TransactionUpdate,
    background_tasks: BackgroundTasks = None,
    user_id: str = Depends(get_current_user_id),
):
    """Edit a transaction through the money-movement module."""
    if not backend.is_postgres():
        raise HTTPException(status_code=503, detail="Transaction storage is unavailable right now.")

    from app.services import money_movement as mm

    try:
        out = mm.update_record(
            user_id,
            transaction_id,
            item=body.item,
            amount=body.amount,
            category=body.category,
            wallet_id=body.wallet_id,
            to_wallet_id=body.to_wallet_id,
            fee_pct=body.fee_pct,
        )
    except mm.MoneyMovementError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)

    _invalidate_analytics_cache(user_id)
    if (
        background_tasks is not None
        and out.get("tx_type") in ("purchase", "given", "lent")
        and (
            (body.amount is not None and abs(float(body.amount) - float(out.get("old_amount") or 0)) > 1e-9)
            or body.category is not None
        )
    ):
        try:
            from app.services import push_notifications

            category_for_alert = str(body.category or out.get("old_category") or "")
            if category_for_alert:
                background_tasks.add_task(push_notifications.notify_budget_alert, user_id, category_for_alert)
        except Exception:
            pass
    return {"ok": True, "wallet": out.get("wallet")}


@router.delete("/{transaction_id}")
async def delete_transaction(
    transaction_id: int,
    user_id: str = Depends(get_current_user_id),
):
    if not backend.is_postgres():
        raise HTTPException(status_code=503, detail="Transaction storage is unavailable right now.")

    from app.services import money_movement as mm

    try:
        deleted = mm.delete_record(user_id, transaction_id)
    except mm.MoneyMovementError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)
    if not deleted:
        raise HTTPException(status_code=404, detail="Transaction not found.")
    _invalidate_analytics_cache(user_id)
    return {"ok": True}

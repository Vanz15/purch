"""Transactions API — list with category filter + free-text search.

Read-only. Mirrors the spending-log view from the old AnalyticsState.
"""
import logging
import math
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import text

from app.deps import get_current_user_id
from app.services import bootstrap as backend
from app.services import wallet_backend as wallet_service
from app.services.db_backend import get_engine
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
    tx_timestamp: str = ""
    wallet: str = ""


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
    rows = []
    try:
        with engine.connect() as conn:
            # Try with wallet first; fall back if column doesn't exist
            try:
                rows = conn.execute(
                    text(
                        f"SELECT id, item, amount, category, COALESCE(wallet, '') as wallet, tx_timestamp "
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
                        f"SELECT id, item, amount, category, '' as wallet, tx_timestamp "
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
                tx_timestamp=_fmt(r[5]),
            )
        )
    return {
        "transactions": out,
        "categories": [str(c[0]) for c in cats],
        "total": len(out),
    }


class TransactionCreate(BaseModel):
    item: str
    amount: float
    category: str
    wallet_id: int | None = None
    tx_date: str | None = None


@router.post("")
async def create_transaction(
    body: TransactionCreate,
    user_id: str = Depends(get_current_user_id),
):
    """Manual purchase entry. Same write path as chat: insert transaction,
    then subtract from the chosen wallet when one is given."""
    if not backend.is_postgres():
        raise HTTPException(status_code=503, detail="Transaction storage is unavailable right now.")
    item = " ".join((body.item or "").split())
    category = " ".join((body.category or "").split())
    if not item or not category:
        raise HTTPException(status_code=400, detail="Item and category are required.")
    try:
        amount = float(body.amount)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Amount must be a number.")
    if not math.isfinite(amount) or amount <= 0:
        raise HTTPException(status_code=400, detail="Amount must be greater than zero.")
    amount = round(amount, 2)
    tx_date = None
    if body.tx_date:
        try:
            tx_date = date.fromisoformat(body.tx_date).isoformat()
        except ValueError:
            raise HTTPException(status_code=400, detail="tx_date must be YYYY-MM-DD.")

    wallet = None
    if body.wallet_id is not None:
        wallet = wallet_service.get_wallet(user_id, body.wallet_id)
        if wallet is None:
            raise HTTPException(status_code=404, detail="Account not found.")
    try:
        tx_id = backend.insert_transaction(
            user_id,
            raw_text=item,
            item=item,
            amount=amount,
            category=category,
            tx_date=tx_date,
            wallet=wallet["name"] if wallet else None,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:  # pragma: no cover - defensive
        logger.exception(f"transaction create failed: {e}")
        raise HTTPException(status_code=500, detail="Could not save transaction.")

    wallet_balance = None
    if wallet is not None:
        updated_wallet = wallet_service.apply_transaction(
            user_id, wallet["id"], amount, item, tx_id, "purchase"
        )
        if updated_wallet is None:
            logger.error(f"wallet update failed after transaction {tx_id} was saved")
            raise HTTPException(
                status_code=500,
                detail="Transaction saved but the account balance could not be updated.",
            )
        wallet_balance = updated_wallet.get("balance")
    _invalidate_analytics_cache(user_id)
    return {"ok": True, "transaction_id": tx_id, "wallet_balance": wallet_balance}


class TransactionUpdate(BaseModel):
    item: str | None = None
    amount: float | None = None
    category: str | None = None


@router.put("/{transaction_id}")
async def update_transaction(
    transaction_id: int,
    body: TransactionUpdate,
    user_id: str = Depends(get_current_user_id),
):
    """Edit a transaction's item / amount / category. Ownership is enforced
    by the user_id scoping inside pg_update_transaction; amount edits also
    adjust the linked wallet."""
    if not backend.is_postgres():
        raise HTTPException(status_code=503, detail="Transaction storage is unavailable right now.")
    if body.item is None and body.amount is None and body.category is None:
        raise HTTPException(status_code=400, detail="Nothing to update.")
    if body.amount is not None and (not math.isfinite(float(body.amount)) or float(body.amount) <= 0):
        raise HTTPException(status_code=400, detail="Amount must be greater than zero.")
    try:
        with get_engine().connect() as conn:
            existing = conn.execute(
                text("SELECT amount FROM transactions WHERE id = :id AND user_id = :uid"),
                {"id": transaction_id, "uid": user_id},
            ).first()
    except Exception as e:  # pragma: no cover - defensive
        logger.exception(f"transaction lookup failed: {e}")
        raise HTTPException(status_code=500, detail="Could not update transaction.")
    if existing is None:
        raise HTTPException(status_code=404, detail="Transaction not found.")
    try:
        updated = backend.update_transaction(
            transaction_id,
            user_id=user_id,
            item=body.item,
            amount=body.amount,
            category=body.category,
        )
        if updated and body.amount is not None:
            wallet_service.revise_transaction_wallet(
                user_id, transaction_id, float(existing[0] or 0), float(body.amount)
            )
        _invalidate_analytics_cache(user_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:  # pragma: no cover - defensive
        logger.exception(f"transaction update failed: {e}")
        raise HTTPException(status_code=500, detail="Could not update transaction.")
    if not updated:
        raise HTTPException(status_code=404, detail="Transaction not found.")
    return {"ok": True}


@router.delete("/{transaction_id}")
async def delete_transaction(
    transaction_id: int,
    user_id: str = Depends(get_current_user_id),
):
    if not backend.is_postgres():
        raise HTTPException(status_code=503, detail="Transaction storage is unavailable right now.")
    try:
        deleted = backend.delete_transaction(transaction_id, user_id=user_id)
        if deleted:
            wallet_service.void_transaction_wallet(user_id, transaction_id)
        _invalidate_analytics_cache(user_id)
    except Exception as e:  # pragma: no cover - defensive
        logger.exception(f"transaction delete failed: {e}")
        raise HTTPException(status_code=500, detail="Could not delete transaction.")
    if not deleted:
        raise HTTPException(status_code=404, detail="Transaction not found.")
    return {"ok": True}

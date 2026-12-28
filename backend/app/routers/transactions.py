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
from app.services.db_backend import VALID_TRANSACTION_TYPES, get_engine, supports_transaction_type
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
    rows = []
    try:
        with engine.connect() as conn:
            # Try with wallet first; fall back if column doesn't exist
            try:
                rows = conn.execute(
                    text(
                        f"SELECT id, item, amount, category, COALESCE(wallet, '') as wallet, "
                        f"{type_expr} as transaction_type, tx_timestamp "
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
                        f"{type_expr} as transaction_type, tx_timestamp "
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


@router.post("")
async def create_transaction(
    body: TransactionCreate,
    user_id: str = Depends(get_current_user_id),
):
    """Manual Log entry. Mirrors chat: purchases/given/lent subtract from the
    chosen wallet, received/borrowed add to it, transfers move money between
    two own wallets, and income/borrowed can be split across wallets."""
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

    # ── Transfer: one Log entry, two wallet ledger rows ──────────────────
    if tx_type == "transfer":
        if body.wallet_id is None or body.to_wallet_id is None:
            raise HTTPException(status_code=400, detail="Pick the account to move money from and to.")
        if int(body.wallet_id) == int(body.to_wallet_id):
            raise HTTPException(status_code=400, detail="Pick two different accounts for a transfer.")
        src = wallet_service.get_wallet(user_id, int(body.wallet_id))
        dst = wallet_service.get_wallet(user_id, int(body.to_wallet_id))
        if src is None or dst is None:
            raise HTTPException(status_code=404, detail="Account not found.")
        available = float(src.get("balance") or 0)
        if available + 0.005 < amount:
            raise HTTPException(
                status_code=400,
                detail=f"{src['name']} only has ₱{wallet_service.money(available)}. Can't move ₱{wallet_service.money(amount)}.",
            )
        item = raw_item or f"Transfer to {dst['name']}"
        wallet_label = f"{src['name']} → {dst['name']}"
        try:
            tx_id = backend.insert_transaction(
                user_id,
                raw_text=item,
                item=item,
                amount=amount,
                category="Transfer",
                tx_date=tx_date,
                wallet=wallet_label,
                transaction_type="transfer",
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except Exception as e:  # pragma: no cover - defensive
            logger.exception(f"transfer create failed: {e}")
            raise HTTPException(status_code=500, detail="Could not save transfer.")
        try:
            updated_src, updated_dst = wallet_service.transfer(
                user_id, int(src["id"]), int(dst["id"]), amount, transaction_id=tx_id
            )
        except Exception as e:
            # Don't leave a transfer record whose balances never moved.
            try:
                backend.delete_transaction(tx_id, user_id=user_id)
            except Exception:
                logger.exception(f"could not clean up failed transfer {tx_id}")
            if isinstance(e, ValueError):
                raise HTTPException(status_code=400, detail=str(e))
            logger.exception(f"transfer wallet update failed: {e}")
            raise HTTPException(status_code=500, detail="Could not update account balances.")
        _invalidate_analytics_cache(user_id)
        return {
            "ok": True,
            "transaction_id": tx_id,
            "transaction_ids": [tx_id],
            "transaction_type": "transfer",
            "wallet_balance": updated_src.get("balance"),
            "to_wallet_balance": updated_dst.get("balance"),
        }

    # ── Income / borrowed split across wallets ───────────────────────────
    splits = body.splits or []
    if splits and tx_type not in ("received", "borrowed"):
        raise HTTPException(status_code=400, detail="Splitting is only available for income or borrowed money.")
    if splits:
        allocations: list[tuple[dict, float]] = []
        seen: set[int] = set()
        if body.wallet_id is not None:
            seen.add(int(body.wallet_id))
        split_total = 0.0
        for s in splits:
            wid = int(s.wallet_id)
            if wid in seen:
                raise HTTPException(status_code=400, detail="Each wallet can only appear once.")
            seen.add(wid)
            try:
                split_amount = float(s.amount)
            except (TypeError, ValueError):
                raise HTTPException(status_code=400, detail="Each split amount must be a number.")
            if not math.isfinite(split_amount) or split_amount <= 0:
                raise HTTPException(status_code=400, detail="Each split amount must be greater than zero.")
            split_amount = round(split_amount, 2)
            wallet = wallet_service.get_wallet(user_id, wid)
            if wallet is None:
                raise HTTPException(status_code=404, detail="Account not found.")
            split_total += split_amount
            allocations.append((wallet, split_amount))
        split_total = round(split_total, 2)
        if split_total > amount + 0.004:
            raise HTTPException(status_code=400, detail="Split amounts cannot be more than the total.")
        primary = None
        if body.wallet_id is not None:
            primary = wallet_service.get_wallet(user_id, int(body.wallet_id))
            if primary is None:
                raise HTTPException(status_code=404, detail="Account not found.")
            remainder = round(amount - split_total, 2)
            if remainder > 0.004:
                allocations.insert(0, (primary, remainder))
        elif abs(split_total - amount) > 0.005:
            raise HTTPException(
                status_code=400,
                detail="Splits must add up to the full amount, or pick a primary account for the remainder.",
            )
        if not allocations:
            raise HTTPException(status_code=400, detail="Nothing to allocate.")
        tx_ids: list[int] = []
        last_balance = None
        try:
            for wallet, alloc_amount in allocations:
                tx_id = backend.insert_transaction(
                    user_id,
                    raw_text=raw_item,
                    item=raw_item,
                    amount=alloc_amount,
                    category=category,
                    tx_date=tx_date,
                    wallet=wallet["name"],
                    transaction_type=tx_type,
                )
                tx_ids.append(tx_id)
                updated = wallet_service.apply_transaction(
                    user_id, int(wallet["id"]), alloc_amount, raw_item, tx_id, tx_type
                )
                if updated is None:
                    raise RuntimeError("wallet update failed")
                last_balance = updated.get("balance")
        except Exception as e:
            for done_id in tx_ids:
                try:
                    backend.delete_transaction(done_id, user_id=user_id)
                except Exception:
                    logger.exception(f"could not clean up split transaction {done_id}")
            if isinstance(e, ValueError):
                raise HTTPException(status_code=400, detail=str(e))
            logger.exception(f"split transaction create failed: {e}")
            raise HTTPException(status_code=500, detail="Could not save transaction.")
        _invalidate_analytics_cache(user_id)
        return {
            "ok": True,
            "transaction_id": tx_ids[0] if tx_ids else None,
            "transaction_ids": tx_ids,
            "transaction_type": tx_type,
            "wallet_balance": last_balance,
            "allocations": [{"wallet": w["name"], "amount": a} for w, a in allocations],
        }

    # ── Single entry (expense, given, lent, income, borrowed) ────────────
    wallet = None
    if body.wallet_id is not None:
        wallet = wallet_service.get_wallet(user_id, int(body.wallet_id))
        if wallet is None:
            raise HTTPException(status_code=404, detail="Account not found.")
    try:
        tx_id = backend.insert_transaction(
            user_id,
            raw_text=raw_item,
            item=raw_item,
            amount=amount,
            category=category,
            tx_date=tx_date,
            wallet=wallet["name"] if wallet else None,
            transaction_type=tx_type,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:  # pragma: no cover - defensive
        logger.exception(f"transaction create failed: {e}")
        raise HTTPException(status_code=500, detail="Could not save transaction.")

    wallet_balance = None
    if wallet is not None:
        try:
            updated_wallet = wallet_service.apply_transaction(
                user_id, int(wallet["id"]), amount, raw_item, tx_id, tx_type
            )
            if updated_wallet is None:
                raise RuntimeError("wallet update failed")
            wallet_balance = updated_wallet.get("balance")
        except Exception as e:
            try:
                backend.delete_transaction(tx_id, user_id=user_id)
            except Exception:
                logger.exception(f"could not clean up failed transaction {tx_id}")
            logger.exception(f"wallet update failed after transaction {tx_id} was saved: {e}")
            raise HTTPException(
                status_code=500,
                detail="Could not update the account balance. Nothing was saved.",
            )
    _invalidate_analytics_cache(user_id)
    return {
        "ok": True,
        "transaction_id": tx_id,
        "transaction_ids": [tx_id],
        "transaction_type": tx_type,
        "wallet_balance": wallet_balance,
    }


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

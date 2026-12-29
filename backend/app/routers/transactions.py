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
    try:
        fee_pct = float(body.fee_pct or 0)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Transfer fee must be a number.")
    if not math.isfinite(fee_pct) or fee_pct < 0 or fee_pct > 100:
        raise HTTPException(status_code=400, detail="Transfer fee must be between 0 and 100 percent.")
    fee_pct = round(fee_pct, 2)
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
        fee_amount = round(amount * fee_pct / 100.0, 2)
        total_debit = round(amount + fee_amount, 2)
        available = float(src.get("balance") or 0)
        if available + 0.005 < total_debit:
            fee_note = f" + ₱{wallet_service.money(fee_amount)} fee" if fee_amount > 0 else ""
            raise HTTPException(
                status_code=400,
                detail=f"{src['name']} only has ₱{wallet_service.money(available)}. Can't move ₱{wallet_service.money(amount)}{fee_note}.",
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
                fee_pct=fee_pct,
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except Exception as e:  # pragma: no cover - defensive
            logger.exception(f"transfer create failed: {e}")
            raise HTTPException(status_code=500, detail="Could not save transfer.")
        try:
            if fee_pct > 0:
                updated_src, updated_dst = wallet_service.transfer(
                    user_id, int(src["id"]), int(dst["id"]), amount, transaction_id=tx_id, fee_pct=fee_pct
                )
            else:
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
            "fee_pct": fee_pct,
            "fee_amount": fee_amount,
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
    if background_tasks is not None and tx_type in ("purchase", "given", "lent"):
        try:
            from app.services import push_notifications

            background_tasks.add_task(push_notifications.notify_budget_alert, user_id, category)
        except Exception:
            pass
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
    """Edit a transaction's fields and/or accounts.

    Ownership is scoped by user_id. Amount changes revise the linked ledger;
    wallet changes reverse the old account effect and apply it to the new
    account (or reverse both sides and re-apply for a transfer).
    """
    if not backend.is_postgres():
        raise HTTPException(status_code=503, detail="Transaction storage is unavailable right now.")
    if (
        body.item is None
        and body.amount is None
        and body.category is None
        and body.wallet_id is None
        and body.to_wallet_id is None
        and body.fee_pct is None
    ):
        raise HTTPException(status_code=400, detail="Nothing to update.")
    if body.amount is not None and (not math.isfinite(float(body.amount)) or float(body.amount) <= 0):
        raise HTTPException(status_code=400, detail="Amount must be greater than zero.")
    if body.fee_pct is not None and (not math.isfinite(float(body.fee_pct)) or float(body.fee_pct) < 0 or float(body.fee_pct) > 100):
        raise HTTPException(status_code=400, detail="Transfer fee must be between 0 and 100 percent.")

    engine = get_engine()
    wallet_expr = "COALESCE(wallet, '')" if supports_wallet_column(engine) else "''"
    type_expr = "COALESCE(transaction_type, 'purchase')" if supports_transaction_type(engine) else "'purchase'"
    fee_expr = "COALESCE(fee_pct, 0)" if supports_fee_column(engine) else "0"
    try:
        with engine.connect() as conn:
            existing = conn.execute(
                text(
                    f"SELECT amount, item, {wallet_expr}, {type_expr}, category, {fee_expr} "
                    "FROM transactions WHERE id = :id AND user_id = :uid"
                ),
                {"id": transaction_id, "uid": user_id},
            ).first()
    except Exception as e:  # pragma: no cover - defensive
        logger.exception(f"transaction lookup failed: {e}")
        raise HTTPException(status_code=500, detail="Could not update transaction.")
    if existing is None:
        raise HTTPException(status_code=404, detail="Transaction not found.")

    old_amount = float(existing[0] or 0)
    old_item = str(existing[1] or "")
    old_wallet = str(existing[2] or "")
    tx_type = str(existing[3] or "purchase")
    old_category = str(existing[4] or "") if len(existing) > 4 else ""
    old_fee_pct = float(existing[5] or 0) if len(existing) > 5 else 0.0
    if tx_type != "transfer" and body.fee_pct not in (None, 0, 0.0):
        raise HTTPException(status_code=400, detail="Transfer fee is only for transfers.")
    new_amount = float(body.amount) if body.amount is not None else old_amount
    amount_changed = body.amount is not None and abs(new_amount - old_amount) > 1e-9
    new_fee_pct = float(body.fee_pct) if body.fee_pct is not None else old_fee_pct
    fee_changed = body.fee_pct is not None and abs(new_fee_pct - old_fee_pct) > 1e-9
    wallet_requested = body.wallet_id is not None or body.to_wallet_id is not None

    new_wallet_label: str | None = None
    single_wallet_id: int | None = None
    transfer_from: dict | None = None
    transfer_to: dict | None = None

    if tx_type == "transfer":
        if wallet_requested:
            if (
                body.wallet_id is None
                or body.to_wallet_id is None
                or int(body.wallet_id) <= 0
                or int(body.to_wallet_id) <= 0
            ):
                raise HTTPException(status_code=400, detail="Pick both accounts for a transfer.")
            if int(body.wallet_id) == int(body.to_wallet_id):
                raise HTTPException(status_code=400, detail="Pick two different accounts for a transfer.")
            transfer_from = wallet_service.get_wallet(user_id, int(body.wallet_id))
            transfer_to = wallet_service.get_wallet(user_id, int(body.to_wallet_id))
            if transfer_from is None or transfer_to is None:
                raise HTTPException(status_code=404, detail="Account not found.")
            new_wallet_label = f"{transfer_from['name']} → {transfer_to['name']}"
    elif body.wallet_id is not None:
        wid = int(body.wallet_id)
        if wid > 0:
            target = wallet_service.get_wallet(user_id, wid)
            if target is None:
                raise HTTPException(status_code=404, detail="Account not found.")
            single_wallet_id = int(target["id"])
            new_wallet_label = str(target["name"])
        elif wid == 0:
            single_wallet_id = None
            new_wallet_label = ""
        else:
            raise HTTPException(status_code=400, detail="Account not found.")

    wallet_changed = new_wallet_label is not None and new_wallet_label != old_wallet
    updated = False
    try:
        if tx_type == "transfer":
            if wallet_changed or amount_changed or fee_changed:
                # Ledger first: reverses old transfer rows and reapplies with
                # new wallets/amount/fee atomically; failure leaves balances untouched.
                try:
                    if fee_changed or new_fee_pct > 0:
                        wallet_service.relink_transfer_wallets(
                            user_id,
                            transaction_id,
                            int(transfer_from["id"]) if transfer_from else None,
                            int(transfer_to["id"]) if transfer_to else None,
                            new_amount,
                            new_fee_pct,
                        )
                    else:
                        wallet_service.relink_transfer_wallets(
                            user_id,
                            transaction_id,
                            int(transfer_from["id"]) if transfer_from else None,
                            int(transfer_to["id"]) if transfer_to else None,
                            new_amount,
                        )
                except ValueError as e:
                    raise HTTPException(status_code=400, detail=str(e))
                updated = backend.update_transaction(
                    transaction_id,
                    user_id=user_id,
                    item=body.item,
                    amount=body.amount if amount_changed else None,
                    category=body.category if body.category is not None else None,
                    wallet=new_wallet_label if wallet_changed else None,
                    fee_pct=new_fee_pct if fee_changed else None,
                )
            else:
                updated = backend.update_transaction(
                    transaction_id,
                    user_id=user_id,
                    item=body.item,
                    amount=body.amount,
                    category=body.category,
                    wallet=new_wallet_label if wallet_changed else None,
                )
        else:
            updated = backend.update_transaction(
                transaction_id,
                user_id=user_id,
                item=body.item,
                amount=body.amount,
                category=body.category,
                wallet=new_wallet_label if (wallet_changed or wallet_requested) else None,
            )
            if updated and amount_changed:
                wallet_service.revise_transaction_wallet(
                    user_id, transaction_id, old_amount, new_amount
                )
            if updated and wallet_changed:
                # Non-transfer wallet move (single ledger row).
                wallet_service.relink_transaction_wallet(
                    user_id,
                    transaction_id,
                    single_wallet_id,
                    new_amount,
                    str(body.item or old_item or "Transaction"),
                    tx_type,
                )
        _invalidate_analytics_cache(user_id)
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:  # pragma: no cover - defensive
        logger.exception(f"transaction update failed: {e}")
        raise HTTPException(status_code=500, detail="Could not update transaction.")
    if not updated:
        raise HTTPException(status_code=404, detail="Transaction not found.")
    if background_tasks is not None and tx_type in ("purchase", "given", "lent") and (amount_changed or body.category is not None):
        try:
            from app.services import push_notifications

            category_for_alert = str(body.category or old_category or "")
            if category_for_alert:
                background_tasks.add_task(push_notifications.notify_budget_alert, user_id, category_for_alert)
        except Exception:
            pass
    return {"ok": True, "wallet": new_wallet_label if wallet_changed else old_wallet}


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

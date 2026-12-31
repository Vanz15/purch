"""Single owner for recording, editing and voiding money movements."""

from __future__ import annotations

import logging
import math
from datetime import date

from sqlalchemy import text

from app.services import bootstrap as backend
from app.services import db_backend
from app.services import wallet_backend as wallet_service
from app.services.db_backend import (
    supports_fee_column,
    supports_transaction_type,
    supports_wallet_column,
)

logger = logging.getLogger("purch.money_movement")


class MoneyMovementError(ValueError):
    def __init__(self, detail: str, status_code: int = 400):
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


def _field(obj, name, default=None):
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _detect_wallet(user_id: str, message: str) -> dict | None:
    try:
        if not wallet_service.available():
            return None
        wallets = wallet_service.list_wallets(user_id)
        match = wallet_service.detect_wallet_in_text(wallets, message)
        if match is None:
            try:
                from app.services import wallet_llm

                hint = wallet_llm.extract_wallet_reference(message)
                if hint:
                    match = wallet_service.match_wallet(wallets, hint)
            except Exception:
                pass
        return match
    except Exception:
        return None


def _record_activity(user_id: str) -> None:
    try:
        from app.services.profile_store import record_transaction_checkin

        record_transaction_checkin(user_id)
    except Exception:
        pass


def record_single(
    user_id: str,
    *,
    item: str,
    amount: float,
    category: str,
    tx_type: str = "purchase",
    raw_text: str | None = None,
    tx_date: str | None = None,
    wallet: dict | None = None,
    wallet_id: int | None = None,
    wallet_text: str | None = None,
) -> dict:
    if wallet is None and wallet_id is not None:
        wallet = wallet_service.get_wallet(user_id, int(wallet_id))
        if wallet is None:
            raise MoneyMovementError("Account not found.", 404)
    if wallet is None and wallet_text:
        wallet = _detect_wallet(user_id, wallet_text)
    try:
        tx_id = backend.insert_transaction(
            user_id,
            raw_text=raw_text if raw_text is not None else item,
            item=item,
            amount=amount,
            category=category,
            tx_date=tx_date,
            wallet=wallet["name"] if wallet else None,
            transaction_type=tx_type,
        )
    except ValueError as exc:
        raise MoneyMovementError(str(exc), 400)
    except Exception as exc:
        logger.exception(f"transaction create failed: {exc}")
        raise MoneyMovementError("Could not save transaction.", 500)

    wallet_balance = None
    wallet_note = ""
    if wallet is not None:
        try:
            updated = wallet_service.apply_transaction(
                user_id, int(wallet["id"]), amount, item, tx_id, tx_type
            )
            if updated is None:
                raise RuntimeError("wallet update failed")
            wallet_balance = updated.get("balance")
            wallet_note = wallet_service.movement_note(updated, tx_type)
        except Exception as exc:
            try:
                backend.delete_transaction(tx_id, user_id=user_id)
            except Exception:
                logger.exception(f"could not clean up failed transaction {tx_id}")
            logger.exception(f"wallet update failed after transaction {tx_id} was saved: {exc}")
            raise MoneyMovementError("Could not update the account balance. Nothing was saved.", 500)
    _record_activity(user_id)
    return {
        "ok": True,
        "transaction_id": tx_id,
        "transaction_ids": [tx_id],
        "transaction_type": tx_type,
        "wallet": wallet,
        "wallet_name": str(wallet.get("name") or "") if wallet else "",
        "wallet_note": wallet_note,
        "wallet_balance": wallet_balance,
    }


def record_transfer(
    user_id: str,
    *,
    amount: float,
    fee_pct: float = 0.0,
    from_wallet_id: int | None,
    to_wallet_id: int | None,
    item: str = "",
    tx_date: str | None = None,
) -> dict:
    if from_wallet_id is None or to_wallet_id is None:
        raise MoneyMovementError("Pick the account to move money from and to.")
    if int(from_wallet_id) == int(to_wallet_id):
        raise MoneyMovementError("Pick two different accounts for a transfer.")
    src = wallet_service.get_wallet(user_id, int(from_wallet_id))
    dst = wallet_service.get_wallet(user_id, int(to_wallet_id))
    if src is None or dst is None:
        raise MoneyMovementError("Account not found.", 404)
    fee_amount = round(amount * fee_pct / 100.0, 2)
    total_debit = round(amount + fee_amount, 2)
    available = float(src.get("balance") or 0)
    if available + 0.005 < total_debit:
        fee_note = f" + ₱{wallet_service.money(fee_amount)} fee" if fee_amount > 0 else ""
        raise MoneyMovementError(
            f"{src['name']} only has ₱{wallet_service.money(available)}. "
            f"Can't move ₱{wallet_service.money(amount)}{fee_note}."
        )
    label = " → ".join([str(src["name"]), str(dst["name"])])
    try:
        tx_id = backend.insert_transaction(
            user_id,
            raw_text=item or f"Transfer to {dst['name']}",
            item=item or f"Transfer to {dst['name']}",
            amount=amount,
            category="Transfer",
            tx_date=tx_date,
            wallet=label,
            transaction_type="transfer",
            fee_pct=fee_pct,
        )
    except ValueError as exc:
        raise MoneyMovementError(str(exc), 400)
    except Exception as exc:
        logger.exception(f"transfer create failed: {exc}")
        raise MoneyMovementError("Could not save transfer.", 500)
    try:
        if fee_pct > 0:
            updated_src, updated_dst = wallet_service.transfer(
                user_id, int(src["id"]), int(dst["id"]), amount, transaction_id=tx_id, fee_pct=fee_pct
            )
        else:
            updated_src, updated_dst = wallet_service.transfer(
                user_id, int(src["id"]), int(dst["id"]), amount, transaction_id=tx_id
            )
    except Exception as exc:
        try:
            backend.delete_transaction(tx_id, user_id=user_id)
        except Exception:
            logger.exception(f"could not clean up failed transfer {tx_id}")
        if isinstance(exc, ValueError):
            raise MoneyMovementError(str(exc), 400)
        logger.exception(f"transfer wallet update failed: {exc}")
        raise MoneyMovementError("Could not update account balances.", 500)
    _record_activity(user_id)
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


def record_split(
    user_id: str,
    *,
    amount: float,
    tx_type: str,
    item: str,
    category: str,
    tx_date: str | None = None,
    wallet_id: int | None = None,
    splits: list | None = None,
) -> dict:
    splits = splits or []
    if splits and tx_type not in ("received", "borrowed"):
        raise MoneyMovementError("Splitting is only available for income or borrowed money.")
    if not splits:
        raise MoneyMovementError("Nothing to allocate.")
    allocations: list[tuple[dict, float]] = []
    seen: set[int] = set()
    if wallet_id is not None:
        seen.add(int(wallet_id))
    split_total = 0.0
    for s in splits:
        wid = int(_field(s, "wallet_id"))
        if wid in seen:
            raise MoneyMovementError("Each wallet can only appear once.")
        seen.add(wid)
        try:
            split_amount = float(_field(s, "amount"))
        except (TypeError, ValueError):
            raise MoneyMovementError("Each split amount must be a number.")
        if not math.isfinite(split_amount) or split_amount <= 0:
            raise MoneyMovementError("Each split amount must be greater than zero.")
        split_amount = round(split_amount, 2)
        wallet = wallet_service.get_wallet(user_id, wid)
        if wallet is None:
            raise MoneyMovementError("Account not found.", 404)
        split_total += split_amount
        allocations.append((wallet, split_amount))
    split_total = round(split_total, 2)
    if split_total > amount + 0.004:
        raise MoneyMovementError("Split amounts cannot be more than the total.")
    if wallet_id is not None:
        primary = wallet_service.get_wallet(user_id, int(wallet_id))
        if primary is None:
            raise MoneyMovementError("Account not found.", 404)
        remainder = round(amount - split_total, 2)
        if remainder > 0.004:
            allocations.insert(0, (primary, remainder))
    elif abs(split_total - amount) > 0.005:
        raise MoneyMovementError("Splits must add up to the full amount, or pick a primary account for the remainder.")
    if not allocations:
        raise MoneyMovementError("Nothing to allocate.")

    tx_ids: list[int] = []
    last_balance = None
    try:
        for wallet, alloc_amount in allocations:
            tx_id = backend.insert_transaction(
                user_id,
                raw_text=item,
                item=item,
                amount=alloc_amount,
                category=category,
                tx_date=tx_date,
                wallet=wallet["name"],
                transaction_type=tx_type,
            )
            tx_ids.append(tx_id)
            updated = wallet_service.apply_transaction(
                user_id, int(wallet["id"]), alloc_amount, item, tx_id, tx_type
            )
            if updated is None:
                raise RuntimeError("wallet update failed")
            last_balance = updated.get("balance")
    except Exception as exc:
        for done_id in tx_ids:
            try:
                wallet_service.void_transaction_wallet(user_id, done_id)
            except Exception:
                logger.exception(f"could not void split wallet effect {done_id}")
            try:
                backend.delete_transaction(done_id, user_id=user_id)
            except Exception:
                logger.exception(f"could not clean up split transaction {done_id}")
        if isinstance(exc, ValueError):
            raise MoneyMovementError(str(exc), 400)
        logger.exception(f"split transaction create failed: {exc}")
        raise MoneyMovementError("Could not save transaction.", 500)
    _record_activity(user_id)
    return {
        "ok": True,
        "transaction_id": tx_ids[0] if tx_ids else None,
        "transaction_ids": tx_ids,
        "transaction_type": tx_type,
        "wallet_balance": last_balance,
        "allocations": [{"wallet": w["name"], "amount": a} for w, a in allocations],
    }


def update_record(
    user_id: str,
    transaction_id: int,
    *,
    item: str | None = None,
    amount: float | None = None,
    category: str | None = None,
    wallet_id: int | None = None,
    to_wallet_id: int | None = None,
    fee_pct: float | None = None,
) -> dict:
    if (
        item is None and amount is None and category is None
        and wallet_id is None and to_wallet_id is None and fee_pct is None
    ):
        raise MoneyMovementError("Nothing to update.")
    if amount is not None and (not math.isfinite(float(amount)) or float(amount) <= 0):
        raise MoneyMovementError("Amount must be greater than zero.")
    if fee_pct is not None and (not math.isfinite(float(fee_pct)) or float(fee_pct) < 0 or float(fee_pct) > 100):
        raise MoneyMovementError("Transfer fee must be between 0 and 100 percent.")
    engine = db_backend.get_engine()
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
    except Exception as exc:
        logger.exception(f"transaction lookup failed: {exc}")
        raise MoneyMovementError("Could not update transaction.", 500)
    if existing is None:
        raise MoneyMovementError("Transaction not found.", 404)
    old_amount = float(existing[0] or 0)
    old_item = str(existing[1] or "")
    old_wallet = str(existing[2] or "")
    tx_type = str(existing[3] or "purchase")
    old_category = str(existing[4] or "") if len(existing) > 4 else ""
    old_fee_pct = float(existing[5] or 0) if len(existing) > 5 else 0.0
    if tx_type != "transfer" and fee_pct not in (None, 0, 0.0):
        raise MoneyMovementError("Transfer fee is only for transfers.")
    new_amount = float(amount) if amount is not None else old_amount
    amount_changed = amount is not None and abs(new_amount - old_amount) > 1e-9
    new_fee_pct = float(fee_pct) if fee_pct is not None else old_fee_pct
    fee_changed = fee_pct is not None and abs(new_fee_pct - old_fee_pct) > 1e-9
    requested = wallet_id is not None or to_wallet_id is not None
    new_wallet_label: str | None = None
    single_wallet_id: int | None = None
    transfer_from = transfer_to = None
    if tx_type == "transfer":
        if requested:
            if wallet_id is None or to_wallet_id is None or int(wallet_id) <= 0 or int(to_wallet_id) <= 0:
                raise MoneyMovementError("Pick both accounts for a transfer.")
            if int(wallet_id) == int(to_wallet_id):
                raise MoneyMovementError("Pick two different accounts for a transfer.")
            transfer_from = wallet_service.get_wallet(user_id, int(wallet_id))
            transfer_to = wallet_service.get_wallet(user_id, int(to_wallet_id))
            if transfer_from is None or transfer_to is None:
                raise MoneyMovementError("Account not found.", 404)
            new_wallet_label = " → ".join([str(transfer_from["name"]), str(transfer_to["name"])])
    elif wallet_id is not None:
        wid = int(wallet_id)
        if wid > 0:
            target = wallet_service.get_wallet(user_id, wid)
            if target is None:
                raise MoneyMovementError("Account not found.", 404)
            single_wallet_id = int(target["id"])
            new_wallet_label = str(target["name"])
        elif wid == 0:
            single_wallet_id = None
            new_wallet_label = ""
        else:
            raise MoneyMovementError("Account not found.")
    wallet_changed = new_wallet_label is not None and new_wallet_label != old_wallet
    try:
        if tx_type == "transfer":
            if wallet_changed or amount_changed or fee_changed:
                if fee_changed or new_fee_pct > 0:
                    wallet_service.relink_transfer_wallets(
                        user_id, transaction_id,
                        int(transfer_from["id"]) if transfer_from else None,
                        int(transfer_to["id"]) if transfer_to else None,
                        new_amount, new_fee_pct,
                    )
                else:
                    wallet_service.relink_transfer_wallets(
                        user_id, transaction_id,
                        int(transfer_from["id"]) if transfer_from else None,
                        int(transfer_to["id"]) if transfer_to else None,
                        new_amount,
                    )
                updated = backend.update_transaction(
                    transaction_id, user_id=user_id,
                    item=item, amount=amount if amount_changed else None,
                    category=category if category is not None else None,
                    wallet=new_wallet_label if wallet_changed else None,
                    fee_pct=new_fee_pct if fee_changed else None,
                )
            else:
                updated = backend.update_transaction(
                    transaction_id, user_id=user_id, item=item, amount=amount,
                    category=category, wallet=new_wallet_label if wallet_changed else None,
                )
        else:
            updated = backend.update_transaction(
                transaction_id, user_id=user_id, item=item, amount=amount, category=category,
                wallet=new_wallet_label if (wallet_changed or requested) else None,
            )
            if updated and amount_changed:
                wallet_service.revise_transaction_wallet(user_id, transaction_id, old_amount, new_amount)
            if updated and wallet_changed:
                wallet_service.relink_transaction_wallet(
                    user_id, transaction_id, single_wallet_id, new_amount,
                    str(item or old_item or "Transaction"), tx_type,
                )
    except MoneyMovementError:
        raise
    except ValueError as exc:
        raise MoneyMovementError(str(exc), 400)
    except Exception as exc:
        logger.exception(f"transaction update failed: {exc}")
        raise MoneyMovementError("Could not update transaction.", 500)
    if not updated:
        raise MoneyMovementError("Transaction not found.", 404)
    return {
        "ok": True,
        "wallet": new_wallet_label if wallet_changed else old_wallet,
        "old_category": old_category,
        "old_amount": old_amount,
        "tx_type": tx_type,
    }


def delete_record(user_id: str, transaction_id: int) -> bool:
    try:
        deleted = backend.delete_transaction(transaction_id, user_id=user_id)
        if deleted:
            wallet_service.void_transaction_wallet(user_id, transaction_id)
        return deleted
    except Exception as exc:
        logger.exception(f"transaction delete failed: {exc}")
        raise MoneyMovementError("Could not delete transaction.", 500)

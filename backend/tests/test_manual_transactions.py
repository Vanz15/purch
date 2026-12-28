"""Manual Log API: entry types, income splits across wallets, and transfers."""
import asyncio
import os
import sys

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

from app.routers import transactions as tx  # noqa: E402


@pytest.fixture
def env(monkeypatch):
    state = {
        "balances": {1: 1000.0, 2: 250.0, 3: 0.0},
        "names": {1: "GCash", 2: "BPI Savings", 3: "Cash"},
        "inserts": [],
        "applies": [],
        "transfers": [],
        "deletes": [],
        "next_id": 500,
    }

    def wallet(wid):
        if wid not in state["names"]:
            return None
        return {
            "id": wid,
            "name": state["names"][wid],
            "wallet_type": "Bank" if wid != 3 else "Cash",
            "balance": state["balances"][wid],
        }

    def fake_insert(user_id, **kw):
        state["next_id"] += 1
        tid = state["next_id"]
        state["inserts"].append({"user_id": user_id, "id": tid, **kw})
        return tid

    def fake_delete(tx_id, user_id=None):
        state["deletes"].append((tx_id, user_id))
        return True

    def fake_apply(user_id, wallet_id, amount, description, transaction_id=None, transaction_type="purchase"):
        state["applies"].append((user_id, wallet_id, amount, transaction_id, transaction_type))
        sign = 1 if transaction_type in ("received", "borrowed") else -1
        state["balances"][wallet_id] = round(state["balances"][wallet_id] + sign * amount, 2)
        return wallet(wallet_id)

    def fake_transfer(user_id, from_id, to_id, amount, transaction_id=None):
        state["transfers"].append((user_id, from_id, to_id, amount, transaction_id))
        if from_id not in state["names"] or to_id not in state["names"]:
            raise ValueError("That wallet no longer exists.")
        if state["balances"][from_id] + 0.005 < amount:
            raise ValueError("Not enough balance.")
        state["balances"][from_id] = round(state["balances"][from_id] - amount, 2)
        state["balances"][to_id] = round(state["balances"][to_id] + amount, 2)
        return wallet(from_id), wallet(to_id)

    monkeypatch.setattr(tx.backend, "is_postgres", lambda: True)
    monkeypatch.setattr(tx.backend, "insert_transaction", fake_insert)
    monkeypatch.setattr(tx.backend, "delete_transaction", fake_delete)
    monkeypatch.setattr(tx.wallet_service, "get_wallet", lambda uid, wid: wallet(int(wid)))
    monkeypatch.setattr(tx.wallet_service, "apply_transaction", fake_apply)
    monkeypatch.setattr(tx.wallet_service, "transfer", fake_transfer)
    monkeypatch.setattr(tx, "_invalidate_analytics_cache", lambda uid: None)
    return state


def _status(fn):
    with pytest.raises(HTTPException) as exc:
        fn()
    return exc.value.status_code


def test_manual_expense_and_income_update_wallet(env):
    res = asyncio.run(tx.create_transaction(
        tx.TransactionCreate(item="Coffee", amount=150, category="Food", wallet_id=1), user_id="alice"
    ))
    assert res["transaction_type"] == "purchase"
    assert env["inserts"][0]["transaction_type"] == "purchase"
    assert env["inserts"][0]["wallet"] == "GCash"
    assert env["applies"][0][4] == "purchase"
    assert env["balances"][1] == 850.0

    # Incoming money adds to the wallet instead of subtracting.
    res2 = asyncio.run(tx.create_transaction(
        tx.TransactionCreate(item="Allowance", amount=500, category="Allowance", transaction_type="received", wallet_id=2),
        user_id="alice",
    ))
    assert res2["transaction_type"] == "received"
    assert env["inserts"][1]["transaction_type"] == "received"
    assert env["applies"][1][4] == "received"
    assert env["balances"][2] == 750.0

    # Borrowed adds; lent and given subtract.
    asyncio.run(tx.create_transaction(
        tx.TransactionCreate(item="Loan", amount=100, category="Loan", transaction_type="borrowed", wallet_id=3), user_id="alice"
    ))
    asyncio.run(tx.create_transaction(
        tx.TransactionCreate(item="Lent to Jo", amount=40, category="Food", transaction_type="lent", wallet_id=3), user_id="alice"
    ))
    asyncio.run(tx.create_transaction(
        tx.TransactionCreate(item="Help", amount=10, category="Food", transaction_type="given", wallet_id=3), user_id="alice"
    ))
    assert env["balances"][3] == 50.0
    assert [i["transaction_type"] for i in env["inserts"][2:]] == ["borrowed", "lent", "given"]


def test_income_split_primary_gets_remainder_and_each_wallet_updates(env):
    res = asyncio.run(tx.create_transaction(
        tx.TransactionCreate(
            item="December salary",
            amount=30000,
            category="Salary",
            transaction_type="received",
            wallet_id=1,
            splits=[tx.TransactionSplit(wallet_id=2, amount=10000), tx.TransactionSplit(wallet_id=3, amount=5000)],
        ),
        user_id="alice",
    ))
    assert res["ok"] is True
    assert len(res["transaction_ids"]) == 3
    assert [(i["amount"], i["wallet"], i["transaction_type"]) for i in env["inserts"]] == [
        (15000.0, "GCash", "received"),
        (10000.0, "BPI Savings", "received"),
        (5000.0, "Cash", "received"),
    ]
    assert [a[1:] for a in env["applies"]] == [(1, 15000.0, 501, "received"), (2, 10000.0, 502, "received"), (3, 5000.0, 503, "received")]
    assert env["balances"] == {1: 16000.0, 2: 10250.0, 3: 5000.0}
    assert res["allocations"] == [
        {"wallet": "GCash", "amount": 15000.0},
        {"wallet": "BPI Savings", "amount": 10000.0},
        {"wallet": "Cash", "amount": 5000.0},
    ]


def test_income_split_without_primary_must_cover_full_amount(env):
    # Full split across wallets with no primary is allowed.
    res = asyncio.run(tx.create_transaction(
        tx.TransactionCreate(
            item="Bonus", amount=5000, category="Salary", transaction_type="received",
            splits=[tx.TransactionSplit(wallet_id=1, amount=3000), tx.TransactionSplit(wallet_id=2, amount=2000)],
        ),
        user_id="alice",
    ))
    assert len(res["transaction_ids"]) == 2
    assert env["balances"][1] == 4000.0 and env["balances"][2] == 2250.0

    # Partial split with no primary is rejected.
    status = _status(lambda: asyncio.run(tx.create_transaction(
        tx.TransactionCreate(
            item="Bonus", amount=5000, category="Salary", transaction_type="received",
            splits=[tx.TransactionSplit(wallet_id=1, amount=3000)],
        ),
        user_id="alice",
    )))
    assert status == 400


def test_income_split_rejects_over_duplicate_and_non_income(env):
    base = dict(item="Salary", amount=1000, category="Salary", transaction_type="received", wallet_id=1)
    assert _status(lambda: asyncio.run(tx.create_transaction(
        tx.TransactionCreate(**base, splits=[tx.TransactionSplit(wallet_id=2, amount=1500)]), user_id="alice"
    ))) == 400
    assert _status(lambda: asyncio.run(tx.create_transaction(
        tx.TransactionCreate(**base, splits=[tx.TransactionSplit(wallet_id=1, amount=100)]), user_id="alice"
    ))) == 400
    assert _status(lambda: asyncio.run(tx.create_transaction(
        tx.TransactionCreate(**base, splits=[tx.TransactionSplit(wallet_id=2, amount=100), tx.TransactionSplit(wallet_id=2, amount=100)]),
        user_id="alice",
    ))) == 400
    assert _status(lambda: asyncio.run(tx.create_transaction(
        tx.TransactionCreate(
            item="Lunch", amount=200, category="Food", transaction_type="purchase",
            splits=[tx.TransactionSplit(wallet_id=2, amount=100)],
        ),
        user_id="alice",
    ))) == 400
    assert env["inserts"] == [] and env["balances"] == {1: 1000.0, 2: 250.0, 3: 0.0}


def test_transfer_entry_moves_both_wallets_and_links_ledger(env):
    res = asyncio.run(tx.create_transaction(
        tx.TransactionCreate(item="", amount=300, transaction_type="transfer", wallet_id=1, to_wallet_id=2),
        user_id="alice",
    ))
    assert res["transaction_type"] == "transfer"
    assert env["inserts"][0]["transaction_type"] == "transfer"
    assert env["inserts"][0]["wallet"] == "GCash → BPI Savings"
    assert env["inserts"][0]["category"] == "Transfer"
    assert env["inserts"][0]["item"] == "Transfer to BPI Savings"
    assert env["transfers"] == [("alice", 1, 2, 300.0, env["inserts"][0]["id"])]
    assert env["balances"] == {1: 700.0, 2: 550.0, 3: 0.0}
    assert env["applies"] == []  # transfer() owns the ledger rows, not apply_transaction


def test_pg_insert_transaction_persists_wallet_and_type(tmp_path, monkeypatch):
    from sqlalchemy import create_engine, text

    from app.services import db_backend

    engine = create_engine(f"sqlite:///{tmp_path / 'tx.db'}", future=True)
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE transactions ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, raw_text TEXT, item TEXT, "
            "amount REAL, category TEXT, wallet TEXT DEFAULT '', "
            "transaction_type TEXT DEFAULT 'purchase', tx_timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP)"
        ))
    db_backend._type_column_cache.clear()
    db_backend._wallet_column_cache.clear()
    monkeypatch.setattr(db_backend, "get_engine", lambda: engine)
    tid = db_backend.pg_insert_transaction(
        "alice", "salary 30000", "Salary", 30000, "Salary", wallet="GCash", transaction_type="received"
    )
    with engine.connect() as conn:
        row = conn.execute(text("SELECT wallet, transaction_type FROM transactions WHERE id = :id"), {"id": tid}).first()
    assert row is not None
    assert row[0] == "GCash"
    assert row[1] == "received"
    db_backend._wallet_column_cache.clear()
    db_backend._type_column_cache.clear()


def test_transfer_validation_and_cleanup(env, monkeypatch):
    assert _status(lambda: asyncio.run(tx.create_transaction(
        tx.TransactionCreate(amount=100, transaction_type="transfer", wallet_id=1, to_wallet_id=1), user_id="alice"
    ))) == 400
    assert _status(lambda: asyncio.run(tx.create_transaction(
        tx.TransactionCreate(amount=100, transaction_type="transfer", wallet_id=1), user_id="alice"
    ))) == 400
    assert _status(lambda: asyncio.run(tx.create_transaction(
        tx.TransactionCreate(amount=5000, transaction_type="transfer", wallet_id=1, to_wallet_id=2), user_id="alice"
    ))) == 400
    assert env["inserts"] == []

    # If moving money fails after the Log row was inserted, the row is removed.
    def boom(*a, **k):
        raise ValueError("wallet changed")

    monkeypatch.setattr(tx.wallet_service, "transfer", boom)
    assert _status(lambda: asyncio.run(tx.create_transaction(
        tx.TransactionCreate(amount=100, transaction_type="transfer", wallet_id=1, to_wallet_id=2), user_id="alice"
    ))) == 400
    assert len(env["inserts"]) == 1
    assert env["deletes"] == [(env["inserts"][0]["id"], "alice")]
    assert env["balances"] == {1: 1000.0, 2: 250.0, 3: 0.0}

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

    def fake_transfer(user_id, from_id, to_id, amount, transaction_id=None, fee_pct=0.0):
        rec = (user_id, from_id, to_id, amount, transaction_id)
        state["transfers"].append(rec + (fee_pct,) if fee_pct else rec)
        if from_id not in state["names"] or to_id not in state["names"]:
            raise ValueError("That wallet no longer exists.")
        total = round(amount + round(amount * fee_pct / 100.0, 2), 2)
        if state["balances"][from_id] + 0.005 < total:
            raise ValueError("Not enough balance.")
        state["balances"][from_id] = round(state["balances"][from_id] - total, 2)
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


class _FakeResult:
    def __init__(self, row):
        self._row = row

    def first(self):
        return self._row


class _FakeConn:
    def __init__(self, row):
        self._row = row

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, *a, **k):
        return _FakeResult(self._row)


def _update_env(monkeypatch, row):
    from app.services import db_backend, money_movement

    calls = {"update": [], "revise": [], "relink": [], "relink_transfer": [], "invalidate": []}
    engine = type("E", (), {"connect": lambda self: _FakeConn(row)})()
    monkeypatch.setattr(db_backend, "get_engine", lambda: engine)
    monkeypatch.setattr(money_movement, "supports_wallet_column", lambda e: True)
    monkeypatch.setattr(money_movement, "supports_transaction_type", lambda e: True)
    monkeypatch.setattr(tx.backend, "is_postgres", lambda: True)
    monkeypatch.setattr(tx.backend, "update_transaction", lambda *a, **k: calls["update"].append(k) or True)
    monkeypatch.setattr(tx.wallet_service, "revise_transaction_wallet", lambda *a: calls["revise"].append(a[1:]))
    monkeypatch.setattr(tx.wallet_service, "relink_transaction_wallet", lambda *a: calls["relink"].append(a[1:]))
    monkeypatch.setattr(tx.wallet_service, "relink_transfer_wallets", lambda *a: calls["relink_transfer"].append(a[1:]))
    monkeypatch.setattr(tx, "_invalidate_analytics_cache", lambda uid: calls["invalidate"].append(uid))
    return calls


def _wallets_for_update(monkeypatch):
    wallets = {
        1: {"id": 1, "name": "GCash", "balance": 1000.0},
        2: {"id": 2, "name": "BPI Savings", "balance": 250.0},
        3: {"id": 3, "name": "Cash", "balance": 400.0},
    }
    monkeypatch.setattr(tx.wallet_service, "get_wallet", lambda uid, wid: wallets.get(int(wid)))


def test_transfer_create_with_fee_pct_charges_source_and_stores_fee(env):
    res = asyncio.run(tx.create_transaction(
        tx.TransactionCreate(
            item="", amount=300, transaction_type="transfer",
            wallet_id=1, to_wallet_id=2, fee_pct=1.5,
        ),
        user_id="alice",
    ))
    assert res["fee_pct"] == 1.5
    assert res["fee_amount"] == 4.5
    assert env["inserts"][0]["fee_pct"] == 1.5
    assert env["transfers"] == [("alice", 1, 2, 300.0, env["inserts"][0]["id"], 1.5)]
    assert env["balances"][1] == 695.5  # 1000 - 300 - 4.5 fee
    assert env["balances"][2] == 550.0  # gets full 300


def test_transfer_rejects_fee_out_of_range(env):
    assert _status(lambda: asyncio.run(tx.create_transaction(
        tx.TransactionCreate(item="", amount=100, transaction_type="transfer", wallet_id=1, to_wallet_id=2, fee_pct=101),
        user_id="alice",
    ))) == 400


def test_transfer_wallet_fee_applied_and_relinked(tmp_path, monkeypatch):
    engine, wb = _relink_engine(tmp_path, monkeypatch)
    src, dst = wb.transfer("alice", 1, 2, 300, transaction_id=9200, fee_pct=1.5)
    assert src["balance"] == 695.5 and dst["balance"] == 800.0
    with engine.connect() as conn:
        rows = conn.execute(tx.text(
            "SELECT wallet_id, amount_delta, entry_type, description FROM wallet_ledger WHERE transaction_id = 9200 ORDER BY wallet_id"
        )).all()
    assert rows[0][0] == 1 and rows[0][1] == -304.5 and rows[0][2] == "transfer_out" and "fee 1.5%" in rows[0][3]
    assert rows[1][0] == 2 and rows[1][1] == 300.0 and rows[1][2] == "transfer_in"
    # Fee change + new source wallet: relink reverses old rows, reapplies 200 + 2% fee.
    wb.relink_transfer_wallets("alice", 9200, 3, 2, 200, 2.0)
    with engine.connect() as conn:
        bals = dict(conn.execute(tx.text("SELECT id, balance FROM wallets")).all())
        rows = conn.execute(tx.text(
            "SELECT wallet_id, amount_delta FROM wallet_ledger WHERE transaction_id = 9200 ORDER BY wallet_id"
        )).all()
    assert bals == {1: 1000.0, 2: 700.0, 3: 196.0}
    assert [tuple(r) for r in rows] == [(2, 200.0), (3, -204.0)]


def test_update_transaction_can_move_entry_to_another_wallet_or_unlink(monkeypatch):
    _wallets_for_update(monkeypatch)
    calls = _update_env(monkeypatch, (1000.0, "Salary", "GCash", "received"))

    res = asyncio.run(tx.update_transaction(
        77,
        tx.TransactionUpdate(item="Salary", amount=1200, category="Salary", wallet_id=2),
        user_id="alice",
    ))
    assert res["ok"] is True and res["wallet"] == "BPI Savings"
    assert calls["update"][0]["wallet"] == "BPI Savings"
    assert calls["update"][0]["amount"] == 1200
    assert calls["revise"] == [(77, 1000.0, 1200.0)]
    # Reverses the old account at the NEW amount, adds to the new account.
    assert calls["relink"] == [(77, 2, 1200.0, "Salary", "received")]

    calls = _update_env(monkeypatch, (500.0, "Coffee", "GCash", "purchase"))
    res = asyncio.run(tx.update_transaction(
        78, tx.TransactionUpdate(item="Coffee", amount=500, category="Food", wallet_id=0), user_id="alice"
    ))
    assert res["wallet"] == ""
    assert calls["update"][0]["wallet"] == ""
    assert calls["revise"] == []
    assert calls["relink"] == [(78, None, 500.0, "Coffee", "purchase")]


def test_update_transaction_rejects_missing_target_wallet(monkeypatch):
    _wallets_for_update(monkeypatch)
    calls = _update_env(monkeypatch, (500.0, "Coffee", "GCash", "purchase"))
    assert _status(lambda: asyncio.run(tx.update_transaction(
        78, tx.TransactionUpdate(item="Coffee", amount=500, category="Food", wallet_id=99), user_id="alice"
    ))) == 404
    assert calls["update"] == [] and calls["relink"] == []


def test_update_transfer_can_change_both_wallets_and_amount(monkeypatch):
    _wallets_for_update(monkeypatch)
    calls = _update_env(monkeypatch, (500.0, "Transfer to BPI Savings", "GCash → BPI Savings", "transfer"))
    res = asyncio.run(tx.update_transaction(
        80,
        tx.TransactionUpdate(item="Move", amount=700, category="Transfer", wallet_id=3, to_wallet_id=2),
        user_id="alice",
    ))
    assert res["wallet"] == "Cash → BPI Savings"
    assert calls["revise"] == []  # relink handles amount + fee atomically
    assert calls["relink_transfer"] == [(80, 3, 2, 700.0)]
    assert calls["update"][0]["wallet"] == "Cash → BPI Savings"
    assert calls["update"][0]["amount"] == 700


def test_update_transfer_insufficient_funds_reverts_amount_and_skips_row(monkeypatch):
    _wallets_for_update(monkeypatch)
    calls = _update_env(monkeypatch, (1000.0, "Transfer", "GCash → BPI Savings", "transfer"))

    def reject(*a):
        raise ValueError("Cash only has ₱400.00. Can't move ₱1,200.00.")

    monkeypatch.setattr(tx.wallet_service, "relink_transfer_wallets", reject)
    assert _status(lambda: asyncio.run(tx.update_transaction(
        81,
        tx.TransactionUpdate(item="Transfer", amount=1200, category="Transfer", wallet_id=3, to_wallet_id=2),
        user_id="alice",
    ))) == 400
    # Relink is atomic: rejected attempt leaves row and balances untouched.
    assert calls["revise"] == []
    assert calls["update"] == []


def _relink_engine(tmp_path, monkeypatch):
    from sqlalchemy import create_engine

    from app.services import wallet_backend

    engine = create_engine(f"sqlite:///{tmp_path / 'relink.db'}", future=True)
    with engine.begin() as conn:
        conn.execute(tx.text(
            "CREATE TABLE wallets (id INTEGER PRIMARY KEY, user_id TEXT, name TEXT, "
            "wallet_type TEXT DEFAULT 'Bank', balance REAL, starting_balance REAL DEFAULT 0, "
            "note TEXT, color TEXT, is_archived BOOLEAN DEFAULT 0, "
            "created_at TIMESTAMP, updated_at TIMESTAMP)"
        ))
        conn.execute(tx.text(
            "CREATE TABLE wallet_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, wallet_id INTEGER, "
            "user_id TEXT, transaction_id INTEGER, amount_delta REAL, entry_type TEXT, "
            "description TEXT, created_at TIMESTAMP)"
        ))
        conn.execute(tx.text(
            "INSERT INTO wallets (id, user_id, name, wallet_type, balance) VALUES "
            "(1, 'alice', 'GCash', 'Bank', 1000), (2, 'alice', 'BPI', 'Bank', 500), (3, 'alice', 'Cash', 'Cash', 400)"
        ))
    monkeypatch.setattr(wallet_backend, "_engine", lambda: engine)
    return engine, wallet_backend


def test_relink_transaction_wallet_moves_ledger_and_balances(tmp_path, monkeypatch):
    engine, wb = _relink_engine(tmp_path, monkeypatch)
    # Purchase of 100 from GCash: balances 900 / 500 / 400.
    wb.apply_transaction("alice", 1, 100, "Coffee", 9001, "purchase")
    wb.relink_transaction_wallet("alice", 9001, 2, 100, "Coffee", "purchase")
    with engine.connect() as conn:
        bals = dict(conn.execute(tx.text("SELECT id, balance FROM wallets")).all())
        rows = conn.execute(tx.text(
            "SELECT wallet_id, amount_delta, entry_type FROM wallet_ledger WHERE transaction_id = 9001"
        )).all()
    assert bals == {1: 1000.0, 2: 400.0, 3: 400.0}
    assert [tuple(r) for r in rows] == [(2, -100.0, "purchase")]

    # Unlink: money returns to BPI and the ledger row disappears.
    wb.relink_transaction_wallet("alice", 9001, None, 100, "Coffee", "purchase")
    with engine.connect() as conn:
        assert dict(conn.execute(tx.text("SELECT id, balance FROM wallets")).all()) == {1: 1000.0, 2: 500.0, 3: 400.0}
        assert conn.execute(tx.text("SELECT COUNT(*) FROM wallet_ledger WHERE transaction_id = 9001")).scalar() == 0

    # Income: relinking adds to the new wallet instead of subtracting.
    wb.apply_transaction("alice", 1, 300, "Salary", 9002, "received")
    wb.relink_transaction_wallet("alice", 9002, 2, 300, "Salary", "received")
    with engine.connect() as conn:
        assert dict(conn.execute(tx.text("SELECT id, balance FROM wallets")).all()) == {1: 1000.0, 2: 800.0, 3: 400.0}


def test_relink_transfer_wallets_reverses_and_reapplies_atomically(tmp_path, monkeypatch):
    engine, wb = _relink_engine(tmp_path, monkeypatch)
    # Transfer 300 GCash -> BPI: 700 / 800 / 400.
    from app.services.wallet_backend import transfer

    transfer("alice", 1, 2, 300, transaction_id=9100)
    # Move the transfer to Cash -> BPI at the same amount.
    wb.relink_transfer_wallets("alice", 9100, 3, 2, 300)
    with engine.connect() as conn:
        assert dict(conn.execute(tx.text("SELECT id, balance FROM wallets")).all()) == {1: 1000.0, 2: 800.0, 3: 100.0}
        rows = conn.execute(tx.text(
            "SELECT wallet_id, amount_delta, entry_type FROM wallet_ledger WHERE transaction_id = 9100 ORDER BY wallet_id"
        )).all()
    assert [tuple(r) for r in rows] == [(2, 300.0, "transfer_in"), (3, -300.0, "transfer_out")]

    # Rejecting an unaffordable new source must roll back both reversal and writes.
    with pytest.raises(ValueError):
        wb.relink_transfer_wallets("alice", 9100, 3, 2, 500)
    with engine.connect() as conn:
        assert dict(conn.execute(tx.text("SELECT id, balance FROM wallets")).all()) == {1: 1000.0, 2: 800.0, 3: 100.0}
        rows = conn.execute(tx.text(
            "SELECT wallet_id, amount_delta FROM wallet_ledger WHERE transaction_id = 9100 ORDER BY wallet_id"
        )).all()
    assert [tuple(r) for r in rows] == [(2, 300.0), (3, -300.0)]


def test_create_spend_schedules_budget_push(env):
    from fastapi import BackgroundTasks

    from app.services import push_notifications

    bg = BackgroundTasks()
    asyncio.run(tx.create_transaction(
        tx.TransactionCreate(item="Lunch", amount=120, category="Food"),
        background_tasks=bg,
        user_id="alice",
    ))
    assert len(bg.tasks) == 1
    assert bg.tasks[0].func is push_notifications.notify_budget_alert
    assert bg.tasks[0].args == ("alice", "Food")

    # Income and transfers do not trigger budget pushes.
    bg2 = BackgroundTasks()
    asyncio.run(tx.create_transaction(
        tx.TransactionCreate(item="Salary", amount=500, category="Salary", transaction_type="received"),
        background_tasks=bg2,
        user_id="alice",
    ))
    assert bg2.tasks == []


def test_ensure_transaction_schema_runs_idempotent_alters(monkeypatch):
    from app.services import db_backend

    executed = []

    class _Conn:
        def execute(self, stmt):
            executed.append(str(stmt))

    class _Ctx:
        def __enter__(self):
            return _Conn()

        def __exit__(self, *a):
            return False

    class _Engine:
        def begin(self):
            return _Ctx()

    monkeypatch.setattr(db_backend, "USE_POSTGRES", True)
    monkeypatch.setattr(db_backend, "get_engine", lambda: _Engine())
    assert db_backend.ensure_transaction_schema() is True
    assert len(executed) == 3
    assert "ADD COLUMN IF NOT EXISTS transaction_type" in executed[0]
    assert "ADD COLUMN IF NOT EXISTS wallet" in executed[1]
    assert "ADD COLUMN IF NOT EXISTS fee_pct" in executed[2]


def test_ensure_wallet_sequences_runs_both_do_blocks(monkeypatch):
    from app.services import db_backend

    executed = []

    class _Conn:
        def execute(self, stmt):
            executed.append(str(stmt))

    class _Ctx:
        def __enter__(self):
            return _Conn()

        def __exit__(self, *a):
            return False

    class _Engine:
        def begin(self):
            return _Ctx()

    monkeypatch.setattr(db_backend, "USE_POSTGRES", True)
    monkeypatch.setattr(db_backend, "get_engine", lambda: _Engine())
    assert db_backend.ensure_wallet_sequences() is True
    assert len(executed) == 2
    assert "wallets_id_seq" in executed[0] and "wallet_ledger_id_seq" in executed[1]
    assert "ALTER TABLE public.wallet_ledger ALTER COLUMN id SET DEFAULT" in executed[1]


def test_ensure_wallet_entry_types_widens_constraint(monkeypatch):
    from app.services import db_backend

    executed = []

    class _Conn:
        def execute(self, stmt):
            executed.append(str(stmt))

    class _Ctx:
        def __enter__(self):
            return _Conn()

        def __exit__(self, *a):
            return False

    class _Engine:
        def begin(self):
            return _Ctx()

    monkeypatch.setattr(db_backend, "USE_POSTGRES", True)
    monkeypatch.setattr(db_backend, "get_engine", lambda: _Engine())
    assert db_backend.ensure_wallet_entry_types() is True
    assert len(executed) == 1
    sql = executed[0]
    assert "wallet_ledger_entry_type_check" in sql
    for entry_type in ("purchase", "income", "transfer_in", "transfer_out", "initial", "manual_adjustment"):
        assert entry_type in sql
    assert "NOT VALID" in sql
    assert "DROP CONSTRAINT IF EXISTS wallet_ledger_entry_type_check" in sql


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

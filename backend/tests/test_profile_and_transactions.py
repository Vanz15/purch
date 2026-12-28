"""Tests for 001 profile validation and transaction-wallet reconciliation."""
import pytest
from sqlalchemy import create_engine, text

from app.routers.profile import clean_profile
from app.services import wallet_backend


def test_clean_profile_defaults_and_normalises():
    out = clean_profile({
        "display_name": "  Aivan   M. ",
        "monthly_income": "18,500",
        "paydays": [15, 30],
        "ef_current": 30000,
        "ef_target": 60000,
        "crypto_cap_pct": 5,
        "rules_accepted": True,
        "categories": [{"name": "Food & Groceries", "kind": "need", "monthly_limit": 4000}],
        "commitments": [{"name": "SPayLater", "amount": 566.72, "due_day": 15, "kind": "debt", "end_date": "2027-06-15"}],
        "unknown_key": "dropped",
    })
    assert out["display_name"] == "Aivan M."
    assert out["monthly_income"] == 18500.0
    assert out["paydays"] == [15, 30]
    assert out["categories"][0] == {"name": "Food & Groceries", "kind": "need", "monthly_limit": 4000.0}
    assert out["commitments"][0]["end_date"] == "2027-06-15"
    assert "unknown_key" not in out


def test_clean_profile_defaults_for_empty_payload():
    out = clean_profile({})
    assert out["currency"] == "PHP"
    assert out["timezone"] == "Asia/Manila"
    assert out["categories"] == []
    assert out["rules_accepted"] is False


@pytest.mark.parametrize("payload", [
    {"monthly_income": -1},
    {"monthly_income": "abc"},
    {"ef_target": float("inf")},
    {"paydays": [0, 30]},
    {"paydays": [15]},
    {"crypto_cap_pct": 101},
    {"categories": [{"name": "Food", "kind": "need", "monthly_limit": 1}, {"name": "food", "kind": "want", "monthly_limit": 2}]},
    {"categories": [{"name": "Food", "kind": "bogus", "monthly_limit": 1}]},
    {"commitments": [{"name": "X", "amount": 1, "due_day": 32, "kind": "debt"}]},
    {"commitments": [{"name": "X", "amount": 1, "due_day": 1, "kind": "debt", "end_date": "soon"}]},
])
def test_clean_profile_rejects_bad_input(payload):
    with pytest.raises(ValueError):
        clean_profile(payload)


@pytest.fixture()
def wallet_engine(monkeypatch):
    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE wallets (id INTEGER PRIMARY KEY, user_id TEXT, balance FLOAT, updated_at TEXT)"))
        conn.execute(text(
            "CREATE TABLE wallet_ledger (id INTEGER PRIMARY KEY, wallet_id INTEGER, user_id TEXT, "
            "transaction_id INTEGER, amount_delta FLOAT, entry_type TEXT)"
        ))
        conn.execute(text("INSERT INTO wallets (id, user_id, balance) VALUES (1, 'u@x', 1000)"))
    monkeypatch.setattr(wallet_backend, "_engine", lambda: engine)
    return engine


def _balance_and_delta(engine):
    with engine.connect() as conn:
        balance = conn.execute(text("SELECT balance FROM wallets WHERE id = 1")).scalar()
        rows = conn.execute(text("SELECT amount_delta FROM wallet_ledger")).fetchall()
    return float(balance), [float(r[0]) for r in rows]


def test_revise_and_void_purchase_wallet(wallet_engine):
    with wallet_engine.begin() as conn:
        conn.execute(text("UPDATE wallets SET balance = 880 WHERE id = 1"))
        conn.execute(text(
            "INSERT INTO wallet_ledger (id, wallet_id, user_id, transaction_id, amount_delta, entry_type) "
            "VALUES (1, 1, 'u@x', 7, -120, 'purchase')"
        ))
    wallet_backend.revise_transaction_wallet("u@x", 7, 120, 150)
    assert _balance_and_delta(wallet_engine) == (850.0, [-150.0])
    wallet_backend.void_transaction_wallet("u@x", 7)
    assert _balance_and_delta(wallet_engine) == (1000.0, [])


def test_void_other_users_transaction_is_ignored(wallet_engine):
    with wallet_engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO wallet_ledger (id, wallet_id, user_id, transaction_id, amount_delta, entry_type) "
            "VALUES (1, 1, 'u@x', 7, -120, 'purchase')"
        ))
    wallet_backend.void_transaction_wallet("other@x", 7)
    assert _balance_and_delta(wallet_engine) == (1000.0, [-120.0])


def test_revise_inflow_keeps_positive_sign(wallet_engine):
    with wallet_engine.begin() as conn:
        conn.execute(text("UPDATE wallets SET balance = 500 WHERE id = 1"))
        conn.execute(text(
            "INSERT INTO wallet_ledger (id, wallet_id, user_id, transaction_id, amount_delta, entry_type) "
            "VALUES (1, 1, 'u@x', 9, 200, 'income')"
        ))
    wallet_backend.revise_transaction_wallet("u@x", 9, 200, 250)
    assert _balance_and_delta(wallet_engine) == (550.0, [250.0])

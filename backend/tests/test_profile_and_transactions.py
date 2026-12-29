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
    {"paydays": [1, 2, 3, 4, 5, 6]},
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


def test_crypto_is_opt_in():
    off = clean_profile({"monthly_income": 10000, "crypto_cap_pct": 5, "crypto_enabled": False})
    assert off["crypto_enabled"] is False and off["crypto_cap_pct"] == 0.0
    on = clean_profile({"monthly_income": 10000, "crypto_enabled": True, "crypto_cap_pct": 5})
    assert on["crypto_enabled"] is True and on["crypto_cap_pct"] == 5.0
    with pytest.raises(ValueError):
        clean_profile({"monthly_income": 10000, "crypto_enabled": True, "crypto_cap_pct": 0})


def test_discovery_fields_and_legacy_crypto_default():
    out = clean_profile({
        "monthly_income": 18500, "age": 23, "living_with": "parents", "dependents": 0,
        "essential_spending": 9500, "wants_spending": 3500, "giving_spending": 2000,
        "ef_current": 30000, "fi_age": 35, "risk_reaction": "hold", "crypto_cap_pct": 5,
    })
    assert out["age"] == 23 and out["fi_age"] == 35 and out["risk_reaction"] == "hold"
    assert out["crypto_enabled"] is True  # legacy payload with cap but no flag


def test_plan_caps_cannot_exceed_take_home():
    base = {"monthly_income": 10000, "categories": [{"name": "Essentials", "kind": "need", "monthly_limit": 9000}]}
    clean_profile(base)
    with pytest.raises(ValueError):
        clean_profile({**base, "categories": [{"name": "Essentials", "kind": "need", "monthly_limit": 10001}]})
    with pytest.raises(ValueError):
        clean_profile({**base, "commitments": [{"name": "Loan", "amount": 1500, "due_day": 15, "kind": "debt"}]})
    # giving commitments do not consume the plan ceiling (already counted in giving spending)
    clean_profile({**base, "commitments": [{"name": "Family", "amount": 1500, "due_day": 15, "kind": "giving"}]})
    with pytest.raises(ValueError):
        clean_profile({**base, "commitments": [{"name": "Loan", "amount": 100, "due_day": 0, "kind": "debt"}]})


def test_multiple_income_sources_and_investments():
    out = clean_profile({
        "monthly_income": 1,
        "income_sources": [
            {"name": "Salary", "amount": 18500, "payday": 15},
            {"name": "Freelance", "amount": 4500, "payday": 30},
        ],
        "investments": ["index", "crypto", "crypto"],
        "risk_cap_pct": 5,
        "categories": [{"name": "Essentials", "kind": "need", "monthly_limit": 15000}],
    })
    assert out["monthly_income"] == 23000.0
    assert out["paydays"] == [15, 30]
    assert out["investments"] == ["index", "crypto"]
    assert out["risk_cap_pct"] == 5.0
    with pytest.raises(ValueError):
        clean_profile({"income_sources": [{"name": "Salary", "amount": 100, "payday": 32}]})
    with pytest.raises(ValueError):
        clean_profile({"investments": ["dogecoin"]})


def test_income_frequency_monthly_semimonthly_weekly():
    monthly = clean_profile({"income_sources": [{"name": "Salary", "amount": 20000, "frequency": "monthly", "paydays": [15]}]})
    assert monthly["income_sources"][0]["frequency"] == "monthly"
    assert monthly["income_sources"][0]["paydays"] == [15]
    assert monthly["paydays"] == [15]

    twice = clean_profile({"income_sources": [{"name": "Salary", "amount": 20000, "frequency": "semimonthly", "paydays": [15, 30]}]})
    assert twice["income_sources"][0]["frequency"] == "semimonthly"
    assert twice["paydays"] == [15, 30]

    weekly = clean_profile({"income_sources": [{"name": "Salary", "amount": 20000, "frequency": "weekly", "paydays": [1, 8, 15, 22]}]})
    assert weekly["income_sources"][0]["frequency"] == "weekly"
    assert weekly["income_sources"][0]["paydays"] == []
    assert weekly["paydays"] == []

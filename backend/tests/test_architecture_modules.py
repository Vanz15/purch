"""Deepened module seams: category budgets, profile store, transaction check-in."""
import json
import os
import sys
from datetime import datetime, timezone

import pytest
from sqlalchemy import create_engine, text

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))


@pytest.fixture
def arch_engine(monkeypatch):
    from app.services import db_backend

    engine = create_engine("sqlite:///:memory:", future=True)
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE budgets (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, "
            "category TEXT NOT NULL, limit_amount REAL NOT NULL, period TEXT NOT NULL, "
            "UNIQUE(user_id, category, period))"
        ))
        conn.execute(text(
            "CREATE TABLE user_profiles (user_id TEXT PRIMARY KEY, data TEXT, "
            "onboarding_complete BOOLEAN DEFAULT 1, updated_at TIMESTAMP)"
        ))
        conn.execute(
            text("INSERT INTO user_profiles (user_id, data, onboarding_complete) VALUES (:uid, :data, 1)"),
            {
                "uid": "alice",
                "data": json.dumps({
                    "timezone": "Asia/Manila",
                    "monthly_income": 10000,
                    "checkins": ["2026-12-28"],
                    "no_spend_days": ["2026-12-29"],
                    "categories": [{"name": "Food", "kind": "need", "monthly_limit": 3000}],
                    "commitments": [],
                }),
            },
        )
    monkeypatch.setattr(db_backend, "get_engine", lambda: engine)
    return engine


def test_category_budget_set_updates_both_stores_atomically(arch_engine):
    from app.services import category_budgets

    category_budgets.set_limit("alice", "Food", 4000)
    with arch_engine.connect() as conn:
        rows = conn.execute(text("SELECT category, limit_amount FROM budgets WHERE user_id='alice'")).all()
        profile = json.loads(conn.execute(text("SELECT data FROM user_profiles WHERE user_id='alice'")).scalar())
    assert [(r[0], r[1]) for r in rows] == [("Food", 4000.0)]
    assert profile["categories"][0]["monthly_limit"] == 4000.0


def test_category_budget_owner_enforces_income_cap_before_writing(arch_engine):
    from app.services import category_budgets

    with pytest.raises(category_budgets.CategoryBudgetError) as exc:
        category_budgets.set_limit("alice", "Food", 12000)
    assert exc.value.status_code == 400
    assert "take-home pay" in exc.value.detail

    # Neither store moved.
    with arch_engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM budgets")).scalar() == 0
        profile = json.loads(conn.execute(text("SELECT data FROM user_profiles WHERE user_id='alice'")).scalar())
    assert profile["categories"][0]["monthly_limit"] == 3000


def test_category_budget_create_appends_new_profile_category_and_delete_zeroes_limit(arch_engine):
    from app.services import category_budgets

    row = category_budgets.create_budget("alice", "Shopping", 1000)
    assert row["category"] == "Shopping"
    with arch_engine.connect() as conn:
        profile = json.loads(conn.execute(text("SELECT data FROM user_profiles WHERE user_id='alice'")).scalar())
    limits = {c["name"]: c["monthly_limit"] for c in profile["categories"]}
    assert limits["Shopping"] == 1000.0

    category_budgets.delete_budget("alice", row["id"])
    with arch_engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM budgets WHERE id = :id"), {"id": row["id"]}).scalar() == 0
        profile = json.loads(conn.execute(text("SELECT data FROM user_profiles WHERE user_id='alice'")).scalar())
    limits = {c["name"]: c["monthly_limit"] for c in profile["categories"]}
    assert limits["Shopping"] == 0.0


def test_profile_save_preserves_server_history(arch_engine):
    from app.services import profile_store

    tampered = {
        "timezone": "Asia/Manila",
        "checkins": ["2026-01-01"],
        "no_spend_days": [],
        "categories": [{"name": "Food", "kind": "need", "monthly_limit": 2500}],
    }
    profile_store.save_profile("alice", tampered, onboarding_complete=True)
    with arch_engine.connect() as conn:
        profile = json.loads(conn.execute(text("SELECT data FROM user_profiles WHERE user_id='alice'")).scalar())
        budgets = conn.execute(text("SELECT category, limit_amount FROM budgets WHERE user_id='alice'")).all()
    assert profile["checkins"] == ["2026-12-28"]
    assert profile["no_spend_days"] == ["2026-12-29"]
    assert [(r[0], r[1]) for r in budgets] == [("Food", 2500.0)]


def test_persistence_facade_selects_adapter_without_mutating_db_models(monkeypatch):
    import db.models as db_models
    from app.services import db_backend, persistence

    class _Conn:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def execute(self, *a, **k):
            return None

    class _Engine:
        def connect(self):
            return _Conn()

    old = persistence._ACTIVE
    try:
        monkeypatch.setattr(db_backend, "USE_POSTGRES", False)
        persistence._ACTIVE = None
        assert persistence.select_backend() is False
        assert persistence.active_backend() == "sqlite"
        before = db_models.insert_transaction
        monkeypatch.setattr(db_backend, "USE_POSTGRES", True)
        monkeypatch.setattr(db_backend, "get_engine", lambda: _Engine())
        assert persistence.select_backend() is True
        assert persistence.active_backend() == "postgres"
        # Same facade function object: no startup namespace mutation.
        assert db_models.insert_transaction is before
    finally:
        persistence._ACTIVE = old


def test_transaction_checkin_records_day_and_clears_no_spend(arch_engine):
    from app.services import profile_store

    out = profile_store.record_transaction_checkin(
        "alice", now_utc=datetime(2026, 12, 30, 12, 5, tzinfo=timezone.utc)
    )
    assert out["date"] == "2026-12-30"
    assert "2026-12-30" in out["checkins"]
    assert "2026-12-29" in out["no_spend_days"]
    with arch_engine.connect() as conn:
        profile = json.loads(conn.execute(text("SELECT data FROM user_profiles WHERE user_id='alice'")).scalar())
    assert "2026-12-30" in profile["checkins"]

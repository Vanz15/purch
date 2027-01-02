"""No-Spend Day: profile validation, 8 PM window, 1-day grace, one-per-day."""
import json
import os
import sys
from datetime import datetime, timezone

import pytest
from sqlalchemy import create_engine, text

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

# 2026-12-30 20:05 Asia/Manila
NOW_AFTER_8PM = datetime(2026, 12, 30, 12, 5, tzinfo=timezone.utc)
# 2026-12-30 19:59 Asia/Manila
NOW_BEFORE_8PM = datetime(2026, 12, 30, 11, 59, tzinfo=timezone.utc)


def _profile(**overrides):
    data = {
        "timezone": "Asia/Manila",
        "checkins": ["2026-12-28"],
        "no_spend_days": [],
    }
    data.update(overrides)
    return data


def test_clean_profile_validates_no_spend_days():
    from app.routers.profile import clean_profile

    out = clean_profile({"no_spend_days": ["2026-12-29", "2026-12-29", "2026-12-28"]})
    assert out["no_spend_days"] == ["2026-12-28", "2026-12-29"]
    assert clean_profile({})["no_spend_days"] == []
    with pytest.raises(ValueError):
        clean_profile({"no_spend_days": ["yesterday"]})
    with pytest.raises(ValueError):
        clean_profile({"no_spend_days": ["2026-12-29"] * 401})


def test_no_spend_rules_open_at_8pm_and_allow_yesterday_grace():
    from app.services import no_spend
    from datetime import date

    today = date(2026, 12, 30)
    yesterday = date(2026, 12, 29)
    with pytest.raises(no_spend.NoSpendError) as exc:
        no_spend.check_no_spend_request(_profile(), today, NOW_BEFORE_8PM)
    assert exc.value.status_code == 400
    assert "8:00 PM" in exc.value.detail

    # Yesterday's grace is already final, so it is open all day today.
    no_spend.check_no_spend_request(_profile(), yesterday, NOW_BEFORE_8PM)

    # Both today and yesterday are allowed after 8 PM.
    no_spend.check_no_spend_request(_profile(), today, NOW_AFTER_8PM)
    no_spend.check_no_spend_request(_profile(), yesterday, NOW_AFTER_8PM)

    # Older than yesterday / future are rejected.
    with pytest.raises(no_spend.NoSpendError):
        no_spend.check_no_spend_request(_profile(), date(2026, 12, 28), NOW_AFTER_8PM)
    with pytest.raises(no_spend.NoSpendError):
        no_spend.check_no_spend_request(_profile(), date(2026, 12, 31), NOW_AFTER_8PM)

    # Existing transaction blocks No-Spend Day.
    with pytest.raises(no_spend.NoSpendError) as exc2:
        no_spend.check_no_spend_request(_profile(), today, NOW_AFTER_8PM, has_transaction=True)
    assert exc2.value.status_code == 409

    # Existing no-spend or check-in blocks duplicates.
    with pytest.raises(no_spend.NoSpendError) as exc3:
        no_spend.check_no_spend_request(_profile(no_spend_days=["2026-12-30"]), today, NOW_AFTER_8PM)
    assert exc3.value.status_code == 409
    with pytest.raises(no_spend.NoSpendError):
        no_spend.check_no_spend_request(_profile(checkins=["2026-12-30"]), today, NOW_AFTER_8PM)


def test_mark_no_spend_day_updates_profile_checkins_and_no_spend_days(monkeypatch):
    from app.services import db_backend, no_spend

    engine = create_engine("sqlite:///:memory:", future=True)
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE user_profiles (user_id TEXT PRIMARY KEY, data TEXT, updated_at TIMESTAMP)"
        ))
        conn.execute(text(
            "CREATE TABLE transactions (id INTEGER PRIMARY KEY, user_id TEXT, tx_timestamp TIMESTAMP)"
        ))
        conn.execute(
            text("INSERT INTO user_profiles (user_id, data) VALUES (:uid, :data)"),
            {"uid": "alice", "data": json.dumps(_profile(no_spend_days=["2026-12-29"]))},
        )
    monkeypatch.setattr(db_backend, "get_engine", lambda: engine)

    out = no_spend.mark_no_spend_day("alice", "2026-12-30", now_utc=NOW_AFTER_8PM)
    assert out["ok"] is True and out["date"] == "2026-12-30"
    assert "2026-12-30" in out["checkins"]
    assert out["no_spend_days"] == ["2026-12-29", "2026-12-30"]
    with engine.connect() as conn:
        stored = json.loads(conn.execute(text("SELECT data FROM user_profiles WHERE user_id='alice'")).scalar())
    assert stored["checkins"] == ["2026-12-28", "2026-12-30"]
    assert stored["no_spend_days"] == ["2026-12-29", "2026-12-30"]


def test_no_spend_endpoint_returns_updated_days_and_maps_conflict(monkeypatch):
    import asyncio
    from fastapi import HTTPException
    from app.routers import profile as profile_router
    from app.services import no_spend

    monkeypatch.setattr(profile_router.backend, "is_postgres", lambda: True)
    monkeypatch.setattr(
        no_spend,
        "mark_no_spend_day",
        lambda uid, date: {
            "ok": True,
            "date": date,
            "checkins": ["2026-12-30"],
            "no_spend_days": ["2026-12-30"],
        },
    )
    out = asyncio.run(
        profile_router.mark_no_spend(profile_router.NoSpendRequest(date="2026-12-30"), user_id="alice")
    )
    assert out["ok"] is True and out["no_spend_days"] == ["2026-12-30"]

    def conflict(uid, date):
        raise no_spend.NoSpendError("Transactions are already logged for this day.", 409)

    monkeypatch.setattr(no_spend, "mark_no_spend_day", conflict)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(
            profile_router.mark_no_spend(profile_router.NoSpendRequest(date="2026-12-30"), user_id="alice")
        )
    assert exc.value.status_code == 409


def test_mark_no_spend_day_rejects_transaction_and_early_time(monkeypatch):
    from app.services import db_backend, no_spend

    engine = create_engine("sqlite:///:memory:", future=True)
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE user_profiles (user_id TEXT PRIMARY KEY, data TEXT, updated_at TIMESTAMP)"
        ))
        conn.execute(text(
            "CREATE TABLE transactions (id INTEGER PRIMARY KEY, user_id TEXT, tx_timestamp TIMESTAMP)"
        ))
        conn.execute(
            text("INSERT INTO user_profiles (user_id, data) VALUES (:uid, :data)"),
            {"uid": "alice", "data": json.dumps(_profile())},
        )
        # 2026-12-30 05:00 UTC = 13:00 Manila same day
        conn.execute(text(
            "INSERT INTO transactions (user_id, tx_timestamp) VALUES ('alice', '2026-12-30 05:00:00')"
        ))
    monkeypatch.setattr(db_backend, "get_engine", lambda: engine)

    with pytest.raises(no_spend.NoSpendError) as exc:
        no_spend.mark_no_spend_day("alice", "2026-12-30", now_utc=NOW_AFTER_8PM)
    assert exc.value.status_code == 409

    # Yesterday has no transaction, so grace works even before 8 PM today.
    out = no_spend.mark_no_spend_day("alice", "2026-12-29", now_utc=NOW_BEFORE_8PM)
    assert out["ok"] is True and out["date"] == "2026-12-29"

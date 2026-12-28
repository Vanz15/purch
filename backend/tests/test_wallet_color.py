import asyncio
import os
import sys

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, text

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

from app.services import wallet_backend  # noqa: E402


@pytest.fixture
def wallet_db(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'color.db'}", future=True)
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE wallets ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, "
            "name TEXT, wallet_type TEXT, balance REAL DEFAULT 0, "
            "starting_balance REAL DEFAULT 0, note TEXT, color TEXT, "
            "is_archived BOOLEAN DEFAULT 0, created_at TIMESTAMP, updated_at TIMESTAMP)"
        ))
        conn.execute(text(
            "CREATE TABLE wallet_ledger ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, wallet_id INTEGER, user_id TEXT, "
            "transaction_id INTEGER, amount_delta REAL, entry_type TEXT, "
            "description TEXT, created_at TIMESTAMP)"
        ))
        conn.execute(text(
            "INSERT INTO wallets (id, user_id, name, wallet_type, balance, is_archived, color) "
            "VALUES (1, 'alice', 'Gcash', 'Bank', 1500, 0, '')"
        ))
    monkeypatch.setattr(wallet_backend, "_engine", lambda: engine)
    monkeypatch.setattr(wallet_backend, "_available_cache", None)
    yield engine
    monkeypatch.setattr(wallet_backend, "_available_cache", None)


def test_create_and_update_wallet_color(wallet_db):
    from app.routers import wallets as wallets_router

    asyncio.run(wallets_router.create_wallet(
        wallets_router.WalletCreate(name="Shopee", wallet_type="Other", balance="100", color="#AB12CD"),
        user_id="alice",
    ))
    with wallet_db.connect() as conn:
        color = conn.execute(text("SELECT color FROM wallets WHERE user_id='alice' AND name='Shopee'")).scalar()
    assert color == "#ab12cd"

    asyncio.run(wallets_router.update_wallet(
        1,
        wallets_router.WalletUpdate(name="Gcash", wallet_type="Bank", balance="1500", color="#5B4BC4"),
        user_id="alice",
    ))
    assert wallet_backend.get_wallet("alice", 1)["color"] == "#5b4bc4"


def test_short_hex_is_expanded(wallet_db):
    from app.routers import wallets as wallets_router

    asyncio.run(wallets_router.update_wallet(
        1,
        wallets_router.WalletUpdate(name="Gcash", wallet_type="Bank", balance="1500", color="#ABC"),
        user_id="alice",
    ))
    assert wallet_backend.get_wallet("alice", 1)["color"] == "#aabbcc"


def test_blank_color_is_allowed_and_invalid_rejected(wallet_db):
    from app.routers import wallets as wallets_router

    asyncio.run(wallets_router.update_wallet(
        1,
        wallets_router.WalletUpdate(name="Gcash", wallet_type="Bank", balance="1500", color=""),
        user_id="alice",
    ))
    assert wallet_backend.get_wallet("alice", 1)["color"] == ""

    with pytest.raises(HTTPException) as exc:
        asyncio.run(wallets_router.update_wallet(
            1,
            wallets_router.WalletUpdate(name="Gcash", wallet_type="Bank", balance="1500", color="red; url(x)"),
            user_id="alice",
        ))
    assert exc.value.status_code == 422
    assert "hex" in str(exc.value.detail).lower()
    assert wallet_backend.get_wallet("alice", 1)["color"] == ""

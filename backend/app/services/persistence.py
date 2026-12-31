"""Select one persistence adapter at startup; no runtime namespace patching."""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger("purch.persistence")
_ACTIVE: str | None = None


def select_backend() -> bool:
    """Pick Postgres when configured and reachable, else SQLite. Idempotent."""
    global _ACTIVE
    from app.services import db_backend
    from sqlalchemy import text

    if not db_backend.USE_POSTGRES:
        _ACTIVE = "sqlite"
        return False
    try:
        engine = db_backend.get_engine()
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception as exc:
        logger.exception(f"Postgres unreachable; using SQLite persistence: {exc}")
        _ACTIVE = "sqlite"
        return False
    _ACTIVE = "postgres"
    logger.info("purch.persistence: Postgres backend active.")
    return True


def active_backend() -> str:
    global _ACTIVE
    if _ACTIVE is None:
        from app.services import db_backend

        _ACTIVE = "postgres" if db_backend.USE_POSTGRES else "sqlite"
    return _ACTIVE


def _adapter():
    if active_backend() == "postgres":
        from app.services import db_backend

        return db_backend, "pg_"
    from app.db import sqlite_adapter

    return sqlite_adapter, ""


def init_db() -> None:
    adapter, prefix = _adapter()
    getattr(adapter, f"{prefix}init_db")()


def ensure_user(user_id: str) -> None:
    adapter, prefix = _adapter()
    getattr(adapter, f"{prefix}ensure_user")(user_id)


def insert_transaction(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}insert_transaction")(*args, **kwargs)


def get_recent_transactions(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}get_recent_transactions")(*args, **kwargs)


def get_user_tone(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}get_user_tone")(*args, **kwargs)


def set_user_tone(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}set_user_tone")(*args, **kwargs)


def query_transactions(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}query_transactions")(*args, **kwargs)


def set_budget(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}set_budget")(*args, **kwargs)


def get_budget(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}get_budget")(*args, **kwargs)


def get_month_spent(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}get_month_spent")(*args, **kwargs)


def get_transaction_by_id(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}get_transaction_by_id")(*args, **kwargs)


def find_best_match_transaction(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}find_best_match_transaction")(*args, **kwargs)


def update_transaction(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}update_transaction")(*args, **kwargs)


def delete_transaction(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}delete_transaction")(*args, **kwargs)


def log_interaction(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}log_interaction")(*args, **kwargs)


def get_all_budgets_and_spending(*args: Any, **kwargs: Any):
    adapter, prefix = _adapter()
    return getattr(adapter, f"{prefix}get_all_budgets_and_spending")(*args, **kwargs)

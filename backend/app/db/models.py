"""Persistence facade: one interface, selected adapter (Postgres or SQLite)."""

from app.services.persistence import (
    delete_transaction,
    find_best_match_transaction,
    get_all_budgets_and_spending,
    get_budget,
    get_month_spent,
    get_recent_transactions,
    get_transaction_by_id,
    get_user_tone,
    insert_transaction,
    log_interaction,
    query_transactions,
    set_budget,
    set_user_tone,
    update_transaction,
)
from app.db.sqlite_adapter import delete_budget, get_user_categories, zero_budget

__all__ = [
    "insert_transaction",
    "get_recent_transactions",
    "get_user_tone",
    "set_user_tone",
    "query_transactions",
    "set_budget",
    "zero_budget",
    "delete_budget",
    "get_budget",
    "get_month_spent",
    "get_transaction_by_id",
    "find_best_match_transaction",
    "update_transaction",
    "delete_transaction",
    "log_interaction",
    "get_all_budgets_and_spending",
    "get_user_categories",
]

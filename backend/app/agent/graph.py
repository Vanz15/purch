"""Dispatches a raw chat message to one or more action handlers.

This replaced the old single-path LangGraph StateGraph (one message ->
one classification -> one handler -> END). A message can now describe
several independent things to do ("log coffee 150, then delete my Family
budget, then set Food budget to 3000") — route_message() returns the
ordered actions + reply plan, and this module runs each action through its
handler in order, in isolation, then combines the replies into one response.

IMPORTANT for app/routers/chat.py compatibility: chat.py reads specific
keys off the dict this module returns — response, pending_conversion,
pending_edit, transaction_id, category, amount, item. Those keys are
populated from the LAST action that set them (see _merge_into_final
below), so a currency-conversion prompt or an edit-confirmation prompt
raised by any action in the batch still surfaces correctly, and the most
recent logged transaction still gets its meta/receipt treatment in the
UI. If you add a new action type, make sure any state chat.py depends on
is copied over in _merge_into_final too.
"""
import logging

from llm.decompose import decompose_message
from agent.fast_path import fast_actions
from agent.router import route_message
from agent.state import AgentState
from agent.nodes import (
    log_transaction_node,
    query_transactions_node,
    budget_action_node,
    clarify_node,
    fallback_reply_node,
    edit_transaction_node,
    await_conversion_node,
    wallet_action_node,
)

logger = logging.getLogger("purch.graph")

ACTION_HANDLERS = {
    "log_transaction": log_transaction_node,
    "query_transactions": query_transactions_node,
    "set_budget": budget_action_node,
    "zero_budget": budget_action_node,
    "delete_budget": budget_action_node,
    "edit_transaction": edit_transaction_node,
    "wallet_action": wallet_action_node,
    "advice": fallback_reply_node,
    "chat": fallback_reply_node,
    "clarify": clarify_node,
}


def _segment_text(action: dict) -> str:
    """Let router-filled budget params skip a second extraction LLM."""
    action_type = str(action.get("action_type") or "")
    category = str(action.get("category") or "").strip()
    if action_type == "set_budget" and category and action.get("amount"):
        return f"set {category} budget to {float(action['amount']):g}"
    if action_type in ("zero_budget", "delete_budget") and category:
        verb = "delete" if action_type == "delete_budget" else "remove"
        return f"{verb} {category} budget"
    return str(action.get("raw_segment") or "")


def _new_segment_state(
    user_id: str,
    action_type: str,
    raw_segment: str,
    history: list[dict] | None = None,
    plan: dict | None = None,
) -> AgentState:
    return {
        "user_id": user_id,
        "message": raw_segment,
        "action_type": action_type,
        "is_purchase": None,
        "intent": None,
        "item": None,
        "amount": None,
        "category": None,
        "transaction_type": None,
        "currency": None,
        "transaction_id": None,
        "response": None,
        "pending_edit": None,
        "pending_conversion": None,
        "tx_date": None,
        "budget_action": None,
        "history": history or [],
        "focus_wallet": "",
        "wallet_changed": False,
        "mood": None,
        "plan": plan,
    }


def _merge_into_final(final: dict, result: AgentState) -> None:
    """Carries forward whatever chat.py needs from this action's result.
    Later actions in the same message win, mirroring 'the last relevant
    thing that happened' — e.g. if the user logs two transactions in one
    message, the second one's receipt/meta is what the UI highlights."""
    for key in (
        "pending_conversion", "pending_edit", "transaction_id",
        "category", "amount", "item", "currency", "tx_date",
        "transaction_type", "intent", "is_purchase", "wallet_name",
        "wallet_note", "mood", "budget_action",
    ):
        value = result.get(key)
        if value is not None:
            final[key] = value

    if result.get("wallet_changed"):
        final["wallet_changed"] = True

    # Collect every logged transaction for per-segment wallet linking
    if result.get("transaction_id") and result.get("is_purchase"):
        final.setdefault("transactions", []).append({
            "transaction_id": int(result["transaction_id"]),
            "amount": float(result.get("amount") or 0),
            "item": str(result.get("item") or "purchase"),
            "category": str(result.get("category") or ""),
            "raw_segment": str(result.get("message") or ""),
            "transaction_type": str(result.get("transaction_type") or "purchase"),
            "wallet": str(result.get("wallet_name") or ""),
            "wallet_note": str(result.get("wallet_note") or ""),
        })


def run_agent(user_id: str, message: str, history: list[dict] | None = None) -> dict:
    # Primary: one semantic router call understands the current message and
    # returns both actions and the reply plan. Legacy keyword/decompose/planner
    # path runs only when that call fails.
    plan: dict | None = None
    try:
        route = route_message(message, history)
        plan = route
        if route.get("needs_clarification") and route.get("clarification_question"):
            actions = [{"action_type": "clarify", "raw_segment": route["clarification_question"]}]
        else:
            actions = list(route.get("actions") or [])
            if not actions:
                actions = [{"action_type": "chat", "raw_segment": message}]
    except Exception as exc:
        logger.warning("semantic router failed, using legacy fallback: %s: %s", type(exc).__name__, exc)
        try:
            actions = fast_actions(user_id, message)
        except Exception:
            actions = None
        if not actions:
            actions = decompose_message(message, history)
    try:
        from app.services import activity

        kinds = ", ".join(
            dict.fromkeys(str(a.get("action_type") or "chat").replace("_", " ") for a in actions)
        )[:70]
        activity.step("understand", "Understood request", kinds, "done")
    except Exception:
        pass
    responses: list[str] = []

    final: dict = {
        "user_id": user_id,
        "message": message,
        "is_purchase": None,
        "intent": None,
        "item": None,
        "amount": None,
        "category": None,
        "currency": None,
        "transaction_id": None,
        "response": None,
        "pending_edit": None,
        "pending_conversion": None,
        "tx_date": None,
        "transactions": [],
        "history": history or [],
        "wallet_changed": False,
    }

    focus_wallet = ""
    for action in actions:
        segment_state = _new_segment_state(
            user_id, action["action_type"], _segment_text(action), history, plan
        )
        segment_state["focus_wallet"] = focus_wallet
        handler = ACTION_HANDLERS.get(action["action_type"], fallback_reply_node)
        result = handler(segment_state)

        if result.get("response"):
            responses.append(result["response"])

        focus_wallet = str(result.get("focus_wallet") or focus_wallet)
        _merge_into_final(final, result)

        # A currency-conversion prompt or an edit-confirmation prompt both
        # expect the user's NEXT message to answer them directly (see
        # chat.py branch order). If either fires mid-batch, stop processing
        # further actions in this same message — anything after it would
        # run before the conversation actually resolves the pending state,
        # which would be confusing rather than helpful.
        if result.get("pending_conversion") or result.get("pending_edit"):
            break

    final["response"] = "\n\n".join(responses) if responses else "Got it."

    from db.models import log_interaction
    log_interaction(
        user_id=user_id,
        raw_message=message,
        intent="multi_action" if len(actions) > 1 else actions[0]["action_type"],
        extracted={"actions": actions},
        response=final["response"],
    )
    return final

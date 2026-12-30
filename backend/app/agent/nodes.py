import html
import json
import logging

from agent.state import AgentState
from llm.extraction import extract_transaction
from llm.tone import generate_comment, generate_fallback_reply, apply_budget_status_tone
from db.models import insert_transaction, get_user_tone
from llm.safety import looks_like_injection
from app.services.category_resolution import resolve_category

logger = logging.getLogger("purch.agent")


def log_transaction_node(state: AgentState) -> AgentState:
    """Handles the log_transaction action: extraction, category resolution,
    currency-conversion gate, insert, and the tone-flavored confirmation
    message. Replaces the old try_extract_node + finalize_add_transaction_node
    pair — those were written only for 'purchases'; this handles any
    transaction_type (purchase/given/received/lent/borrowed)."""
    if looks_like_injection(state["message"]):
        state["is_purchase"] = False
        state["mood"] = "oops"
        state["response"] = "I can only help with logging transactions, budgets, and spending questions."
        return state

    extracted = extract_transaction(state["message"], state.get("history"))

    if extracted is None:
        state["is_purchase"] = False
        state["mood"] = "oops"
        state["response"] = (
            "Couldn't pull a transaction from that. Try “fries 100 php” or "
            "“gave mom 200 pesos”. Or set budgets, check wallets, move or "
            "empty wallet money."
        )
        return state

    if extracted.get("needs_clarification"):
        state["is_purchase"] = False
        state["mood"] = "curious"
        state["response"] = str(extracted["needs_clarification"])
        return state

    if extracted["currency"] != "PHP":
        state["is_purchase"] = True
        state["mood"] = "curious"
        state["pending_conversion"] = {
            "item": extracted["item"],
            "category": resolve_category(state["user_id"], extracted["category_hint"]),
            "original_amount": extracted["amount"],
            "original_currency": extracted["currency"],
        }
        state["response"] = (
            f"Got it — {extracted['item']} for {extracted['amount']:.2f} {extracted['currency']}. "
            f"What's that in PHP? Just reply with the peso amount."
        )
        return state

    state["is_purchase"] = True
    state["item"] = extracted["item"]
    state["amount"] = extracted["amount"]
    state["category"] = resolve_category(state["user_id"], extracted["category_hint"])
    state["transaction_type"] = extracted["transaction_type"]
    state["currency"] = extracted["currency"]
    state["tx_date"] = extracted.get("tx_date")

    return _finalize_transaction(state)


def _finalize_transaction(state: AgentState) -> AgentState:
    """Inserts the transaction and builds the tone-flavored confirmation +
    budget warning. Split out from log_transaction_node so
    await_conversion_node can call it after a currency reply too."""
    from db.models import get_budget, get_month_spent

    tx_type = str(state.get("transaction_type") or "purchase")
    tx_id = insert_transaction(
        user_id=state["user_id"],
        raw_text=state["message"],
        item=state["item"],
        amount=state["amount"],
        category=state["category"],
        tx_date=state.get("tx_date"),
        transaction_type=tx_type,
    )
    state["transaction_id"] = tx_id

    # Detect wallet from the raw segment and apply balance movement
    try:
        from app.services import wallet_backend
        if wallet_backend.available():
            wallets = wallet_backend.list_wallets(state["user_id"])
            match = wallet_backend.detect_wallet_in_text(wallets, state["message"])
            if match is None:
                try:
                    from app.services import wallet_llm
                    hint = wallet_llm.extract_wallet_reference(state["message"])
                    if hint:
                        match = wallet_backend.match_wallet(wallets, hint)
                except Exception:
                    pass
            if match is not None:
                updated = wallet_backend.apply_transaction(
                    state["user_id"], int(match["id"]),
                    float(state["amount"]), state["item"], tx_id, tx_type,
                )
                if tx_id:
                    from app.services.db_backend import get_engine
                    from sqlalchemy import text as sa_text
                    try:
                        engine = get_engine()
                        with engine.begin() as conn:
                            conn.execute(
                                sa_text("UPDATE transactions SET wallet = :w WHERE id = :id AND user_id = :uid"),
                                {"w": match["name"], "id": tx_id, "uid": state["user_id"]},
                            )
                    except Exception:
                        pass
                state["wallet_name"] = match.get("name", "")
                state["wallet_note"] = (
                    wallet_backend.movement_note(updated, tx_type) if updated else ""
                )
    except Exception:
        pass

    symbol = "₱" if state["currency"] == "PHP" else "$"
    # No extra LLM call for a tone comment: the terse confirmation below is the
    # whole reply, which keeps logging fast (one LLM call instead of two/three).
    comment = ""

    from datetime import date
    date_note = ""
    if state.get("tx_date") and state["tx_date"] != date.today().isoformat():
        date_note = f" (logged for {state['tx_date']})"

    verb = {
        "purchase": "Logged",
        "given": "Logged (given)",
        "received": "Logged (received)",
        "lent": "Logged (lent)",
        "borrowed": "Logged (borrowed)",
    }.get(state.get("transaction_type") or "purchase", "Logged")

    base = f"{verb}: {state['item']} — {symbol}{state['amount']:.2f} ({state['category']}){date_note}"
    if state["category"] == "Other":
        base += ". Category unsure. Tell me if wrong."
    response = f"{base}\n\n{comment}" if comment else base

    # Budget check — only meaningful for outflows (purchase/given/lent).
    # Received/borrowed money doesn't count against a spending budget.
    state["mood"] = "happy"
    if state.get("transaction_type") in (None, "purchase", "given", "lent"):
        limit = get_budget(state["user_id"], state["category"])
        if limit:
            spent = get_month_spent(state["user_id"], state["category"])
            pct = spent / limit
            if pct >= 1.0:
                response += f"\n\nOver {state['category']} budget: ₱{spent:.2f} / ₱{limit:.2f}."
                state["mood"] = "alert"
            elif pct >= 0.8:
                response += f"\n\n{state['category']} budget {pct*100:.0f}% used: ₱{spent:.2f} / ₱{limit:.2f}."
                state["mood"] = "alert"

    state["response"] = response
    state["raw_segment"] = state.get("message", "")

    # Append wallet note if wallet was auto-linked during _finalize_transaction
    if state.get("wallet_name") and not state.get("wallet_note"):
        try:
            from app.services import wallet_backend
            wallets = wallet_backend.list_wallets(state["user_id"]) if wallet_backend.available() else []
            matched = wallet_backend.match_wallet(wallets, state["wallet_name"]) if wallets else None
            if matched:
                state["wallet_note"] = wallet_backend.movement_note(
                    matched, state.get("transaction_type")
                )
        except Exception:
            pass

    return state


def query_transactions_node(state: AgentState) -> AgentState:
    from llm.query_extraction import extract_query_filters
    from db.models import query_transactions, get_budget, get_month_spent, get_user_categories

    plan = state.get("plan")
    lang = str(plan.get("language") or "").strip().lower() if isinstance(plan, dict) else ""
    localized = lang in ("filipino", "taglish")

    def t(english: str, filipino: str) -> str:
        return filipino if localized else english

    try:
        categories = get_user_categories(state["user_id"])
    except Exception:
        categories = []
    filters = extract_query_filters(
        state["message"], categories=categories, history=state.get("history")
    )

    state["mood"] = "idle"
    if filters["is_unclear"]:
        state["mood"] = "oops"
        hint = filters.get("category_hint") or "that category"
        if categories:
            state["response"] = t(
                f"I couldn't match “{hint}” to a category you use. "
                f"Your categories: {', '.join(categories)}. "
                "Try asking about one of those, or ask about everything.",
                f"Hindi ko ma-match ang “{hint}” sa category mo. "
                f"Mga category mo: {', '.join(categories)}. "
                "Subukan ang isa sa mga ito, o itanong ang lahat.",
            )
        else:
            state["response"] = t(
                "You don't have any categories yet — log a transaction first "
                "(like 'coffee 150') or ask how much you spent overall.",
                "Wala ka pang categories — mag-log muna ng transaction "
                "(hal. 'coffee 150') o itanong ang kabuuang gastos mo.",
            )
        return state

    label = filters["item_hint"] or filters["category"] or "all categories"
    category_label = f"non-{label}" if filters["category_mode"] == "exclude" and filters["category"] else label

    if filters["query_type"] == "budget_remaining":
        if not filters["category"] or filters["category_mode"] == "exclude":
            state["mood"] = "curious"
            state["response"] = t(
                "Budget tracking only works per specific category — try 'how much food budget is left'.",
                "Per specific category lang ang budget tracking — subukan ang 'magkano pa ang food budget ko'.",
            )
            return state
        limit_amt = get_budget(state["user_id"], filters["category"])
        if limit_amt is None:
            state["mood"] = "curious"
            state["response"] = t(
                f"You haven't set a budget for {filters['category']} yet.",
                f"Wala ka pang naka-set na budget para sa {filters['category']}.",
            )
            return state

        spent = get_month_spent(state["user_id"], filters["category"])
        # A real ₱0 budget (via zero_budget) means "everything spent is
        # over budget" — avoid a ZeroDivisionError and just report that
        # plainly instead of computing a percentage against zero.
        if limit_amt == 0:
            if spent > 0:
                state["mood"] = "alert"
                state["response"] = t(
                    f"Your {filters['category']} budget is set to ₱0 — "
                    f"₱{spent:.2f} spent this month is all over budget.",
                    f"Naka-set sa ₱0 ang {filters['category']} budget mo — "
                    f"₱{spent:.2f} ang nagastos ngayong buwan, kaya over budget lahat.",
                )
            else:
                state["response"] = t(
                    f"Your {filters['category']} budget is ₱0 and nothing's been spent yet.",
                    f"Naka-set sa ₱0 ang {filters['category']} budget mo at wala pang nagagastos.",
                )
            return state
        remaining = limit_amt - spent
        pct = spent / limit_amt
        state["mood"] = "alert" if remaining < 0 else "idle"

        factual = t(
            f"You're ₱{abs(remaining):.2f} over your {filters['category']} budget this month."
            if remaining < 0 else
            f"₱{remaining:.2f} left in your {filters['category']} budget this month (₱{spent:.2f} of ₱{limit_amt:.2f} used).",
            f"Over ka na ng ₱{abs(remaining):.2f} sa {filters['category']} budget mo ngayong buwan."
            if remaining < 0 else
            f"₱{remaining:.2f} ang natitira sa {filters['category']} budget mo ngayong buwan "
            f"(₱{spent:.2f} sa ₱{limit_amt:.2f} ang nagamit).",
        )

        tone = get_user_tone(state["user_id"])
        state["response"] = apply_budget_status_tone(factual, tone, pct)
        return state

    if filters["query_type"] == "list_transactions":
        result = query_transactions(
            user_id=state["user_id"], category=filters["category"], category_mode=filters["category_mode"],
            start_date=filters["start_date"], end_date=filters["end_date"], limit=filters["limit"],
            item_hint=filters["item_hint"],
        )
        if result["count"] == 0:
            state["mood"] = "curious"
            state["response"] = t(
                f"No transactions found for {category_label} in that period. "
                "Try a wider date range, or check your categories with 'what categories do I have?'",
                f"Walang nahanap na transactions para sa {category_label} sa period na iyon. "
                "Subukan ang mas mahabang date range, o i-check ang mga category mo.",
            )
            return state
        lines = [f"- {t['item']}: ₱{t['amount']:.2f} ({t['category']}, {t['tx_timestamp'][:16]})" for t in result["transactions"]]
        state["response"] = t(
            f"Your {category_label} transactions:",
            f"Mga {category_label} transaction mo:",
        ) + "\n" + "\n".join(lines)
        return state

    result = query_transactions(
        user_id=state["user_id"], category=filters["category"], category_mode=filters["category_mode"],
        start_date=filters["start_date"], end_date=filters["end_date"], item_hint=filters["item_hint"],
    )
    if result["count"] == 0:
        state["mood"] = "curious"
        state["response"] = t(
            f"No transactions found for {category_label} in that period. "
            "Try a wider date range, or ask about a different category.",
            f"Walang nahanap na transactions para sa {category_label} sa period na iyon. "
            "Subukan ang mas mahabang date range, o magtanong tungkol sa ibang category.",
        )
        return state
    state["response"] = t(
        f"You spent ₱{result['total']:.2f} across {result['count']} transaction(s) in {category_label}.",
        f"Nagastos mo ang ₱{result['total']:.2f} sa {result['count']} transaction(s) sa {category_label}.",
    )
    return state


def clarify_node(state: AgentState) -> AgentState:
    """Ask one clarifying question instead of guessing at an ambiguous action."""
    state["mood"] = "curious"
    state["response"] = state["message"]
    return state


def fallback_reply_node(state: AgentState) -> AgentState:
    """Advisor answers: advice questions ("should I buy X?"), greetings and
    general chat. Planner picks language, personal-data need, and search queries;
    tools run server-side; answer uses the snapshot + LIVE WEB RESULTS."""
    from app.services import activity

    state["mood"] = "curious"
    tone = get_user_tone(state["user_id"])
    context = ""
    web_block = ""
    try:
        from agent import planner, tools

        plan = state.get("plan")
        if not isinstance(plan, dict):
            plan = planner.plan_or_fallback(state["message"], state.get("history"))
        queries = list(plan.get("search_queries") or [])
        language = str(plan.get("language") or "english")
        activity.step(
            "plan",
            "Planned response",
            f"{language} · {', '.join(queries) or 'no web'}"[:90],
            "running",
        )
        rec = activity.get()
        if queries and rec is not None:
            rec.search_started(queries)
        result = tools.run_plan_tools(state["user_id"], plan)
        context = str(result.get("context") or "")
        if language in ("filipino", "taglish"):
            note = (
                f"REPLY LANGUAGE: {language}. Answer in natural Filipino/Taglish, "
                "not plain English."
            )
            context = f"{context}\n\n{note}".strip() if context else note
        web_block = str(result.get("web_text") or "")
        sources = list(result.get("sources") or [])
        tools_used = list(result.get("tools_used") or [])
        plan_detail = f"{language} · {', '.join(tools_used) or 'no tools'}"
        if plan.get("fallback"):
            plan_detail += " · keyword fallback"
        activity.step("plan", "Planned response", plan_detail[:90], "done")
        if queries:
            activity.add_sources(sources)
            if web_block:
                if rec is not None:
                    rec.search_done("done", f"{len(sources)} sources" if sources else "live lookup")
                logger.info(
                    "advisor web lookup ok: queries=%r chars=%d sources=%d",
                    queries[:2],
                    len(web_block),
                    len(sources),
                )
            else:
                if rec is not None:
                    rec.search_done("done", "no results")
                logger.warning("advisor web lookup empty: queries=%r", queries[:2])
                context += (
                    "\n\nWEB LOOKUP: tried just now but found no usable results. If the answer depends on "
                    "current/live facts, say plainly you could not check online right now and why you "
                    "cannot confirm it; do not guess current prices, rates, or news."
                )
        logger.info(
            "assistant plan: language=%s personal=%s tools=%s queries=%d fallback=%s",
            language,
            bool(plan.get("needs_personal_data")),
            ",".join(tools_used) or "none",
            len(queries),
            bool(plan.get("fallback")),
        )
    except Exception as e:
        activity.step("plan", "Planning failed", "using knowledge only", "error")
        logger.exception(f"planner/tools failed before advisor: {e}")
    activity.step("answer", "Writing answer", "direct + concise", "running")
    try:
        state["response"] = generate_fallback_reply(
            state["message"],
            tone,
            state.get("history"),
            context=context,
            live_web=web_block,
        )
        activity.step("answer", "Wrote answer", "", "done")
    except Exception as e:
        activity.step("answer", "Writing answer", "failed", "error")
        try:
            from app.services.errors import classify_error

            kind = classify_error(e)
        except Exception:
            kind = "unknown"
        logger.exception(f"advisor reply failed ({kind}): {e}")
        state["response"] = (
            "Couldn't reach the advisor just now. Try again in a moment - "
            "or log something like 'coffee 150 gcash'."
        )
    return state


def wallet_action_node(state: AgentState) -> AgentState:
    """Runs one or more wallet commands in order (create, rename, set
    balance, empty, add/take, transfer). Keeps the wallet touched by each
    clause as focus for follow-ups like “make the value 39.36” or “empty it”."""
    from app.services import wallet_actions

    focus = str(state.get("focus_wallet") or "")
    replies: list[str] = []
    changed = False
    failure_alert = False
    failure_soft = False
    asked = False
    for clause in wallet_actions.split_clauses(state["message"]):
        reply, did_change, touched = wallet_actions.run_wallet_command(
            state["user_id"], clause, focus=focus
        )
        if touched:
            focus = touched
        if did_change:
            changed = True
        text = reply.strip()
        if not text:
            text = f"Not done: “{clause}”. Not a wallet change I know."
            failure_soft = True
        elif "only has" in text.lower() or "can't " in text.lower():
            failure_alert = True
        elif text.lower().startswith(("couldn't", "not done", "no wallet")):
            failure_soft = True
        elif text.endswith("?") or text.lower().startswith(("what ", "how ", "from ", "to ", "rename ", "name ")):
            asked = True
        replies.append(text)
    state["focus_wallet"] = focus
    state["wallet_changed"] = bool(state.get("wallet_changed")) or changed
    if failure_alert:
        state["mood"] = "alert"
    elif failure_soft:
        state["mood"] = "oops"
    elif changed:
        state["mood"] = "happy"
    elif asked:
        state["mood"] = "curious"
    else:
        state["mood"] = "idle"
    state["response"] = (
        "\n".join(replies)
        if replies
        else "No wallet change there. Try “set Gcash to 500”."
    )
    return state


def _sync_profile_category_limit(user_id: str, category: str, limit_amount: float) -> None:
    """Keep user_profiles.categories[].monthly_limit in step with budgets table."""
    if not user_id or not category:
        return
    try:
        from sqlalchemy import text

        from app.services.db_backend import get_engine

        target = html.unescape(str(category)).strip().lower()
        with get_engine().begin() as conn:
            row = conn.execute(
                text("SELECT data FROM user_profiles WHERE user_id = :uid"),
                {"uid": user_id},
            ).first()
            if not row or row[0] is None:
                return
            data = row[0]
            if isinstance(data, str):
                data = json.loads(data)
            if not isinstance(data, dict):
                return
            cats = data.get("categories")
            if not isinstance(cats, list):
                return
            changed = False
            for c in cats:
                if not isinstance(c, dict):
                    continue
                name = html.unescape(str(c.get("name") or "")).strip().lower()
                if name == target:
                    c["monthly_limit"] = float(limit_amount)
                    changed = True
            if not changed:
                return
            payload = json.dumps(data)
            if conn.dialect.name == "postgresql":
                conn.execute(
                    text(
                        "UPDATE user_profiles SET data = CAST(:data AS jsonb), "
                        "updated_at = now() WHERE user_id = :uid"
                    ),
                    {"uid": user_id, "data": payload},
                )
            else:
                conn.execute(
                    text(
                        "UPDATE user_profiles SET data = :data, "
                        "updated_at = CURRENT_TIMESTAMP WHERE user_id = :uid"
                    ),
                    {"uid": user_id, "data": payload},
                )
    except Exception as exc:
        logger.warning("profile budget sync failed: %s", exc)


def budget_action_node(state: AgentState) -> AgentState:
    """Handles set_budget / zero_budget / delete_budget actions. All three
    route here — extract_budget_action determines which one actually
    happens, since the user's wording (not the decomposer's label alone)
    is the most reliable signal for set vs. zero vs. delete."""
    from llm.budget_extraction import extract_budget_action, parse_budget_set
    from db.models import set_budget, zero_budget, delete_budget

    parsed = parse_budget_set(state["message"]) or extract_budget_action(
        state["message"], state.get("history")
    )
    if parsed is None:
        state["mood"] = "oops"
        state["response"] = (
            "I couldn't figure out the budget action — try 'set food budget "
            "to 3000', 'remove my food budget', or 'delete my food budget'."
        )
        return state
    state["mood"] = "happy"

    category = resolve_category(state["user_id"], parsed["category_hint"])
    action = parsed["action"]

    if action == "delete":
        deleted = delete_budget(state["user_id"], category)
        _sync_profile_category_limit(state["user_id"], category, 0.0)
        state["response"] = (
            f"Deleted your {category} budget."
            if deleted else
            f"You didn't have a budget set for {category}."
        )
    elif action == "zero":
        zero_budget(state["user_id"], category)
        _sync_profile_category_limit(state["user_id"], category, 0.0)
        state["response"] = f"{category} budget cleared — set to ₱0."
    else:  # set
        set_budget(state["user_id"], category, parsed["limit_amount"])
        _sync_profile_category_limit(state["user_id"], category, parsed["limit_amount"])
        state["response"] = f"Budget set: {category} — ₱{parsed['limit_amount']:.2f}/month"

    state["budget_action"] = action
    state["category"] = category
    return state


def edit_transaction_node(state: AgentState) -> AgentState:
    from llm.edit_extraction import extract_edit
    from db.models import find_best_match_transaction

    parsed = extract_edit(state["message"], state.get("history"))
    if parsed is None:
        state["mood"] = "curious"
        state["response"] = "Which transaction should I change? Mention the item or amount, e.g. 'change coffee to ₱150' or 'delete the coffee'."
        return state

    if parsed["action"] == "update" and parsed["new_amount"] is None and parsed["new_category"] is None:
        state["mood"] = "curious"
        state["response"] = "What should I change it to? e.g. 'change coffee to ₱150' or 'delete that'."
        return state

    candidates = find_best_match_transaction(state["user_id"], parsed["item_hint"], limit=1)
    if not candidates:
        state["mood"] = "oops"
        state["response"] = (
            "I couldn't find a matching transaction. Try naming the item more "
            "specifically, e.g. 'change the coffee from yesterday to 150'."
        )
        return state

    match = candidates[0]
    state["mood"] = "curious"
    new_category = None
    if parsed.get("new_category"):
        from app.services.category_resolution import resolve_category

        new_category = resolve_category(state["user_id"], parsed["new_category"])

    if parsed["action"] == "delete":
        state["pending_edit"] = {"action": "delete", "transaction_id": match["id"]}
        state["response"] = (
            f"Delete this one — {match['item']} (₱{match['amount']:.2f}, {match['category']}) "
            f"on {match['tx_timestamp'][:16]}? Reply 'yes' to confirm."
        )
        return state

    state["pending_edit"] = {
        "action": "update",
        "transaction_id": match["id"],
        "new_amount": parsed["new_amount"],
        "new_category": new_category,
    }
    changes = []
    if parsed["new_amount"]:
        changes.append(f"amount to ₱{parsed['new_amount']:.2f}")
    if new_category:
        changes.append(f"category to {new_category}")
    state["response"] = (
        f"Did you mean this one — {match['item']} (₱{match['amount']:.2f}, {match['category']}) "
        f"on {match['tx_timestamp'][:16]}? I'll change {' and '.join(changes)}. Reply 'yes' to confirm."
    )
    return state


def confirm_edit_node(state: AgentState) -> AgentState:
    from db.models import update_transaction, delete_transaction
    edit = state.get("pending_edit")
    if not edit:
        state["response"] = "There's no pending edit to confirm."
        return state
    if edit.get("action") == "delete":
        ok = delete_transaction(edit["transaction_id"], user_id=state["user_id"])
        state["response"] = "Deleted!" if ok else "I couldn't find that transaction anymore."
    else:
        ok = update_transaction(
            edit["transaction_id"],
            user_id=state["user_id"],
            amount=edit["new_amount"],
            category=edit["new_category"],
        )
        state["response"] = "Updated!" if ok else "I couldn't find that transaction anymore."
    state["mood"] = "happy" if ok else "oops"
    state["pending_edit"] = None
    return state


def await_conversion_node(state: AgentState) -> AgentState:
    return state  # response already set in log_transaction_node

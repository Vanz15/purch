"""Chat API — ports ChatState.send_message (and friends) to HTTP.

Statelessness (Option A from the plan): the client round-trips the
pending conversational state (`pending_edit`, `pending_conversion`,
`pending_wallet`, `wallet_choices`, `awaiting_wallet`) in the request
and receives it back in the response. No server-side session store.

Branch order in `send_message` is load-bearing and MUST stay:
  1. Wallet-selection gate (hard block)
  2. Debt/lent intent
  3. Wallet balance question
  4. Pending currency conversion reply
  5. Pending edit confirmation
  6. Full agent round-trip (fallback)
"""
import asyncio
import json
import logging
import os
import time

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.deps import get_current_user_id
from app.services import activity
from app.services import bootstrap as backend
from app.services import rate_limit, wallet_backend, wallet_intent
from app.services.errors import safe_banner_message, safe_error_message
from app.routers.analytics import _cache, _cache_times

logger = logging.getLogger("purch.chat")


def _invalidate_analytics_cache(user_id: str):
    """Clear analytics cache entries for a user after a DB write."""
    stale_keys = [k for k in _cache if k[0] == user_id]
    for k in stale_keys:
        _cache.pop(k, None)
        _cache_times.pop(k, None)


router = APIRouter(prefix="/api/chat", tags=["chat"])

# Recent successful chat responses keyed by (user_id, client_request_id).
# Retries of the same request return the same answer instead of writing twice.
_REPLY_TTL_SECONDS = 600
_REPLY_CACHE_MAX = 500
_reply_cache: dict[tuple[str, str], tuple[float, dict]] = {}


def _cached_reply(user_id: str, request_id: str | None) -> dict | None:
    if not request_id:
        return None
    key = (user_id, request_id)
    entry = _reply_cache.get(key)
    if entry is None:
        return None
    stored_at, payload = entry
    if time.monotonic() - stored_at > _REPLY_TTL_SECONDS:
        _reply_cache.pop(key, None)
        return None
    return payload


def _store_reply(user_id: str, request_id: str | None, payload: dict) -> None:
    if not request_id:
        return
    now = time.monotonic()
    if len(_reply_cache) >= _REPLY_CACHE_MAX:
        expired = [k for k, (ts, _) in _reply_cache.items() if now - ts > _REPLY_TTL_SECONDS]
        for k in expired:
            _reply_cache.pop(k, None)
        if len(_reply_cache) >= _REPLY_CACHE_MAX:
            _reply_cache.pop(next(iter(_reply_cache)), None)
    _reply_cache[(user_id, request_id)] = (now, payload)


PROMPT_CHIPS: list[str] = [
    "milk tea 85 gcash",
    "grab ride 240 cash",
    "borrowed 250 from Aivann",
    "lent 300 to Maria",
    "how much this week?",
    "set food budget to 3000",
]


# --------------------------------------------------------------------------- #
# Request / response models
# --------------------------------------------------------------------------- #
class ChatRequest(BaseModel):
    message: str
    # Recent chat turns, oldest first: [{"role": "user"|"assistant", "content": "..."}]
    history: list[dict] = []
    # Client-generated id reused across retries so a write is not repeated.
    client_request_id: str | None = None
    # Turns already in the active chat thread; full threads must start a new chat.
    thread_turn_count: int = 0
    pending_edit: dict | None = None
    pending_conversion: dict | None = None
    pending_wallet: dict | None = None
    wallet_choices: list[dict] | None = None
    awaiting_wallet: bool = False
    # When True, force the "pick a wallet" gate when wallets exist.
    # When False (no Debit wallets / guest without wallets) the backend
    # defaults the purchase to a Cash wallet instead of blocking on a choice.
    require_wallet: bool = True


class WalletChoice(BaseModel):
    id: int
    name: str
    wallet_type: str
    balance_display: str


class ChatResponse(BaseModel):
    response: str
    meta: str = ""
    alert: str = ""  # "" | "warning" | "danger"
    pending_edit: dict | None = None
    pending_conversion: dict | None = None
    pending_wallet: dict | None = None
    wallet_choices: list[WalletChoice] = []
    awaiting_wallet: bool = False
    # AI-ask rate limit state after this request (see app.services.rate_limit).
    usage: dict | None = None
    # Mascot expression: idle | curious | happy | alert | oops.
    mood: str = "idle"
    # Clickable sources used for this answer (live data, macro, news, official refs).
    sources: list[dict] = []
    # Honest activity trace: status, duration_ms, steps, queries, search_status.
    trace: dict | None = None


class ChooseWalletRequest(BaseModel):
    wallet_id: int
    pending_wallet: dict | None = None


# --------------------------------------------------------------------------- #
# Helpers (ported from ChatState private methods)
# --------------------------------------------------------------------------- #
def _now_str() -> str:
    from app.services.time_utils import now_display

    return now_display("")


def _wallet_selection_required(req: ChatRequest) -> bool:
    return bool(
        req.pending_wallet
        or req.wallet_choices
        or req.awaiting_wallet
    )


def _wallet_choice_payload(wallets: list[dict]) -> list[WalletChoice]:
    return [
        WalletChoice(
            id=int(w["id"]),
            name=str(w["name"]),
            wallet_type=str(w["wallet_type"]),
            balance_display=wallet_backend.money(w["balance"]),
        )
        for w in wallets
    ]


def _build_prompt_chips(user_id: str) -> list[str]:
    wallets = wallet_backend.list_wallets(user_id) if wallet_backend.available() else []
    names = [
        str(w["name"])
        for w in wallet_backend.consumable_wallets(wallets)
        if str(w["name"]).strip()
    ]
    chips: list[str] = []
    if names:
        first = names[0]
        second = names[1] if len(names) > 1 else first
        chips.append(f"milk tea 85 {first}")
        chips.append(f"grab ride 240 {second}")
        chips.append(f"how much is left in {first}?")
    else:
        chips.append("milk tea 85 gcash")
        chips.append("grab ride 240 cash")
        chips.append("how much this week?")
    chips.append("borrowed 250 from Aivann")
    chips.append("lent 300 to Maria")
    chips.append("set food budget to 3000")
    return chips


def _wallet_query_reply(user_id: str, prompt: str, ctx) -> str:
    if ctx.pending_conversion or ctx.pending_edit:
        return ""
    low = prompt.lower().strip()
    if not low:
        return ""
    wallets = wallet_backend.list_wallets(user_id) if wallet_backend.available() else []
    if not wallets:
        return ""

    wallet_words = ["wallet", "wallets", "allowance", "balance", "funds"]
    for keywords in wallet_backend.TYPE_KEYWORDS.values():
        wallet_words.extend(keywords)
    wallet_words.extend(w["name"].lower() for w in wallets)
    if not any(word and word in low for word in wallet_words):
        return ""

    question_markers = (
        "how much", "how many", "left", "remaining", "balance", "allowance",
        "show", "list", "what's in", "whats in", "do i have", "available", "?",
    )
    if not any(marker in low for marker in question_markers):
        return ""

    try:
        from app.services import wallet_llm

        parsed = wallet_llm.extract_wallet_query(prompt)
    except Exception as e:
        logger.exception(f"wallet query classification failed: {e}")
        parsed = {"is_wallet_question": True, "wallet_hint": "", "query_type": "list"}

    if not parsed.get("is_wallet_question"):
        return ""

    hint = str(parsed.get("wallet_hint") or "")
    match = wallet_backend.match_wallet(wallets, hint) or wallet_backend.detect_wallet_in_text(
        wallets, prompt
    )
    if match and parsed.get("query_type") != "list":
        amount = wallet_backend.money(match["balance"])
        if match["wallet_type"] in ("Debt", "Loan"):
            return (
                f"{match['name']} ({match['wallet_type']}) is at "
                f"₱{amount} outstanding."
            )
        return (
            f"{match['name']} ({match['wallet_type']}) has ₱{amount} "
            "available right now."
        )

    lines = [
        f"- {w['name']} ({w['wallet_type']}): "
        f"₱{wallet_backend.money(w['balance'])}"
        for w in wallets
    ]
    totals = wallet_backend.summary(wallets)
    return (
        "Here's where your money sits:\n"
        + "\n".join(lines)
        + f"\n\nSpendable total: ₱{wallet_backend.money(totals['assets'])}"
    )


def _debt_intent_reply(user_id: str, prompt: str) -> str:
    if not wallet_backend.available():
        return ""
    parsed = wallet_intent.parse_debt_message(prompt)
    if parsed is None:
        return ""

    direction = str(parsed["direction"])
    amount = float(parsed["amount"] or 0)
    person = str(parsed["person"] or "")

    if not person or amount <= 0:
        try:
            from app.services import wallet_llm

            details = wallet_llm.extract_debt_details(prompt)
        except Exception as e:
            logger.exception(f"debt detail fallback failed: {e}")
            details = {}
        if details.get("is_debt_message"):
            if not person:
                person = str(details.get("person") or "")
            if amount <= 0:
                amount = float(details.get("amount") or 0)
            llm_direction = str(details.get("direction") or "none")
            if llm_direction in ("borrowed", "lent"):
                direction = llm_direction

    label = wallet_intent.label_for(direction)
    if amount <= 0:
        who = (
            f" from {person}"
            if direction == "borrowed" and person
            else (f" to {person}" if person else "")
        )
        example = person or ("Aivann" if direction == "borrowed" else "Maria")
        preposition = "from" if direction == "borrowed" else "to"
        return (
            f"How much did you {label.lower()}{who}? Say something like "
            f"'{label.lower()} 250 {preposition} {example}' and I'll "
            "track it in a wallet for you."
        )

    if not wallet_backend.available():
        return (
            "I couldn't reach your wallets just now, so I didn't record "
            "that. Please try again in a moment."
        )

    wallet_type = wallet_intent.wallet_type_for(direction)
    wallet_name = person or wallet_intent.default_name_for(direction)
    description = wallet_intent.ledger_description(direction, person)

    try:
        wallet = wallet_backend.upsert_debt_wallet(
            user_id, wallet_name, wallet_type, amount, description
        )
    except Exception as e:
        logger.exception(f"debt wallet upsert failed: {e}")
        wallet = None

    if wallet is None:
        return (
            f"I couldn't save that {label.lower()} amount to a wallet "
            "just now. Please try again in a moment."
        )

    balance = wallet_backend.money(wallet["balance"])
    moved = wallet_backend.money(amount)
    created_note = (
        " New wallet made for it."
        if wallet.get("created")
        else ""
    )
    if direction == "lent":
        who = f" to {person}" if person else ""
        return (
            f"Lent ₱{moved}{who}. Tracked in “{wallet['name']}”.{created_note} "
            f"Owed to you: ₱{balance}."
        )
    who = f" from {person}" if person else ""
    return (
        f"Borrowed ₱{moved}{who}. Tracked in “{wallet['name']}”.{created_note} "
        f"You owe: ₱{balance}."
    )


def _handle_pending_conversion(prompt: str, user_id: str) -> tuple[str, str, bool] | None:
    conv = backend.__dict__.get("_pending_conversion")
    # We use the request-scoped pending_conversion, passed in via ctx; see route.
    return None  # replaced by route-level logic


def _set_transaction_wallet(user_id: str, tx_id: int, wallet_name: str) -> None:
    """Persist the chosen wallet name on a transaction so Log shows it."""
    if not tx_id or not wallet_name:
        return
    try:
        from sqlalchemy import text as sa_text

        from app.services.db_backend import get_engine

        with get_engine().begin() as conn:
            conn.execute(
                sa_text("UPDATE transactions SET wallet = :wallet WHERE id = :id AND user_id = :uid"),
                {"wallet": wallet_name, "id": int(tx_id), "uid": user_id},
            )
    except Exception as e:
        logger.warning(f"could not save wallet on transaction {tx_id}: {e}")


def _apply_wallet_for_tx(user_id: str, tx: dict, segment: str) -> str:
    """Detect wallet from a single segment and apply it to the transaction."""
    if not tx:
        return ""
    wallets = wallet_backend.list_wallets(user_id) if wallet_backend.available() else []
    if not wallets:
        return ""

    amount = float(tx.get("amount") or 0)
    item = str(tx.get("item") or "purchase")
    tx_id = int(tx.get("transaction_id") or 0)
    tx_type = str(tx.get("transaction_type") or "purchase")

    match = wallet_backend.detect_wallet_in_text(wallets, segment)
    if match is None:
        try:
            from app.services import wallet_llm
            hint = wallet_llm.extract_wallet_reference(segment)
        except Exception as e:
            logger.exception(f"wallet reference lookup failed: {e}")
            hint = ""
        if hint:
            match = wallet_backend.match_wallet(wallets, hint)

    if match is not None:
        updated = wallet_backend.apply_transaction(
            user_id, int(match["id"]), amount, item, tx_id or None, tx_type
        )
        if updated is not None:
            _set_transaction_wallet(user_id, tx_id, str(match["name"]))
            return wallet_backend.movement_note(updated, tx_type)

    return ""


def _apply_wallet_for_last_tx(user_id: str, prompt: str, tx: dict) -> str:
    if not tx:
        return ""
    wallets = wallet_backend.list_wallets(user_id) if wallet_backend.available() else []
    if not wallets:
        return ""

    amount = float(tx.get("amount") or 0)
    item = str(tx.get("item") or "purchase")
    tx_id = int(tx.get("transaction_id") or 0)
    tx_type = str(tx.get("transaction_type") or "purchase")

    match = wallet_backend.detect_wallet_in_text(wallets, prompt)
    if match is None:
        try:
            from app.services import wallet_llm

            hint = wallet_llm.extract_wallet_reference(prompt)
        except Exception as e:
            logger.exception(f"wallet reference lookup failed: {e}")
            hint = ""
        if hint:
            match = wallet_backend.match_wallet(wallets, hint)

    if match is not None:
        updated = wallet_backend.apply_transaction(
            user_id, int(match["id"]), amount, item, tx_id or None, tx_type
        )
        if updated is not None:
            _set_transaction_wallet(user_id, tx_id, str(match["name"]))
            return wallet_backend.movement_note(updated, tx_type)

    return ""  # caller parks the tx and returns wallet chips


def _default_cash_for_last_tx(user_id: str, tx: dict) -> str:
    """No wallet matched: log the purchase against a Cash wallet by default
    so balances stay meaningful, without forcing the user to pick one."""
    try:
        wallets = wallet_backend.list_wallets(user_id) if wallet_backend.available() else []
        cash = next(
            (w for w in wallets if str(w.get("wallet_type", "")).lower() == "cash"
             or str(w.get("name", "")).lower() == "cash"),
            None,
        )
        if cash is None:
            wid = wallet_backend.create_wallet(user_id, "Cash", "Cash", 0.0, "Default cash wallet")
        else:
            wid = cash["id"]
        tx_type = str(tx.get("transaction_type") or "purchase")
        updated = wallet_backend.apply_transaction(
            user_id, int(wid), float(tx.get("amount") or 0),
            str(tx.get("item") or "purchase"), int(tx.get("transaction_id") or 0) or None,
            tx_type,
        )
        if updated is not None:
            _set_transaction_wallet(
                user_id,
                int(tx.get("transaction_id") or 0),
                str(cash["name"]) if cash else "Cash",
            )
            return wallet_backend.movement_note(updated, tx_type)
    except Exception as e:
        logger.exception(f"default cash wallet failed: {e}")
    return "Logged with no wallet set up yet — add one anytime to track balances."


# --------------------------------------------------------------------------- #
# Routes
# --------------------------------------------------------------------------- #
class _Ctx:
    """Mutable per-request conversational context (replaces Reflex state)."""

    def __init__(self, req: ChatRequest):
        self.pending_edit = req.pending_edit
        self.pending_conversion = req.pending_conversion
        self.pending_wallet = req.pending_wallet
        self.wallet_choices = req.wallet_choices or []
        self.awaiting_wallet = req.awaiting_wallet


@router.post("", response_model=ChatResponse)
async def send_message(
    req: ChatRequest,
    background_tasks: BackgroundTasks = None,
    user_id: str = Depends(get_current_user_id),
):
    backend.bootstrap()
    backend.ensure_user(user_id)

    cached = _cached_reply(user_id, req.client_request_id)
    if cached is not None:
        payload = dict(cached)
        payload["usage"] = rate_limit.snapshot(user_id)
        return ChatResponse(**payload)

    from app.services import chat_store

    if req.thread_turn_count >= chat_store.MAX_TURNS:
        raise HTTPException(
            status_code=409,
            detail=(
                f"This chat reached {chat_store.MAX_TURNS} messages. "
                "Start a new chat to keep going."
            ),
        )

    rec = activity.get()
    if rec is None or rec.status != "running":
        rec = activity.new_recorder()
        activity.set_current(rec)
    activity.step("understand", "Read question", "", "running")

    # ---- Branch 1: wallet-selection HARD GATE -------------------------------
    if _wallet_selection_required(req):
        choices = req.wallet_choices or []
        if not choices:
            wallets = wallet_backend.list_wallets(user_id) if wallet_backend.available() else []
            choices = [
                c.model_dump() for c in _wallet_choice_payload(wallets)
            ]
        raise HTTPException(
            status_code=409,
            detail="Pick a wallet for your last purchase first — tap one of the wallet buttons above.",
        )

    prompt = (req.message or "").strip()
    if not prompt:
        raise HTTPException(status_code=400, detail="Type something first — even 'coffee 150' works.")
    started_at = time.perf_counter()

    # ---- AI ask rate limit: 50 per rolling 5 hours, 200 per rolling day ----
    allowed, usage = rate_limit.consume(user_id)
    if not allowed:
        raise HTTPException(status_code=429, detail=rate_limit.blocked_message(usage))

    ctx = _Ctx(req)
    result: dict = {}
    response_text = ""
    meta = ""
    fatal_error = False
    last_tx: dict = {}
    mood = ""

    try:
        has_llm_key = bool(
            (os.getenv("OPENCODE_API_KEY") or "").strip()
            or (os.getenv("GROQ_API_KEY") or "").strip()
        )
        if not has_llm_key and not ctx.pending_conversion and not ctx.pending_edit:
            raise RuntimeError("credentials unavailable")

        # ---- Branch 2: debt/lent intent (before generic extraction) ---------
        debt_answer = _debt_intent_reply(user_id, prompt)

        # ---- Branch 3: wallet balance question ------------------------------
        # Wallet MANAGEMENT (transfer / set / empty / create / rename) runs
        # through the agent as a wallet_action so it splits and sequences with
        # other requests in the same message.
        wallet_answer = (
            ""
            if debt_answer
            else _wallet_query_reply(user_id, prompt, ctx)
        )

        # ---- Branch 4: pending currency conversion --------------------------
        conv_reply = None
        if not (debt_answer or wallet_answer) and ctx.pending_conversion:
            conv = ctx.pending_conversion
            try:
                php_amount = float(str(prompt).strip().replace(",", ""))
            except ValueError:
                php_amount = 0.0
            if php_amount > 0:
                item = str(conv.get("item", ""))
                category = str(conv.get("category", "Other"))
                tx_id = backend.insert_transaction(user_id, prompt, item, php_amount, category)
                last_tx = {
                    "transaction_id": int(tx_id or 0),
                    "amount": php_amount,
                    "item": item,
                    "transaction_type": "purchase",
                }
                _invalidate_analytics_cache(user_id)
                response_text = f"Logged: {item} — ₱{php_amount:.2f} ({category})"
                meta = f"{category} • ₱{php_amount:.0f} • Today"
                ctx.pending_conversion = None
                conv_reply = (response_text, meta, False)

        if debt_answer:
            response_text = debt_answer
            if "Lent ₱" in debt_answer or "Borrowed ₱" in debt_answer:
                mood = "happy"
            elif debt_answer.lower().startswith("how much"):
                mood = "curious"
            else:
                mood = "oops"
        elif wallet_answer:
            response_text = wallet_answer
            mood = "idle"
        elif conv_reply is not None:
            response_text, meta, fatal_error = conv_reply
            mood = "happy"
        else:
            # ---- Branch 5: pending edit confirmation ------------------------
            edit_reply = None
            edit = ctx.pending_edit
            if edit and prompt.strip().lower() in ("yes", "y", "confirm", "yep", "sure"):
                try:
                    from app.services import money_movement

                    tx_id = int(edit.get("transaction_id", 0))
                    if edit.get("action") == "delete":
                        ok = money_movement.delete_record(user_id, tx_id)
                        _invalidate_analytics_cache(user_id)
                        ctx.pending_edit = None
                        edit_reply = ("Deleted." if ok else "I couldn't find that transaction anymore.", "", False)
                    else:
                        try:
                            money_movement.update_record(
                                user_id,
                                tx_id,
                                amount=float(edit["new_amount"]) if edit.get("new_amount") else None,
                                category=str(edit["new_category"]) if edit.get("new_category") else None,
                            )
                            ok = True
                        except money_movement.MoneyMovementError as mm_exc:
                            if mm_exc.status_code != 404:
                                raise
                            ok = False
                        _invalidate_analytics_cache(user_id)
                        ctx.pending_edit = None
                        edit_reply = ("Updated!" if ok else "I couldn't find that transaction anymore.", "", False)
                except Exception as e:
                    logger.exception(f"Edit confirm failed: {e}")
                    edit_reply = (safe_error_message(e), "", True)

            if edit_reply is not None:
                response_text, meta, fatal_error = edit_reply
                mood = "happy" if response_text.startswith(("Deleted.", "Updated!")) else "oops"
            else:
                # ---- Branch 6: full agent round-trip -----------------------
                agent_history = req.history or []
                if not agent_history:
                    try:
                        from app.services import chat_store

                        if chat_store.available():
                            agent_history = chat_store.latest_thread_messages(user_id, 8)
                    except Exception:
                        agent_history = []
                result = backend.run_agent(user_id, prompt, agent_history)
                response_text = result.get("response") or ""
                mood = str(result.get("mood") or "")
                if result.get("wallet_changed") or result.get("budget_action"):
                    _invalidate_analytics_cache(user_id)
                if result.get("pending_conversion"):
                    pc = result["pending_conversion"]
                    ctx.pending_conversion = {
                        "item": str(pc.get("item", "")),
                        "category": str(pc.get("category", "Other")),
                        "original_amount": float(pc.get("original_amount", 0) or 0),
                        "original_currency": str(pc.get("original_currency", "")),
                    }
                if result.get("pending_edit"):
                    pe = result["pending_edit"]
                    ctx.pending_edit = {
                        "action": str(pe.get("action", "update")),
                        "transaction_id": int(pe.get("transaction_id", 0) or 0),
                        "new_amount": float(pe.get("new_amount") or 0),
                        "new_category": str(pe.get("new_category") or ""),
                    }
                if (
                    result.get("transaction_id")
                    and result.get("category")
                    and result.get("amount") is not None
                ):
                    meta = f"{result['category']} • ₱{float(result['amount']):.0f} • Today"
                    last_tx = {
                        "transaction_id": int(result["transaction_id"] or 0),
                        "amount": float(result["amount"]),
                        "item": str(result.get("item") or "purchase"),
                        "category": str(result.get("category") or ""),
                        "transaction_type": str(result.get("transaction_type") or "purchase"),
                    }
    except Exception as e:
        logger.exception(f"send_message failed: {e}")
        response_text = safe_error_message(e)
        fatal_error = True

    if not response_text:
        response_text = safe_error_message(RuntimeError("empty response"))
        fatal_error = True

    # ---- Wallet linking: subtract from named wallet or park + offer chips --
    pending_wallet_resp = None
    awaiting_wallet = False
    wallet_choices: list[WalletChoice] = []
    if not fatal_error and result.get("transactions"):
        # Multi-action: process each logged transaction's wallet
        wallet_notes: list[str] = []
        remaining_txs: list[dict] = []
        for tx in result["transactions"]:
            if result.get("pending_conversion") or result.get("pending_edit"):
                break  # stop if a follow-up question is pending
            # If wallet was already auto-linked in nodes.py, skip re-detection
            if tx.get("wallet"):
                wallet_notes.append(
                    tx.get("wallet_note") or f"Logged against {tx['wallet']}."
                )
                continue
            try:
                wn = _apply_wallet_for_tx(user_id, tx, tx.get("raw_segment", prompt))
            except Exception as e:
                logger.exception(f"wallet linking failed for tx {tx.get('transaction_id')}: {e}")
                wn = ""
            if wn:
                wallet_notes.append(wn)
            else:
                remaining_txs.append(tx)
        if wallet_notes:
            response_text = f"{response_text}\n\n" + "\n\n".join(wallet_notes)
        if remaining_txs and not result.get("pending_conversion") and not result.get("pending_edit"):
            # Ask user to pick wallets for unmatched transactions
            wallets = wallet_backend.list_wallets(user_id) if wallet_backend.available() else []
            if wallets and remaining_txs:
                pending_wallet_resp = remaining_txs[0]
                wallet_choices = _wallet_choice_payload(wallets)
                awaiting_wallet = True
                response_text = (
                    f"{response_text}\n\n"
                    "Which wallet did this come from? Tap one below."
                )
            elif not wallets:
                for tx in remaining_txs:
                    wn = _default_cash_for_last_tx(user_id, tx)
                    wallet_notes.append(wn)
                if wallet_notes:
                    response_text = f"{response_text}\n\n" + "\n\n".join(wallet_notes)
    elif not fatal_error and last_tx:
        # Legacy single-tx path
        try:
            wallet_note = _apply_wallet_for_last_tx(user_id, prompt, last_tx)
        except Exception as e:
            logger.exception(f"wallet linking failed: {e}")
            wallet_note = ""
        if wallet_note:
            response_text = f"{response_text}\n\n{wallet_note}"
        else:
            wallets = wallet_backend.list_wallets(user_id) if wallet_backend.available() else []
            if not wallets:
                wallet_note = _default_cash_for_last_tx(user_id, last_tx)
                response_text = f"{response_text}\n\n{wallet_note}"
            elif not req.require_wallet:
                wallet_note = _default_cash_for_last_tx(user_id, last_tx)
                response_text = f"{response_text}\n\n{wallet_note}"
            else:
                pending_wallet_resp = {
                    "transaction_id": last_tx["transaction_id"],
                    "amount": last_tx["amount"],
                    "item": last_tx["item"],
                    "category": last_tx.get("category") or "",
                    "transaction_type": last_tx.get("transaction_type") or "purchase",
                }
                wallet_choices = _wallet_choice_payload(wallets)
                awaiting_wallet = True
                response_text = (
                    f"{response_text}\n\n"
                    "Which wallet did this come from? Tap one below."
                )

    # Mascot mood for this answer: errors droop, follow-up questions look
    # curious, pending wallet/edit/conversion asks look curious too.
    if fatal_error:
        mood = "oops"
    elif awaiting_wallet or ctx.pending_edit or ctx.pending_conversion:
        mood = "curious"
    elif mood not in ("idle", "curious", "happy", "alert", "oops"):
        if result.get("transactions") or result.get("wallet_changed"):
            mood = "happy"
        else:
            mood = "idle"

    alert = backend.classify_alert(response_text)
    rec.finish("error" if fatal_error else "done")
    snap = rec.snapshot()

    reply = ChatResponse(
        response=response_text,
        meta=meta,
        alert=alert,
        pending_edit=ctx.pending_edit,
        pending_conversion=ctx.pending_conversion,
        pending_wallet=pending_wallet_resp,
        wallet_choices=wallet_choices,
        awaiting_wallet=awaiting_wallet,
        usage=rate_limit.snapshot(user_id),
        mood=mood,
        sources=snap.get("sources") or [],
        trace=snap,
    )
    if not fatal_error:
        _store_reply(user_id, req.client_request_id, reply.model_dump())
    if background_tasks is not None and not fatal_error:
        try:
            from app.services import push_notifications

            impacted: set[str] = set()
            candidates = list(result.get("transactions") or [])
            if last_tx:
                candidates.append(last_tx)
            for tx in candidates:
                if (
                    str(tx.get("transaction_type") or "purchase") in ("purchase", "given", "lent")
                    and tx.get("category")
                ):
                    impacted.add(str(tx["category"]))
            for category in impacted:
                background_tasks.add_task(push_notifications.notify_budget_alert, user_id, category)
        except Exception:
            pass
    # Latency diagnostics (no user content): easy to grep in Render logs.
    logger.info("chat handled in %.2fs (mood=%s, error=%s)", time.perf_counter() - started_at, mood, fatal_error)
    return reply


@router.post("/stream")
async def send_message_stream(req: ChatRequest, user_id: str = Depends(get_current_user_id)):
    """NDJSON stream: trace snapshots while the agent works, then answer or error."""
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue = asyncio.Queue()

    def emit(snapshot: dict) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, {"type": "trace", "trace": snapshot})

    rec = activity.TraceRecorder(emit=emit)
    rec.step("understand", "Read question", "", "running")

    def worker() -> dict:
        token = activity.set_current(rec)
        bg = BackgroundTasks()
        try:
            try:
                reply = asyncio.run(send_message(req, bg, user_id))
                return {"kind": "answer", "answer": reply.model_dump()}
            except HTTPException as exc:
                return {"kind": "error", "detail": str(exc.detail), "status": exc.status_code}
            except Exception:
                logger.exception("stream chat failed")
                return {"kind": "error", "detail": "Something went wrong. Try again.", "status": 500}
            finally:
                try:
                    if bg.tasks:
                        asyncio.run(bg())
                except Exception:
                    pass
        finally:
            activity.reset_current(token)

    task = asyncio.create_task(asyncio.to_thread(worker))

    async def gen():
        while True:
            getter = asyncio.create_task(queue.get())
            done, _ = await asyncio.wait({getter, task}, return_when=asyncio.FIRST_COMPLETED)
            if getter in done:
                yield json.dumps(getter.result(), ensure_ascii=False) + "\n"
                continue
            getter.cancel()
            try:
                await getter
            except asyncio.CancelledError:
                pass
            while not queue.empty():
                yield json.dumps(queue.get_nowait(), ensure_ascii=False) + "\n"
            result = task.result()
            if result["kind"] == "answer":
                yield json.dumps({"type": "answer", "answer": result["answer"]}, ensure_ascii=False) + "\n"
            else:
                rec.finish("error")
                yield json.dumps(
                    {
                        "type": "error",
                        "detail": result.get("detail") or "Request failed. Try again.",
                        "status": result.get("status") or 500,
                    },
                    ensure_ascii=False,
                ) + "\n"
            break

    return StreamingResponse(
        gen(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.post("/choose-wallet", response_model=ChatResponse)
async def choose_wallet(req: ChooseWalletRequest, user_id: str = Depends(get_current_user_id)):
    backend.bootstrap()
    backend.ensure_user(user_id)
    pending = req.pending_wallet
    if not pending:
        return ChatResponse(response="")
    tx_type = str(pending.get("transaction_type") or "purchase")
    try:
        updated = wallet_backend.apply_transaction(
            user_id,
            int(req.wallet_id),
            float(pending.get("amount") or 0),
            pending.get("item") or "purchase",
            int(pending.get("transaction_id") or 0) or None,
            tx_type,
        )
    except Exception as e:
        logger.exception(f"wallet apply failed: {e}")
        updated = None

    if updated is None:
        wallets = wallet_backend.list_wallets(user_id) if wallet_backend.available() else []
        return ChatResponse(
            response="Couldn't update that wallet. Pick one again.",
            wallet_choices=_wallet_choice_payload(wallets),
            awaiting_wallet=True,
            pending_wallet=pending,
            mood="oops",
        )
    chosen = wallet_backend.get_wallet(user_id, int(req.wallet_id))
    if chosen:
        _set_transaction_wallet(user_id, int(pending.get("transaction_id") or 0), str(chosen["name"]))
    _invalidate_analytics_cache(user_id)
    # Restate what was logged so the answer after picking a wallet is complete.
    item = str(pending.get("item") or "purchase")
    amount = float(pending.get("amount") or 0)
    category = str(pending.get("category") or "")
    verb = {
        "given": "Logged (given)",
        "received": "Logged (received)",
        "lent": "Logged (lent)",
        "borrowed": "Logged (borrowed)",
    }.get(tx_type, "Logged")
    cat_part = f" ({category})" if category else ""
    summary = f"{verb}: {item} — ₱{amount:.2f}{cat_part}"
    note = wallet_backend.movement_note(updated, tx_type)
    return ChatResponse(response=f"{summary}\n\n{note}", mood="happy")


@router.get("/usage")
async def chat_usage(user_id: str = Depends(get_current_user_id)):
    """Current AI ask usage for the signed-in user (not counted as an ask)."""
    return rate_limit.snapshot(user_id)


@router.get("/prompt-chips", response_model=list[str])
async def prompt_chips(user_id: str = Depends(get_current_user_id)):
    backend.bootstrap()
    backend.ensure_user(user_id)
    try:
        return _build_prompt_chips(user_id)
    except Exception as e:
        logger.exception(f"prompt chip refresh failed: {e}")
        return list(PROMPT_CHIPS)

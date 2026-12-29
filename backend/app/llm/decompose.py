import json
import logging

from llm.groq_client import get_client, THINKING_MODEL

logger = logging.getLogger("purch.decompose")

ACTION_TYPES = [
    "log_transaction",   # purchase, given, received, lent, borrowed
    "wallet_action",     # create/rename/set balance/empty/add/take/transfer
    "query_transactions",
    "set_budget",
    "zero_budget",
    "delete_budget",
    "edit_transaction",
    "advice",            # should I buy / can I afford / money advice
    "chat",              # greeting / small talk / no financial action
]

DECOMPOSE_TOOL = {
    "type": "function",
    "function": {
        "name": "decompose_message",
        "description": (
            "Break a user's message into an ORDERED list of one or more "
            "independent financial actions. Most messages contain exactly "
            "one action. Only split into multiple when the message clearly "
            "describes multiple distinct things to do, e.g. separated by "
            "'and', 'also', 'then', commas, or multiple sentences."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "actions": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "action_type": {
                                "type": "string",
                                "enum": ACTION_TYPES,
                            },
                            "raw_segment": {
                                "type": "string",
                                "description": (
                                    "The exact portion of the original message this "
                                    "action came from. Copy verbatim — do not "
                                    "paraphrase or summarize. A downstream extractor "
                                    "re-parses this text, so it must keep every "
                                    "number, name, and word the user actually used."
                                ),
                            },
                        },
                        "required": ["action_type", "raw_segment"],
                    },
                },
            },
            "required": ["actions"],
        },
    },
}

SYSTEM_PROMPT = """You split a chat message sent to a personal budget tracker
into an ordered list of one or more independent financial actions.

ACTION TYPES:
- log_transaction: ANY movement of money involving the user — not just
  shopping. This includes:
    * buying something ("fries 100 php", "bought a phone case for 350")
    * giving money away ("gave my mother allowance worth 200 pesos",
      "sent my brother 500", "tipped the driver 50")
    * receiving money ("got 1000 allowance from mom", "refunded 200 for
      the shoes", "received my salary of 15000")
    * lending or borrowing ("lent Jane 300", "borrowed 200 from dad")
  If money changed hands in ANY direction, this is log_transaction —
  even if nothing was "bought."
  Sending money to a person or shop ("send 500 to Maria", "pay 300 to
  Aling Nena") is log_transaction, NOT wallet_action.

- wallet_action: managing one of the user's OWN wallets/accounts:
  creating ("create a wallet called BDO with 5000"), renaming ("rename
  gcash to GCash"), setting a balance ("set Gcash to 2500", "reset
  Gcash to 0"), emptying ("empty my cash wallet"), adding or taking an
  amount ("add 500 to savings", "take 200 out of cash"), moving money
  between two own wallets ("transfer 500 from Gcash to BDO").
  A follow-up clause that continues a wallet action without naming the
  wallet ("then make the value 39.36 pesos", "then make it 500") is its
  own wallet_action so it can run in order.

- query_transactions: asking about past spending, budgets remaining, or
  transaction history ("how much did I spend on food", "food budget left",
  "show my last 5 transactions").

- set_budget: setting or changing a spending limit to a specific positive
  number ("set food budget to 3000", "budget for family is 2000").

- zero_budget: explicitly setting a budget limit to ZERO while keeping the
  budget entry around. Trigger words: "remove", "clear", "reset", "zero
  out" — WITHOUT the word "delete". Example: "remove my budget for
  Family" -> zero_budget.

- delete_budget: permanently deleting the budget entry itself. Trigger
  word: "delete" specifically. Example: "delete my budget for Family" ->
  delete_budget. If wording is genuinely ambiguous between zero_budget and
  delete_budget, prefer zero_budget — it is the less destructive,
  reversible action.

- edit_transaction: correcting or removing a PAST logged transaction
  ("actually that was 30 not 3", "delete that coffee purchase").

- advice: asking for an opinion, recommendation, or money advice, or whether to
  buy / afford something — even when it names an item and a price. Examples:
  "should I buy an iPhone for 50k?", "can I afford a 2k concert ticket?",
  "is this milk tea worth it?", "how do I save more each month?", "what do you
  think of this purchase?". These are NEVER log_transaction — the user has not
  bought anything yet, they are asking what to do. Advice may mention past
  spending, budgets, income, or goals; classify it as advice, not query.

- chat: greetings, thanks, small talk, personal statements/answers/narration with no financial action
  ("I am 23 years old", "my name is Aivan", "I had a rough day", "I'm answering your question", stories).
  NEVER log_transaction for personal facts or stories unless the user explicitly says money was spent,
  received, given, lent, or borrowed.

RULES:
0. Understand casual, messy, or mixed-language messages (English, Taglish,
   Filipino, typos, shorthand like "k" for thousand or "₱", missing
   punctuation). If recent conversation makes a short follow-up clear
   ("that one", "make it 150", "from my gcash"), use that context. If a
   financial request is genuinely unsupported (e.g. investing, recurring
   subscriptions, transfers to other people's bank accounts), classify it
   as `chat` so the reply can
   say plainly what Purch can't do and what it can do instead.
1. Most messages are ONE action. Only produce multiple actions when the
   message clearly names multiple distinct things to do — connected by
   "and", "also", "then", commas, or separate sentences.
2. Each action's raw_segment must be copied VERBATIM from the original
   message (not reworded) — it gets re-parsed by a specialized extractor
   downstream, so it must contain all the original wording and numbers.
3. Preserve the ORDER the user mentioned things in.
4. Do not invent actions that aren't in the message.
5. A single message describing one transaction and one instruction
   ("log coffee 100 then delete my family budget") is TWO actions, split
   at the natural boundary — do not merge them into one raw_segment.
6. If the user asks a question about whether they should buy/afford
   something, whether it is worth it, or asks for a recommendation or plan
   ("should I...", "can I afford...", "is it worth...", "what do you think",
   "how do I..."), classify it as `advice` — never log_transaction even when
   a price or item is mentioned. Use log_transaction only when the user says
   they bought, paid, received, gave, lent, or borrowed something (an action
   that already happened). When truly unsure between log_transaction and
   chat, prefer log_transaction if a past money movement with a concrete
   number is stated; otherwise chat.

EXAMPLES:

"gave my mother allowance worth 200 pesos"
-> [{"action_type": "log_transaction", "raw_segment": "gave my mother allowance worth 200 pesos"}]

"fries 100 php and coffee 150"
-> [{"action_type": "log_transaction", "raw_segment": "fries 100 php"},
    {"action_type": "log_transaction", "raw_segment": "coffee 150"}]

"log coffee 150, then delete my Family budget, then set Food budget to 3000"
-> [{"action_type": "log_transaction", "raw_segment": "log coffee 150"},
    {"action_type": "delete_budget", "raw_segment": "delete my Family budget"},
    {"action_type": "set_budget", "raw_segment": "set Food budget to 3000"}]

"reset Gcash to 0 then make the value 39.36 pesos. then set Gotyme to 1029.74"
-> [{"action_type": "wallet_action", "raw_segment": "reset Gcash to 0"},
    {"action_type": "wallet_action", "raw_segment": "make the value 39.36 pesos"},
    {"action_type": "wallet_action", "raw_segment": "set Gotyme to 1029.74"}]

"transfer 500 from Gcash to BDO and empty my cash wallet"
-> [{"action_type": "wallet_action", "raw_segment": "transfer 500 from Gcash to BDO"},
    {"action_type": "wallet_action", "raw_segment": "empty my cash wallet"}]

"log coffee 150 gcash and empty my cash wallet"
-> [{"action_type": "log_transaction", "raw_segment": "log coffee 150 gcash"},
    {"action_type": "wallet_action", "raw_segment": "empty my cash wallet"}]

"remove my budget for Family"
-> [{"action_type": "zero_budget", "raw_segment": "remove my budget for Family"}]

"delete my budget for Family"
-> [{"action_type": "delete_budget", "raw_segment": "delete my budget for Family"}]

"how much did I spend on food this week"
-> [{"action_type": "query_transactions", "raw_segment": "how much did I spend on food this week"}]

"should I buy an iPhone for 50k?"
-> [{"action_type": "advice", "raw_segment": "should I buy an iPhone for 50k?"}]

"can I afford a 2k concert ticket this weekend?"
-> [{"action_type": "advice", "raw_segment": "can I afford a 2k concert ticket this weekend?"}]

"how do I save more each month?"
-> [{"action_type": "advice", "raw_segment": "how do I save more each month?"}]

"hey how's it going"
-> [{"action_type": "chat", "raw_segment": "hey how's it going"}]

Always call decompose_message.
"""


from llm.context import user_content


def decompose_message(message: str, history: list[dict] | None = None) -> list[dict]:
    """Splits a raw message into an ordered list of {action_type, raw_segment}
    dicts. Falls back to a single 'chat' action on any classification
    failure so the caller always has at least one action to dispatch."""
    client = get_client()
    try:
        response = client.chat.completions.create(
            model=THINKING_MODEL,
            messages=[
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": user_content(message, history)},
            ],
            tools=[DECOMPOSE_TOOL],
            tool_choice={"type": "function", "function": {"name": "decompose_message"}},
        )
        tool_calls = response.choices[0].message.tool_calls
        if not tool_calls:
            return [{"action_type": "chat", "raw_segment": message}]

        args = json.loads(tool_calls[0].function.arguments)
        actions = args.get("actions") or []

        # Defensive filtering — drop malformed entries instead of crashing
        # the whole turn over one bad item.
        clean = []
        for a in actions:
            action_type = a.get("action_type")
            raw_segment = (a.get("raw_segment") or "").strip()
            if action_type in ACTION_TYPES and raw_segment:
                clean.append({"action_type": action_type, "raw_segment": raw_segment})

        if not clean:
            return [{"action_type": "chat", "raw_segment": message}]
        return clean
    except Exception as e:
        logger.exception(f"decompose_message failed, falling back to chat: {e}")
        return [{"action_type": "chat", "raw_segment": message}]

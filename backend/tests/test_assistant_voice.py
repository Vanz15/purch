"""The in-app AI assistant answers in terse caveman style: short, no filler,
no emoji, numbers and names exact."""
import os
import re
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))

import llm.tone as tone  # noqa: E402

EMOJI_RE = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u27BF\u2B50\u2705]")


class _FakeCompletions:
    def __init__(self):
        self.calls = []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content="Done."))]
        )


class _FakeClient:
    def __init__(self):
        self.completions = _FakeCompletions()
        self.chat = SimpleNamespace(completions=self.completions)


def test_llm_reply_prompts_ask_for_terse_caveman_voice(monkeypatch):
    fake = _FakeClient()
    monkeypatch.setattr(tone, "get_client", lambda: fake)

    tone.generate_comment("coffee", 150, "Food", "PHP", "bestie", "purchase")
    tone.generate_fallback_reply("hello there", "sarcastic", [])

    assert len(fake.completions.calls) == 2
    for call in fake.completions.calls:
        system = call["messages"][0]["content"].lower()
        assert "caveman" in system
        assert "no emoji" in system
        assert "short" in system
        # Stored tones must not bring back long chatty personas.
        assert "your personality is" not in system
        assert "2-3 sentences" not in system


def test_advisor_prompt_embeds_snapshot_and_advice_rules(monkeypatch):
    fake = _FakeClient()
    monkeypatch.setattr(tone, "get_client", lambda: fake)
    tone.generate_fallback_reply(
        "should I buy an iPhone for 50k?",
        "neutral",
        [],
        context="WALLETS: Gcash (Bank) ₱1,200.00.",
    )
    system = fake.completions.calls[0]["messages"][0]["content"]
    assert "WALLETS: Gcash (Bank) ₱1,200.00." in system
    assert "Pros and Cons" in system
    assert "follow-up question" in system
    assert "Never invent" in system
    assert "ADVISOR" in system.upper()


def test_advisor_puts_live_web_results_in_user_message(monkeypatch):
    fake = _FakeClient()
    monkeypatch.setattr(tone, "get_client", lambda: fake)
    tone.generate_fallback_reply(
        "what is the price of bitcoin right now",
        "neutral",
        [],
        context="SNAP",
        live_web="CRYPTO PRICE (live, fetched just now; source: coinpaprika.com): Bitcoin = $1.00; 24h +1.00%",
    )
    call = fake.completions.calls[-1]
    system = call["messages"][0]["content"]
    user_msg = call["messages"][1]["content"]
    assert "LIVE WEB RESULTS" in system
    assert "LIVE WEB RESULTS" in user_msg
    assert "CRYPTO PRICE (live, fetched just now; source: coinpaprika.com)" in user_msg
    # Live block must come after the current message so stale history loses.
    assert user_msg.index("what is the price of bitcoin right now") < user_msg.index("LIVE WEB RESULTS")


def test_advisor_uses_generous_timeout_and_token_budget(monkeypatch):
    fake = _FakeClient()
    monkeypatch.setattr(tone, "get_client", lambda: fake)
    tone.generate_fallback_reply("how can i break down 8205 into categories?", "neutral", [])
    call = fake.completions.calls[-1]
    assert call["timeout"] >= 40.0
    assert call["max_tokens"] >= 1500


def test_advisor_retries_once_when_first_reply_is_empty(monkeypatch):
    class _FlakyCompletions:
        def __init__(self):
            self.calls = 0

        def create(self, **kwargs):
            self.calls += 1
            if self.calls == 1:
                return SimpleNamespace(
                    choices=[SimpleNamespace(message=SimpleNamespace(content=None), finish_reason="length")]
                )
            return SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content="  Cold wallet safer.  "), finish_reason="stop")]
            )

    fake = SimpleNamespace(chat=SimpleNamespace(completions=_FlakyCompletions()))
    monkeypatch.setattr(tone, "get_client", lambda: fake)
    monkeypatch.setattr(tone.time, "sleep", lambda seconds: None)
    out = tone.generate_fallback_reply("how does bitcoin work?", "neutral", [])
    assert out == "Cold wallet safer."
    assert fake.chat.completions.calls == 2


def test_deterministic_replies_have_no_emoji(monkeypatch, tmp_path):
    from sqlalchemy import create_engine, text

    from app.services import wallet_actions, wallet_backend

    engine = create_engine(f"sqlite:///{tmp_path / 'voice.db'}", future=True)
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
            "INSERT INTO wallets (id, user_id, name, wallet_type, balance, is_archived, color) VALUES "
            "(1, 'alice', 'Gcash', 'Bank', 306.96, 0, ''), (2, 'alice', 'On Hand', 'Cash', 300, 0, '')"
        ))
    monkeypatch.setattr(wallet_backend, "_engine", lambda: engine)
    monkeypatch.setattr(wallet_backend, "_available_cache", None)

    replies = [
        wallet_actions.run_wallet_command("alice", "set Gcash to 39.36")[0],
        wallet_actions.run_wallet_command("alice", "empty Gcash")[0],
        wallet_backend.movement_note({"name": "On Hand", "balance": 201}, "purchase"),
    ]
    for reply in replies:
        assert not EMOJI_RE.search(reply), reply
    assert "Gcash" in replies[0] and "39.36" in replies[0]

    import agent.nodes as nodes  # noqa: E402

    monkeypatch.setattr(nodes, "get_user_tone", lambda uid: "neutral")
    monkeypatch.setattr(nodes, "generate_fallback_reply", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("llm down")))
    state = {"user_id": "alice", "message": "hello", "history": []}
    out = nodes.fallback_reply_node(state)["response"]
    assert not EMOJI_RE.search(out)
    assert len(out.split()) <= 30


def test_static_log_miss_reply_is_terse(monkeypatch):
    import agent.nodes as nodes  # noqa: E402

    state = {"user_id": "alice", "message": "hmm", "history": []}
    monkeypatch.setattr(nodes, "extract_transaction", lambda message, history=None: None)
    out = nodes.log_transaction_node(state)["response"]
    assert not EMOJI_RE.search(out)
    assert len(out.split()) <= 30
    assert "fries 100 php" in out

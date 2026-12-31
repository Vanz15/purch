"""Regression tests for prompt trimming: snapshot, prior results, current message, and web must survive."""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))


def _wrapped_client(content="ok"):
    captured = {}

    class _Completions:
        def create(self, **kwargs):
            captured["call"] = kwargs
            return SimpleNamespace(
                choices=[
                    SimpleNamespace(
                        finish_reason="stop",
                        message=SimpleNamespace(content=content),
                    )
                ]
            )

    fake = SimpleNamespace(chat=SimpleNamespace(completions=_Completions()))
    from app.services.groq_helper import _SafeClient

    return _SafeClient(fake), captured


def test_advisor_prompt_keeps_full_snapshot_through_safe_wrapper(monkeypatch):
    import llm.tone as tone

    wrapper, captured = _wrapped_client()
    monkeypatch.setattr(tone, "get_client", lambda: wrapper)
    snapshot = (
        "USER PROFILE: name VanzTest; age 23; monthly take-home \u20b118,500.00; "
        "emergency fund: \u20b130,000.00 saved of \u20b1100,000.00 target.\n"
        "RESULTS FROM EARLIER ACTIONS IN THIS SAME REPLY: "
        "[query_transactions] Total: \u20b12,461.00 across 9 transactions."
    )

    tone.generate_fallback_reply("what is my name?", "neutral", [], context=snapshot)
    system = captured["call"]["messages"][0]["content"]

    assert "name VanzTest" in system
    assert "monthly take-home \u20b118,500.00" in system
    assert "emergency fund: \u20b130,000.00 saved of \u20b1100,000.00 target" in system
    assert "Total: \u20b12,461.00 across 9 transactions." in system


def test_advisor_keeps_current_message_and_live_web_after_long_history(monkeypatch):
    import llm.tone as tone

    wrapper, captured = _wrapped_client()
    monkeypatch.setattr(tone, "get_client", lambda: wrapper)
    history = []
    for i in range(16):
        history.append({"role": "user", "content": f"old user turn {i} " + ("x" * 300)})
        history.append({"role": "assistant", "content": f"old answer {i} " + ("y" * 300)})

    tone.generate_fallback_reply(
        "what is my name?",
        "neutral",
        history,
        context="USER PROFILE: name VanzTest; age 23.",
        live_web="CRYPTO PRICE (live, fetched just now; source: coinpaprika.com): Bitcoin = $1.00",
    )
    user = captured["call"]["messages"][1]["content"]

    assert "what is my name?" in user
    assert "LIVE WEB RESULTS" in user
    assert "CRYPTO PRICE (live, fetched just now; source: coinpaprika.com)" in user
    assert "name VanzTest" in captured["call"]["messages"][0]["content"]


def test_profile_card_survives_malformed_paydays(monkeypatch):
    from app.services import advisor_context

    profile = {
        "display_name": "VanzTest",
        "age": 23,
        "monthly_income": 18500,
        "ef_current": 30000,
        "ef_target": 100000,
        "income_sources": [
            {"name": "Salary", "frequency": "semimonthly", "paydays": ["15th", "30th"], "payday": "15th"}
        ],
    }
    monkeypatch.setattr(advisor_context, "_load_profile", lambda uid: profile)
    monkeypatch.setattr(advisor_context, "_wallet_lines", lambda uid: [])
    monkeypatch.setattr(advisor_context, "_budget_lines", lambda uid: [])
    monkeypatch.setattr(advisor_context, "_spending_lines", lambda uid: [])

    card = advisor_context.profile_card("alice")
    assert "name VanzTest" in card
    assert "monthly take-home \u20b118,500.00" in card
    assert "paid twice a month" in card
    assert "emergency fund: \u20b130,000.00 saved of \u20b1100,000.00 target" in card

    snap = advisor_context.build_user_snapshot("alice")
    assert "PROFILE: name VanzTest" in snap
    assert "EMERGENCY FUND: \u20b130,000.00 saved of \u20b1100,000.00 target" in snap

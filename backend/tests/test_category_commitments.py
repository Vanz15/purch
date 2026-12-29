"""Commitments as categories + HTML entity cleanup for chat extraction."""
import json
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app")))


def test_resolve_category_matches_profile_commitment_and_unescapes(monkeypatch):
    from app.services import advisor_context, category_resolution as cr

    monkeypatch.setattr(cr, "get_user_categories", lambda uid: ["Food"])
    monkeypatch.setattr(
        advisor_context,
        "_load_profile",
        lambda uid: {
            "categories": [{"name": "Essentials"}],
            "commitments": [{"name": "Tithes & Offering", "kind": "giving"}],
        },
    )
    assert cr.resolve_category("alice", "Tithes &amp; Offering") == "Tithes & Offering"
    assert cr.resolve_category("alice", "tithes & offering") == "Tithes & Offering"
    assert cr.resolve_category("alice", "Essentials") == "Essentials"


def test_extract_transaction_unescapes_html_entities(monkeypatch):
    import llm.extraction as extraction

    args = {
        "transaction_type": "given",
        "item": "Tithes &amp; Offering",
        "amount": 1000,
        "category_hint": "Tithes &amp; Offering",
        "date_reference": None,
        "currency": "PHP",
    }
    fake = SimpleNamespace(
        chat=SimpleNamespace(
            completions=SimpleNamespace(
                create=lambda **k: SimpleNamespace(
                    choices=[
                        SimpleNamespace(
                            message=SimpleNamespace(
                                tool_calls=[
                                    SimpleNamespace(
                                        function=SimpleNamespace(arguments=json.dumps(args))
                                    )
                                ]
                            )
                        )
                    ]
                )
            )
        )
    )
    monkeypatch.setattr(extraction, "get_client", lambda: fake)
    out = extraction.extract_transaction("transferred 1000 as payment for my Tithes & Offering")
    assert out is not None
    assert out["item"] == "Tithes & Offering"
    assert out["category_hint"] == "Tithes & Offering"

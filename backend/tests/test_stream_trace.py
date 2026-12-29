"""Activity trace recorder + NDJSON streaming endpoint."""
import asyncio
import json

from app.services import activity


def test_trace_recorder_emits_snapshots_and_finishes():
    seen = []
    rec = activity.TraceRecorder(emit=seen.append)
    rec.step("understand", "Read question", "", "running")
    rec.step("understand", "Understood request", "advice", "done")
    rec.search_started("bitcoin price")
    rec.add_sources([{"title": "CoinPaprika", "url": "https://coinpaprika.com/"}])
    rec.search_done("done", "1 sources")
    rec.step("answer", "Writing answer", "", "running")
    rec.finish("done")
    snap = rec.snapshot()
    assert snap["status"] == "done"
    assert snap["duration_ms"] >= 0
    assert snap["queries"] == ["bitcoin price"]
    assert snap["sources"][0]["url"] == "https://coinpaprika.com/"
    assert snap["search_status"] == "done"
    assert all(s["status"] == "done" for s in snap["steps"])
    assert seen and seen[-1]["status"] == "done"


def test_chat_stream_emits_trace_then_answer(monkeypatch):
    import app.routers.chat as chat

    async def fake_send(req, bg, user_id):
        rec = activity.ensure()
        rec.step("understand", "Read question", "", "running")
        rec.step("understand", "Understood request", "advice", "done")
        rec.finish("done")
        return chat.ChatResponse(
            response="Hello",
            trace=rec.snapshot(),
            sources=[{"title": "Example", "url": "https://example.com"}],
        )

    monkeypatch.setattr(chat, "send_message", fake_send)

    async def collect():
        resp = await chat.send_message_stream(chat.ChatRequest(message="hi"), user_id="alice")
        chunks = []
        async for chunk in resp.body_iterator:
            chunks.append(chunk)
        return chunks

    chunks = asyncio.run(collect())
    events = [json.loads(c) for c in chunks if str(c).strip()]
    types = [e["type"] for e in events]
    assert "trace" in types
    assert types[-1] == "answer"
    assert events[-1]["answer"]["response"] == "Hello"
    assert events[-1]["answer"]["sources"][0]["url"] == "https://example.com"
    assert any(e["type"] == "trace" and e["trace"]["status"] == "done" for e in events)


def test_chat_stream_emits_error_event(monkeypatch):
    import app.routers.chat as chat
    from fastapi import HTTPException

    async def fake_send(req, bg, user_id):
        raise HTTPException(status_code=429, detail="Ask limit reached.")

    monkeypatch.setattr(chat, "send_message", fake_send)

    async def collect():
        resp = await chat.send_message_stream(chat.ChatRequest(message="hi"), user_id="alice")
        return [chunk async for chunk in resp.body_iterator]

    events = [json.loads(c) for c in asyncio.run(collect()) if str(c).strip()]
    assert events[-1]["type"] == "error"
    assert events[-1]["status"] == 429
    assert "Ask limit reached" in events[-1]["detail"]

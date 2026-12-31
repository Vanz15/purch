"""Shared recent-conversation formatting for LLM prompts."""

from __future__ import annotations

MAX_HISTORY_TURNS = 10
MAX_TURN_CHARS = 260
MAX_HISTORY_TOTAL_CHARS = 1400


def format_history(history: list[dict] | None, max_turns: int = MAX_HISTORY_TURNS) -> str:
    """Return a compact, bounded transcript of recent chat turns."""
    if not history:
        return ""
    # Keep the most recent lines that fit the budget, then restore oldest-first order.
    # This keeps the current message (appended later) and live web results from being cut.
    picked: list[str] = []
    used = 0
    for turn in reversed(history[-max_turns:]):
        if not isinstance(turn, dict):
            continue
        role = str(turn.get("role") or "").strip().lower()
        content = turn.get("content")
        if content is None:
            content = turn.get("text")
        text = " ".join(str(content or "").split())[:MAX_TURN_CHARS]
        if not text:
            continue
        speaker = "User" if role in ("user", "human") else "Assistant"
        line = f"{speaker}: {text}"
        if picked and used + len(line) + 1 > MAX_HISTORY_TOTAL_CHARS:
            break
        picked.append(line)
        used += len(line) + 1
    picked.reverse()
    return "\n".join(picked)


def user_content(message: str, history: list[dict] | None = None) -> str:
    """Prefix the current message with recent context when available."""
    context = format_history(history)
    if not context:
        return message
    return (
        "Recent conversation (oldest first; background context only):\n"
        f"{context}\n\n"
        "Current message (answer or act ONLY on this now; if it changes topic, ignore the earlier topic and never repeat an earlier answer):\n"
        f"{message}"
    )

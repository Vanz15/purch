import os
import uuid

from dotenv import load_dotenv

load_dotenv()

# Two models, two jobs:
# - THINKING_MODEL: structured extraction, classification, anything using
#   tool-calling where we need reliable, predictable JSON output.
# - CONVERSATION_MODEL: tone/personality responses, anything conversational
#   where natural language quality (especially multilingual Taglish) matters
#   more than raw extraction precision.
#
# Primary provider: OpenCode Go (your OpenCode subscription) via its
# OpenAI-compatible endpoint. GROQ_API_KEY stays supported as a fallback.
_OPENCODE_DEFAULT_BASE_URL = "https://opencode.ai/inference/go/v1"
_OPENCODE_DEFAULT_MODEL = "deepseek-v4.1-flash"
_OPENCODE_SESSION = f"purch-{uuid.uuid4().hex}"

_USE_OPENCODE = bool((os.getenv("OPENCODE_API_KEY") or "").strip())
_CUSTOM_MODEL = (os.getenv("LLM_MODEL") or "").strip()

THINKING_MODEL = _CUSTOM_MODEL or (
    _OPENCODE_DEFAULT_MODEL if _USE_OPENCODE else "openai/gpt-oss-120b"
)
CONVERSATION_MODEL = _CUSTOM_MODEL or (
    _OPENCODE_DEFAULT_MODEL if _USE_OPENCODE else "llama-3.3-70b-versatile"
)

_client = None


def provider_name() -> str:
    """Which LLM provider this process will use: opencode | groq | none."""
    if (os.getenv("OPENCODE_API_KEY") or "").strip():
        return "opencode"
    if (os.getenv("GROQ_API_KEY") or "").strip():
        return "groq"
    return "none"


def has_api_key() -> bool:
    return bool(
        (os.getenv("OPENCODE_API_KEY") or "").strip()
        or (os.getenv("GROQ_API_KEY") or "").strip()
    )


def get_client():
    """Returns a singleton LLM client (OpenCode Go preferred, else Groq)."""
    global _client
    if _client is None:
        opencode_key = (os.getenv("OPENCODE_API_KEY") or "").strip()
        if opencode_key:
            from openai import OpenAI

            _client = OpenAI(
                api_key=opencode_key,
                base_url=(os.getenv("OPENCODE_BASE_URL") or _OPENCODE_DEFAULT_BASE_URL).strip(),
                timeout=45.0,
                max_retries=0,  # our wrapper handles bounded retries/fallbacks
                default_headers={
                    "User-Agent": "purch-budget-tracker/1.0",
                    "x-opencode-session": _OPENCODE_SESSION,
                },
            )
        else:
            from groq import Groq

            api_key = os.getenv("GROQ_API_KEY")
            if not api_key:
                raise RuntimeError(
                    "OPENCODE_API_KEY (or GROQ_API_KEY) not found. "
                    "Make sure it's set in your .env file."
                )
            _client = Groq(api_key=api_key, timeout=45.0, max_retries=0)
    return _client

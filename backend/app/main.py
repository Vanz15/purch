"""FastAPI entrypoint for the Purch backend.

- CORS allows the Vercel-deployed frontend (set via FRONTEND_ORIGIN env,
  or wide-open in dev). The Supabase JWT is still required on every
  protected route via app.deps.get_current_user_id.
- The Postgres/Supabase patch is applied at import (inside
  app.services.bootstrap) and the DB is bootstrapped once at startup via
  the lifespan handler — not as an import side effect.
"""
import asyncio
import logging
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path

# Load .env (local dev). On Render the vars are injected into the process env,
# so this is a harmless no-op there. Load BEFORE any module reads os.environ.
from dotenv import load_dotenv

load_dotenv()

# Ensure the app package directory is on sys.path so the top-level packages
# `llm`, `agent`, and `db` (copied verbatim from the old repo, which imported
# them as bare names like `from llm import ...`) resolve alongside `app`.
_ROOT = str(Path(__file__).resolve().parent)  # backend/app
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.routers import analytics, chat, chats, tone, wallets, guest, transactions, budgets, profile, push
from app.services import bootstrap

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("purch")

ALLOWED_ORIGINS = [
    o.strip()
    for o in os.getenv("FRONTEND_ORIGIN", "").split(",")
    if o.strip()
]
# Dev convenience: allow localhost previews when no origin is configured.
if not ALLOWED_ORIGINS:
    ALLOWED_ORIGINS = [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://192.168.100.32:3000",
    ]


async def _reminder_loop():
    """Send due log reminders while the instance is awake (best effort).

    Render free sleeps when idle, so the GitHub Actions cron hits
    /api/push/reminders/run as the reliable wake-up path. Dedupe in
    push_reminder_sends makes both callers safe together.
    """
    from app.services import push_notifications

    while True:
        try:
            await asyncio.to_thread(push_notifications.run_due_reminders)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # pragma: no cover - defensive
            logger.warning(f"reminder loop iteration failed: {e}")
        try:
            await asyncio.sleep(20)
        except asyncio.CancelledError:
            raise


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Bootstrapping Purch backend...")
    bootstrap.bootstrap()
    reminder_task = None
    if bootstrap.is_postgres():
        logger.info("Postgres/Supabase backend active.")
        try:
            from app.services import db_backend

            db_backend.ensure_transaction_schema()
            db_backend.ensure_wallet_sequences()
            db_backend.ensure_wallet_entry_types()
        except Exception as e:  # pragma: no cover - never block startup
            logger.warning(f"transaction/wallet schema check skipped: {e}")
        try:
            from app.services import push_notifications

            push_notifications.ensure_schema()
        except Exception as e:  # pragma: no cover - never block startup
            logger.warning(f"push schema check skipped: {e}")
        reminder_task = asyncio.create_task(_reminder_loop())
    else:
        logger.warning("Postgres not configured — SQLite fallback / degraded mode.")
    try:
        yield
    finally:
        if reminder_task is not None:
            reminder_task.cancel()
            try:
                await reminder_task
            except (asyncio.CancelledError, Exception):
                pass


app = FastAPI(title="Purch API", version="039", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(chat.router)
app.include_router(chats.router)
app.include_router(wallets.router)
app.include_router(analytics.router)
app.include_router(tone.router)
app.include_router(guest.router)
app.include_router(transactions.router)
app.include_router(profile.router)
app.include_router(budgets.router)
app.include_router(push.router)


@app.get("/health")
async def health():
    llm = "none"
    model = ""
    try:
        from llm.groq_client import CONVERSATION_MODEL, provider_name

        llm = provider_name()
        model = CONVERSATION_MODEL
    except Exception:
        pass
    return {"status": "ok", "postgres": bootstrap.is_postgres(), "llm": llm, "model": model}


_ADVICE_PROBES = {
    "what is the price of bitcoin right now": [],
    "yes check again": [
        {"role": "user", "content": "what is the price of bitcoin right now"},
        {"role": "assistant", "content": "Can't check online right now."},
    ],
    (
        "explain how bitcoin works and would you recommend it to my finances "
        "investing to it given that it is low and projected to rise in 4 years?"
    ): [],
    "what is inflation now in philippines": [],
    "what is bsp policy rate now": [],
    "magkano ang inflation ngayon sa pilipinas?": [],
    "ok ba mag-invest sa bitcoin ngayon?": [],
    "now, how can i break that down into categories (which of which to go to) to spend it wisely": [
        {"role": "user", "content": "salary 8205"},
        {"role": "assistant", "content": "Logged (received): salary — ₱8,205.00. Added to UnionBank."},
    ],
}


@app.get("/health/web")
async def health_web(q: str = "", advise: int = 0):
    """Diagnostic: connectivity probe, live search preview, optional advisor self-test."""
    from app.services import web_lookup

    def _run():
        result = web_lookup.probe()
        query = (q or "").strip()[:200]
        if query:
            bundle = web_lookup.search_web_bundle(query)
            found = bundle["text"]
            result["query"] = query
            result["needs_web"] = web_lookup.needs_web(query)
            result["search_len"] = len(found)
            result["search_preview"] = found[:1500]
            result["sources_preview"] = bundle["sources"]
            if advise and query.lower() in _ADVICE_PROBES:
                from agent import nodes

                state = {
                    "user_id": "__health_probe__",
                    "message": query,
                    "history": _ADVICE_PROBES[query.lower()],
                }
                reply = str(nodes.fallback_reply_node(state).get("response") or "")
                result["advice_preview"] = reply[:1500]
        result["version"] = app.version
        return result

    return await asyncio.to_thread(_run)

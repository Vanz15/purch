"""Cross-device chat history API (/api/chats). Threads are scoped to the
signed-in account; the full turn list is stored as JSONB per thread."""

import json
import logging

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.deps import get_current_user_id
from app.services import chat_store

logger = logging.getLogger("purch.chats")

router = APIRouter(prefix="/api/chats", tags=["chats"])
_STORE_HINT = (
    "Chat history storage is not ready. Apply "
    "docs/migrations/2026-12-29_chat_threads_and_asks.sql in Supabase."
)


class ThreadSave(BaseModel):
    title: str = ""
    pinned: bool = False
    generating: bool = False
    turns: list[dict] = Field(default_factory=list)
    updatedAt: int | None = None


def _require_ready():
    if not chat_store.available():
        raise HTTPException(status_code=503, detail=_STORE_HINT)


@router.get("")
async def list_chats(user_id: str = Depends(get_current_user_id)):
    _require_ready()
    try:
        chats = chat_store.list_threads(user_id)
    except chat_store.ChatStoreUnavailable:
        raise HTTPException(status_code=503, detail=_STORE_HINT)
    except Exception as e:
        logger.exception(f"list chats failed: {e}")
        raise HTTPException(status_code=503, detail=_STORE_HINT)
    return {"chats": chats}


@router.get("/{thread_id}")
async def get_chat(thread_id: str, user_id: str = Depends(get_current_user_id)):
    _require_ready()
    if not chat_store.valid_id(thread_id):
        raise HTTPException(status_code=404, detail="Chat not found.")
    try:
        chat = chat_store.get_thread(user_id, thread_id)
    except chat_store.ChatStoreUnavailable:
        raise HTTPException(status_code=503, detail=_STORE_HINT)
    if chat is None:
        raise HTTPException(status_code=404, detail="Chat not found.")
    return {"chat": chat}


@router.put("/{thread_id}")
async def save_chat(thread_id: str, body: ThreadSave, user_id: str = Depends(get_current_user_id)):
    _require_ready()
    if not chat_store.valid_id(thread_id):
        raise HTTPException(status_code=404, detail="Chat not found.")
    if len(body.turns) > chat_store.MAX_TURNS:
        raise HTTPException(status_code=422, detail=f"A chat can keep at most {chat_store.MAX_TURNS} turns.")
    try:
        size = len(json.dumps(body.turns, ensure_ascii=False))
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail="Chat turns must be JSON objects.")
    if size > 400_000:
        raise HTTPException(status_code=413, detail="This chat is too large to save. Start a new chat.")
    try:
        saved = chat_store.upsert_thread(
            user_id, thread_id, body.title.strip()[:120], body.pinned, body.generating, body.turns
        )
    except chat_store.ThreadOwnedByOtherUser:
        raise HTTPException(status_code=409, detail="That chat belongs to another account.")
    except chat_store.ChatStoreUnavailable:
        raise HTTPException(status_code=503, detail=_STORE_HINT)
    except Exception as e:
        logger.exception(f"save chat failed: {e}")
        raise HTTPException(status_code=503, detail=_STORE_HINT)
    return {"ok": True, "id": saved["id"], "updatedAt": saved["updatedAt"]}


@router.delete("/{thread_id}")
async def delete_chat(thread_id: str, user_id: str = Depends(get_current_user_id)):
    _require_ready()
    if not chat_store.valid_id(thread_id):
        return {"ok": True, "deleted": False}
    try:
        deleted = chat_store.delete_thread(user_id, thread_id)
    except chat_store.ChatStoreUnavailable:
        raise HTTPException(status_code=503, detail=_STORE_HINT)
    return {"ok": True, "deleted": deleted}

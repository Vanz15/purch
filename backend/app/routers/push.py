"""Web Push subscription, test, and reminder-cron endpoints."""
import logging
import os

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel

from app.deps import get_current_user_id
from app.services import push_notifications

logger = logging.getLogger("purch.push")

router = APIRouter(prefix="/api/push", tags=["push"])


class PushKeys(BaseModel):
    p256dh: str
    auth: str


class PushSubscribe(BaseModel):
    endpoint: str
    keys: PushKeys
    expirationTime: float | None = None


class PushUnsubscribe(BaseModel):
    endpoint: str


@router.get("/key")
async def push_key(user_id: str = Depends(get_current_user_id)):
    return {
        "publicKey": push_notifications.get_public_key(),
        "supported": bool(push_notifications.get_public_key()),
    }


@router.post("/subscribe")
async def push_subscribe(body: PushSubscribe, user_id: str = Depends(get_current_user_id)):
    endpoint = (body.endpoint or "").strip()
    p256dh = (body.keys.p256dh or "").strip()
    auth = (body.keys.auth or "").strip()
    if not endpoint.startswith("https://") or len(endpoint) > 2048:
        raise HTTPException(status_code=400, detail="Invalid push endpoint.")
    if len(p256dh) < 16 or len(auth) < 8 or len(p256dh) > 512 or len(auth) > 256:
        raise HTTPException(status_code=400, detail="Invalid push keys.")
    if not push_notifications.get_public_key():
        raise HTTPException(status_code=503, detail="Push is not available right now.")
    saved = push_notifications.save_subscription(user_id, endpoint, p256dh, auth)
    if not saved:
        raise HTTPException(status_code=503, detail="Could not save push subscription. Try again.")
    return {"ok": True}


@router.post("/unsubscribe")
async def push_unsubscribe(body: PushUnsubscribe, user_id: str = Depends(get_current_user_id)):
    endpoint = (body.endpoint or "").strip()
    if not endpoint:
        raise HTTPException(status_code=400, detail="Missing push endpoint.")
    push_notifications.remove_subscription(user_id, endpoint)
    return {"ok": True}


@router.post("/test")
async def push_test(user_id: str = Depends(get_current_user_id)):
    if not push_notifications.list_subscriptions(user_id):
        raise HTTPException(status_code=400, detail="No push subscription on this account yet. Turn on notifications first.")
    result = push_notifications.send_test(user_id)
    if result.get("sent", 0) <= 0:
        raise HTTPException(
            status_code=502,
            detail="Could not deliver the test notification. Check browser notification permissions and try again.",
        )
    return {"ok": True, **result}


@router.post("/reminders/run")
async def push_run_reminders(x_cron_secret: str | None = Header(default=None)):
    """Called by the free scheduler (GitHub Actions / pg_cron / cron-job) every minute."""
    secret = (os.getenv("REMINDER_CRON_SECRET") or "").strip()
    provided = (x_cron_secret or "").strip()
    # Header-less pg_cron/uptime pings are allowed (they only trigger due,
    # deduped reminders); a wrong provided secret is still rejected.
    if secret and provided and provided != secret:
        raise HTTPException(status_code=401, detail="Invalid reminder cron secret.")
    return push_notifications.run_due_reminders()


@router.get("/reminders/run")
async def push_run_reminders_get(x_cron_secret: str | None = Header(default=None)):
    """Same as POST so simple GET-only cron services work too."""
    return await push_run_reminders(x_cron_secret=x_cron_secret)

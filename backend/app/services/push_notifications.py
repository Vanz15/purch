"""Web Push notifications for Purch (VAPID + pywebpush).

Zero-config by default: if VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set,
a P-256 key pair is generated once and persisted in Postgres (push_config) so
subscriptions survive Render restarts. Tables are created idempotently on
first use, like chat_store. All network/send operations are best-effort and
never raise into request handlers.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import date

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import text

try:  # pywebpush is in requirements.txt; keep imports soft for local/test envs
    from pywebpush import WebPushException, webpush
except Exception:  # pragma: no cover
    WebPushException = Exception  # type: ignore[assignment,misc]
    webpush = None  # type: ignore[assignment]

logger = logging.getLogger("purch.push")

_POLICY = "coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id"
_SCHEMA = [
    "CREATE TABLE IF NOT EXISTS public.push_config ("
    "id integer primary key, public_key text not null, private_key text not null, "
    "updated_at timestamptz not null default now())",
    "CREATE TABLE IF NOT EXISTS public.push_subscriptions ("
    "user_id text not null, endpoint text not null, p256dh text not null, auth text not null, "
    "created_at timestamptz not null default now(), updated_at timestamptz not null default now(), "
    "primary key (user_id, endpoint))",
    "CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON public.push_subscriptions (user_id)",
    "ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY",
    'DROP POLICY IF EXISTS "Push subscriptions: owner full access" ON public.push_subscriptions',
    f'CREATE POLICY "Push subscriptions: owner full access" ON public.push_subscriptions '
    f"FOR ALL USING ({_POLICY}) WITH CHECK ({_POLICY})",
    "CREATE TABLE IF NOT EXISTS public.push_budget_alerts ("
    "user_id text not null, category text not null, month text not null, threshold integer not null, "
    "sent_at timestamptz not null default now(), primary key (user_id, category, month, threshold))",
    "ALTER TABLE public.push_budget_alerts ENABLE ROW LEVEL SECURITY",
    'DROP POLICY IF EXISTS "Push budget alerts: owner full access" ON public.push_budget_alerts',
    f'CREATE POLICY "Push budget alerts: owner full access" ON public.push_budget_alerts '
    f"FOR ALL USING ({_POLICY}) WITH CHECK ({_POLICY})",
    "CREATE TABLE IF NOT EXISTS public.push_reminder_sends ("
    "user_id text not null, remind_date text not null, remind_time text not null, "
    "sent_at timestamptz not null default now(), "
    "primary key (user_id, remind_date, remind_time))",
    "ALTER TABLE public.push_reminder_sends ENABLE ROW LEVEL SECURITY",
    'DROP POLICY IF EXISTS "Push reminder sends: owner full access" ON public.push_reminder_sends',
    f'CREATE POLICY "Push reminder sends: owner full access" ON public.push_reminder_sends '
    f"FOR ALL USING ({_POLICY}) WITH CHECK ({_POLICY})",
    "ALTER TABLE public.push_config ENABLE ROW LEVEL SECURITY",
]

_schema_done = False
_schema_lock = threading.Lock()
_keys_lock = threading.Lock()
_keys_cache: tuple[str, str] | None = None  # (public_key_base64url, private_pem)


def _engine():
    try:
        from app.services import db_backend

        if not db_backend.USE_POSTGRES:
            return None
        return db_backend.get_engine()
    except Exception:
        return None


def ensure_schema(force: bool = False) -> bool:
    """Create push tables/indexes/policies; each statement is its own tx."""
    global _schema_done
    if _schema_done and not force:
        return True
    eng = _engine()
    if eng is None:
        return False
    with _schema_lock:
        if _schema_done and not force:
            return True
        tables_ok = True
        for stmt in _SCHEMA:
            try:
                with eng.begin() as conn:
                    conn.execute(text(stmt))
            except Exception as exc:
                if stmt.startswith("CREATE TABLE"):
                    tables_ok = False
                logger.warning(f"push schema statement skipped: {exc}")
        _schema_done = tables_ok
        return _schema_done


def _generate_keypair() -> tuple[str, str]:
    import base64

    private = ec.generate_private_key(ec.SECP256R1())
    public_bytes = private.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    public_b64 = base64.urlsafe_b64encode(public_bytes).rstrip(b"=").decode("ascii")
    pem = private.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode("ascii")
    return public_b64, pem


def get_vapid_keys() -> tuple[str, str]:
    """Return (public_key_base64url, private_key_pem). Never raises."""
    global _keys_cache
    if _keys_cache:
        return _keys_cache
    with _keys_lock:
        if _keys_cache:
            return _keys_cache
        priv_env = (os.getenv("VAPID_PRIVATE_KEY") or "").strip()
        pub_env = (os.getenv("VAPID_PUBLIC_KEY") or "").strip()
        if priv_env:
            pem = priv_env.replace("\\n", "\n")
            public = pub_env
            if not public:
                try:
                    private = serialization.load_pem_private_key(pem.encode("ascii"), password=None)
                    raw = private.public_key().public_bytes(
                        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
                    )
                    import base64

                    public = base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")
                except Exception:
                    public = ""
            _keys_cache = (public, pem)
            return _keys_cache

        eng = _engine()
        if eng is not None:
            ensure_schema()
            try:
                with eng.begin() as conn:
                    row = conn.execute(
                        text("SELECT public_key, private_key FROM push_config WHERE id = 1")
                    ).first()
                    if row is None:
                        pub, pem = _generate_keypair()
                        conn.execute(
                            text(
                                "INSERT INTO push_config (id, public_key, private_key) "
                                "VALUES (1, :pub, :priv) ON CONFLICT (id) DO NOTHING"
                            ),
                            {"pub": pub, "priv": pem},
                        )
                        row = conn.execute(
                            text("SELECT public_key, private_key FROM push_config WHERE id = 1")
                        ).first()
                    if row is not None:
                        _keys_cache = (str(row[0]), str(row[1]))
                        return _keys_cache
            except Exception as exc:
                logger.warning(f"push key load/generate failed: {exc}")

        # Dev / DB-unavailable fallback: ephemeral keypair (lost on restart).
        _keys_cache = _generate_keypair()
        return _keys_cache


def get_public_key() -> str:
    try:
        return get_vapid_keys()[0]
    except Exception:
        return ""


def _subject() -> str:
    return (os.getenv("VAPID_SUBJECT") or "mailto:aivann.martinez@gmail.com").strip()


def save_subscription(user_id: str, endpoint: str, p256dh: str, auth: str) -> bool:
    eng = _engine()
    if eng is None or not user_id:
        return False
    ensure_schema()
    try:
        with eng.begin() as conn:
            # One browser endpoint belongs to one account at a time.
            conn.execute(
                text("DELETE FROM push_subscriptions WHERE endpoint = :ep AND user_id <> :uid"),
                {"ep": endpoint, "uid": user_id},
            )
            conn.execute(
                text(
                    "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) "
                    "VALUES (:uid, :ep, :p, :a) "
                    "ON CONFLICT (user_id, endpoint) DO UPDATE SET "
                    "p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, updated_at = now()"
                ),
                {"uid": user_id, "ep": endpoint, "p": p256dh, "a": auth},
            )
        return True
    except Exception as exc:
        logger.warning(f"push subscribe save failed: {exc}")
        return False


def remove_subscription(user_id: str, endpoint: str) -> bool:
    eng = _engine()
    if eng is None or not user_id or not endpoint:
        return False
    try:
        with eng.begin() as conn:
            res = conn.execute(
                text("DELETE FROM push_subscriptions WHERE user_id = :uid AND endpoint = :ep"),
                {"uid": user_id, "ep": endpoint},
            )
            return int(res.rowcount or 0) > 0
    except Exception as exc:
        logger.warning(f"push unsubscribe failed: {exc}")
        return False


def _remove_endpoint(endpoint: str) -> None:
    eng = _engine()
    if eng is None or not endpoint:
        return
    try:
        with eng.begin() as conn:
            conn.execute(text("DELETE FROM push_subscriptions WHERE endpoint = :ep"), {"ep": endpoint})
    except Exception:
        pass


def list_subscriptions(user_id: str) -> list[dict]:
    eng = _engine()
    if eng is None or not user_id:
        return []
    ensure_schema()
    try:
        with eng.begin() as conn:
            rows = conn.execute(
                text(
                    "SELECT endpoint, p256dh, auth FROM push_subscriptions "
                    "WHERE user_id = :uid ORDER BY updated_at DESC LIMIT 20"
                ),
                {"uid": user_id},
            ).all()
        return [{"endpoint": str(r[0]), "p256dh": str(r[1]), "auth": str(r[2])} for r in rows]
    except Exception as exc:
        logger.warning(f"push subscription list failed: {exc}")
        return []


def _vapid_signer(pem: str):
    """pywebpush needs a Vapid object (from_pem) rather than a PEM string."""
    from py_vapid import Vapid

    try:
        return Vapid.from_pem(pem.encode("ascii"))
    except Exception:
        # Accept base64url DER private keys too (py_vapid's own string format).
        return Vapid.from_string(private_key=pem)


def send_push(subscription: dict, payload: dict) -> str:
    """Send one encrypted web push. Returns ok | gone | error."""
    if webpush is None:
        return "error"
    try:
        _public, pem = get_vapid_keys()
        webpush(
            subscription_info={
                "endpoint": subscription["endpoint"],
                "keys": {"p256dh": subscription["p256dh"], "auth": subscription["auth"]},
            },
            data=json.dumps(payload, ensure_ascii=False),
            vapid_private_key=_vapid_signer(pem),
            vapid_claims={"sub": _subject()},
            ttl=86400,
            timeout=8,
        )
        return "ok"
    except WebPushException as exc:
        status = getattr(getattr(exc, "response", None), "status_code", None)
        if status in (404, 410):
            return "gone"
        logger.warning(f"web push failed status={status}")
        return "error"
    except Exception as exc:
        logger.warning(f"web push failed: {type(exc).__name__}")
        return "error"


def notify_user(
    user_id: str,
    title: str,
    body: str,
    url: str = "/home",
    tag: str = "purch",
) -> dict:
    """Send a notification to every subscribed device of one account."""
    subs = list_subscriptions(user_id)
    if not subs:
        return {"sent": 0, "failed": 0, "removed": 0}
    payload = {"title": title, "body": body, "url": url, "tag": tag}
    sent = failed = removed = 0
    for sub in subs:
        result = send_push(sub, payload)
        if result == "ok":
            sent += 1
        elif result == "gone":
            _remove_endpoint(sub["endpoint"])
            removed += 1
        else:
            failed += 1
    return {"sent": sent, "failed": failed, "removed": removed}


def send_test(user_id: str) -> dict:
    return notify_user(
        user_id,
        "Welcome to Purch",
        "You're all set! Friendly budget alerts and log reminders will arrive here.",
        url="/home",
        tag="purch-welcome",
    )


def notify_budget_alert(user_id: str, category: str) -> dict:
    """Push once per category/month when spending crosses 80% or 100%.

    Called as a FastAPI background task after a manual Log entry or chat-logged
    outflow. Dedupe rows in push_budget_alerts prevent repeated notifications.
    """
    if not user_id or not category:
        return {"sent": 0, "skipped": True}
    subs = list_subscriptions(user_id)
    if not subs:
        return {"sent": 0, "skipped": True}
    try:
        from db.models import get_budget, get_month_spent

        limit = float(get_budget(user_id, category) or 0)
        if limit <= 0:
            return {"sent": 0, "skipped": True}
        spent = float(get_month_spent(user_id, category) or 0)
    except Exception:
        return {"sent": 0, "skipped": True}

    if spent >= limit - 0.004:
        threshold = 100
    elif spent / limit >= 0.8:
        threshold = 80
    else:
        return {"sent": 0, "skipped": True}

    eng = _engine()
    if eng is None:
        return {"sent": 0, "skipped": True}
    month = date.today().strftime("%Y-%m")
    try:
        with eng.begin() as conn:
            inserted = conn.execute(
                text(
                    "INSERT INTO push_budget_alerts (user_id, category, month, threshold) "
                    "VALUES (:uid, :cat, :month, :thr) ON CONFLICT DO NOTHING RETURNING threshold"
                ),
                {"uid": user_id, "cat": category, "month": month, "thr": threshold},
            ).first()
        if inserted is None:
            return {"sent": 0, "skipped": True}
    except Exception as exc:
        logger.warning(f"push budget alert dedupe failed: {exc}")
        return {"sent": 0, "skipped": True}

    if threshold >= 100:
        title = f"Budget Alert: {category} budget over limit"
        body = f"You've spent ₱{spent:,.2f} of your ₱{limit:,.2f} {category} budget — ₱{spent - limit:,.2f} over. Tap to review."
    else:
        left = max(0.0, limit - spent)
        title = f"Budget Alert: {category} budget at {round(spent / limit * 100)}%"
        body = f"You've used ₱{spent:,.2f} of your ₱{limit:,.2f} {category} budget — ₱{left:,.2f} left this month."
    result = notify_user(user_id, title, body, url="/plan#monthly-categories", tag=f"budget-{category}-{threshold}")
    result["threshold"] = threshold
    return result


def _normalize_time(value: object) -> str | None:
    raw = str(value if value is not None else "").strip()
    parts = raw.split(":")
    if len(parts) != 2 or not parts[0].isdigit() or not parts[1].isdigit():
        return None
    hour, minute = int(parts[0]), int(parts[1])
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    return f"{hour:02d}:{minute:02d}"


def due_reminder_times(
    reminder_times: list,
    tz_name: str = "Asia/Manila",
    now_utc=None,
    window_minutes: int = 20,
) -> list[tuple[str, str]]:
    """Return [(YYYY-MM-DD, HH:MM)] reminders that are due now.

    A reminder is due from its scheduled local time until `window_minutes`
    later, so a 5-minute cron can be a little late without missing it. Also
    checks yesterday's date so 23:55 reminders still fire at 00:05.
    """
    from datetime import datetime, timedelta, timezone
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

    try:
        tz = ZoneInfo(tz_name or "Asia/Manila")
    except (ZoneInfoNotFoundError, ValueError):
        tz = ZoneInfo("Asia/Manila")
    if now_utc is None:
        local_now = datetime.now(tz)
    else:
        if now_utc.tzinfo is None:
            now_utc = now_utc.replace(tzinfo=timezone.utc)
        local_now = now_utc.astimezone(tz)
    window = max(0, int(window_minutes)) * 60
    due: list[tuple[str, str]] = []
    seen: set[str] = set()
    for raw in reminder_times or []:
        norm = _normalize_time(raw)
        if not norm or norm in seen:
            continue
        seen.add(norm)
        hour, minute = (int(x) for x in norm.split(":"))
        for offset in (0, -1):
            target_date = local_now.date() + timedelta(days=offset)
            target = datetime(target_date.year, target_date.month, target_date.day, hour, minute, tzinfo=tz)
            delta = (local_now - target).total_seconds()
            if 0 <= delta <= window:
                due.append((target_date.isoformat(), norm))
                break
    return due


def run_due_reminders(now_utc=None, window_minutes: int = 20) -> dict:
    """Send log-reminder pushes for profiles whose reminder time is due.

    Safe to call repeatedly (cron + in-process loop): push_reminder_sends
    dedupes per user/date/time so a reminder is sent at most once.
    """
    eng = _engine()
    if eng is None:
        return {"ok": True, "users": 0, "due": 0, "sent": 0, "skipped": 0}
    ensure_schema()
    try:
        with eng.connect() as conn:
            rows = conn.execute(
                text(
                    "SELECT user_id, data FROM user_profiles "
                    "WHERE onboarding_complete = true AND data ? 'reminder_times'"
                )
            ).all()
    except Exception as exc:
        logger.warning(f"reminder profile scan failed: {exc}")
        return {"ok": True, "users": 0, "due": 0, "sent": 0, "skipped": 0}

    due_jobs: list[tuple[str, str, str]] = []
    profile_by_uid: dict[str, dict] = {}
    last_time_by_uid: dict[str, str] = {}
    for row in rows:
        uid = str(row[0] or "")
        data = row[1]
        if isinstance(data, str):
            try:
                data = json.loads(data)
            except ValueError:
                continue
        if not isinstance(data, dict) or not uid:
            continue
        times = data.get("reminder_times")
        if not isinstance(times, list) or not times:
            continue
        normalized = sorted({t for raw in times if (t := _normalize_time(raw))})
        if not normalized:
            continue
        profile_by_uid[uid] = data
        last_time_by_uid[uid] = normalized[-1]
        tz_name = str(data.get("timezone") or "Asia/Manila")
        for remind_date, remind_time in due_reminder_times(times, tz_name, now_utc, window_minutes):
            due_jobs.append((uid, remind_date, remind_time))

    from datetime import date as _date

    from app.services.no_spend import has_transaction_on_date, local_now

    sent = skipped = 0
    notified_users: set[tuple[str, str, str]] = set()
    for uid, remind_date, remind_time in due_jobs:
        if (uid, remind_date, remind_time) in notified_users:
            continue
        notified_users.add((uid, remind_date, remind_time))
        if not list_subscriptions(uid):
            skipped += 1
            continue
        data = profile_by_uid.get(uid) or {}
        tz_name = str(data.get("timezone") or "Asia/Manila")
        is_last = remind_time == last_time_by_uid.get(uid)
        if is_last:
            completed = remind_date in {
                str(x)
                for x in (data.get("checkins") or []) + (data.get("no_spend_days") or [])
            }
            if not completed:
                try:
                    completed = has_transaction_on_date(eng, uid, _date.fromisoformat(remind_date), tz_name)
                except Exception as exc:
                    logger.warning(f"last reminder activity check failed: {exc}")
            if completed:
                skipped += 1
                continue
        try:
            with eng.begin() as conn:
                claimed = conn.execute(
                    text(
                        "INSERT INTO push_reminder_sends (user_id, remind_date, remind_time) "
                        "VALUES (:uid, :d, :t) ON CONFLICT DO NOTHING RETURNING remind_time"
                    ),
                    {"uid": uid, "d": remind_date, "t": remind_time},
                ).first()
        except Exception as exc:
            logger.warning(f"reminder dedupe failed: {exc}")
            continue
        if claimed is None:
            continue
        if is_last:
            local_today = local_now(tz_name, now_utc).date().isoformat()
            day_word = "today" if remind_date == local_today else "yesterday"
            if remind_time < "20:00":
                body = (
                    "No-Spend Day check-in opens at 8:00 PM. "
                    f"Log {day_word}'s spending or confirm a No-Spend Day then to keep your streak."
                )
            else:
                body = f"No spending {day_word}? Confirm a No-Spend Day to keep your streak."
            title = "Last Reminder: Log Today or Confirm No-Spend Day"
            url = "/home#logging-activity"
            tag = f"no-spend-reminder-{remind_date}-{remind_time}"
        else:
            title = "Log Reminder: Time to Log Your Transactions"
            body = "Quick check-in: add today's spending so your budget stays accurate."
            url = "/log?add=1"
            tag = f"log-reminder-{remind_date}-{remind_time}"
        res = notify_user(uid, title, body, url=url, tag=tag)
        sent += int(res.get("sent") or 0)
    result = {
        "ok": True,
        "users": len({u for u, _, _ in due_jobs}),
        "due": len(due_jobs),
        "sent": sent,
        "skipped": skipped,
    }
    logger.info(
        "reminders run: users=%d due=%d sent=%d skipped=%d",
        result["users"],
        result["due"],
        result["sent"],
        result["skipped"],
    )
    return result

"""Compact snapshot of a user's money for advisor replies.

Collects profile (take-home, emergency fund, planned category limits, bills),
wallet balances, this month's category budgets + spending, and recent
transactions into a short plain-text block the LLM can quote from. Every
section is best-effort: a missing/failed source is skipped, never raised, so
the advisor can still answer with whatever data is available.
"""

from __future__ import annotations

import json
import logging
from datetime import date

logger = logging.getLogger("purch.advisor")

MAX_SNAPSHOT_CHARS = 3600

_HIGH_RISK = {"crypto", "stocks"}
_INVESTMENT_LABEL = {
    "crypto": "crypto",
    "stocks": "stocks / index funds",
    "uitf": "UITFs / mutual funds",
    "bonds": "bonds",
    "time_deposit": "time deposits",
    "real_estate": "real estate",
}


def _peso(value: object) -> str:
    try:
        return f"₱{float(value):,.2f}"
    except (TypeError, ValueError):
        return "₱0.00"


def _load_profile(user_id: str) -> dict:
    try:
        from sqlalchemy import text

        from app.services.db_backend import get_engine

        with get_engine().connect() as conn:
            row = conn.execute(
                text("SELECT data FROM user_profiles WHERE user_id = :uid"),
                {"uid": user_id},
            ).first()
        if not row or row[0] is None:
            return {}
        data = row[0]
        if isinstance(data, str):
            data = json.loads(data)
        return data if isinstance(data, dict) else {}
    except Exception as exc:
        logger.exception(f"advisor profile load failed: {exc}")
        return {}


def _profile_lines(profile: dict) -> list[str]:
    if not profile:
        return []
    out: list[str] = []
    try:
        bits: list[str] = []
        name = str(profile.get("display_name") or "").strip()
        if name:
            bits.append(f"name {name}")
        age = int(_float(profile.get("age")))
        if age > 0:
            bits.append(f"age {age}")
        living = str(profile.get("living_with") or "").strip()
        if living:
            bits.append(f"living {living}")
        dependents = int(_float(profile.get("dependents")))
        if dependents > 0:
            bits.append(f"supports {dependents} dependent(s)")
        income = float(profile.get("monthly_income") or 0)
        if income > 0:
            bits.append(f"monthly take-home {_peso(income)}")
        bits.extend(_schedule_bits(profile))
        if bits:
            out.append("PROFILE: " + "; ".join(bits) + ".")

        ef_cur = float(profile.get("ef_current") or 0)
        ef_tgt = float(profile.get("ef_target") or 0)
        if ef_cur <= 0 and ef_tgt <= 0:
            out.append("EMERGENCY FUND: not set up yet - no emergency fund saved. Mention gently when relevant; never force.")
        else:
            line = f"EMERGENCY FUND: {_peso(ef_cur)} saved"
            if ef_tgt > 0:
                line += f" of {_peso(ef_tgt)} target"
            if ef_tgt > 0 and ef_cur < ef_tgt:
                line += " (still building - mention gently when relevant; never force)"
            out.append(line + ".")

        planned: list[str] = []
        for c in profile.get("categories") or []:
            if not isinstance(c, dict):
                continue
            try:
                limit = float(c.get("monthly_limit") or 0)
            except (TypeError, ValueError):
                limit = 0
            cname = str(c.get("name") or "").strip()
            if cname and limit > 0:
                planned.append(f"{cname} ({c.get('kind') or 'need'}) {_peso(limit)}")
        if planned:
            out.append("PLANNED CATEGORY LIMITS (per month): " + "; ".join(planned) + ".")

        bills: list[str] = []
        for cm in profile.get("commitments") or []:
            if not isinstance(cm, dict):
                continue
            try:
                amt = float(cm.get("amount") or 0)
            except (TypeError, ValueError):
                amt = 0
            cname = str(cm.get("name") or "bill").strip()
            due = cm.get("due_day")
            if amt > 0:
                bills.append(f"{cname} {_peso(amt)}" + (f" due day {due}" if due else ""))
        if bills:
            out.append("RECURRING BILLS/DUES: " + "; ".join(bills) + ".")

        checkins = profile.get("checkins") or []
        if isinstance(checkins, list) and checkins:
            out.append(f"CHECK-INS LOGGED: {len(checkins)} day(s).")

        # Spending vs plan + this month's total spending, so the advisor can
        # judge affordability without guessing. (Filled in below.)
        total_dues = 0.0
        for cm in profile.get("commitments") or []:
            if isinstance(cm, dict):
                total_dues += _float(cm.get("amount"))
        raw_spend = (
            _float(profile.get("essential_spending"))
            + _float(profile.get("wants_spending"))
            + _float(profile.get("giving_spending"))
        )
        plan_spend = raw_spend if raw_spend > 0 else sum(
            _float(c.get("monthly_limit"))
            for c in (profile.get("categories") or [])
            if isinstance(c, dict)
        )
        if income > 0:
            surplus = income - plan_spend - total_dues
            out.append(
                f"MONTHLY PLAN: spending plan {_peso(plan_spend)} + dues/commitments {_peso(total_dues)} "
                f"of {_peso(income)} take-home = surplus {_peso(surplus)}."
            )
        else:
            out.append(
                "MONTHLY PLAN: take-home pay not set, so the plan surplus is unknown. "
                "Ask for take-home pay before judging affordability precisely."
            )

        # The user's own money rules — mirror analyzeProfile() in the frontend
        # (Plan page, "Your rules"). The advisor must apply them and flag
        # requests that break them, not treat them as decoration.
        rules = _money_rules(profile, income, total_dues)
        accepted = "accepted" if profile.get("rules_accepted") else "not yet accepted"
        out.append(
            f"USER'S OWN MONEY RULES ({accepted}) — apply these, cite the relevant one by plain meaning, "
            "and say plainly when a request breaks one: " + " ".join(f"({i + 1}) {r}" for i, r in enumerate(rules))
        )
    except Exception as exc:  # pragma: no cover - defensive
        logger.exception(f"advisor profile snapshot failed: {exc}")
    return out


def _float(value: object) -> float:
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def _schedule_bits(profile: dict) -> list[str]:
    """Human pay schedule from income_sources (frequency + paydays)."""
    bits: list[str] = []
    sources = [s for s in (profile.get("income_sources") or []) if isinstance(s, dict)]
    if sources:
        parts: list[str] = []
        for s in sources[:4]:
            name = str(s.get("name") or "income").strip() or "income"
            freq = str(s.get("frequency") or "").strip().lower()
            days = s.get("paydays") if isinstance(s.get("paydays"), list) else []
            if not days and s.get("payday"):
                days = [s.get("payday")]
            label = {"monthly": "paid monthly", "semimonthly": "paid twice a month", "weekly": "paid weekly"}.get(freq, "")
            if not label:
                label = "paid twice a month" if len(days) >= 2 else "paid monthly"
            day_labels: list[str] = []
            for d in days[:5]:
                try:
                    day_labels.append(str(int(d)))
                except (TypeError, ValueError):
                    continue
            if freq != "weekly" and day_labels:
                label += " on day(s) " + ", ".join(day_labels)
            parts.append(f"{name}: {label}")
        if parts:
            bits.append("income schedule: " + "; ".join(parts))
    else:
        paydays = profile.get("paydays") or []
        if paydays:
            bits.append("paydays " + ", ".join(str(p) for p in paydays))
    return bits


def profile_card(user_id: str) -> str:
    """Small baseline profile card (no balances) sent even for general questions."""
    p = _load_profile(user_id)
    if not p:
        return ""
    bits: list[str] = []
    name = str(p.get("display_name") or "").strip()
    if name:
        bits.append(f"name {name}")
    age = int(_float(p.get("age")))
    if age > 0:
        bits.append(f"age {age}")
    living = str(p.get("living_with") or "").strip()
    if living:
        bits.append(f"living {living}")
    dependents = int(_float(p.get("dependents")))
    if dependents > 0:
        bits.append(f"supports {dependents} dependent(s)")
    income = _float(p.get("monthly_income"))
    if income > 0:
        bits.append(f"monthly take-home {_peso(income)}")
    bits.extend(_schedule_bits(p))
    ef_cur = _float(p.get("ef_current"))
    ef_tgt = _float(p.get("ef_target"))
    if ef_cur <= 0 and ef_tgt <= 0:
        bits.append("emergency fund: not set up yet")
    else:
        line = f"emergency fund: {_peso(ef_cur)} saved"
        if ef_tgt > 0:
            line += f" of {_peso(ef_tgt)} target"
        bits.append(line)
    return "USER PROFILE: " + "; ".join(bits) + "." if bits else ""


def _money_rules(profile: dict, income: float, dues: float) -> list[str]:
    """Same rules the Plan page shows and the user accepts."""
    rules: list[str] = ["Pay yourself first: move savings on payday before spending."]
    if dues > 0:
        rules.append("No new consumer debt while balances remain. Pay every due on time.")
    else:
        rules.append("No new consumer debt or BNPL — save up for what you want.")
    rules.append("The emergency fund is only for job loss, illness, or essential repair.")

    investments = [str(v) for v in (profile.get("investments") or []) if v]
    if not investments and profile.get("crypto_enabled"):
        investments = ["crypto"]
    risk_cap = _float(profile.get("risk_cap_pct"))
    if risk_cap <= 0 and "crypto" in investments:
        risk_cap = _float(profile.get("crypto_cap_pct"))
    high_risk = [v for v in investments if v in _HIGH_RISK]
    if high_risk and risk_cap > 0:
        rules.append(
            f"High-risk investments (crypto, single stocks) are capped at {risk_cap:g}% of total money "
            "— from surplus only, never borrowed."
        )
    elif high_risk:
        rules.append(
            "High-risk investments only with money you will not need for 5+ years — start small and automatic."
        )
    elif investments:
        labels = ", ".join(_INVESTMENT_LABEL.get(v, v) for v in investments)
        rules.append(
            f"Long-term investing: {labels}. Nothing needed within 5 years goes into stocks."
        )
    else:
        rules.append(
            "No investments yet — build the emergency fund first. Keep crypto and speculation out of your budget."
        )

    # Savings rate: same legacy fallback as the Plan page — spending = plan categories
    # when discovery answers are blank.
    raw_spend = (
        _float(profile.get("essential_spending"))
        + _float(profile.get("wants_spending"))
        + _float(profile.get("giving_spending"))
    )
    if raw_spend <= 0:
        raw_spend = sum(
            _float(c.get("monthly_limit"))
            for c in (profile.get("categories") or [])
            if isinstance(c, dict)
        )
    surplus = income - raw_spend - dues
    savings_rate = (surplus / income) if income > 0 else 0.0
    if income > 0 and savings_rate < 0.2:
        rules.append("Aim to lift your savings rate toward 20% — cut wants before essentials.")
    else:
        rules.append("At least half of every raise or bonus goes to your goals.")

    reaction = str(profile.get("risk_reaction") or "")
    if reaction in ("sell_all", "sell_some"):
        rules.append(
            "Start investing small and automatic; keep money you need within 5 years in cash."
        )
    elif reaction in ("hold", "not_invested"):
        rules.append("Keep long-term money invested; ignore short-term swings.")
    return rules


def _wallet_lines(user_id: str) -> list[str]:
    try:
        from app.services import wallet_backend

        if not wallet_backend.available():
            return []
        wallets = wallet_backend.list_wallets(user_id)
        if not wallets:
            return ["WALLETS: none set up yet."]
        parts: list[str] = []
        for w in wallets:
            try:
                parts.append(f"{w['name']} ({w['wallet_type']}) {_peso(w['balance'])}")
            except Exception:
                continue
        totals = wallet_backend.summary(wallets)
        return [
            "WALLETS: " + "; ".join(parts) + ".",
            "WALLET TOTALS: assets {a}, debts {d}, net {n}.".format(
                a=_peso(totals.get("assets")), d=_peso(totals.get("liabilities")), n=_peso(totals.get("net"))
            ),
        ]
    except Exception as exc:  # pragma: no cover
        logger.exception(f"advisor wallet snapshot failed: {exc}")
        return []


def _budget_lines(user_id: str) -> list[str]:
    try:
        from db.models import get_budget, get_month_spent, get_user_categories

        try:
            names = list(get_user_categories(user_id) or [])
        except Exception:
            names = []
        if not names:
            try:
                names = [
                    str(c.get("name"))
                    for c in (_load_profile(user_id).get("categories") or [])
                    if isinstance(c, dict) and c.get("name")
                ]
            except Exception:
                names = []
        unique = [str(n) for n in dict.fromkeys(names) if n][:14]
        # Postgres exposes a one-query batch helper; fall back to per-category
        # lookups on SQLite / older layers.
        import db.models as _models

        bulk = getattr(_models, "get_all_budgets_and_spending", None)
        pairs: list[tuple[str, float, float]] = []
        if callable(bulk):
            try:
                data = bulk(user_id, unique) or {}
                for name in unique:
                    info = data.get(name) or {}
                    limit = info.get("limit")
                    if not limit:
                        continue
                    pairs.append((name, float(limit), float(info.get("spent") or 0)))
            except Exception:
                pairs = []
        if not pairs:
            for name in unique:
                try:
                    limit = get_budget(user_id, name)
                    if not limit:
                        continue
                    spent = float(get_month_spent(user_id, name) or 0)
                    pairs.append((name, float(limit), spent))
                except Exception:
                    continue
        parts: list[str] = []
        for name, limit, spent in pairs:
            remaining = limit - spent
            tail = f"{_peso(remaining)} left" if remaining >= 0 else f"OVER by {_peso(-remaining)}"
            parts.append(f"{name} {_peso(spent)} of {_peso(limit)} ({tail})")
        if parts:
            return ["CATEGORY BUDGETS (this month, spent of limit): " + "; ".join(parts) + "."]
    except Exception as exc:  # pragma: no cover
        logger.exception(f"advisor budget snapshot failed: {exc}")
    return []


def _spending_lines(user_id: str) -> list[str]:
    try:
        from db.models import get_recent_transactions, query_transactions

        out: list[str] = []
        start = date.today().replace(day=1).isoformat()
        try:
            raw = query_transactions(user_id, start_date=start)
        except Exception:
            raw = []
        # SQLite returns a list of rows; the Postgres patch returns
        # {"transactions": [...], "total": ..., "count": ...}.
        if isinstance(raw, dict):
            raw = raw.get("transactions") or []
        rows = [r for r in raw if isinstance(r, dict)] if isinstance(raw, list) else []
        total = sum(float(r.get("amount") or 0) for r in rows)
        if rows:
            out.append(
                f"SPENT THIS MONTH SO FAR: {_peso(total)} across {len(rows)} transaction(s)."
            )
        else:
            out.append("SPENT THIS MONTH SO FAR: nothing logged yet.")

        try:
            recent = get_recent_transactions(user_id, 8) or []
        except Exception:
            recent = rows[:8]
        parts: list[str] = []
        for r in recent[:8]:
            ts = str(r.get("tx_timestamp") or "")[:10]
            parts.append(
                f"{ts} {r.get('item', 'item')} {_peso(r.get('amount'))} ({r.get('category', 'Other')})"
            )
        if parts:
            out.append("RECENT TRANSACTIONS (newest first): " + "; ".join(parts) + ".")
        return out
    except Exception as exc:  # pragma: no cover
        logger.exception(f"advisor spending snapshot failed: {exc}")
        return []


def build_user_snapshot(user_id: str) -> str:
    """Plain-text money snapshot for advisor prompts (never raises)."""
    try:
        lines: list[str] = []
        lines.extend(_profile_lines(_load_profile(user_id)))
        lines.extend(_wallet_lines(user_id))
        lines.extend(_budget_lines(user_id))
        lines.extend(_spending_lines(user_id))
        text = "\n".join(lines).strip()
        if len(text) > MAX_SNAPSHOT_CHARS:
            text = text[: MAX_SNAPSHOT_CHARS - 1].rstrip() + "…"
        return text
    except Exception as exc:  # pragma: no cover
        logger.exception(f"advisor snapshot failed: {exc}")
        return ""

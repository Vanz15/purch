"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, AnalyticsResponse } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { PageShell } from "@/lib/ui";
import { Profile, analyzeProfile, kindOf, normalizeProfile, peso, planTotal } from "@/lib/profile";

const KIND_META = {
  need: { label: "Need", dot: "#b8e6c6" },
  want: { label: "Want", dot: "#ffd7a3" },
  giving: { label: "Giving", dot: "#cfc4ff" },
} as const;

export default function HomePage() {
  const router = useRouter();
  const auth = useAuthGuard();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [p, a] = await Promise.all([api.profile.get(), api.analytics.get(0, 0)]);
      if (!p.onboarding_complete) {
        router.replace("/onboarding");
        return;
      }
      setProfile(normalizeProfile(p.profile));
      setAnalytics(a);
    } catch (e: any) {
      setError(e?.message || "Could not load your dashboard.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    if (auth.ready) load();
  }, [auth.ready, load]);

  const view = useMemo(() => {
    if (!profile) return null;
    const a = analyzeProfile(profile);
    const cats = analytics?.categories || [];
    const byKind = { need: 0, want: 0, giving: 0 };
    for (const c of cats) {
      const k = kindOf(profile, c.category) || "want";
      byKind[k] += Number(c.total || 0);
    }
    const spent = Number(analytics?.kpi?.total || 0);
    const plan = planTotal(profile);
    const left = plan - spent;
    const pct = plan > 0 ? Math.min(100, (spent / plan) * 100) : 0;
    const nextDue = [...(profile.commitments || [])].sort((x, y) => x.due_day - y.due_day)[0];
    let note = a.priority;
    if (plan > 0 && spent > plan) {
      note = `You are ${peso(spent - plan)} over your ${peso(plan)} plan this month. Ease off wants until the month closes.`;
    }
    return { a, spent, plan, left, pct, byKind, recent: analytics?.recent || [], nextDue, note, monthLabel: analytics?.month_label || "This month" };
  }, [profile, analytics]);

  if (!auth.ready || loading) {
    return (
      <PageShell active="/home">
        <div className="m-page pt-24 text-center font-mono-fragment text-[11px] uppercase tracking-[0.2em] text-[color:var(--purch-taupe)]">Loading</div>
      </PageShell>
    );
  }

  if (error) {
    return (
      <PageShell active="/home">
        <div className="m-page pt-8">
          <div className="rounded-[22px] border border-[#ebebef] bg-white p-5">
            <p className="m-0 text-[15px] font-semibold">Your dashboard could not load.</p>
            <p className="mt-2 text-[13px] leading-relaxed text-[color:var(--purch-muted-ink)]">{error}</p>
            <p className="mt-1 text-[12px] text-[color:var(--purch-taupe)]">If this is a fresh setup, the API or profile storage is not ready yet.</p>
            <button onClick={load} className="m-btn mt-4">Try again</button>
          </div>
        </div>
      </PageShell>
    );
  }

  if (!profile || !view) return null;
  const firstName = (profile.display_name || auth.name || "there").trim().split(/\s+/)[0];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const dateLine = new Date().toLocaleDateString("en-PH", { weekday: "long", month: "long", day: "numeric" }).toUpperCase();
  const initial = (profile.display_name || auth.name || "P").trim().charAt(0).toUpperCase() || "P";
  const ef = view.a;

  return (
    <PageShell active="/home">
      <div className="m-page">
        <header className="flex items-center justify-between pt-1">
          <Link href="/home" className="font-serif-display text-[24px] italic leading-none tracking-tight text-[color:var(--purch-ink)]" style={{ textDecoration: "none" }}>
            purch.
          </Link>
          <Link href="/plan" aria-label="Plan and settings" className="flex h-10 w-10 items-center justify-center rounded-full border border-[#e8e8ee] bg-white font-serif-display text-[17px] text-[color:var(--purch-ink)]" style={{ textDecoration: "none" }}>
            {initial}
          </Link>
        </header>

        <div className="mt-9">
          <div className="font-mono-fragment text-[10px] uppercase tracking-[0.2em] text-[color:var(--purch-taupe)]">{dateLine}</div>
          <h1 className="m-0 mt-2 font-serif-display text-[34px] leading-[1.08] tracking-[-0.02em] text-[color:var(--purch-ink)]">
            {greeting},<br />{firstName}.
          </h1>
        </div>

        {/* Hero: one number that matters */}
        <section className="mt-7 rounded-[26px] bg-[#13131f] p-6 text-white">
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-mono-fragment text-[10px] uppercase tracking-[0.2em] text-white/50">Left to spend · {view.monthLabel}</span>
            <span className="font-mono-fragment text-[11px] text-white/50">{view.pct.toFixed(0)}% used</span>
          </div>
          <div className={`mt-3 font-mono-fragment text-[42px] font-medium leading-none tracking-[-0.04em] ${view.left < 0 ? "text-[#ffb4a2]" : "text-white"}`}>
            {view.plan > 0 ? peso(view.left) : "—"}
          </div>
          <div className="mt-3 text-[12px] text-white/55">
            {view.plan > 0 ? `${peso(view.spent)} spent of ${peso(view.plan)} plan` : "Set category limits in Plan to see what is left"}
          </div>
          <div className="mt-4 h-[3px] w-full overflow-hidden rounded-full bg-white/15">
            <div className="h-full rounded-full" style={{ width: `${view.pct}%`, background: view.left < 0 ? "#ff9b85" : "#c7b8ff" }} />
          </div>
          <div className="mt-6 grid grid-cols-3 gap-3 border-t border-white/10 pt-4">
            {(["need", "want", "giving"] as const).map((k) => (
              <div key={k}>
                <div className="flex items-center gap-1.5 font-mono-fragment text-[9px] uppercase tracking-[0.18em] text-white/50">
                  <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: KIND_META[k].dot }} />
                  {KIND_META[k].label}
                </div>
                <div className="mt-1.5 font-mono-fragment text-[15px] text-white/90">{peso(view.byKind[k])}</div>
              </div>
            ))}
          </div>
        </section>

        {/* Personalised next move */}
        <div className="mt-7 border-l-2 border-[color:var(--purch-accent)] pl-4">
          <div className="font-mono-fragment text-[9px] uppercase tracking-[0.2em] text-[color:var(--purch-taupe)]">Your next move</div>
          <p className="m-0 mt-1.5 text-[14px] leading-relaxed text-[color:var(--purch-ink)]">{view.note}</p>
          <Link href="/chat" className="mt-2 inline-block text-[12px] font-semibold text-[color:var(--purch-accent)]" style={{ textDecoration: "none" }}>Ask your advisor →</Link>
        </div>

        {/* Plan at a glance */}
        <section className="mt-8">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="m-0 font-serif-display text-[21px] tracking-tight">Your plan</h2>
            <Link href="/plan" className="text-[12px] font-medium text-[color:var(--purch-muted-ink)]" style={{ textDecoration: "none" }}>Edit</Link>
          </div>
          <div className="rounded-[22px] border border-[#ebebef] bg-white px-5">
            <div className="border-b border-[#f0f0f3] py-4">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[14px] font-medium">Emergency fund</span>
                <span className="font-mono-fragment text-[13px]">{peso(profile.ef_current)} <span className="text-[color:var(--purch-taupe)]">/ {peso(ef.efTarget)}</span></span>
              </div>
              <div className="mt-2.5 h-[3px] w-full overflow-hidden rounded-full bg-[#f0f0f3]">
                <div className="h-full rounded-full bg-[color:var(--purch-ink)]" style={{ width: `${ef.efPct}%` }} />
              </div>
              <div className="mt-2 text-[12px] text-[color:var(--purch-taupe)]">
                {ef.efGap > 0 ? `${peso(ef.efGap)} to go${ef.efMonths ? ` · about ${ef.efMonths} month${ef.efMonths === 1 ? "" : "s"} at your surplus` : ""}` : "Funded — nice work."}
              </div>
            </div>
            <div className="flex items-baseline justify-between gap-3 border-b border-[#f0f0f3] py-4">
              <div>
                <div className="text-[14px] font-medium">Savings rate</div>
                <div className="text-[12px] text-[color:var(--purch-taupe)]">{peso(ef.surplus)} surplus of {peso(ef.income)} take-home</div>
              </div>
              <span className="font-mono-fragment text-[15px]">{(ef.savingsRate * 100).toFixed(0)}%</span>
            </div>
            {(profile.commitments || []).length > 0 && (
              <div className="flex items-baseline justify-between gap-3 border-b border-[#f0f0f3] py-4">
                <div>
                  <div className="text-[14px] font-medium">Dues each month</div>
                  <div className="text-[12px] text-[color:var(--purch-taupe)]">{view.nextDue ? `Next: ${view.nextDue.name} on day ${view.nextDue.due_day}` : "No commitments added"}</div>
                </div>
                <span className="font-mono-fragment text-[15px]">{peso((profile.commitments || []).reduce((s, c) => s + Number(c.amount || 0), 0))}</span>
              </div>
            )}
            {ef.fiYears > 0 && (
              <div className="flex items-baseline justify-between gap-3 py-4">
                <div>
                  <div className="text-[14px] font-medium">Financially free at {profile.fi_age}</div>
                  <div className="text-[12px] text-[color:var(--purch-taupe)]">{peso(ef.fiProjected)} projected vs {peso(ef.fiTarget)} target (rough, today’s pesos)</div>
                </div>
                <span className="font-mono-fragment whitespace-nowrap text-[11px] uppercase tracking-[0.12em] text-[color:var(--purch-muted-ink)]">{ef.fiVerdict}</span>
              </div>
            )}
          </div>
        </section>

        {/* Recent */}
        <section className="mt-8">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="m-0 font-serif-display text-[21px] tracking-tight">Recent</h2>
            <Link href="/log" className="text-[12px] font-medium text-[color:var(--purch-muted-ink)]" style={{ textDecoration: "none" }}>All activity</Link>
          </div>
          <div className="rounded-[22px] border border-[#ebebef] bg-white px-5">
            {view.recent.length === 0 ? (
              <p className="m-0 py-5 text-[13px] leading-relaxed text-[color:var(--purch-taupe)]">Nothing logged this month yet. Tap the + button to record your first expense.</p>
            ) : (
              view.recent.map((tx, i) => (
                <div key={`${tx.item}-${i}`} className="flex items-baseline justify-between gap-3 border-b border-[#f0f0f3] py-3.5 last:border-0">
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-medium">{tx.item}</div>
                    <div className="text-[12px] text-[color:var(--purch-taupe)]">{tx.category} · {String(tx.tx_timestamp).slice(5, 10)}</div>
                  </div>
                  <div className="whitespace-nowrap font-mono-fragment text-[13px]">{peso(tx.amount, 2)}</div>
                </div>
              ))
            )}
          </div>
        </section>

        <p className="mt-6 text-center font-mono-fragment text-[9px] uppercase tracking-[0.18em] text-[color:var(--purch-taupe)]">Personal budgeting tool · not a licensed adviser</p>
      </div>
    </PageShell>
  );
}

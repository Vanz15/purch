"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, AnalyticsResponse } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { PageShell } from "@/lib/ui";
import { Profile, analyzeProfile, kindOf, normalizeProfile, peso, planTotal } from "@/lib/profile";

const KIND_META = {
  need: { label: "Need", dot: "#9be3b4" },
  want: { label: "Want", dot: "#ffce8a" },
  giving: { label: "Giving", dot: "#c9bcff" },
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
      // Warm the cache so Log opens without a loading screen.
      api.transactions.list({ limit: 200 }).catch(() => {});
      api.wallets.list(false).catch(() => {});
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
    const byKind = { need: 0, want: 0, giving: 0 };
    for (const c of analytics?.categories || []) {
      const k = kindOf(profile, c.category) || "want";
      byKind[k] += Number(c.total || 0);
    }
    const spent = Number(analytics?.kpi?.total || 0);
    const plan = planTotal(profile);
    const left = plan - spent;
    const pct = plan > 0 ? Math.min(100, (spent / plan) * 100) : 0;
    const nextDue = [...(profile.commitments || [])].sort((x, y) => x.due_day - y.due_day)[0];
    let note = a.priority;
    if (plan > 0 && spent > plan) note = `You are ${peso(spent - plan)} over your ${peso(plan)} plan this month. Ease off wants until the month closes.`;
    return { a, spent, plan, left, pct, byKind, recent: analytics?.recent || [], nextDue, note, monthLabel: analytics?.month_label || "This month" };
  }, [profile, analytics]);

  if (!auth.ready || loading) {
    return (
      <PageShell active="/home">
        <div className="m-page pt-24 text-center text-[13px] text-[#63636f]">Loading…</div>
      </PageShell>
    );
  }

  if (error) {
    return (
      <PageShell active="/home">
        <div className="m-page pt-8">
          <div className="rounded-2xl border border-[#e8e8ee] bg-white p-5">
            <p className="m-0 text-[15px] font-semibold">Your dashboard could not load.</p>
            <p className="mt-2 text-[13px] leading-relaxed text-[#5f5f6e]">{error}</p>
            <p className="mt-1 text-[12px] text-[#63636f]">If this is a fresh setup, the API or profile storage is not ready yet.</p>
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
  const dateLine = new Date().toLocaleDateString("en-PH", { weekday: "short", month: "short", day: "numeric" });
  const initial = (profile.display_name || auth.name || "P").trim().charAt(0).toUpperCase() || "P";
  const ef = view.a;
  const duesAll = (profile.commitments || []).reduce((s, c) => s + Number(c.amount || 0), 0);

  return (
    <PageShell active="/home">
      <div className="m-page">
        <header className="flex items-center justify-between">
          <Link href="/plan" aria-label="Plan and settings" className="flex h-11 w-11 items-center justify-center rounded-full bg-[#181925] text-[16px] font-semibold text-white" style={{ textDecoration: "none" }}>
            {initial}
          </Link>
          <span className="text-[13px] font-medium text-[#63636f]">{dateLine}</span>
        </header>

        <div className="mt-8">
          <h1 className="m-0 text-[30px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#14141f]">
            {greeting}, {firstName}
          </h1>
          <p className="m-0 mt-1.5 text-[15px] leading-relaxed text-[#63636f]">Here is where your money stands today.</p>
        </div>

        {/* One number that matters */}
        <section className="mt-6 rounded-[26px] bg-[#15151f] p-5 text-white">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[13px] font-medium text-white/70">Left to spend · {view.monthLabel}</span>
            <span className="text-[13px] tabular-nums text-white/65">{view.pct.toFixed(0)}% used</span>
          </div>
          <div className={`mt-2 text-[38px] font-semibold leading-none tracking-[-0.02em] tabular-nums ${view.left < 0 ? "text-[#ffb4a2]" : "text-white"}`}>
            {view.plan > 0 ? peso(view.left) : "—"}
          </div>
          <p className="m-0 mt-2.5 text-[13px] text-white/65">
            {view.plan > 0 ? `${peso(view.spent)} spent of your ${peso(view.plan)} plan` : "Set category limits in Plan to see what is left."}
          </p>
          <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-white/15">
            <div className="h-full rounded-full" style={{ width: `${view.pct}%`, background: view.left < 0 ? "#ff9b85" : "#c7b8ff" }} />
          </div>
          <div className="mt-5 grid grid-cols-3 gap-3 border-t border-white/10 pt-4">
            {(["need", "want", "giving"] as const).map((k) => (
              <div key={k}>
                <div className="flex items-center gap-1.5 text-[12px] text-white/65">
                  <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: KIND_META[k].dot }} />
                  {KIND_META[k].label}
                </div>
                <div className="mt-1 text-[16px] font-semibold tabular-nums text-white">{peso(view.byKind[k])}</div>
              </div>
            ))}
          </div>
        </section>

        {/* Personalised next move */}
        <div className="mt-6 border-l-2 border-[#7c6edc] pl-4">
          <div className="text-[13px] font-semibold text-[#5b4bc4]">Your next step</div>
          <p className="m-0 mt-1 text-[15px] leading-relaxed text-[#14141f]">{view.note}</p>
          <Link href="/chat" className="mt-1.5 inline-block text-[13px] font-semibold text-[#5b4bc4]" style={{ textDecoration: "none" }}>Ask your advisor →</Link>
        </div>

        {/* Plan at a glance */}
        <section className="mt-8">
          <div className="mb-2.5 flex items-baseline justify-between">
            <h2 className="m-0 text-[18px] font-semibold tracking-[-0.01em]">Your plan</h2>
            <Link href="/plan" className="text-[13px] font-medium text-[#5f5f6e]" style={{ textDecoration: "none" }}>Edit</Link>
          </div>
          <div className="rounded-2xl border border-[#e8e8ee] bg-white px-4">
            <div className="border-b border-[#f0f0f3] py-4">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[14px] font-medium">Emergency fund</span>
                <span className="text-[14px] font-semibold tabular-nums">{peso(profile.ef_current)} <span className="font-normal text-[#63636f]">of {peso(ef.efTarget)}</span></span>
              </div>
              <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#ededf1]">
                <div className="h-full rounded-full bg-[#181925]" style={{ width: `${ef.efPct}%` }} />
              </div>
              <div className="mt-2 text-[13px] leading-relaxed text-[#63636f]">
                {ef.efGap > 0 ? `${peso(ef.efGap)} to go${ef.efMonths ? ` · about ${ef.efMonths} month${ef.efMonths === 1 ? "" : "s"} at your surplus` : ""}` : "Fully funded — nice work."}
              </div>
            </div>
            <div className="flex items-baseline justify-between gap-3 border-b border-[#f0f0f3] py-4">
              <div>
                <div className="text-[14px] font-medium">Savings rate</div>
                <div className="mt-0.5 text-[13px] text-[#63636f]">{peso(ef.surplus)} surplus of {peso(ef.income)} take-home</div>
              </div>
              <span className="text-[16px] font-semibold tabular-nums">{(ef.savingsRate * 100).toFixed(0)}%</span>
            </div>
            {(profile.commitments || []).length > 0 && (
              <div className="flex items-baseline justify-between gap-3 border-b border-[#f0f0f3] py-4">
                <div>
                  <div className="text-[14px] font-medium">Dues each month</div>
                  <div className="mt-0.5 text-[13px] text-[#63636f]">{view.nextDue ? `Next: ${view.nextDue.name} on day ${view.nextDue.due_day}` : "No commitments added"}</div>
                </div>
                <span className="text-[16px] font-semibold tabular-nums">{peso(duesAll)}</span>
              </div>
            )}
            {ef.fiYears > 0 && (
              <div className="flex items-baseline justify-between gap-3 py-4">
                <div>
                  <div className="text-[14px] font-medium">Financially free at {profile.fi_age}</div>
                  <div className="mt-0.5 text-[13px] leading-relaxed text-[#63636f]">{peso(ef.fiProjected)} projected vs {peso(ef.fiTarget)} target (rough, today’s pesos)</div>
                </div>
                <span className="whitespace-nowrap text-[13px] font-semibold text-[#14141f]">{ef.fiVerdict}</span>
              </div>
            )}
          </div>
        </section>

        {/* Recent */}
        <section className="mt-8">
          <div className="mb-2.5 flex items-baseline justify-between">
            <h2 className="m-0 text-[18px] font-semibold tracking-[-0.01em]">Recent</h2>
            <Link href="/log" className="text-[13px] font-medium text-[#5f5f6e]" style={{ textDecoration: "none" }}>All activity</Link>
          </div>
          <div className="rounded-2xl border border-[#e8e8ee] bg-white px-4">
            {view.recent.length === 0 ? (
              <p className="m-0 py-5 text-[14px] leading-relaxed text-[#63636f]">Nothing logged this month yet. Tap the + button to record your first expense.</p>
            ) : (
              view.recent.map((tx, i) => (
                <div key={`${tx.item}-${i}`} className="flex items-baseline justify-between gap-3 border-b border-[#f0f0f3] py-3.5 last:border-0">
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-medium">{tx.item}</div>
                    <div className="mt-0.5 text-[13px] text-[#63636f]">{tx.category} · {String(tx.tx_timestamp).slice(5, 10)}</div>
                  </div>
                  <div className="whitespace-nowrap text-[14px] font-semibold tabular-nums">{peso(tx.amount, 2)}</div>
                </div>
              ))
            )}
          </div>
        </section>

        <p className="mt-6 text-center text-[11px] text-[#7a7a87]">Personal budgeting tool — not a licensed financial adviser.</p>
      </div>
    </PageShell>
  );
}

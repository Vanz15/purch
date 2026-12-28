"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, ChevronRight, MessageCircle, ReceiptText, Target } from "lucide-react";
import { api, AnalyticsResponse } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { PageShell } from "@/lib/ui";
import { KIND_LABEL, Profile, kindOf, normalizeProfile, peso, planTotal } from "@/lib/profile";

const KIND_COLOR: Record<string, { bg: string; fg: string }> = {
  need: { bg: "#e3f4e8", fg: "#167a3a" },
  want: { bg: "#fff0d9", fg: "#a35a00" },
  giving: { bg: "#e8e6ff", fg: "#4b3fc0" },
};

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

  const derived = useMemo(() => {
    if (!profile) return null;
    const cats = analytics?.categories || [];
    const byKind = { need: 0, want: 0, giving: 0 };
    for (const c of cats) {
      const k = kindOf(profile, c.category) || "want";
      byKind[k] += Number(c.total || 0);
    }
    const spent = Number(analytics?.kpi?.total || 0);
    const plan = planTotal(profile);
    const monthlyCommitments = (profile.commitments || []).reduce((s, c) => s + Number(c.amount || 0), 0);
    const upcoming = [...(profile.commitments || [])].sort((a, b) => a.due_day - b.due_day)[0];
    return {
      spent,
      plan,
      left: plan - spent,
      byKind,
      recent: analytics?.recent || [],
      efPct: profile.ef_target > 0 ? Math.min(100, (profile.ef_current / profile.ef_target) * 100) : 0,
      monthlyCommitments,
      upcoming,
      monthLabel: analytics?.month_label || "This month",
    };
  }, [profile, analytics]);

  const initial = (profile?.display_name || auth.name || "P").trim().charAt(0).toUpperCase() || "P";

  if (!auth.ready || loading) {
    return (
      <PageShell active="/home">
        <div className="m-page pt-24 text-center text-sm text-[color:var(--purch-taupe)]">Loading…</div>
      </PageShell>
    );
  }

  if (error) {
    return (
      <PageShell active="/home">
        <div className="m-page pt-10">
          <div className="m-card p-5">
            <p className="m-0 text-[15px] font-semibold">Your dashboard could not load.</p>
            <p className="mt-2 text-[13px] leading-relaxed text-[color:var(--purch-muted-ink)]">{error}</p>
            <p className="mt-1 text-[12px] text-[color:var(--purch-taupe)]">
              If this is a fresh setup, apply the profile migration in Supabase first.
            </p>
            <button onClick={load} className="m-btn mt-4">Try again</button>
          </div>
        </div>
      </PageShell>
    );
  }

  if (!profile || !derived) return null;
  const firstName = (profile.display_name || auth.name || "there").trim().split(/\s+/)[0];

  return (
    <PageShell active="/home">
      <div className="m-page">
        {/* Top row: avatar + bell (reference layout) */}
        <div className="flex items-center justify-between pt-2">
          <Link href="/plan" aria-label="Plan and settings" className="flex h-11 w-11 items-center justify-center rounded-full bg-[#ececf1] text-[15px] font-semibold text-[color:var(--purch-ink)]">
            {initial}
          </Link>
          <Link href="/plan#commitments" aria-label="Upcoming commitments" className="flex h-11 w-11 items-center justify-center rounded-full bg-[#f4f4f6] text-[color:var(--purch-ink)]">
            <Bell size={19} />
          </Link>
        </div>

        <h1 className="m-greeting mt-7 mb-0">
          Hi {firstName},
          <span className="block font-normal text-[#9a9aa3]">how can I help today?</span>
        </h1>

        {/* This month: the number that matters */}
        <div className="m-card mt-7 px-5 py-5" style={{ background: "#f4f4f6" }}>
          <div className="flex items-baseline justify-between">
            <span className="text-[12px] font-medium uppercase tracking-[0.08em] text-[color:var(--purch-taupe)]">Spent · {derived.monthLabel}</span>
            <span className="text-[12px] text-[color:var(--purch-taupe)]">of {peso(derived.plan)} plan</span>
          </div>
          <div className="mt-1 text-[34px] font-semibold leading-tight tracking-tight text-[color:var(--purch-ink)]">{peso(derived.spent)}</div>
          <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-black/10">
            <div className="h-full rounded-full" style={{ width: `${derived.plan > 0 ? Math.min(100, (derived.spent / derived.plan) * 100) : 0}%`, background: derived.left < 0 ? "#ff3e00" : "var(--purch-accent)" }} />
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
            <span className={derived.left < 0 ? "font-semibold text-[#c2410c]" : "text-[color:var(--purch-muted-ink)]"}>
              {derived.left < 0 ? `${peso(-derived.left)} over plan` : `${peso(derived.left)} left`}
            </span>
            <span className="flex flex-wrap gap-1.5">
              {(["need", "want", "giving"] as const).map((k) => (
                <span key={k} className="m-pill" style={{ background: KIND_COLOR[k].bg, color: KIND_COLOR[k].fg }}>
                  {KIND_LABEL[k]} {peso(derived.byKind[k])}
                </span>
              ))}
            </span>
          </div>
        </div>

        {/* Featured actions — the reference's "Featured Agents" card */}
        <div className="m-card mt-5 px-2">
          <div className="px-3 pb-1 pt-3 text-[15px] font-semibold text-[color:var(--purch-ink)]">Featured</div>
          <HomeRow href="/log?add=1" icon={<ReceiptText size={18} />} iconBg="#ff7a1a" title="Quick Log" sub="Record an expense in seconds" pill="Ready" pillBg="#ffb38a" pillFg="#7c2d12" />
          <HomeRow href="/chat" icon={<MessageCircle size={18} />} iconBg="#22a447" title="Ask Advisor" sub="Chat about your spending and plan" pill="Online" pillBg="#a8e6b8" pillFg="#14532d" />
          <HomeRow href="/plan" icon={<Target size={18} />} iconBg="#2c78fc" title="Plan" sub="Budgets, emergency fund, commitments" pill="Synced" pillBg="#b6d4ff" pillFg="#1e3a8a" />
        </div>

        {/* EF + commitments */}
        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="m-card p-5">
            <div className="text-[12px] font-medium uppercase tracking-[0.08em] text-[color:var(--purch-taupe)]">Emergency fund</div>
            <div className="mt-1 text-[22px] font-semibold tracking-tight">{peso(profile.ef_current)}</div>
            <div className="text-[12px] text-[color:var(--purch-taupe)]">of {peso(profile.ef_target)} target</div>
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-black/10">
              <div className="h-full rounded-full bg-[#33c758]" style={{ width: `${derived.efPct}%` }} />
            </div>
            <div className="mt-1.5 text-[12px] text-[color:var(--purch-muted-ink)]">{profile.ef_target > 0 ? `${derived.efPct.toFixed(0)}% funded` : "Set a target in Plan"}</div>
          </div>
          <div className="m-card p-5">
            <div className="text-[12px] font-medium uppercase tracking-[0.08em] text-[color:var(--purch-taupe)]">Commitments / month</div>
            <div className="mt-1 text-[22px] font-semibold tracking-tight">{peso(derived.monthlyCommitments)}</div>
            <div className="text-[12px] text-[color:var(--purch-taupe)]">
              {derived.upcoming ? `Next: ${derived.upcoming.name} on day ${derived.upcoming.due_day}` : "No commitments added"}
            </div>
            <Link href="/plan#commitments" className="mt-3 inline-flex items-center gap-1 text-[12px] font-semibold text-[color:var(--purch-accent)]">
              Manage <ChevronRight size={13} />
            </Link>
          </div>
        </div>

        {/* Recent */}
        <div className="m-card mt-5 px-2">
          <div className="flex items-center justify-between px-3 pb-1 pt-3">
            <span className="text-[15px] font-semibold text-[color:var(--purch-ink)]">Recent</span>
            <Link href="/log" className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[color:var(--purch-muted-ink)]">All <ChevronRight size={13} /></Link>
          </div>
          {derived.recent.length === 0 ? (
            <div className="px-3 pb-4 pt-1 text-[13px] text-[color:var(--purch-taupe)]">
              Nothing logged this month yet. Tap <span className="font-semibold text-[color:var(--purch-ink)]">+</span> or ask in Chat.
            </div>
          ) : (
            derived.recent.map((tx, i) => (
              <div key={`${tx.item}-${i}`} className="m-row">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium text-[color:var(--purch-ink)]">{tx.item}</div>
                  <div className="text-[12px] text-[color:var(--purch-taupe)]">{tx.category} · {String(tx.tx_timestamp).slice(0, 10)}</div>
                </div>
                <div className="text-[14px] font-semibold tabular-nums">{peso(tx.amount, 2)}</div>
              </div>
            ))
          )}
        </div>
      </div>
    </PageShell>
  );
}

function HomeRow({ href, icon, iconBg, title, sub, pill, pillBg, pillFg }: { href: string; icon: React.ReactNode; iconBg: string; title: string; sub: string; pill: string; pillBg: string; pillFg: string }) {
  return (
    <Link href={href} className="m-row" style={{ textDecoration: "none", color: "inherit" }}>
      <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full text-white" style={{ background: iconBg }}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold text-[color:var(--purch-ink)]">{title}</span>
        <span className="block truncate text-[12px] text-[color:var(--purch-taupe)]">{sub}</span>
      </span>
      <span className="m-pill" style={{ background: pillBg, color: pillFg }}>{pill}</span>
    </Link>
  );
}

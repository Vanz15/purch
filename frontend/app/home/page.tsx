"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent as ReactUIEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronLeft, ChevronRight, Flame, TriangleAlert } from "lucide-react";
import { api, AnalyticsResponse, WalletRow, friendlyApiError, peekCache } from "@/lib/api";
import { PageSkeleton } from "@/components/PageSkeleton";
import { useAuthGuard } from "@/lib/useAuth";
import { PageShell } from "@/lib/ui";
import { ProfileMenu } from "@/components/ProfileMenu";
import { Profile, analyzeProfile, kindOf, normalizeProfile, peso, planTotal } from "@/lib/profile";
import type { SpendCategory } from "@/components/hairline/spending-ring";
import { BalanceMeter } from "@/components/hairline/balance-meter";
import type { StreakDay } from "@/components/hairline/streak-chain";
import { ActivityHeatmap } from "@/components/hairline/activity-heatmap";
import { DonutChart } from "@/components/hairline/donut-chart";
import { ComboChart } from "@/components/hairline/combo-chart";

function localISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function currentStreak(dates: string[], today = localISODate(new Date())): { count: number; gracePending: boolean } {
  const set = new Set(dates);
  const cursor = new Date(`${today}T00:00:00`);
  const yesterdayDate = new Date(cursor);
  yesterdayDate.setDate(cursor.getDate() - 1);
  const yesterday = localISODate(yesterdayDate);
  // Today is still open; yesterday can be covered by the 1-day grace.
  if (!set.has(today)) cursor.setDate(cursor.getDate() - 1);
  let run = 0;
  let graceUsed = false;
  let gracePending = false;
  while (true) {
    const d = localISODate(cursor);
    if (set.has(d)) {
      run += 1;
      cursor.setDate(cursor.getDate() - 1);
      continue;
    }
    if (d === yesterday && !graceUsed) {
      graceUsed = true;
      gracePending = true;
      cursor.setDate(cursor.getDate() - 1);
      continue;
    }
    break;
  }
  return { count: run, gracePending: gracePending && run > 0 };
}

function bestStreak(dates: string[]): number {
  const sorted = Array.from(new Set(dates)).sort();
  let best = 0, run = 0, prev: number | null = null;
  for (const d of sorted) {
    const t = new Date(`${d}T00:00:00`).getTime();
    run = prev !== null && Math.round((t - prev) / 86400000) === 1 ? run + 1 : 1;
    if (run > best) best = run;
    prev = t;
  }
  return best;
}

const KIND_META = {
  need: { label: "Need", dot: "#9be3b4" },
  want: { label: "Want", dot: "#ffce8a" },
  giving: { label: "Giving", dot: "#c9bcff" },
} as const;

export default function HomePage() {
  const router = useRouter();
  const auth = useAuthGuard();
  // Lazy-init from in-memory cache so client-side navigation (Plan/Settings →
  // Home) paints instantly instead of flashing a loading skeleton. On a hard
  // reload the cache is empty on both server and client, so no hydration diff.
  const cachedProfileRes = peekCache<{ profile: any; onboarding_complete: boolean }>("profile");
  const cachedAnalytics = peekCache<AnalyticsResponse>("analytics:0:0");
  const cachedWallets = peekCache<{ wallets: WalletRow[] }>("wallets:false");
  const hasCachedHome = !!(cachedProfileRes?.onboarding_complete && cachedAnalytics);
  const [profile, setProfile] = useState<Profile | null>(() =>
    cachedProfileRes?.onboarding_complete ? normalizeProfile(cachedProfileRes.profile) : null
  );
  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(() => cachedAnalytics ?? null);
  const [wallets, setWallets] = useState<WalletRow[]>(() =>
    (cachedWallets?.wallets || []).filter((x) => !x.is_archived)
  );
  const [txs, setTxs] = useState<any[]>([]);
  const [loading, setLoading] = useState(() => !hasCachedHome);
  const [error, setError] = useState("");
  const [openCat, setOpenCat] = useState<string | null>(null);
  const [parts, setParts] = useState<Record<string, SpendCategory[]>>({});
  const [slide, setSlide] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const [noSpendBusy, setNoSpendBusy] = useState<"today" | "yesterday" | null>(null);
  const [noSpendError, setNoSpendError] = useState("");
  const slidesRef = useRef<HTMLDivElement>(null);
  const scrollTargetRef = useRef<number | null>(null);
  const SLIDE_COUNT = 2;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError("");
    }
    try {
      const [p, a, w, t] = await Promise.all([
        api.profile.get(),
        api.analytics.get(0, 0),
        api.wallets.list(false).catch(() => ({ wallets: [] as WalletRow[] })),
        api.transactions.list({ limit: 1000 }).catch(() => ({ transactions: [] })),
      ]);
      if (!p.onboarding_complete) {
        router.replace("/onboarding");
        return;
      }
      setProfile(normalizeProfile(p.profile));
      setAnalytics(a);
      setWallets((w?.wallets || []).filter((x: WalletRow) => !x.is_archived));
      setTxs(t?.transactions || []);
    } catch (e: any) {
      // A failed silent refresh keeps the cached dashboard on screen.
      if (!silent) setError(friendlyApiError(e, "Could not load your dashboard."));
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    if (!auth.ready) return;
    // Cached profile + analytics already painted by the lazy initial state;
    // refresh fresh numbers silently. Otherwise do a normal load.
    const cp = peekCache<{ profile: any; onboarding_complete: boolean }>("profile");
    const ca = peekCache<AnalyticsResponse>("analytics:0:0");
    const cw = peekCache<{ wallets: WalletRow[] }>("wallets:false");
    if (cp?.onboarding_complete && ca) {
      setProfile(normalizeProfile(cp.profile));
      setAnalytics(ca);
      if (cw?.wallets) setWallets(cw.wallets.filter((x) => !x.is_archived));
      setLoading(false);
      void load(true);
    } else {
      void load(false);
    }
  }, [auth.ready, load]);

  // When a ring category opens, load its parts (top items) from the user's transactions.
  useEffect(() => {
    if (!openCat || parts[openCat]) return;
    let alive = true;
    const cat = openCat;
    api.transactions.list({ category: cat, limit: 200 }).then((res: any) => {
      if (!alive) return;
      const map = new Map<string, number>();
      for (const tx of res.transactions || []) {
        const name = String(tx.item || "Other").trim() || "Other";
        map.set(name, (map.get(name) || 0) + Number(tx.amount || 0));
      }
      const list: SpendCategory[] = Array.from(map.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([name, value], i) => ({
          id: `${cat}-${i}`,
          label: name.length > 16 ? `${name.slice(0, 15)}…` : name,
          value: Math.max(0, Math.round(value * 100) / 100),
        }));
      setParts((prev) => ({ ...prev, [cat]: list }));
    }).catch(() => {
      if (alive) setParts((prev) => ({ ...prev, [cat]: [] }));
    });
    return () => { alive = false; };
  }, [openCat, parts]);

  const ringData = useMemo<SpendCategory[]>(() => {
    if (!profile) return [];
    return (analytics?.categories || [])
      .filter((c) => Number(c.total) > 0)
      .map((c) => {
        const planned = profile.categories.find((x) => x.name === c.category);
        return {
          id: c.category,
          label: c.category,
          value: Number(c.total),
          budget: planned && planned.monthly_limit > 0 ? planned.monthly_limit : undefined,
          children: parts[c.category],
        };
      });
  }, [profile, analytics, parts]);

  const heatmapDays = useMemo(() => {
    const counts = new Map<string, number>();
    for (const tx of txs) {
      const d = String(tx?.tx_timestamp || "").slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) counts.set(d, (counts.get(d) || 0) + 1);
    }
    return Array.from(counts.entries()).map(([date, value]) => ({ date, value }));
  }, [txs]);

  const comboDays = useMemo(
    () =>
      (analytics?.trend || []).map((p) => ({
        key: p.iso,
        label: p.day,
        title: p.iso,
        value: Number(p.total || 0),
      })),
    [analytics]
  );

  // Category limits at or above 80% this month → alert banner (same threshold
  // the chat uses after logging a purchase).
  const limitAlerts = useMemo(() => {
    if (!profile) return [];
    const spentBy = new Map<string, number>();
    for (const c of analytics?.categories || []) {
      spentBy.set(String(c.category || "").trim().toLowerCase(), Number(c.total) || 0);
    }
    return profile.categories
      .filter((c) => Number(c.monthly_limit) > 0)
      .map((c) => {
        const limit = Number(c.monthly_limit) || 0;
        const spent = spentBy.get(c.name.trim().toLowerCase()) ?? 0;
        return { name: c.name, limit, spent, pct: limit > 0 ? spent / limit : 0 };
      })
      .filter((a) => a.pct >= 0.8)
      .sort((a, b) => b.pct - a.pct);
  }, [profile, analytics]);

  const todayStr = localISODate(now);
  const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayStr = localISODate(yesterdayDate);
  const checkins = profile?.checkins || [];
  const noSpendDays = profile?.no_spend_days || [];
  const activityDays = useMemo(
    () => Array.from(new Set([...(profile?.checkins || []), ...(profile?.no_spend_days || [])])),
    [profile]
  );
  const streakInfo = useMemo(() => currentStreak(activityDays, todayStr), [activityDays, todayStr]);
  const streak = streakInfo.count;
  const streakHistory = useMemo<StreakDay[]>(() => {
    const out: StreakDay[] = [];
    if (activityDays.length === 0) return out; // no history before the first check-in
    const first = [...activityDays].sort()[0];
    for (let i = 29; i >= 1; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const iso = localISODate(d);
      if (iso < first) continue;
      out.push(activityDays.includes(iso) ? "done" : "missed");
    }
    return out;
  }, [activityDays, now]);

  const hasTxToday = useMemo(
    () =>
      (txs || []).some((tx: any) => String(tx?.tx_timestamp || "").slice(0, 10) === todayStr) ||
      (analytics?.recent || []).some((tx: any) => String(tx?.tx_timestamp || "").slice(0, 10) === todayStr),
    [txs, analytics, todayStr]
  );
  const hasTxYesterday = useMemo(
    () =>
      (txs || []).some((tx: any) => String(tx?.tx_timestamp || "").slice(0, 10) === yesterdayStr) ||
      (analytics?.recent || []).some((tx: any) => String(tx?.tx_timestamp || "").slice(0, 10) === yesterdayStr),
    [txs, analytics, yesterdayStr]
  );
  const todayNoSpend = noSpendDays.includes(todayStr) && !hasTxToday;
  const todayChecked = checkins.includes(todayStr);
  const yesterdayChecked = checkins.includes(yesterdayStr) || noSpendDays.includes(yesterdayStr);
  const noSpendOpen = now.getHours() >= 20;
  const canConfirmToday = noSpendOpen && !todayChecked && !todayNoSpend && !hasTxToday;
  const showGrace = !yesterdayChecked && !hasTxYesterday;
  const canConfirmYesterday = noSpendOpen && showGrace;

  async function completeToday() {
    if (!profile || profile.checkins.includes(todayStr)) return;
    const next = normalizeProfile({ ...profile, checkins: [...profile.checkins, todayStr].slice(-400) });
    await api.profile.save(next, true);
    setProfile(next);
  }

  async function confirmNoSpend(target: "today" | "yesterday") {
    if (!profile || noSpendBusy) return;
    setNoSpendBusy(target);
    setNoSpendError("");
    try {
      const res = await api.profile.markNoSpend(target === "today" ? todayStr : yesterdayStr);
      setProfile((cur) =>
        cur ? normalizeProfile({ ...cur, checkins: res.checkins, no_spend_days: res.no_spend_days }) : cur
      );
      setNow(new Date());
    } catch (e: any) {
      setNoSpendError(friendlyApiError(e, "Could not confirm No-Spend Day."));
    } finally {
      setNoSpendBusy(null);
    }
  }

  // First logged expense of the day automatically keeps the streak alive.
  useEffect(() => {
    if (!profile || !analytics) return;
    if (profile.checkins.includes(todayStr)) return;
    const hasRecentToday = (analytics.recent || []).some((tx: any) => String(tx.tx_timestamp || "").slice(0, 10) === todayStr);
    if (hasRecentToday) completeToday().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, analytics, todayStr]);

  // Notification click opens /home#logging-activity: scroll to the card once loaded.
  useEffect(() => {
    if (loading || !profile) return;
    const scroll = () => {
      if (typeof window === "undefined" || window.location.hash !== "#logging-activity") return;
      window.setTimeout(() => {
        document.getElementById("logging-activity")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 200);
    };
    scroll();
    window.addEventListener("hashchange", scroll);
    return () => window.removeEventListener("hashchange", scroll);
  }, [loading, profile]);

  // Hero card 1: net worth from active wallets (same formula as Accounts).
  const worth = useMemo(() => {
    const active = wallets.filter((w) => !w.is_archived);
    const isDebt = (t: string) => t === "Debt" || t === "Loan";
    const debts = active.filter((w) => isDebt(w.wallet_type)).reduce((s, w) => s + Number(w.balance || 0), 0);
    const owedToYou = active.filter((w) => w.wallet_type === "Lent").reduce((s, w) => s + Number(w.balance || 0), 0);
    const cashAndSavings = active.filter((w) => !isDebt(w.wallet_type) && w.wallet_type !== "Lent").reduce((s, w) => s + Number(w.balance || 0), 0);
    const assets = cashAndSavings + owedToYou;
    const netWorth = assets - debts;
    const total = assets + debts;
    return {
      count: active.length,
      cashAndSavings,
      owedToYou,
      assets,
      debts,
      netWorth,
      assetShare: total > 0 ? (assets / total) * 100 : 0,
      debtShare: total > 0 ? (debts / total) * 100 : 0,
    };
  }, [wallets]);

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

  function goToSlide(index: number) {
    const next = Math.max(0, Math.min(SLIDE_COUNT - 1, index));
    if (next === slide) return;
    scrollTargetRef.current = next;
    setSlide(next);
    const el = slidesRef.current;
    if (el) el.scrollTo({ left: next * el.clientWidth, behavior: "smooth" });
  }

  function onSlidesScroll(e: ReactUIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    const idx = Math.max(0, Math.min(SLIDE_COUNT - 1, Math.round(el.scrollLeft / Math.max(1, el.clientWidth))));
    if (scrollTargetRef.current !== null) {
      // Programmatic smooth scroll: wait until the target slide is reached so
      // the dots don't flicker through the intermediate position.
      if (idx === scrollTargetRef.current) scrollTargetRef.current = null;
      return;
    }
    if (idx !== slide) setSlide(idx);
  }



  if (!auth.ready || loading) {
    return (
      <PageShell active="/home">
        <PageSkeleton variant="home" />
      </PageShell>
    );
  }

  if (error) {
    const connectionIssue = /internet connection|can't reach/i.test(error);
    return (
      <PageShell active="/home">
        <div className="m-page pt-8">
          <div className="rounded-2xl border border-[#e8e8ee] bg-white p-5">
            <p className="m-0 text-[15px] font-semibold">
              {connectionIssue ? "You're offline or can't reach Purch." : "Your dashboard could not load."}
            </p>
            <p className="mt-2 text-[13px] leading-relaxed text-[#5f5f6e]">{error}</p>
            <p className="mt-1 text-[12px] leading-relaxed text-[#63636f]">
              {connectionIssue
                ? "This is an internet connection problem. Reconnect to Wi-Fi or mobile data, then tap Try again."
                : "If this is a fresh setup, the API or profile storage is not ready yet. Try again in a moment."}
            </p>
            <button onClick={() => { void load(); }} className="m-btn mt-4">Try again</button>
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
  const ef = view.a;
  const duesAll = (profile.commitments || []).reduce((s, c) => s + Number(c.amount || 0), 0);

  return (
    <PageShell active="/home">
      <div className="m-page">
        <header className="flex items-center justify-between">
          <ProfileMenu />
          <span className="text-[13px] font-medium text-[#63636f]">{dateLine}</span>
        </header>

        <div className="mt-8">
          <h1 className="m-0 text-[30px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#14141f]">
            {greeting}, {firstName}
          </h1>
          <p className="m-0 mt-1.5 text-[15px] leading-relaxed text-[#63636f]">Here is where your money stands today.</p>
        </div>

        {/* Logging activity: daily transaction count heatmap */}
        <section id="logging-activity" className="mt-6 scroll-mt-24">
          <ActivityHeatmap
            data={heatmapDays}
            end={todayStr}
            weeks={26}
            unit={{ one: "transaction", other: "transactions" }}
            color="var(--chart-1)"
            title="Logging Activity"
            description="Transactions logged per day"
            locales="en-PH"
            action={
              <div className="flex items-center gap-1.5 rounded-full border border-[#fde3b4] bg-[#fff8ec] px-3 py-1.5 text-[12px] font-semibold text-[#92400e] shadow-[0_1px_2px_rgba(146,64,14,0.06)]">
                <Flame size={14} className="text-[#f97316]" fill="#fb923c" aria-hidden="true" />
                <span className="tabular-nums">{streak}</span>
                <span className="font-medium text-[#b45309]">
                  day{streak === 1 ? "" : "s"} streak
                </span>
              </div>
            }
          />

          <div className="mt-3 rounded-2xl border border-[#e8e8ee] bg-white px-4 py-4 shadow-[0_2px_10px_rgba(24,25,37,0.03)]">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[13.5px] font-semibold text-[#181925]">No-Spend Day Check-in</div>
                <p className="m-0 mt-1 text-[12px] leading-relaxed text-[#63636f]">
                  {todayNoSpend
                    ? "No-Spend Day confirmed for today. Your streak is counted."
                    : todayChecked || hasTxToday
                      ? "Today is already counted toward your streak."
                      : noSpendOpen
                        ? "No spending today? Confirm a No-Spend Day to keep your streak."
                        : "No-Spend Day check-in opens at 8:00 PM."}
                </p>
              </div>
            </div>

            {todayNoSpend ? (
              <div className="mt-3 inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[#f0fbf3] px-3 text-[12px] font-semibold text-[#166534]">
                <Check size={14} aria-hidden="true" /> No-Spend Day Confirmed
              </div>
            ) : !(todayChecked || hasTxToday) ? (
              <button
                type="button"
                onClick={() => { void confirmNoSpend("today"); }}
                disabled={!canConfirmToday || noSpendBusy !== null}
                className="mt-3 inline-flex min-h-[40px] items-center justify-center rounded-full bg-[#181925] px-4 text-[12.5px] font-semibold text-white transition disabled:cursor-not-allowed disabled:bg-[#ececf1] disabled:text-[#8a8a96]"
              >
                {noSpendBusy === "today" ? "Confirming…" : "Confirm No-Spend Day"}
              </button>
            ) : null}

            {streakInfo.gracePending && (
              <p className="m-0 mt-3 text-[12px] leading-relaxed text-[#92400e]">
                One-day grace pending for yesterday. Confirm it before midnight to keep your streak.
              </p>
            )}

            {showGrace && (
              <div className="mt-3 border-t border-[#f0f0f3] pt-3">
                <p className="m-0 text-[12px] leading-relaxed text-[#63636f]">
                  {noSpendOpen
                    ? "Missed yesterday? You can still confirm a No-Spend Day for yesterday until midnight."
                    : "Yesterday's grace check-in opens at 8:00 PM."}
                </p>
                <button
                  type="button"
                  onClick={() => { void confirmNoSpend("yesterday"); }}
                  disabled={!canConfirmYesterday || noSpendBusy !== null}
                  className="mt-2 inline-flex min-h-[40px] items-center justify-center rounded-full border border-[#e4e4ea] bg-white px-4 text-[12.5px] font-semibold text-[#181925] transition disabled:cursor-not-allowed disabled:border-[#f0f0f3] disabled:text-[#a0a0aa]"
                >
                  {noSpendBusy === "yesterday" ? "Confirming…" : "Confirm Yesterday as No-Spend Day"}
                </button>
              </div>
            )}

            {noSpendError && <p className="m-0 mt-2 text-[12px] leading-relaxed text-[#b91c1c]">{noSpendError}</p>}
          </div>
        </section>

        {/* Category limits close to (or past) their monthly cap */}
        {limitAlerts.length > 0 && (
          <section className="mt-4 flex flex-col gap-2" aria-label="Category limit alerts">
            {limitAlerts.map((a) => {
              const over = a.spent > a.limit;
              const pct = Math.round(a.pct * 100);
              return (
                <Link
                  key={a.name}
                  href="/plan"
                  className="block rounded-2xl border px-3.5 py-3 no-underline transition-transform active:scale-[0.99]"
                  style={{
                    background: over ? "#fef2f2" : "#fff8ec",
                    borderColor: over ? "#fecaca" : "#fde3b4",
                  }}
                >
                  <div className="flex items-start gap-2.5">
                    <TriangleAlert
                      size={17}
                      className="mt-0.5 shrink-0"
                      style={{ color: over ? "#b91c1c" : "#b45309" }}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-semibold" style={{ color: over ? "#991b1b" : "#92400e" }}>
                        {over ? `${a.name} limit reached` : `${a.name} is at ${pct}% of its limit`}
                      </div>
                      <div className="mt-0.5 text-[12.5px] leading-relaxed" style={{ color: over ? "#b91c1c" : "#a16207" }}>
                        {over
                          ? `${peso(a.spent, 2)} spent of ${peso(a.limit)} — ${peso(a.spent - a.limit, 2)} over this month.`
                          : `${peso(a.spent, 2)} spent of ${peso(a.limit)} — ${peso(a.limit - a.spent, 2)} left this month.`}
                      </div>
                    </div>
                    <span className="whitespace-nowrap pt-0.5 text-[12px] font-semibold" style={{ color: over ? "#991b1b" : "#92400e" }}>
                      Adjust
                    </span>
                  </div>
                </Link>
              );
            })}
          </section>
        )}

        {/* Money overview slideshow: swipe left/right. Slide 1 = Net worth, slide 2 = Left to spend. */}
        <section className="mt-6" aria-label="Money overview">
          <div
            ref={slidesRef}
            onScroll={onSlidesScroll}
            onPointerDown={() => { scrollTargetRef.current = null; }}
            className="home-slides flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-[26px]"
            role="region"
            aria-roledescription="carousel"
            aria-label="Money overview cards"
          >
            {/* Slide 1 (default): Net worth */}
            <article
              role="group"
              aria-roledescription="slide"
              aria-label="1 of 2: Net worth"
              className="w-full min-w-full shrink-0 snap-center snap-always rounded-[26px] bg-[#15151f] p-5 text-white"
            >
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[13px] font-medium text-white/70">Net worth · All accounts</span>
                <span className="text-[13px] tabular-nums text-white/65">
                  {worth.count === 0 ? "No accounts yet" : `${worth.count} ${worth.count === 1 ? "account" : "accounts"}`}
                </span>
              </div>
              <div className={`mt-2 text-[38px] font-semibold leading-none tracking-[-0.02em] tabular-nums ${worth.netWorth < 0 ? "text-[#ffb4a2]" : "text-white"}`}>
                {worth.netWorth < 0 ? `-${peso(Math.abs(worth.netWorth))}` : peso(worth.netWorth)}
              </div>
              <p className="m-0 mt-2.5 text-[13px] text-white/65">
                {worth.count === 0
                  ? "Add a wallet in Accounts to see your net worth."
                  : `${peso(worth.assets)} assets − ${peso(worth.debts)} debts`}
              </p>
              <div className="mt-4 flex h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                {worth.assets + worth.debts > 0 && (
                  <>
                    <div className="h-full" style={{ width: `${worth.assetShare}%`, background: "#c7b8ff" }} />
                    <div className="h-full" style={{ width: `${worth.debtShare}%`, background: "#ff9b85" }} />
                  </>
                )}
              </div>
              <div className="mt-5 grid grid-cols-3 gap-3 border-t border-white/10 pt-4">
                {[
                  { key: "cash", label: "Cash & savings", value: worth.cashAndSavings, dot: "#9be3b4" },
                  { key: "lent", label: "Owed to you", value: worth.owedToYou, dot: "#7dd3fc" },
                  { key: "debt", label: "Debts", value: worth.debts, dot: "#ffb4a2" },
                ].map((item) => (
                  <div key={item.key}>
                    <div className="flex items-center gap-1.5 text-[12px] text-white/65">
                      <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: item.dot }} />
                      {item.label}
                    </div>
                    <div className="mt-1 text-[16px] font-semibold tabular-nums text-white">{peso(item.value)}</div>
                  </div>
                ))}
              </div>
            </article>

            {/* Slide 2: Left to spend (same as before) */}
            <article
              role="group"
              aria-roledescription="slide"
              aria-label="2 of 2: Left to spend"
              className="w-full min-w-full shrink-0 snap-center snap-always rounded-[26px] bg-[#15151f] p-5 text-white"
            >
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
            </article>
          </div>

          {/* Controls: dots + arrows. Swiping works on the cards themselves. */}
          <div className="mt-3 flex items-center justify-between gap-3 px-1">
            <span className="min-w-0 truncate text-[12px] font-medium text-[#7a7a87]" aria-live="polite">
              {slide === 0 ? "Net worth" : "Left to spend"}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => goToSlide(slide - 1)}
                disabled={slide === 0}
                aria-label="Previous card"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-[#e4e4ea] bg-white text-[#2a2a35] transition-opacity disabled:opacity-35"
              >
                <ChevronLeft size={16} aria-hidden="true" />
              </button>
              <div className="flex items-center gap-1.5">
                {[0, 1].map((i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => goToSlide(i)}
                    aria-label={i === 0 ? "Show net worth card" : "Show left to spend card"}
                    aria-current={slide === i ? "true" : undefined}
                    className="h-2 rounded-full transition-all"
                    style={{ width: slide === i ? 18 : 8, background: slide === i ? "#7c6edc" : "#d4d4dc" }}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={() => goToSlide(slide + 1)}
                disabled={slide === SLIDE_COUNT - 1}
                aria-label="Next card"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-[#e4e4ea] bg-white text-[#2a2a35] transition-opacity disabled:opacity-35"
              >
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            </div>
            <span className="text-[12px] tabular-nums text-[#7a7a87]">{slide + 1} / {SLIDE_COUNT}</span>
          </div>
        </section>

        {/* Personalised next move */}
        <div className="mt-6 border-l-2 border-[#7c6edc] pl-4">
          <div className="text-[13px] font-semibold text-[#5b4bc4]">Your next step</div>
          <p className="m-0 mt-1 text-[15px] leading-relaxed text-[#14141f]">{view.note}</p>
          <Link href="/chat" className="mt-1.5 inline-block text-[13px] font-semibold text-[#5b4bc4]" style={{ textDecoration: "none" }}>Ask your advisor →</Link>
        </div>

        {/* Where the money went: Hairline DonutChart with category legend */}
        {ringData.length > 0 && (
          <section className="mt-8">
            <DonutChart
              title="Where Your Money Went This Month"
              description={view.monthLabel}
              data={ringData.map((d, i) => ({
                id: d.id,
                label: d.label,
                value: d.value,
                color: `var(--chart-${(i % 5) + 1})`,
              }))}
              centerLabel="Spent"
              format={{ style: "currency", currency: "PHP", maximumFractionDigits: 0 }}
              locales="en-PH"
              action={
                <Link href="/log" className="text-[13px] font-medium text-[#5f5f6e]" style={{ textDecoration: "none" }}>
                  All activity
                </Link>
              }
            />
          </section>
        )}

        {/* Daily spending with rolling average */}
        {comboDays.length > 0 && (
          <section className="mt-8">
            <ComboChart
              title="Daily Spending"
              days={comboDays}
              series={["Spent", "7-day average"]}
              format={{ style: "currency", currency: "PHP", maximumFractionDigits: 0 }}
              locales="en-PH"
            />
          </section>
        )}

        {/* Cash flow: Hairline BalanceMeter using actual logged income when available */}
        <section className="mt-8">
          <h2 className="m-0 mb-2.5 text-[18px] font-semibold tracking-[-0.01em]">Cash flow this month</h2>
          <BalanceMeter
            title="Net so far"
            inflow={{
              label: Number(analytics?.income_total || 0) > 0 ? "Income logged" : "Take-home plan",
              value: Number(analytics?.income_total || 0) > 0 ? Number(analytics?.income_total) : ef.income,
            }}
            outflow={{ label: "Spent + dues", value: view.spent + ef.dues }}
            format={{ style: "currency", currency: "PHP", maximumFractionDigits: 0 }}
            locales="en-PH"
          />
        </section>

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

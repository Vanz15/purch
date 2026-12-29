"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent as ReactUIEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, ClipboardList, LogOut, Settings, TriangleAlert } from "lucide-react";
import { api, AnalyticsResponse, WalletRow, friendlyApiError, peekCache } from "@/lib/api";
import { PageSkeleton } from "@/components/PageSkeleton";
import { useAuthGuard } from "@/lib/useAuth";
import { signOutPurch } from "@/lib/signout";
import { PageShell } from "@/lib/ui";
import { Profile, analyzeProfile, kindOf, normalizeProfile, peso, planTotal } from "@/lib/profile";
import { SpendingRing, type SpendCategory } from "@/components/hairline/spending-ring";
import { BalanceMeter } from "@/components/hairline/balance-meter";
import { StreakChain, type StreakDay } from "@/components/hairline/streak-chain";

function localISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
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
  const [profile, setProfile] = useState<Profile | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(null);
  const [wallets, setWallets] = useState<WalletRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [openCat, setOpenCat] = useState<string | null>(null);
  const [parts, setParts] = useState<Record<string, SpendCategory[]>>({});
  const [slide, setSlide] = useState(0);
  const slidesRef = useRef<HTMLDivElement>(null);
  const scrollTargetRef = useRef<number | null>(null);
  const SLIDE_COUNT = 2;
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!profileMenuOpen) return;
    function onDown(e: MouseEvent) {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setProfileMenuOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [profileMenuOpen]);

  const load = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError("");
    }
    try {
      const [p, a, w] = await Promise.all([
        api.profile.get(),
        api.analytics.get(0, 0),
        api.wallets.list(false).catch(() => ({ wallets: [] as WalletRow[] })),
      ]);
      if (!p.onboarding_complete) {
        router.replace("/onboarding");
        return;
      }
      setProfile(normalizeProfile(p.profile));
      setAnalytics(a);
      setWallets((w?.wallets || []).filter((x: WalletRow) => !x.is_archived));
      // Warm the cache so Log opens without a loading screen.
      api.transactions.list({ limit: 200 }).catch(() => {});
    } catch (e: any) {
      // A failed silent refresh keeps the cached dashboard on screen.
      if (!silent) setError(friendlyApiError(e, "Could not load your dashboard."));
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    if (!auth.ready) return;
    // Paint cached numbers immediately, then refresh them silently.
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

  const todayStr = localISODate(new Date());
  const checkins = profile?.checkins || [];
  const streakHistory = useMemo<StreakDay[]>(() => {
    const out: StreakDay[] = [];
    if (checkins.length === 0) return out; // no history before the first check-in
    const first = [...checkins].sort()[0];
    const now = new Date();
    for (let i = 29; i >= 1; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const iso = localISODate(d);
      if (iso < first) continue;
      out.push(checkins.includes(iso) ? "done" : "missed");
    }
    return out;
  }, [checkins]);

  async function completeToday() {
    if (!profile || profile.checkins.includes(todayStr)) return;
    const next = normalizeProfile({ ...profile, checkins: [...profile.checkins, todayStr].slice(-400) });
    await api.profile.save(next, true);
    setProfile(next);
  }

  // First logged expense of the day automatically keeps the streak alive.
  useEffect(() => {
    if (!profile || !analytics) return;
    if (profile.checkins.includes(todayStr)) return;
    const hasTxToday = (analytics.recent || []).some((tx: any) => String(tx.tx_timestamp || "").slice(0, 10) === todayStr);
    if (hasTxToday) completeToday().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, analytics, todayStr]);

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
  const initial = (profile.display_name || auth.name || "U").trim().charAt(0).toUpperCase() || "U";
  const ef = view.a;
  const duesAll = (profile.commitments || []).reduce((s, c) => s + Number(c.amount || 0), 0);

  return (
    <PageShell active="/home">
      <div className="m-page">
        <header className="flex items-center justify-between">
          <div className="relative" ref={profileMenuRef}>
            <button
              type="button"
              aria-label="Open profile menu"
              aria-haspopup="menu"
              aria-expanded={profileMenuOpen}
              onClick={() => setProfileMenuOpen((v) => !v)}
              className="flex h-11 w-11 items-center justify-center overflow-hidden rounded-full border border-[#e4e4ea] bg-[#f3f3f7] text-[16px] font-semibold text-[#2a2a35]"
            >
              {auth.avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={auth.avatarUrl} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
              ) : (
                <span className="leading-none">{initial}</span>
              )}
            </button>
            {profileMenuOpen && (
              <div
                role="menu"
                aria-label="Profile menu"
                className="absolute left-0 top-[calc(100%+8px)] z-50 w-64 overflow-hidden rounded-2xl border border-[#e8e8ee] bg-white p-1.5 shadow-[0_14px_36px_rgba(24,25,37,0.16)]"
              >
                <div className="px-2.5 pb-2 pt-1.5">
                  <div className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#7a7a87]">Signed In As</div>
                  <div className="mt-0.5 truncate text-[13px] font-medium text-[#181925]">{auth.email || auth.name || "Account"}</div>
                </div>
                <div className="my-1 h-px bg-[#f0f0f3]" />
                <Link
                  href="/plan"
                  role="menuitem"
                  onClick={() => setProfileMenuOpen(false)}
                  className="flex items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-[13.5px] font-medium text-[#181925] no-underline hover:bg-[#f6f6f8]"
                >
                  <ClipboardList size={16} className="text-[#5f5f6e]" aria-hidden="true" /> Plan
                </Link>
                <Link
                  href="/settings"
                  role="menuitem"
                  onClick={() => setProfileMenuOpen(false)}
                  className="flex items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-[13.5px] font-medium text-[#181925] no-underline hover:bg-[#f6f6f8]"
                >
                  <Settings size={16} className="text-[#5f5f6e]" aria-hidden="true" /> Settings
                </Link>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setProfileMenuOpen(false); void signOutPurch(); }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left text-[13.5px] font-medium text-[#c2410c] hover:bg-[#fff5f2]"
                >
                  <LogOut size={16} aria-hidden="true" /> Sign Out
                </button>
              </div>
            )}
          </div>
          <span className="text-[13px] font-medium text-[#63636f]">{dateLine}</span>
        </header>

        <div className="mt-8">
          <h1 className="m-0 text-[30px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#14141f]">
            {greeting}, {firstName}
          </h1>
          <p className="m-0 mt-1.5 text-[15px] leading-relaxed text-[#63636f]">Here is where your money stands today.</p>
        </div>

        {/* Daily check-in: Hairline StreakChain — above Left to spend */}
        <section className="mt-6">
          <StreakChain
            history={streakHistory}
            today={checkins.includes(todayStr)}
            deadline={new Date(new Date().setHours(23, 59, 59, 999))}
            best={bestStreak(checkins)}
            date={todayStr}
            title="Daily money check-in"
            actionLabel="Check in today"
            colors={["#5b4bc4", "#a78bfa"]}
            onCompleteToday={completeToday}
          />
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

        {/* Where the money went: Hairline SpendingRing, drilling into top items */}
        {ringData.length > 0 && (
          <section className="mt-8">
            <div className="mb-2.5 flex items-baseline justify-between">
              <h2 className="m-0 text-[18px] font-semibold tracking-[-0.01em]">Where it went</h2>
              <Link href="/log" className="text-[13px] font-medium text-[#5f5f6e]" style={{ textDecoration: "none" }}>All activity</Link>
            </div>
            <div className="flex justify-center rounded-2xl border border-[#e8e8ee] bg-white py-6">
              <SpendingRing
                data={ringData}
                label={ringData.length === 1 ? `${ringData[0].label} · ${view.monthLabel}` : `Spent in ${view.monthLabel}`}
                format={{ style: "currency", currency: "PHP", maximumFractionDigits: 0 }}
                locales="en-PH"
                size={272}
                thickness={44}
                legend
                open={openCat}
                onOpenChange={setOpenCat}
              />
            </div>
          </section>
        )}

        {/* Cash flow: Hairline BalanceMeter */}
        <section className="mt-8">
          <h2 className="m-0 mb-2.5 text-[18px] font-semibold tracking-[-0.01em]">Cash flow this month</h2>
          <BalanceMeter
            title="Net so far"
            inflow={{ label: "Take-home", value: ef.income }}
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

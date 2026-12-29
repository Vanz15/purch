"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, friendlyApiError, peekCache } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { signOutPurch } from "@/lib/signout";
import { PageShell } from "@/lib/ui";
import { PageSkeleton } from "@/components/PageSkeleton";
import { RatioBalancer, type RatioSegment } from "@/components/hairline/ratio-balancer";
import {
  Category, CategoryKind, Commitment, CommitmentKind, COMMITMENT_KINDS, COMMITMENT_KIND_LABEL,
  HIGH_RISK_INVESTMENTS, INVESTMENT_OPTIONS, IncomeSource, KINDS, KIND_LABEL, Profile, analyzeProfile,
  incomeTotal, normalizeProfile, num, peso, planCapError, planTotal, withIncomeSources,
} from "@/lib/profile";

const WHAT_IF_SEGMENTS: RatioSegment[] = [
  { id: "needs", label: "Needs", ratio: 50 },
  { id: "wants", label: "Wants", ratio: 20 },
  { id: "savings", label: "Savings", ratio: 20 },
  { id: "giving", label: "Giving", ratio: 10 },
];

export default function PlanPage() {
  const router = useRouter();
  const auth = useAuthGuard();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [whatIf, setWhatIf] = useState<number[]>([50, 20, 20, 10]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [newCategory, setNewCategory] = useState("");
  const [spentByCat, setSpentByCat] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!auth.ready) return;
    let alive = true;
    const applyAnalytics = (a: any) => {
      const map: Record<string, number> = {};
      for (const c of a?.categories || []) map[String(c.category)] = Number(c.total) || 0;
      setSpentByCat(map);
    };

    // Paint cached plan numbers immediately, then refresh silently.
    const cp = peekCache<{ profile: any; onboarding_complete: boolean }>("profile");
    const ca = peekCache<any>("analytics:0:0");
    const hadCache = !!cp?.onboarding_complete;
    if (cp?.onboarding_complete) {
      setProfile(normalizeProfile(cp.profile));
      setLoading(false);
    }
    if (ca) applyAnalytics(ca);

    api.profile.get().then((res) => {
      if (!alive) return;
      if (!res.onboarding_complete) { router.replace("/onboarding"); return; }
      setProfile(normalizeProfile(res.profile));
    }).catch((e: any) => {
      if (alive && !hadCache) setError(friendlyApiError(e, "Could not load your plan."));
    }).finally(() => { if (alive) setLoading(false); });

    // This month's actual spending per category (for the progress bars).
    api.analytics.get(0, 0).then((a: any) => {
      if (alive) applyAnalytics(a);
    }).catch(() => {});
    return () => { alive = false; };
  }, [auth.ready, router]);

  const plan = useMemo(() => (profile ? planTotal(profile) : 0), [profile]);
  const analysis = useMemo(() => (profile ? analyzeProfile(profile) : null), [profile]);
  const capError = useMemo(() => (profile ? planCapError(profile, profile.categories) : null), [profile]);
  const dues = analysis?.dues ?? 0;

  function patch(p: Partial<Profile>) { setProfile((cur) => (cur ? { ...cur, ...p } : cur)); setSaved(""); }
  function setCategory(i: number, p: Partial<Category>) {
    setProfile((cur) => cur ? { ...cur, categories: cur.categories.map((c, idx) => (idx === i ? { ...c, ...p } : c)) } : cur);
    setSaved("");
  }
  function setCommitment(i: number, p: Partial<Commitment>) {
    setProfile((cur) => cur ? { ...cur, commitments: cur.commitments.map((c, idx) => (idx === i ? { ...c, ...p } : c)) } : cur);
    setSaved("");
  }
  const setSource = (i: number, p: Partial<IncomeSource>) => {
    setProfile((cur) => {
      if (!cur) return cur;
      const sources = cur.income_sources.map((s, idx) => (idx === i ? { ...s, ...p } : s));
      return { ...cur, ...withIncomeSources(cur, sources) };
    });
    setSaved("");
  };
  const chooseInvestment = (value: string) => {
    setProfile((cur) => {
      if (!cur) return cur;
      const next = cur.investments.includes(value) ? cur.investments.filter((v) => v !== value) : [...cur.investments, value];
      const high = next.some((v) => HIGH_RISK_INVESTMENTS.includes(v));
      return { ...cur, investments: next, risk_cap_pct: high ? (num(cur.risk_cap_pct) || 5) : 0 };
    });
    setSaved("");
  };

  function addCategory() {
    const name = newCategory.trim();
    if (!name || !profile) return;
    if (profile.categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) return setError("That category already exists.");
    patch({ categories: [...profile.categories, { name, kind: "want", monthly_limit: 0 }] });
    setNewCategory("");
    setError("");
  }

  async function save() {
    if (!profile) return;
    setSaving(true);
    setError("");
    setSaved("");
    const [p1, p2] = profile.paydays;
    if (!(p1 >= 1 && p1 <= 31) || !(p2 >= 1 && p2 <= 31)) { setSaving(false); return setError("Paydays must be days of the month (1–31)."); }
    const commitments = profile.commitments.filter((c) => c.name.trim().length > 0);
    for (const c of commitments) {
      if (!(num(c.amount) > 0)) { setSaving(false); return setError(`Add a monthly amount for “${c.name}”.`); }
      if (!(c.due_day >= 1 && c.due_day <= 31)) { setSaving(false); return setError(`Pick a due day (1–31) for “${c.name}”.`); }
    }
    const capErr = planCapError({ ...profile, commitments }, profile.categories);
    if (capErr) { setSaving(false); return setError(capErr); }
    const highRisk = profile.investments.some((v) => HIGH_RISK_INVESTMENTS.includes(v));
    const riskCap = highRisk ? num(profile.risk_cap_pct) : 0;
    if (highRisk && !(riskCap > 0)) { setSaving(false); return setError("Set a cap above 0% for high-risk investments, or remove them from your plan."); }
    const cryptoOn = profile.investments.includes("crypto") && riskCap > 0;
    try {
      const sources = profile.income_sources.filter((s) => s.name.trim());
      for (const s of sources) {
        if (!(num(s.amount) > 0)) { setSaving(false); return setError(`Add a monthly amount for “${s.name}”.`); }
      }
      const cleaned: Profile = {
        ...profile,
        display_name: profile.display_name.trim(),
        commitments,
        income_sources: sources,
        monthly_income: incomeTotal(sources),
        investments: profile.investments,
        risk_cap_pct: riskCap,
        crypto_enabled: cryptoOn,
        crypto_cap_pct: cryptoOn ? riskCap : 0,
      };
      await api.profile.save(cleaned, true);
      setProfile(cleaned);
      setSaved("Saved. Home now uses these numbers.");
    } catch (e: any) {
      setError(String(e?.message || "Could not save. Try again.").replace(/^API \/api\/profile failed: \d+:\s*/, ""));
    } finally {
      setSaving(false);
    }
  }

  async function signOut() {
    await signOutPurch();
  }

  if (!auth.ready || loading) {
    return (
      <PageShell active="/plan">
        <PageSkeleton />
      </PageShell>
    );
  }

  if (!profile) {
    return (
      <PageShell active="/plan">
        <div className="m-page pt-10">
          <div className="m-card p-5">
            <p className="m-0 text-[15px] font-semibold">Plan could not load.</p>
            <p className="mt-2 text-[13px] text-[color:var(--purch-muted-ink)]">{error || "Profile storage is not ready yet."}</p>
          </div>
        </div>
      </PageShell>
    );
  }

  const numField = (label: string, value: number, onChange: (n: number) => void) => (
    <label className="block">
      <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">{label}</span>
      <input className="m-input" type="number" inputMode="decimal" min={0} step="any" value={value === 0 ? "" : value} placeholder="0" onChange={(e) => onChange(num(e.target.value))} />
    </label>
  );

  return (
    <PageShell active="/plan">
      <div className="m-page">
        <div className="pt-2">
          <div className="text-[12px] font-medium uppercase tracking-[0.1em] text-[color:var(--purch-taupe)]">Your numbers</div>
          <h1 className="m-0 mt-1 text-[30px] font-semibold tracking-tight">Plan</h1>
          <p className="mt-2 text-[13px] leading-relaxed text-[color:var(--purch-muted-ink)]">Edit anything here — Home reads from this plan.</p>
        </div>

        <section className="mt-6">
          <h2 className="m-0 mb-3 text-[15px] font-semibold">Income</h2>
          <div className="m-card flex flex-col gap-3 p-4">
            <label className="block">
              <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Name</span>
              <input className="m-input" value={profile.display_name} maxLength={60} placeholder="Your name" onChange={(e) => patch({ display_name: e.target.value })} />
            </label>
            {profile.income_sources.map((s, i) => (
              <div key={i} className="rounded-2xl border border-[#e9e9ee] p-3">
                <label className="block">
                  <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">Source name</span>
                  <input className="m-input" placeholder="e.g. Salary, Freelance" value={s.name} maxLength={40} onChange={(e) => setSource(i, { name: e.target.value })} />
                </label>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">Monthly take-home (₱)</span>
                    <input className="m-input" type="number" inputMode="decimal" min={0} step="any" placeholder="0" value={s.amount === 0 ? "" : s.amount} onChange={(e) => setSource(i, { amount: num(e.target.value) })} />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">Payday (day, optional)</span>
                    <input className="m-input" type="number" inputMode="numeric" min={1} max={31} placeholder="e.g. 15" value={s.payday ? s.payday : ""} onChange={(e) => setSource(i, { payday: Math.min(31, Math.max(0, Math.round(num(e.target.value)))) })} />
                  </label>
                </div>
                {profile.income_sources.length > 1 && (
                  <button type="button" className="mt-2 px-1 py-1 text-[12px] font-semibold text-[#c2410c]" onClick={() => patch(withIncomeSources(profile, profile.income_sources.filter((_, idx) => idx !== i)))}>Remove source</button>
                )}
              </div>
            ))}
            <button type="button" className="m-btn m-btn-ghost" onClick={() => patch(withIncomeSources(profile, [...profile.income_sources, { name: "", amount: 0, payday: 0 }]))}>+ Add income source</button>
            <div className="flex items-center justify-between px-1 text-[13px]">
              <span className="text-[color:var(--purch-muted-ink)]">Total take-home</span>
              <span className="font-semibold">{peso(incomeTotal(profile.income_sources))} / month</span>
            </div>
          </div>
        </section>

        <section className="mt-6">
          <h2 className="m-0 mb-1.5 text-[15px] font-semibold">What-if salary split</h2>
          <p className="m-0 mb-3 text-[13px] leading-relaxed text-[color:var(--purch-muted-ink)]">Drag the dividers to test a different split of your take-home. Nothing is saved — just planning.</p>
          <div className="m-card p-4">
            <RatioBalancer
              label="Share of take-home"
              segments={WHAT_IF_SEGMENTS.map((s, i) => ({ ...s, ratio: whatIf[i] }))}
              onValueCommit={setWhatIf}
            />
            <div className="mt-4 grid grid-cols-2 gap-2">
              {WHAT_IF_SEGMENTS.map((s, i) => (
                <div key={s.id} className="flex items-baseline justify-between rounded-xl bg-white px-3 py-2 text-[13px]">
                  <span className="text-[#5f5f6e]">{s.label} <span className="tabular-nums">{whatIf[i]}%</span></span>
                  <span className="font-semibold tabular-nums">{peso((num(profile.monthly_income) * whatIf[i]) / 100)}</span>
                </div>
              ))}
            </div>
            {num(profile.monthly_income) <= 0 && <p className="m-0 mt-2 text-[12px] text-[color:var(--purch-taupe)]">Add income sources above to see peso amounts.</p>}
          </div>
        </section>

        <section className="mt-6">
          <h2 className="m-0 mb-3 text-[15px] font-semibold">Safety net &amp; speculation cap</h2>
          <div className="m-card flex flex-col gap-3 p-4">
            {numField("Emergency fund today (₱)", profile.ef_current, (n) => patch({ ef_current: n }))}
            {numField("Emergency fund target (₱)", profile.ef_target, (n) => patch({ ef_target: n }))}
            <div>
              <div className="mb-1.5 text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Investments in my plan</div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="m-chip" data-on={profile.investments.length === 0} onClick={() => patch({ investments: [], risk_cap_pct: 0 })}>Nothing yet</button>
                {INVESTMENT_OPTIONS.map((o) => (
                  <button key={o.value} type="button" className="m-chip" data-on={profile.investments.includes(o.value)} onClick={() => chooseInvestment(o.value)}>{o.label}</button>
                ))}
              </div>
              {profile.investments.some((v) => HIGH_RISK_INVESTMENTS.includes(v)) && (
                <div className="mt-3">
                  {numField("Cap for high-risk investments (% of total money)", profile.risk_cap_pct, (n) => patch({ risk_cap_pct: Math.min(100, n) }))}
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="mt-6">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="m-0 text-[15px] font-semibold">Monthly categories</h2>
            <span className={capError ? "text-[12px] font-semibold text-[#c2410c]" : "text-[12px] text-[color:var(--purch-taupe)]"}>
              {peso(plan)} categories{dues > 0 ? ` + ${peso(dues)} dues` : ""}{profile.monthly_income > 0 ? ` of ${peso(profile.monthly_income)}` : ""}
            </span>
          </div>
          <p className="m-0 mb-2 text-[12.5px] leading-relaxed text-[color:var(--purch-taupe)]">
            Set a monthly limit per category. Purch tracks this month&apos;s spending against it and warns you in chat and on Home when you reach 80%.
          </p>
          <div className="m-card px-2">
            {profile.categories.map((c, i) => {
              const limit = num(c.monthly_limit);
              const spent = num(spentByCat[c.name] ?? spentByCat[Object.keys(spentByCat).find((k) => k.toLowerCase() === c.name.toLowerCase()) || ""] ?? 0);
              const pct = limit > 0 ? Math.round((spent / limit) * 100) : 0;
              const left = limit - spent;
              const barColor = limit <= 0 ? "#c7c7d1" : pct >= 100 ? "#dc2626" : pct >= 80 ? "#d97706" : "#7c6edc";
              return (
                <div key={`${c.name}-${i}`} className="border-b border-black/5 px-2 py-3 last:border-0">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{c.name}</span>
                    <select className="rounded-lg border border-[#e4e4e8] bg-white px-1.5 py-2 text-[12px]" value={c.kind} onChange={(e) => setCategory(i, { kind: e.target.value as CategoryKind })} aria-label={`${c.name} kind`}>
                      {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                    </select>
                    <input className="w-[84px] rounded-lg border border-[#e4e4e8] bg-white px-2 py-2 text-right text-[13px]" type="number" inputMode="decimal" min={0} step="any" value={c.monthly_limit === 0 ? "" : c.monthly_limit} placeholder="0" onChange={(e) => setCategory(i, { monthly_limit: num(e.target.value) })} aria-label={`${c.name} limit`} />
                    <button type="button" className="px-1 text-[16px] leading-none text-[color:var(--purch-taupe)]" aria-label={`Remove ${c.name}`} onClick={() => patch({ categories: profile.categories.filter((_, idx) => idx !== i) })}>×</button>
                  </div>
                  {limit > 0 ? (
                    <div className="mt-2">
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[#ecebf3]">
                        <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${Math.min(100, pct)}%`, background: barColor }} />
                      </div>
                      <div className="mt-1 flex items-baseline justify-between text-[12px] tabular-nums">
                        <span className="text-[color:var(--purch-taupe)]">Spent {peso(spent, 2)} of {peso(limit)}</span>
                        <span className="font-medium" style={{ color: left < 0 ? "#b91c1c" : left / limit <= 0.2 ? "#b45309" : "#5f5f6e" }}>
                          {left >= 0 ? `${peso(left, 2)} left` : `${peso(-left, 2)} over`}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-1 text-[12px] text-[color:var(--purch-taupe)]">No limit set · spent {peso(spent, 2)} this month</div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex gap-2">
            <input className="m-input" placeholder="New category name" value={newCategory} maxLength={40} onChange={(e) => setNewCategory(e.target.value)} enterKeyHint="done" />
            <button type="button" className="m-btn m-btn-ghost !w-auto px-4" onClick={addCategory}>Add</button>
          </div>
          {capError && <p className="m-0 mt-2 text-[12px] font-medium text-[#c2410c]">{capError}</p>}
        </section>

        <section id="commitments" className="mt-6">
          <h2 className="m-0 mb-3 text-[15px] font-semibold">Commitments</h2>
          {profile.commitments.length === 0 && <p className="m-0 mb-2 text-[13px] text-[color:var(--purch-taupe)]">None yet. Add dues like SPayLater, rent, or family support.</p>}
          <div className="flex flex-col gap-3">
            {profile.commitments.map((c, i) => (
              <div key={i} className="m-card p-3">
                <div className="mb-2 flex items-end gap-2">
                  <label className="block flex-1">
                    <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">Name</span>
                    <input className="m-input" placeholder="e.g. SPayLater, rent" value={c.name} maxLength={40} onChange={(e) => setCommitment(i, { name: e.target.value })} />
                  </label>
                  <button type="button" className="mb-2 px-2 py-1 text-[12px] font-semibold text-[#c2410c]" onClick={() => patch({ commitments: profile.commitments.filter((_, idx) => idx !== i) })}>Remove</button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">Monthly (₱)</span>
                    <input className="m-input" type="number" inputMode="decimal" min={0} step="any" placeholder="Amount" value={c.amount === 0 ? "" : c.amount} onChange={(e) => setCommitment(i, { amount: num(e.target.value) })} />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">Due day (1–31)</span>
                    <input className="m-input" type="number" inputMode="numeric" min={1} max={31} placeholder="Day" value={c.due_day ? c.due_day : ""} onChange={(e) => setCommitment(i, { due_day: Math.min(31, Math.max(0, Math.round(num(e.target.value)))) })} />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">Type</span>
                    <select className="m-input !px-2" value={c.kind} onChange={(e) => setCommitment(i, { kind: e.target.value as CommitmentKind })}>
                      {COMMITMENT_KINDS.map((k) => <option key={k} value={k}>{COMMITMENT_KIND_LABEL[k]}</option>)}
                    </select>
                  </label>
                </div>
              </div>
            ))}
          </div>
          <button type="button" className="m-btn m-btn-ghost mt-2" onClick={() => patch({ commitments: [...profile.commitments, { name: "", amount: 0, due_day: 15, kind: "debt", end_date: null }] })}>+ Add commitment</button>
        </section>

        <section className="mt-6">
          <h2 className="m-0 mb-3 text-[15px] font-semibold">Your rules</h2>
          <ul className="m-0 mb-3 flex list-none flex-col gap-1.5 p-0">
            {(analysis?.rules || []).map((r, i) => (
              <li key={i} className="flex gap-2 rounded-2xl bg-[#f4f4f6] px-4 py-2.5 text-[13px] leading-relaxed"><span className="font-semibold">{i + 1}.</span><span>{r}</span></li>
            ))}
          </ul>
          <label className="flex items-start gap-3 rounded-2xl border border-[#e4e4e8] px-4 py-3 text-[13px] leading-relaxed">
            <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[color:var(--purch-accent)]" checked={profile.rules_accepted} onChange={(e) => patch({ rules_accepted: e.target.checked })} />
            I accept this plan and its rules.
          </label>
        </section>

        {error && <div className="mt-4 rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] text-[#dc2626]">{error}</div>}
        {saved && <div className="mt-4 rounded-xl bg-[#eaf7ee] px-3 py-2 text-[13px] text-[#166534]">{saved}</div>}

        <button type="button" className="m-btn mt-4" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save plan"}</button>

        <section className="mt-6">
          <h2 className="m-0 mb-3 text-[15px] font-semibold">Account</h2>
          <div className="m-card px-2">
            <div className="m-row">
              <span className="flex-1 text-[13px] text-[color:var(--purch-muted-ink)]">Signed In As</span>
              <span className="max-w-[60%] truncate text-[13px] font-medium">{auth.email}</span>
            </div>
            <Link href="/settings" className="m-row" style={{ textDecoration: "none", color: "inherit" }}>
              <span className="flex-1 text-[13px] font-medium">Settings, Reminders &amp; Notifications</span>
              <span className="text-[12px] text-[color:var(--purch-taupe)]">Open →</span>
            </Link>
            <Link href="/install" className="m-row" style={{ textDecoration: "none", color: "inherit" }}>
              <span className="flex-1 text-[13px] font-medium">Install App</span>
              <span className="text-[12px] text-[color:var(--purch-taupe)]">Open →</span>
            </Link>
            <Link href="/wallets" className="m-row" style={{ textDecoration: "none", color: "inherit" }}>
              <span className="flex-1 text-[13px] font-medium">Manage accounts (wallets)</span>
              <span className="text-[12px] text-[color:var(--purch-taupe)]">Open →</span>
            </Link>
            <Link href="/onboarding" className="m-row" style={{ textDecoration: "none", color: "inherit" }}>
              <span className="flex-1 text-[13px] font-medium">Redo setup questions</span>
              <span className="text-[12px] text-[color:var(--purch-taupe)]">Open →</span>
            </Link>
            <button type="button" onClick={signOut} className="m-row w-full bg-transparent text-left text-[13px] font-medium text-[#c2410c]">Sign out</button>
          </div>
        </section>

        <p className="mt-5 text-[11px] leading-relaxed text-[color:var(--purch-taupe)]">
          Purch is a personal budgeting tool, not a licensed financial adviser. Balances and totals come from your saved records.
        </p>
      </div>
    </PageShell>
  );
}

"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { ReminderTimesEditor } from "@/components/ReminderTimesEditor";
import { enablePush } from "@/lib/push";
import {
  analyzeProfile, Category, CategoryKind, Commitment, CommitmentKind, COMMITMENT_KINDS,
  COMMITMENT_KIND_LABEL, DEFAULT_PROFILE, HIGH_RISK_INVESTMENTS, INCOME_FREQUENCY_OPTIONS,
  INCOME_TYPES, INVESTMENT_OPTIONS, IncomeFrequency, KIND_LABEL, KINDS, LIVING_OPTIONS, Profile,
  RISK_LABEL, RISK_OPTIONS, IncomeSource, incomeTotal, normalizeProfile, num, peso, planCapError,
  starterCategories, withIncomeSources,
} from "@/lib/profile";

const STEPS = ["You", "Income", "Spending", "Dues", "Goals", "Review"];

export default function OnboardingPage() {
  const router = useRouter();
  const auth = useAuthGuard();
  const [step, setStep] = useState(0);
  const [profile, setProfile] = useState<Profile>(DEFAULT_PROFILE);
  const [planCats, setPlanCats] = useState<Category[]>([]);
  const [catsSeeded, setCatsSeeded] = useState(false);
  const [newCat, setNewCat] = useState("");
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!auth.ready) return;
    let alive = true;
    api.profile.get().then((res) => {
      if (!alive) return;
      const p = res.exists
        ? normalizeProfile(res.profile)
        : {
            ...DEFAULT_PROFILE,
            display_name: auth.name === "there" ? "" : auth.name,
            income_sources: [{ name: "Salary", amount: 0, payday: 15, frequency: "semimonthly" as const, paydays: [15, 30] }],
            reminder_times: ["20:00"],
          };
      setProfile(p);
      if (Array.isArray(p.categories) && p.categories.length) {
        setPlanCats(p.categories);
        setCatsSeeded(true);
      }
      setReady(true);
    }).catch((e: any) => {
      if (!alive) return;
      setError(e?.message || "Could not load your profile.");
      setReady(true);
    });
    return () => { alive = false; };
  }, [auth.ready, auth.name]);

  const patch = (p: Partial<Profile>) => { setProfile((cur) => ({ ...cur, ...p })); setError(""); };
  const setSource = (i: number, p: Partial<IncomeSource>) => {
    const next = profile.income_sources.map((s, idx) => (idx === i ? { ...s, ...p } : s));
    patch(withIncomeSources(profile, next));
  };
  const setFrequency = (i: number, frequency: IncomeFrequency) => {
    const s = profile.income_sources[i];
    const existing = Array.isArray(s.paydays) && s.paydays.length ? s.paydays : [s.payday || 15, 30];
    let days: number[] = [];
    if (frequency === "monthly") days = [existing[0] || 15];
    else if (frequency === "semimonthly") days = [existing[0] || 15, existing[1] || 30];
    setSource(i, { frequency, paydays: days, payday: days[0] || 0 });
  };
  const setPaydayAt = (i: number, idx: number, value: number) => {
    const s = profile.income_sources[i];
    const days = [...(Array.isArray(s.paydays) && s.paydays.length ? s.paydays : [s.payday || 15, 30])];
    days[idx] = Math.min(31, Math.max(0, Math.round(value)));
    setSource(i, { paydays: days, payday: days[0] || 0, frequency: s.frequency || "semimonthly" });
  };
  const setCommitment = (i: number, p: Partial<Commitment>) => {
    setProfile((cur) => ({ ...cur, commitments: cur.commitments.map((c, idx) => (idx === i ? { ...c, ...p } : c)) }));
    setError("");
  };
  const chooseInvestment = (value: string) => {
    const next = profile.investments.includes(value) ? profile.investments.filter((v) => v !== value) : [...profile.investments, value];
    const high = next.some((v) => HIGH_RISK_INVESTMENTS.includes(v));
    patch({ investments: next, risk_cap_pct: high ? (num(profile.risk_cap_pct) || 5) : 0 });
  };
  const setCat = (i: number, p: Partial<Category>) => setPlanCats((cur) => cur.map((c, idx) => (idx === i ? { ...c, ...p } : c)));

  const spendingTotal = num(profile.essential_spending) + num(profile.wants_spending) + num(profile.giving_spending);
  const analysis = useMemo(() => analyzeProfile({ ...profile, categories: planCats }), [profile, planCats]);
  const capError = useMemo(() => planCapError({ ...profile, categories: planCats }, planCats), [profile, planCats]);

  function next() {
    setError("");
    if (step === 0) {
      if (!profile.display_name.trim()) return setError("Add a name so the app knows what to call you.");
    }
    if (step === 1) {
      const sources = profile.income_sources;
      if (sources.length === 0) return setError("Add at least one income source — the plan needs your take-home pay.");
      for (const s of sources) {
        if (!s.name.trim()) return setError("Give each income source a name (e.g. Salary, Freelance).");
        if (!(num(s.amount) > 0)) return setError(`Add a monthly amount for “${s.name}”.`);
      }
      if (!(incomeTotal(sources) > 0)) return setError("Enter your monthly take-home pay — the plan needs it.");
    }
    if (step === 3) {
      for (const c of profile.commitments) {
        if (!c.name.trim()) return setError("Give each commitment a name, or remove it.");
        if (!(num(c.amount) > 0)) return setError(`Add a monthly amount for “${c.name}”.`);
        if (!(c.due_day >= 1 && c.due_day <= 31)) return setError(`Pick a due day (1–31) for “${c.name}”.`);
      }
    }
    if (step === 4) {
      if (profile.fi_age > 0) {
        if (!(profile.age > 0)) return setError("Add your age above so the FI age can be checked.");
        if (profile.fi_age <= profile.age) return setError("Financially free age must be greater than your age.");
      }
    }
    if (step === 4 && !catsSeeded) {
      setPlanCats(starterCategories(profile));
      setCatsSeeded(true);
    }
    setStep((s) => Math.min(STEPS.length - 1, s + 1));
  }

  function addCategory() {
    const name = newCat.trim();
    if (!name) return;
    if (planCats.some((c) => c.name.toLowerCase() === name.toLowerCase())) return setError("That category already exists.");
    setPlanCats((cur) => [...cur, { name, kind: "want", monthly_limit: 0 }]);
    setNewCat("");
    setError("");
  }

  async function finish() {
    if (capError) return setError(capError);
    if (!profile.rules_accepted) return setError("Accept your plan rules to finish.");
    if (planCats.some((c) => !c.name.trim())) return setError("Every category needs a name.");
    setSaving(true);
    setError("");
    try {
      const investments = profile.investments || [];
      const high = investments.some((v) => HIGH_RISK_INVESTMENTS.includes(v));
      const riskCap = high ? (num(profile.risk_cap_pct) || 5) : 0;
      const cryptoOn = investments.includes("crypto") && riskCap > 0;
      const payload: Profile = {
        ...profile,
        display_name: profile.display_name.trim(),
        commitments: profile.commitments.filter((c) => c.name.trim()),
        categories: planCats,
        income_sources: profile.income_sources.map((s) => ({ ...s, name: s.name.trim() })),
        monthly_income: incomeTotal(profile.income_sources),
        ef_target: profile.ef_target > 0 ? profile.ef_target : analysis.efTarget,
        investments,
        risk_cap_pct: riskCap,
        crypto_enabled: cryptoOn,
        crypto_cap_pct: cryptoOn ? riskCap : 0,
      };
      if (!payload.ef_target) payload.ef_target = Math.round(num(profile.essential_spending) * 6);
      // Ask for notification permission while finishing setup (user gesture).
      const pushPromise = enablePush().catch(() => null);
      await api.profile.save(payload, true);
      await pushPromise;
      router.replace("/home");
    } catch (e: any) {
      setError(String(e?.message || "Could not save your setup. Please try again.").replace(/^API \/api\/profile failed: \d+:\s*/, ""));
      setSaving(false);
    }
  }

  if (!auth.ready || !ready) {
    return <div className="m-onboard px-4 text-center text-sm text-[color:var(--purch-taupe)]">Loading…</div>;
  }

  const numberField = (label: string, value: number | "", onChange: (n: number) => void, hint?: string, opts: { placeholder?: string; min?: number; max?: number; inputMode?: "decimal" | "numeric" } = {}) => (
    <label className="block">
      <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">{label}</span>
      <input className="m-input" type="number" inputMode={opts.inputMode || "decimal"} min={opts.min ?? 0} max={opts.max} step="any" value={value === 0 || value === "" ? "" : value} placeholder={opts.placeholder ?? "0"} onChange={(e) => onChange(num(e.target.value))} />
      {hint && <span className="mt-1 block text-[12px] leading-snug text-[color:var(--purch-taupe)]">{hint}</span>}
    </label>
  );

  const last = step === STEPS.length - 1;
  const overSpend = num(profile.monthly_income) > 0 && spendingTotal > num(profile.monthly_income);
  const catTotal = planCats.reduce((s, c) => s + num(c.monthly_limit), 0);

  return (
    <div className="min-h-[100dvh] bg-[color:var(--purch-bg)] text-[color:var(--purch-ink)]">
      <main className="m-onboard mx-auto w-full max-w-[480px] px-4 pb-16">
        <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[color:var(--purch-taupe)]">Step {step + 1} of {STEPS.length}</div>
        <h1 className="m-0 mt-1 text-[30px] font-semibold leading-tight tracking-tight">{STEPS[step]}</h1>
        <div className="mt-3 flex gap-1.5">
          {STEPS.map((s, i) => (
            <button key={s} type="button" aria-label={`Step ${i + 1}: ${s}`} onClick={() => i < step && setStep(i)} className="h-1.5 flex-1 rounded-full" style={{ background: i <= step ? "var(--purch-ink)" : "#e8e8ec" }} />
          ))}
        </div>

        <div className="mt-6 flex flex-col gap-4">
          {step === 0 && (
            <>
              <p className="m-0 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">Let’s get to know you. Only the essentials — estimates are fine.</p>
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Name or nickname</span>
                <input className="m-input" value={profile.display_name} maxLength={60} placeholder="What should we call you?" autoComplete="given-name" onChange={(e) => patch({ display_name: e.target.value })} />
              </label>
              {numberField("Age", profile.age, (n) => patch({ age: Math.min(120, Math.round(n)) }), "Optional — used for the financial-independence estimate.", { inputMode: "numeric" })}
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Living situation</span>
                <select className="m-input" value={profile.living_with} onChange={(e) => patch({ living_with: e.target.value })}>
                  <option value="">Choose one (optional)</option>
                  {LIVING_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>
              {numberField("People you support (dependents)", profile.dependents, (n) => patch({ dependents: Math.min(20, Math.round(n)) }), "Children or family relying on your income; 0 if none.", { inputMode: "numeric" })}
              <div className="rounded-2xl border border-[#e8e8ee] bg-white p-4">
                <div className="text-[15px] font-semibold">Log Reminders</div>
                <p className="m-0 mb-3 mt-1 text-[12.5px] leading-relaxed text-[color:var(--purch-taupe)]">
                  Optional. Choose times for a friendly push reminder to log your transactions. Add as many as you like
                  — you can change these later in Settings.
                </p>
                <ReminderTimesEditor
                  value={profile.reminder_times}
                  onChange={(times) => patch({ reminder_times: times })}
                />
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <p className="m-0 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">What actually lands in your account each month? Add every source — salary, freelance, rent, support. Estimates are fine if income varies.</p>
              {profile.income_sources.map((s, i) => (
                <div key={i} className="m-card p-3">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">Source name</span>
                    <input className="m-input" placeholder="e.g. Salary, Freelance, Rental" value={s.name} maxLength={40} onChange={(e) => setSource(i, { name: e.target.value })} />
                  </label>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">Monthly take-home (₱)</span>
                      <input className="m-input" type="number" inputMode="decimal" min={0} step="any" placeholder="estimate" value={s.amount === 0 ? "" : s.amount} onChange={(e) => setSource(i, { amount: num(e.target.value) })} />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">Paid how often?</span>
                      <select className="m-input" value={s.frequency || (s.paydays && s.paydays.length >= 2 ? "semimonthly" : "monthly")} onChange={(e) => setFrequency(i, e.target.value as IncomeFrequency)}>
                        {INCOME_FREQUENCY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    </label>
                  </div>
                  {(s.frequency || "monthly") !== "weekly" && (
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      {((s.frequency === "semimonthly") ? [0, 1] : [0]).map((idx) => {
                        const days = Array.isArray(s.paydays) && s.paydays.length ? s.paydays : [s.payday || 15, 30];
                        return (
                          <label key={idx} className="block">
                            <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">{idx === 0 ? "Payday (day)" : "Second payday (day)"}</span>
                            <input className="m-input" type="number" inputMode="numeric" min={1} max={31} placeholder={idx === 0 ? "e.g. 15" : "e.g. 30"} value={days[idx] || ""} onChange={(e) => setPaydayAt(i, idx, num(e.target.value))} />
                          </label>
                        );
                      })}
                    </div>
                  )}
                  {(s.frequency === "weekly") && (
                    <p className="m-0 mt-1.5 text-[11.5px] leading-relaxed text-[color:var(--purch-taupe)]">Weekly pay: around 4–5 paydays a month. No fixed day needed.</p>
                  )}
                  {profile.income_sources.length > 1 && (
                    <button type="button" className="mt-2 px-1 py-1 text-[12px] font-semibold text-[#c2410c]" onClick={() => patch(withIncomeSources(profile, profile.income_sources.filter((_, idx) => idx !== i)))}>Remove source</button>
                  )}
                </div>
              ))}
              <button type="button" className="m-btn m-btn-ghost" onClick={() => patch(withIncomeSources(profile, [...profile.income_sources, { name: "", amount: 0, payday: 0 }]))}>+ Add income source</button>
              <div className="flex items-center justify-between rounded-2xl bg-[#f4f4f6] px-4 py-3 text-[13px]">
                <span>Total take-home</span>
                <span className="font-semibold">{peso(incomeTotal(profile.income_sources))} / month</span>
              </div>
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Income type</span>
                <select className="m-input" value={profile.income_type} onChange={(e) => patch({ income_type: e.target.value })}>
                  <option value="">Choose one (optional)</option>
                  {INCOME_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
            </>
          )}

          {step === 2 && (
            <>
              <p className="m-0 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">Rough monthly spending. Estimates are fine — you’ll refine them with 30 days of tracking.</p>
              {numberField("Essentials (₱)", profile.essential_spending, (n) => patch({ essential_spending: n }), "Food, transport, load, bills, health — the must-pay things.", { placeholder: "estimate" })}
              {numberField("Wants (₱)", profile.wants_spending, (n) => patch({ wants_spending: n }), "Dining out, shopping, subscriptions, fun.", { placeholder: "estimate" })}
              {numberField("Family or giving (₱)", profile.giving_spending, (n) => patch({ giving_spending: n }), "Regular support you give others; 0 if none.", { placeholder: "optional" })}
              <div className={`flex items-center justify-between rounded-2xl px-4 py-3 text-[13px] ${overSpend ? "bg-[#fff1ec] text-[#b93a12]" : "bg-[#f4f4f6]"}`}>
                <span>Total spending <span className="font-semibold">{peso(spendingTotal)}</span></span>
                <span>{num(profile.monthly_income) > 0 ? (overSpend ? `${peso(spendingTotal - num(profile.monthly_income))} over take-home` : `${peso(num(profile.monthly_income) - spendingTotal)} left of take-home`) : "set income in step 2"}</span>
              </div>
              {overSpend && <p className="m-0 text-[12px] leading-relaxed text-[color:var(--purch-muted-ink)]">No judgment — we’ll flag this in your plan and cap category limits at take-home.</p>}
            </>
          )}

          {step === 3 && (
            <>
              <p className="m-0 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">Fixed dues each month — debts or bills you pay. Optional. Estimates are fine.</p>
              {profile.commitments.length === 0 && <p className="m-0 text-[13px] text-[color:var(--purch-taupe)]">Nothing added — skip if you have none.</p>}
              {profile.commitments.map((c, i) => (
                <div key={i} className="m-card p-3">
                  <div className="mb-2 flex items-center gap-2">
                    <label className="block flex-1">
                      <span className="mb-1 block text-[11px] font-medium text-[color:var(--purch-taupe)]">Name</span>
                      <input className="m-input" placeholder="e.g. SPayLater, rent, phone plan" value={c.name} maxLength={40} onChange={(e) => setCommitment(i, { name: e.target.value })} />
                    </label>
                    <button type="button" className="mt-4 px-2 py-1 text-[12px] font-semibold text-[#c2410c]" onClick={() => patch({ commitments: profile.commitments.filter((_, idx) => idx !== i) })}>Remove</button>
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
              <button type="button" className="m-btn m-btn-ghost" onClick={() => patch({ commitments: [...profile.commitments, { name: "", amount: 0, due_day: 15, kind: "debt", end_date: null }] })}>+ Add commitment</button>
              <div className="mt-2 border-t border-black/5 pt-4">
                {numberField("Emergency savings today (₱)", profile.ef_current, (n) => patch({ ef_current: n }), "Cash set aside for emergencies. Estimate is fine; 0 if none.", { placeholder: "estimate" })}
              </div>
            </>
          )}

          {step === 4 && (
            <>
              <p className="m-0 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">Two quick optional questions so the advice fits you.</p>
              {numberField("Financially free by age (optional)", profile.fi_age, (n) => patch({ fi_age: Math.min(120, Math.round(n)) }), profile.age > 0 ? `You are ${profile.age}. Leave blank if you have no target yet.` : "Add your age in Step 1 to use this.", { inputMode: "numeric", placeholder: "e.g. 40" })}
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">If your investments dropped 30% in a year, what would you do?</span>
                <select className="m-input" value={profile.risk_reaction} onChange={(e) => patch({ risk_reaction: e.target.value as Profile["risk_reaction"] })}>
                  <option value="">Choose one (optional)</option>
                  {RISK_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
                {profile.risk_reaction && <span className="mt-1 block text-[12px] text-[color:var(--purch-taupe)]">Noted: {RISK_LABEL[profile.risk_reaction]}.</span>}
              </label>
            </>
          )}

          {step === 5 && (
            <>
              <p className="m-0 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">Here is what your answers say. Check the plan, adjust anything, then finish.</p>

              <div className="m-card p-4">
                <div className="mb-2 text-[12px] font-medium uppercase tracking-[0.08em] text-[color:var(--purch-taupe)]">Your money picture</div>
                <div className="grid grid-cols-2 gap-3 text-[13px]">
                  <div><div className="text-[color:var(--purch-taupe)]">Monthly surplus</div><div className={`font-semibold ${analysis.surplus < 0 ? "text-[#c2410c]" : ""}`}>{peso(analysis.surplus)}</div></div>
                  <div><div className="text-[color:var(--purch-taupe)]">Savings rate</div><div className="font-semibold">{(analysis.savingsRate * 100).toFixed(0)}%</div></div>
                  <div><div className="text-[color:var(--purch-taupe)]">Emergency fund target</div><div className="font-semibold">{peso(analysis.efTarget)}</div><div className="text-[11px] text-[color:var(--purch-taupe)]">6 × essentials</div></div>
                  <div><div className="text-[color:var(--purch-taupe)]">EF still needed</div><div className="font-semibold">{peso(analysis.efGap)}</div><div className="text-[11px] text-[color:var(--purch-taupe)]">{analysis.efGap <= 0 ? "funded" : analysis.efMonths ? `≈ ${analysis.efMonths} month${analysis.efMonths === 1 ? "" : "s"} at surplus` : "no surplus yet"}</div></div>
                </div>
                {analysis.fiYears > 0 && (
                  <div className="mt-3 border-t border-black/5 pt-3 text-[13px]">
                    <div className="text-[color:var(--purch-taupe)]">Financially free at {profile.fi_age} ({analysis.fiYears} yrs)</div>
                    <div className="font-semibold">{peso(analysis.fiProjected)} projected vs {peso(analysis.fiTarget)} target — {analysis.fiVerdict}</div>
                    <div className="text-[11px] text-[color:var(--purch-taupe)]">25 × yearly spending; 7% nominal return on today’s surplus. Rough estimate only.</div>
                  </div>
                )}
                <p className="m-0 mt-3 border-t border-black/5 pt-3 text-[13px] font-medium leading-relaxed">{analysis.priority}</p>
              </div>

              <div className="m-card p-4">
                <div className="text-[12px] font-medium uppercase tracking-[0.08em] text-[color:var(--purch-taupe)]">Investments in your plan</div>
                <p className="m-0 mt-1 text-[12px] leading-relaxed text-[color:var(--purch-taupe)]">Pick anything you want to put long-term money into. Optional — “Nothing yet” is fine.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" className="m-chip" data-on={profile.investments.length === 0} onClick={() => patch({ investments: [], risk_cap_pct: 0 })}>Nothing yet</button>
                  {INVESTMENT_OPTIONS.map((o) => (
                    <button key={o.value} type="button" className="m-chip" data-on={profile.investments.includes(o.value)} onClick={() => chooseInvestment(o.value)}>{o.label}</button>
                  ))}
                </div>
                {profile.investments.some((v) => HIGH_RISK_INVESTMENTS.includes(v)) ? (
                  <div className="mt-3">
                    {numberField("Cap for high-risk investments (% of total money)", profile.risk_cap_pct, (n) => patch({ risk_cap_pct: Math.min(100, n) }), "Optional. 5% is a common cap for crypto and single stocks — surplus only, never borrowed.")}
                  </div>
                ) : profile.investments.length === 0 ? (
                  <p className="m-0 mt-2 text-[12px] leading-relaxed text-[color:var(--purch-taupe)]">No investments in this plan yet — build the emergency fund first. No crypto or speculation.</p>
                ) : (
                  <p className="m-0 mt-2 text-[12px] leading-relaxed text-[color:var(--purch-taupe)]">Long-term money only — nothing you need within 5 years goes into stocks.</p>
                )}
              </div>

              <div>
                <div className="mb-2 flex items-baseline justify-between">
                  <span className="text-[15px] font-semibold">Monthly categories</span>
                  <span className={capError ? "text-[12px] font-semibold text-[#c2410c]" : "text-[12px] text-[color:var(--purch-taupe)]"}>
                    {peso(catTotal)} of {peso(num(profile.monthly_income))} take-home{analysis.dues > 0 ? ` · ${peso(analysis.dues)} dues` : ""}
                  </span>
                </div>
                <p className="m-0 mb-2 text-[12px] leading-relaxed text-[color:var(--purch-taupe)]">Seeded from your estimates. Rename, retag, add your own — limits can never exceed take-home pay (less dues).</p>
                <div className="m-card px-2">
                  {planCats.map((c, i) => (
                    <div key={i} className="flex items-center gap-2 border-b border-black/5 px-2 py-3 last:border-0">
                      <input className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1 py-1 text-[13px] font-medium focus:border-[#e4e4e8]" value={c.name} maxLength={40} aria-label="Category name" onChange={(e) => setCat(i, { name: e.target.value })} />
                      <select className="rounded-lg border border-[#e4e4e8] bg-white px-1.5 py-2 text-[12px]" value={c.kind} aria-label={`${c.name} kind`} onChange={(e) => setCat(i, { kind: e.target.value as CategoryKind })}>
                        {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                      </select>
                      <input className="w-[86px] rounded-lg border border-[#e4e4e8] bg-white px-2 py-2 text-right text-[13px]" type="number" inputMode="decimal" min={0} step="any" value={c.monthly_limit === 0 ? "" : c.monthly_limit} placeholder="0" aria-label={`${c.name} monthly limit`} onChange={(e) => setCat(i, { monthly_limit: num(e.target.value) })} />
                      <button type="button" className="px-1 text-[16px] leading-none text-[color:var(--purch-taupe)]" aria-label={`Remove ${c.name}`} onClick={() => setPlanCats((cur) => cur.filter((_, idx) => idx !== i))}>×</button>
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex gap-2">
                  <input className="m-input" placeholder="Add a category (e.g. Coffee, Pets)" value={newCat} maxLength={40} onChange={(e) => setNewCat(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCategory(); } }} />
                  <button type="button" className="m-btn m-btn-ghost !w-auto px-4" onClick={addCategory}>Add</button>
                </div>
                {capError && <p className="m-0 mt-2 text-[12px] font-medium text-[#c2410c]">{capError}</p>}
              </div>

              <div>
                <div className="mb-2 text-[15px] font-semibold">Your rules</div>
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {analysis.rules.map((r, i) => (
                    <li key={i} className="flex gap-2 rounded-2xl bg-[#f4f4f6] px-4 py-2.5 text-[13px] leading-relaxed"><span className="font-semibold">{i + 1}.</span><span>{r}</span></li>
                  ))}
                </ul>
                <label className="mt-3 flex items-start gap-3 rounded-2xl border border-[#e4e4e8] px-4 py-3 text-[14px] font-medium">
                  <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[color:var(--purch-accent)]" checked={profile.rules_accepted} onChange={(e) => patch({ rules_accepted: e.target.checked })} />
                  I accept this plan and its rules.
                </label>
              </div>
            </>
          )}

          {error && <div className="rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] text-[#dc2626]">{error}</div>}

          <div className="mt-2 flex gap-3">
            {step > 0 && <button type="button" className="m-btn m-btn-ghost" onClick={() => { setError(""); setStep((s) => s - 1); }}>Back</button>}
            {!last ? (
              <button type="button" className="m-btn" onClick={next}>Continue</button>
            ) : (
              <button type="button" className="m-btn" disabled={saving || !!capError || !profile.rules_accepted} onClick={finish}>{saving ? "Saving…" : "Finish setup"}</button>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

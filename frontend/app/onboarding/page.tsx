"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { PageShell } from "@/lib/ui";
import {
  Category, CategoryKind, Commitment, CommitmentKind, DEFAULT_CATEGORIES, DEFAULT_PROFILE,
  KINDS, KIND_LABEL, Profile, num, normalizeProfile, peso, planTotal,
} from "@/lib/profile";

const STEPS = ["You", "Money", "Plan", "Commitments", "Rules"];
const COMMITMENT_KINDS: CommitmentKind[] = ["debt", "bill", "giving"];
const RULES = [
  "Pay yourself first: move savings on every payday before spending.",
  "No new consumer debt or BNPL while an old balance is unpaid.",
  "The emergency fund is only for job loss, illness, or essential repair.",
  "No borrowing to invest; nothing needed within 5 years goes into stocks.",
  "At least 50% of every raise, bonus and 13th-month pay goes to goals.",
  "Purchases over ₱2,000 wait 7 days; over ₱5,000 need a written plan.",
  "Crypto limited to one small monthly amount from surplus — never from the emergency fund, never borrowed.",
];

export default function OnboardingPage() {
  const router = useRouter();
  const auth = useAuthGuard();
  const [step, setStep] = useState(0);
  const [profile, setProfile] = useState<Profile>(DEFAULT_PROFILE);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!auth.ready) return;
    let alive = true;
    api.profile.get().then((res) => {
      if (!alive) return;
      if (res.exists) {
        setProfile(normalizeProfile(res.profile));
      } else {
        setProfile({
          ...DEFAULT_PROFILE,
          display_name: auth.name === "there" ? "" : auth.name,
          categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
        });
      }
      setReady(true);
    }).catch((e: any) => {
      if (!alive) return;
      setError(e?.message || "Could not load your profile.");
      setReady(true);
    });
    return () => { alive = false; };
  }, [auth.ready, auth.name]);

  const plan = useMemo(() => planTotal(profile), [profile]);
  const patch = (p: Partial<Profile>) => setProfile((cur) => ({ ...cur, ...p }));
  const setCategory = (i: number, p: Partial<Category>) =>
    setProfile((cur) => ({ ...cur, categories: cur.categories.map((c, idx) => (idx === i ? { ...c, ...p } : c)) }));
  const setCommitment = (i: number, p: Partial<Commitment>) =>
    setProfile((cur) => ({ ...cur, commitments: cur.commitments.map((c, idx) => (idx === i ? { ...c, ...p } : c)) }));

  async function finish() {
    setSaving(true);
    setError("");
    try {
      const cleaned: Profile = {
        ...profile,
        display_name: profile.display_name.trim() || (auth.name === "there" ? "" : auth.name),
        commitments: profile.commitments.filter((c) => c.name.trim().length > 0),
      };
      await api.profile.save(cleaned, true);
      router.replace("/home");
    } catch (e: any) {
      setError(e?.message || "Could not save your setup. Please try again.");
      setSaving(false);
    }
  }

  if (!auth.ready || !ready) {
    return (
      <PageShell>
        <div className="m-page pt-24 text-center text-sm text-[color:var(--purch-taupe)]">Loading…</div>
      </PageShell>
    );
  }

  const last = step === STEPS.length - 1;
  const numberField = (label: string, value: number, onChange: (n: number) => void, hint?: string) => (
    <label className="block">
      <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">{label}</span>
      <input className="m-input" type="number" inputMode="decimal" min={0} step="any" value={value === 0 ? "" : value} placeholder="0" onChange={(e) => onChange(num(e.target.value))} />
      {hint && <span className="mt-1 block text-[12px] text-[color:var(--purch-taupe)]">{hint}</span>}
    </label>
  );

  return (
    <PageShell>
      <div className="m-page">
        <div className="pt-2">
          <div className="text-[12px] font-medium uppercase tracking-[0.1em] text-[color:var(--purch-taupe)]">Step {step + 1} of {STEPS.length}</div>
          <h1 className="mt-1 text-[28px] font-semibold leading-tight tracking-tight">{STEPS[step]}</h1>
          <div className="mt-3 flex gap-1.5">
            {STEPS.map((s, i) => (
              <button key={s} type="button" aria-label={`Go to ${s}`} onClick={() => setStep(i)} className="h-1.5 flex-1 rounded-full" style={{ background: i <= step ? "var(--purch-ink)" : "#e8e8ec" }} />
            ))}
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-4">
          {step === 0 && (
            <>
              <p className="m-0 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">A few basics so the numbers fit you — not a template.</p>
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">What should we call you?</span>
                <input className="m-input" value={profile.display_name} maxLength={60} placeholder="Your name or nickname" onChange={(e) => patch({ display_name: e.target.value })} autoComplete="given-name" />
              </label>
              {numberField("Monthly take-home pay (₱)", profile.monthly_income, (n) => patch({ monthly_income: n }), "After tax and contributions.")}
              <div className="grid grid-cols-2 gap-3">
                {numberField("Payday 1 (day)", profile.paydays[0], (n) => patch({ paydays: [Math.min(31, Math.max(1, Math.round(n) || 1)), profile.paydays[1]] }))}
                {numberField("Payday 2 (day)", profile.paydays[1], (n) => patch({ paydays: [profile.paydays[0], Math.min(31, Math.max(1, Math.round(n) || 1))] }))}
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <p className="m-0 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">This is what Home tracks against: your safety net and your speculation limit.</p>
              {numberField("Emergency fund today (₱)", profile.ef_current, (n) => patch({ ef_current: n }))}
              {numberField("Emergency fund target (₱)", profile.ef_target, (n) => patch({ ef_target: n }), "A common starting point: 6 × essential monthly spending.")}
              {numberField("Crypto cap (% of total money)", profile.crypto_cap_pct, (n) => patch({ crypto_cap_pct: n }), "5% is the default. It caps how much of your money can sit in crypto.")}
            </>
          )}

          {step === 2 && (
            <>
              <p className="m-0 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">Monthly limits per category, tagged as need, want or giving. Edit the numbers; skip anything that does not apply.</p>
              <div className="flex items-center justify-between rounded-2xl bg-[#f4f4f6] px-4 py-3 text-[13px]">
                <span>Plan total <span className="font-semibold">{peso(plan)}</span></span>
                <span className={plan > profile.monthly_income && profile.monthly_income > 0 ? "font-semibold text-[#c2410c]" : "text-[color:var(--purch-taupe)]"}>
                  {profile.monthly_income > 0 ? `of ${peso(profile.monthly_income)} take-home` : "set income in Step 1"}
                </span>
              </div>
              <div className="m-card px-2">
                {profile.categories.map((c, i) => (
                  <div key={`${c.name}-${i}`} className="flex items-center gap-2 border-b border-black/5 px-2 py-3 last:border-0">
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{c.name}</span>
                    <select className="rounded-lg border border-[#e4e4e8] bg-white px-2 py-2 text-[13px]" value={c.kind} onChange={(e) => setCategory(i, { kind: e.target.value as CategoryKind })} aria-label={`${c.name} kind`}>
                      {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                    </select>
                    <input className="w-[92px] rounded-lg border border-[#e4e4e8] bg-white px-2 py-2 text-right text-[14px]" type="number" inputMode="decimal" min={0} step="any" value={c.monthly_limit === 0 ? "" : c.monthly_limit} placeholder="0" onChange={(e) => setCategory(i, { monthly_limit: num(e.target.value) })} aria-label={`${c.name} monthly limit`} />
                  </div>
                ))}
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <p className="m-0 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">Fixed dues each month — debts, bills you pay, regular family support. Optional; you can add them later in Plan.</p>
              {profile.commitments.length === 0 && <p className="m-0 text-[13px] text-[color:var(--purch-taupe)]">Nothing added yet.</p>}
              {profile.commitments.map((c, i) => (
                <div key={i} className="m-card p-3">
                  <div className="mb-2 flex items-center gap-2">
                    <input className="m-input flex-1" placeholder="Name (e.g. SPayLater)" value={c.name} onChange={(e) => setCommitment(i, { name: e.target.value })} />
                    <button type="button" className="px-2 py-1 text-[12px] font-semibold text-[#c2410c]" onClick={() => patch({ commitments: profile.commitments.filter((_, idx) => idx !== i) })}>Remove</button>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input className="m-input" type="number" inputMode="decimal" min={0} step="any" placeholder="Amount" value={c.amount === 0 ? "" : c.amount} onChange={(e) => setCommitment(i, { amount: num(e.target.value) })} aria-label="Amount" />
                    <input className="m-input" type="number" inputMode="numeric" min={1} max={31} placeholder="Due day" value={c.due_day} onChange={(e) => setCommitment(i, { due_day: Math.min(31, Math.max(1, Math.round(num(e.target.value)) || 1)) })} aria-label="Due day" />
                    <select className="m-input" value={c.kind} onChange={(e) => setCommitment(i, { kind: e.target.value as CommitmentKind })} aria-label="Commitment kind">
                      {COMMITMENT_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                    </select>
                  </div>
                </div>
              ))}
              <button type="button" className="m-btn m-btn-ghost" onClick={() => patch({ commitments: [...profile.commitments, { name: "", amount: 0, due_day: 15, kind: "debt", end_date: null }] })}>
                + Add commitment
              </button>
            </>
          )}

          {step === 4 && (
            <>
              <p className="m-0 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">Your money rules. They tune the reminders and advice in Purch. Accept to finish.</p>
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {RULES.map((r, i) => (
                  <li key={i} className="flex gap-2 rounded-2xl bg-[#f4f4f6] px-4 py-3 text-[13px] leading-relaxed">
                    <span className="font-semibold">{i + 1}.</span><span>{r}</span>
                  </li>
                ))}
              </ul>
              <label className="flex items-start gap-3 rounded-2xl border border-[#e4e4e8] px-4 py-3 text-[14px] font-medium">
                <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[color:var(--purch-accent)]" checked={profile.rules_accepted} onChange={(e) => patch({ rules_accepted: e.target.checked })} />
                I accept these rules for my plan.
              </label>
            </>
          )}

          {error && <div className="rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] text-[#dc2626]">{error}</div>}

          <div className="mt-2 flex gap-3">
            {step > 0 && (
              <button type="button" className="m-btn m-btn-ghost" onClick={() => { setError(""); setStep((s) => s - 1); }}>Back</button>
            )}
            {!last ? (
              <button type="button" className="m-btn" onClick={() => { setError(""); setStep((s) => Math.min(STEPS.length - 1, s + 1)); }}>Continue</button>
            ) : (
              <button type="button" className="m-btn" disabled={!profile.rules_accepted || saving} onClick={finish}>
                {saving ? "Saving…" : "Finish setup"}
              </button>
            )}
          </div>
        </div>
      </div>
    </PageShell>
  );
}

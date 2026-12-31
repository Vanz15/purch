export type CategoryKind = "need" | "want" | "giving";
export type CommitmentKind = "debt" | "bill" | "giving";
export type RiskReaction = "" | "hold" | "sell_some" | "sell_all" | "not_invested";

export interface Category {
  name: string;
  kind: CategoryKind;
  monthly_limit: number;
}

export type IncomeFrequency = "monthly" | "semimonthly" | "weekly";
export const INCOME_FREQUENCY_OPTIONS: { value: IncomeFrequency; label: string }[] = [
  { value: "monthly", label: "Once a month" },
  { value: "semimonthly", label: "Twice a month" },
  { value: "weekly", label: "Weekly" },
];

export interface IncomeSource {
  name: string;
  amount: number;
  payday: number;
  frequency?: IncomeFrequency;
  paydays?: number[];
}

export interface Commitment {
  name: string;
  amount: number;
  due_day: number;
  kind: CommitmentKind;
  end_date?: string | null;
}

export interface Profile {
  display_name: string;
  checkins: string[];
  no_spend_days: string[];
  currency: string;
  timezone: string;
  age: number;
  living_with: string;
  dependents: number;
  income_type: string;
  income_sources: IncomeSource[];
  monthly_income: number;
  paydays: number[];
  essential_spending: number;
  wants_spending: number;
  giving_spending: number;
  ef_current: number;
  ef_target: number;
  crypto_enabled: boolean;
  crypto_cap_pct: number;
  investments: string[];
  risk_cap_pct: number;
  fi_age: number;
  risk_reaction: RiskReaction;
  rules_accepted: boolean;
  categories: Category[];
  commitments: Commitment[];
  /** Daily push reminder times in 24h "HH:MM" (Philippines time). */
  reminder_times: string[];
}

export interface ProfileResponse {
  profile: Profile;
  onboarding_complete: boolean;
  exists: boolean;
}

export const DEFAULT_PROFILE: Profile = {
  display_name: "",
  checkins: [],
  no_spend_days: [],
  currency: "PHP",
  timezone: "Asia/Manila",
  age: 0,
  living_with: "",
  dependents: 0,
  income_type: "",
  income_sources: [],
  monthly_income: 0,
  paydays: [15, 30],
  essential_spending: 0,
  wants_spending: 0,
  giving_spending: 0,
  ef_current: 0,
  ef_target: 0,
  crypto_enabled: false,
  crypto_cap_pct: 0,
  investments: [],
  risk_cap_pct: 0,
  fi_age: 0,
  risk_reaction: "",
  rules_accepted: false,
  categories: [],
  commitments: [],
  reminder_times: [],
};

export const KIND_LABEL: Record<CategoryKind, string> = { need: "Need", want: "Want", giving: "Giving" };
export const KINDS: CategoryKind[] = ["need", "want", "giving"];
export const COMMITMENT_KIND_LABEL: Record<CommitmentKind, string> = {
  debt: "Debt payment",
  bill: "Bill",
  giving: "Giving",
};
export const COMMITMENT_KINDS: CommitmentKind[] = ["debt", "bill", "giving"];
export const LIVING_OPTIONS = [
  { value: "parents", label: "With parents / relatives" },
  { value: "rent", label: "Renting" },
  { value: "own", label: "Own home" },
  { value: "other", label: "Other" },
];
export const INCOME_TYPES = ["Stable salary", "Variable / commission", "Freelance / mixed"];
export const RISK_OPTIONS: { value: RiskReaction; label: string }[] = [
  { value: "hold", label: "Hold and keep buying" },
  { value: "sell_some", label: "Sell some" },
  { value: "sell_all", label: "Sell everything" },
  { value: "not_invested", label: "Not invested yet" },
];
export const RISK_LABEL: Record<string, string> = {
  hold: "You would hold and keep buying",
  sell_some: "You would sell some",
  sell_all: "You would sell everything",
  not_invested: "Not invested yet",
};
export const INVESTMENT_OPTIONS: { value: string; label: string }[] = [
  { value: "index", label: "Index funds / ETFs" },
  { value: "stocks", label: "Stocks" },
  { value: "bonds", label: "Bonds / T-bills" },
  { value: "reits", label: "REITs / dividends" },
  { value: "crypto", label: "Crypto" },
  { value: "gold", label: "Gold" },
  { value: "business", label: "Business" },
  { value: "other", label: "Other" },
];
export const INVESTMENT_LABEL: Record<string, string> = Object.fromEntries(INVESTMENT_OPTIONS.map((o) => [o.value, o.label]));
export const HIGH_RISK_INVESTMENTS = ["crypto", "stocks"];

/** Clean, dedupe, and sort reminder times as 24-hour "HH:MM" strings. */
export function normalizeReminderTimes(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  for (const item of list) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(item ?? "").trim());
    if (!m) continue;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) continue;
    seen.add(`${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`);
  }
  return Array.from(seen).sort();
}

export function normalizeProfile(raw: unknown): Profile {
  const p = (raw && typeof raw === "object" ? raw : {}) as Partial<Profile>;
  const merged: Profile = {
    ...DEFAULT_PROFILE,
    ...p,
    paydays: Array.isArray(p.paydays) ? p.paydays.map(Number).filter((d) => d >= 1 && d <= 31) : DEFAULT_PROFILE.paydays,
    categories: Array.isArray(p.categories) ? p.categories : [],
    commitments: Array.isArray(p.commitments) ? p.commitments : [],
    checkins: Array.isArray(p.checkins) ? p.checkins : [],
    no_spend_days: Array.isArray(p.no_spend_days) ? p.no_spend_days : [],
    reminder_times: normalizeReminderTimes(p.reminder_times),
  };
  if (typeof p.crypto_enabled !== "boolean") merged.crypto_enabled = num(p.crypto_cap_pct) > 0;
  merged.income_sources = Array.isArray(p.income_sources) ? p.income_sources : [];
  if (merged.income_sources.length === 0 && merged.monthly_income > 0) {
    merged.income_sources = [{ name: "Income", amount: num(merged.monthly_income), payday: merged.paydays[0] || 15 }];
  }
  merged.investments = Array.isArray(p.investments) ? p.investments : [];
  if (merged.investments.length === 0 && merged.crypto_enabled) merged.investments = ["crypto"];
  merged.risk_cap_pct = num(p.risk_cap_pct) || (merged.investments.includes("crypto") ? num(merged.crypto_cap_pct) : 0);
  return merged;
}

export function incomeTotal(sources: IncomeSource[]): number {
  return Math.round(sources.reduce((s, src) => s + num(src.amount), 0) * 100) / 100;
}

export function derivedPaydays(sources: IncomeSource[], fallback: number[] = [15, 30]): number[] {
  const days = Array.from(
    new Set(
      sources.flatMap((s) => (Array.isArray(s.paydays) ? s.paydays : [s.payday]))
        .map((d) => Math.round(num(d)))
        .filter((d) => d >= 1 && d <= 31)
    )
  ).sort((a, b) => a - b);
  if (days.length === 0) {
    // Weekly pay needs no fixed day; only fall back when every source is unspecified.
    return sources.some((s) => s.frequency === "weekly") ? [] : fallback;
  }
  return days.slice(0, 5);
}

/** Patch that keeps total take-home and paydays in sync with the income source list. */
export function withIncomeSources(p: Profile, sources: IncomeSource[]): Partial<Profile> {
  return { income_sources: sources, monthly_income: incomeTotal(sources), paydays: derivedPaydays(sources, p.paydays) };
}

export function peso(value: number, decimals = 0): string {
  const n = Number.isFinite(Number(value)) ? Number(value) : 0;
  return "₱" + n.toLocaleString("en-PH", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function num(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const n = Number(String(value ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

export function planTotal(profile: Pick<Profile, "categories">): number {
  return (profile.categories || []).reduce((s, c) => s + num(c.monthly_limit), 0);
}

/** Debt and bill dues only — giving is already part of the spending side. */
export function duesTotal(profile: Pick<Profile, "commitments">): number {
  return (profile.commitments || []).filter((c) => c.kind !== "giving").reduce((s, c) => s + num(c.amount), 0);
}

export function kindOf(profile: Profile, categoryName: string): CategoryKind | null {
  return profile.categories.find((c) => c.name === categoryName)?.kind ?? null;
}

const EPS = 0.005;

/** The one rule both onboarding and Plan enforce: limits fit inside take-home pay. */
export function planCapError(profile: Profile, categories: Category[]): string | null {
  const income = num(profile.monthly_income);
  if (income <= 0) return null;
  const total = categories.reduce((s, c) => s + num(c.monthly_limit), 0);
  const dues = duesTotal(profile);
  if (total > income + EPS) {
    return `Category limits (${peso(total)}) cannot exceed your ${peso(income)} take-home pay.`;
  }
  if (total + dues > income + EPS) {
    return `Categories plus debt/bill dues (${peso(total + dues)}) cannot exceed your ${peso(income)} take-home pay.`;
  }
  return null;
}

/** Build starter categories from the user's own spending estimate, never above take-home pay. */
export function starterCategories(p: Profile): Category[] {
  const income = num(p.monthly_income);
  const dues = duesTotal(p);
  const cap = income > 0 ? Math.max(0, income - dues) : Number.POSITIVE_INFINITY;
  const essentials = Math.min(num(p.essential_spending), cap);
  const giving = Math.min(num(p.giving_spending), Math.max(0, cap - essentials));
  const wants = Math.min(num(p.wants_spending), Math.max(0, cap - essentials - giving));
  const out: Category[] = [{ name: "Essentials", kind: "need", monthly_limit: Math.round(essentials) }];
  if (wants > 0 || num(p.wants_spending) === 0) out.push({ name: "Wants", kind: "want", monthly_limit: Math.round(wants) });
  if (giving > 0) out.push({ name: "Giving", kind: "giving", monthly_limit: Math.round(giving) });
  return out;
}

export interface Analysis {
  income: number;
  spending: number;
  dues: number;
  outflow: number;
  surplus: number;
  savingsRate: number;
  efTarget: number;
  efGap: number;
  efPct: number;
  efMonths: number | null;
  fiTarget: number;
  fiProjected: number;
  fiYears: number;
  fiVerdict: string;
  priority: string;
  rules: string[];
}

export function analyzeProfile(p: Profile): Analysis {
  const income = num(p.monthly_income);
  // Older profiles have limits but no discovery answers; fall back to the category plan.
  const rawSpend = num(p.essential_spending) + num(p.wants_spending) + num(p.giving_spending);
  const legacy = rawSpend === 0 && (p.categories || []).length > 0;
  const spending = legacy ? planTotal(p) : rawSpend;
  const dues = duesTotal(p);
  const outflow = spending + dues;
  const surplus = income - outflow;
  const savingsRate = income > 0 ? surplus / income : 0;

  const essentials = legacy
    ? (p.categories || []).filter((c) => c.kind === "need").reduce((s, c) => s + num(c.monthly_limit), 0)
    : num(p.essential_spending) || Math.max(0, spending - num(p.wants_spending));
  const efTarget = num(p.ef_target) > 0 ? num(p.ef_target) : Math.round(essentials * 6);
  const efGap = Math.max(0, efTarget - num(p.ef_current));
  const efPct = efTarget > 0 ? Math.min(100, (num(p.ef_current) / efTarget) * 100) : 0;
  const efMonths = efGap > 0 ? (surplus > 0 ? Math.ceil(efGap / surplus) : null) : 0;

  let fiTarget = 0, fiProjected = 0, fiYears = 0, fiVerdict = "";
  if (p.fi_age > 0 && p.age > 0 && p.fi_age > p.age) {
    fiYears = p.fi_age - p.age;
    fiTarget = Math.round(spending * 300); // 25 × annual spending, today's pesos
    const months = fiYears * 12;
    const r = 0.07 / 12;
    fiProjected = surplus > 0 && fiTarget > 0 ? Math.round(surplus * ((Math.pow(1 + r, months) - 1) / r)) : 0;
    if (fiTarget <= 0) fiVerdict = "";
    else if (fiProjected >= fiTarget) fiVerdict = "on track";
    else if (fiProjected >= fiTarget * 0.5) fiVerdict = "within reach";
    else fiVerdict = "a stretch";
  }

  let priority: string;
  const shortfall = -surplus;
  if (income <= 0) {
    priority = "Add your take-home pay so the plan can be calculated.";
  } else if (surplus <= 0) {
    priority = `Spending and dues are ${peso(shortfall)} more than take-home. First win: trim wants or lift income.`;
  } else if (efGap > 0) {
    priority = `Build your emergency fund first — ${peso(efGap)} to go${efMonths ? `, about ${efMonths} month${efMonths === 1 ? "" : "s"} at your ${peso(surplus)} surplus` : ""}.`;
  } else {
    priority = `Your emergency fund is funded. Put the ${peso(surplus)} monthly surplus to work automatically.`;
  }

  const rules: string[] = ["Pay yourself first: move savings on payday before spending."];
  if (dues > 0) rules.push("No new consumer debt while balances remain. Pay every due on time.");
  else rules.push("No new consumer debt or BNPL — save up for what you want.");
  rules.push("The emergency fund is only for job loss, illness, or essential repair.");
  const investments = p.investments && p.investments.length ? p.investments : (p.crypto_enabled ? ["crypto"] : []);
  const riskCap = num(p.risk_cap_pct) || (investments.includes("crypto") ? num(p.crypto_cap_pct) : 0);
  const highRisk = investments.some((v) => HIGH_RISK_INVESTMENTS.includes(v));
  if (highRisk && riskCap > 0) {
    rules.push(`High-risk investments (crypto, single stocks) are capped at ${riskCap}% of your total money — from surplus only, never borrowed.`);
  } else if (highRisk) {
    rules.push("High-risk investments only with money you will not need for 5+ years — start small and automatic.");
  } else if (investments.length) {
    rules.push(`Long-term investing: ${investments.map((v) => INVESTMENT_LABEL[v] || v).join(", ")}. Nothing needed within 5 years goes into stocks.`);
  } else {
    rules.push("No investments yet — build the emergency fund first. Keep crypto and speculation out of your budget.");
  }
  if (income > 0 && savingsRate < 0.2) rules.push("Aim to lift your savings rate toward 20% — cut wants before essentials.");
  else rules.push("At least half of every raise or bonus goes to your goals.");
  if (p.risk_reaction === "sell_all" || p.risk_reaction === "sell_some") {
    rules.push("Start investing small and automatic; keep money you need within 5 years in cash.");
  } else if (p.risk_reaction === "hold" || p.risk_reaction === "not_invested") {
    rules.push("Keep long-term money invested; ignore short-term swings.");
  }

  return { income, spending, dues, outflow, surplus, savingsRate, efTarget, efGap, efPct, efMonths,
    fiTarget, fiProjected, fiYears, fiVerdict, priority, rules };
}

export interface LimitAlert {
  name: string;
  limit: number;
  spent: number;
  pct: number;
}

export interface PlanMath {
  a: Analysis;
  spent: number;
  plan: number;
  left: number;
  pct: number;
  byKind: { need: number; want: number; giving: number };
  recent: any[];
  nextDue: Commitment | undefined;
  note: string;
  monthLabel: string;
  dues: number;
  limitAlerts: LimitAlert[];
}

/** Single owner for Home and Plan budget, dues, limit-alert and priority math. */
export function planMath(profile: Profile, analytics: any): PlanMath {
  const a = analyzeProfile(profile);
  const byKind = { need: 0, want: 0, giving: 0 };
  const spentBy = new Map<string, number>();
  for (const c of analytics?.categories || []) {
    const total = Number(c.total || 0);
    byKind[kindOf(profile, c.category) || "want"] += total;
    spentBy.set(String(c.category || "").trim().toLowerCase(), total);
  }
  const spent = Number(analytics?.kpi?.total || 0);
  const plan = planTotal(profile);
  const left = plan - spent;
  const pct = plan > 0 ? Math.min(100, (spent / plan) * 100) : 0;
  const nextDue = [...(profile.commitments || [])].sort((x, y) => x.due_day - y.due_day)[0];
  let note = a.priority;
  if (plan > 0 && spent > plan) note = `You are ${peso(spent - plan)} over your ${peso(plan)} plan this month. Ease off wants until the month closes.`;
  const limitAlerts = (profile.categories || [])
    .filter((c) => Number(c.monthly_limit) > 0)
    .map((c) => {
      const limit = Number(c.monthly_limit) || 0;
      const spentCat = spentBy.get(c.name.trim().toLowerCase()) ?? 0;
      return { name: c.name, limit, spent: spentCat, pct: limit > 0 ? spentCat / limit : 0 };
    })
    .filter((row) => row.pct >= 0.8)
    .sort((x, y) => y.pct - x.pct);
  return {
    a, spent, plan, left, pct, byKind, recent: analytics?.recent || [], nextDue, note,
    monthLabel: analytics?.month_label || "This month", dues: a.dues, limitAlerts,
  };
}

export function categoryLimitStatus(limitInput: unknown, spentInput: unknown) {
  const limit = num(limitInput);
  const spent = num(spentInput);
  const left = limit - spent;
  const pct = limit > 0 ? Math.round((spent / limit) * 100) : 0;
  const barColor = limit <= 0 ? "#c7c7d1" : pct >= 100 ? "#dc2626" : pct >= 80 ? "#d97706" : "#7c6edc";
  return { limit, spent, left, pct, barColor };
}

export interface WorthSummary {
  count: number;
  cashAndSavings: number;
  owedToYou: number;
  assets: number;
  debts: number;
  netWorth: number;
  assetShare: number;
  debtShare: number;
}

/** Single owner for net-worth math in Home and Wallets. */
export function walletWorth(wallets: { balance?: unknown; wallet_type?: string; is_archived?: boolean }[]): WorthSummary {
  const active = (wallets || []).filter((w) => !w.is_archived);
  const isDebt = (t: string) => t === "Debt" || t === "Loan";
  const sum = (pred: (w: { wallet_type?: string }) => boolean) =>
    active.filter(pred).reduce((s, w) => s + num(w.balance), 0);
  const debts = sum((w) => isDebt(String(w.wallet_type || "")));
  const owedToYou = sum((w) => w.wallet_type === "Lent");
  const cashAndSavings = sum((w) => !isDebt(String(w.wallet_type || "")) && w.wallet_type !== "Lent");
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
}

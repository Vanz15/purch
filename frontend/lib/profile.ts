export type CategoryKind = "need" | "want" | "giving";
export type CommitmentKind = "debt" | "bill" | "giving";
export type RiskReaction = "" | "hold" | "sell_some" | "sell_all" | "not_invested";

export interface Category {
  name: string;
  kind: CategoryKind;
  monthly_limit: number;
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
  currency: string;
  timezone: string;
  age: number;
  living_with: string;
  dependents: number;
  income_type: string;
  monthly_income: number;
  paydays: number[];
  essential_spending: number;
  wants_spending: number;
  giving_spending: number;
  ef_current: number;
  ef_target: number;
  crypto_enabled: boolean;
  crypto_cap_pct: number;
  fi_age: number;
  risk_reaction: RiskReaction;
  rules_accepted: boolean;
  categories: Category[];
  commitments: Commitment[];
}

export interface ProfileResponse {
  profile: Profile;
  onboarding_complete: boolean;
  exists: boolean;
}

export const DEFAULT_PROFILE: Profile = {
  display_name: "",
  currency: "PHP",
  timezone: "Asia/Manila",
  age: 0,
  living_with: "",
  dependents: 0,
  income_type: "",
  monthly_income: 0,
  paydays: [15, 30],
  essential_spending: 0,
  wants_spending: 0,
  giving_spending: 0,
  ef_current: 0,
  ef_target: 0,
  crypto_enabled: false,
  crypto_cap_pct: 0,
  fi_age: 0,
  risk_reaction: "",
  rules_accepted: false,
  categories: [],
  commitments: [],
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

export function normalizeProfile(raw: unknown): Profile {
  const p = (raw && typeof raw === "object" ? raw : {}) as Partial<Profile>;
  const merged: Profile = {
    ...DEFAULT_PROFILE,
    ...p,
    paydays: Array.isArray(p.paydays) && p.paydays.length === 2 ? p.paydays : DEFAULT_PROFILE.paydays,
    categories: Array.isArray(p.categories) ? p.categories : [],
    commitments: Array.isArray(p.commitments) ? p.commitments : [],
  };
  if (typeof p.crypto_enabled !== "boolean") merged.crypto_enabled = num(p.crypto_cap_pct) > 0;
  return merged;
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
  rules.push(
    p.crypto_enabled
      ? `Crypto is capped at ${num(p.crypto_cap_pct)}% of your total money — from surplus only, never borrowed.`
      : "No crypto in this plan. Keep speculation out of your budget."
  );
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

export type CategoryKind = "need" | "want" | "giving";
export type CommitmentKind = "debt" | "bill" | "giving";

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
  monthly_income: number;
  paydays: number[];
  ef_current: number;
  ef_target: number;
  crypto_cap_pct: number;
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
  monthly_income: 0,
  paydays: [15, 30],
  ef_current: 0,
  ef_target: 0,
  crypto_cap_pct: 5,
  rules_accepted: false,
  categories: [],
  commitments: [],
};

// Seeds for a new user. Limits match the starter plan in Pera_Tracker (editable).
export const DEFAULT_CATEGORIES: Category[] = [
  { name: "Food & Groceries", kind: "need", monthly_limit: 4000 },
  { name: "Dining Out", kind: "want", monthly_limit: 1200 },
  { name: "Transport", kind: "need", monthly_limit: 2000 },
  { name: "Load & Data", kind: "need", monthly_limit: 800 },
  { name: "Bills & Utilities", kind: "need", monthly_limit: 500 },
  { name: "Health", kind: "need", monthly_limit: 300 },
  { name: "Personal Care", kind: "need", monthly_limit: 400 },
  { name: "Subscriptions", kind: "want", monthly_limit: 400 },
  { name: "Shopping", kind: "want", monthly_limit: 900 },
  { name: "Fun & Gimmicks", kind: "want", monthly_limit: 1000 },
  { name: "Other", kind: "need", monthly_limit: 1500 },
  { name: "Family Support", kind: "giving", monthly_limit: 2000 },
];

export const KIND_LABEL: Record<CategoryKind, string> = {
  need: "Need",
  want: "Want",
  giving: "Giving",
};

export const KINDS: CategoryKind[] = ["need", "want", "giving"];

export function normalizeProfile(raw: unknown): Profile {
  const p = (raw && typeof raw === "object" ? raw : {}) as Partial<Profile>;
  return {
    ...DEFAULT_PROFILE,
    ...p,
    paydays: Array.isArray(p.paydays) && p.paydays.length === 2 ? p.paydays : DEFAULT_PROFILE.paydays,
    categories: Array.isArray(p.categories) ? p.categories : [],
    commitments: Array.isArray(p.commitments) ? p.commitments : [],
  };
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

export function planTotal(profile: Profile): number {
  return profile.categories.reduce((s, c) => s + num(c.monthly_limit), 0);
}

export function kindOf(profile: Profile, categoryName: string): CategoryKind | null {
  return profile.categories.find((c) => c.name === categoryName)?.kind ?? null;
}

export const SIGNUP_HINT = "Sign in first — every peso stays tied to your own account.";

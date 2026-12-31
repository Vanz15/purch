import { createClient } from "@/lib/supabase/client";
import type { Profile, ProfileResponse } from "@/lib/profile";

// Dynamic API URL — use NEXT_PUBLIC_API_URL in production, derive from origin in dev.
function resolveApiUrl(): string {
  // SSR / fallback
  if (typeof window === "undefined") return process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000";
  // If env var is set and we're NOT on localhost, use it (production)
  const envUrl = process.env.NEXT_PUBLIC_API_URL;
  if (envUrl && window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1") {
    return envUrl;
  }
  // Dev: derive from the browser origin
  const origin = window.location.origin.replace(":3000", ":8000");
  return origin;
}

// ---- Global network activity (drives the cold-start wake overlay) ----------
// `awake` = the backend has answered at least once since this page load (or
// since a long idle gap that could let Render's free server fall asleep).
// The wake overlay only ever shows while !awake, i.e. while we are actually
// waiting for the Render instance — never for chat answers or page switches.
export type NetActivity = { active: number; since: number | null; awake: boolean };
const COLD_IDLE_MS = 10 * 60 * 1000;
let netState: NetActivity = { active: 0, since: null, awake: false };
let lastServerReplyAt = 0;
const netListeners = new Set<() => void>();

function emitNet() {
  netListeners.forEach((fn) => fn());
}
function beginNet() {
  const now = Date.now();
  let awake = netState.awake;
  if (netState.active === 0 && lastServerReplyAt > 0 && now - lastServerReplyAt > COLD_IDLE_MS) {
    awake = false; // been idle long enough that Render may have put the server to sleep again
  }
  netState = { active: netState.active + 1, since: netState.since ?? now, awake };
  emitNet();
}
function markServerAwake() {
  lastServerReplyAt = Date.now();
  if (!netState.awake) {
    netState = { ...netState, awake: true };
    emitNet();
  }
}
function endNet() {
  const active = Math.max(0, netState.active - 1);
  netState = { active, since: active > 0 ? netState.since : null, awake: netState.awake };
  emitNet();
}
/** Subscribe to "API requests in flight" (for the wake overlay). */
export function subscribeNet(fn: () => void): () => void {
  netListeners.add(fn);
  return () => {
    netListeners.delete(fn);
  };
}
/** Stable snapshot; since = timestamp when the current busy stretch began. */
export function getNetActivity(): NetActivity {
  return netState;
}

async function authedFetch(
  path: string,
  init: RequestInit = {}
): Promise<any> {
  beginNet();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const API_URL = resolveApiUrl();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(init.headers as Record<string, string>),
    };

    // 1) Prefer a real Supabase session token.
    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (session) {
      headers["Authorization"] = `Bearer ${session.access_token}`;
    }

    // Bound every request so a stalled mobile connection can never wedge
    // offline queue syncing or UI loading forever. Chat gets longer for LLM.
    let signal = init.signal;
    if (!signal && typeof AbortController !== "undefined") {
      const ctrl = new AbortController();
      timeoutId = setTimeout(
        () => ctrl.abort(),
        path === "/api/chat" || path === "/api/chat/stream" ? 180000 : 30000
      );
      signal = ctrl.signal;
    }
    const res = await fetch(`${API_URL}${path}`, { ...init, headers, ...(signal ? { signal } : {}) });
    // Any HTTP answer (even a 4xx) proves the Render instance is awake.
    markServerAwake();
    if (res.status === 401) {
      throw new Error("AUTH_REQUIRED");
    }
    if (!res.ok) {
      let detail = "";
      try {
        const body = await res.json();
        if (body?.detail) detail = `: ${typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail)}`;
      } catch {
        /* non-JSON error body */
      }
      throw new Error(`API ${path} failed: ${res.status}${detail}`);
    }
    return res.json();
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    endNet();
  }
}

// Retry-enabled wrapper. GETs are extra patient: Render's free server can be
// asleep and answer 502/503/504 or drop the connection while it wakes up.
async function retryFetch<T>(
  path: string,
  init: RequestInit = {},
  attempts = 3,
  getAttempts = 9
): Promise<T> {
  const method = String(init.method || "GET").toUpperCase();
  // GETs ride out a Render free-tier cold start; callers can pass a smaller getAttempts.
  // Default ladder: 0.8+1.6+3.2+6.4+4×10s ≈ 52s.
  const maxAttempts = method === "GET" ? getAttempts : attempts;
  beginNet(); // whole logical call (including backoff waits) counts as busy
  try {
    let lastErr: any;
    for (let i = 0; i < maxAttempts; i++) {
      try {
        return await authedFetch(path, init);
      } catch (e: any) {
        lastErr = e;
        // Offline: fail fast instead of running the 52s Render cold-start
        // retry ladder. Pages with offline data (Log) use their local copy.
        if (typeof navigator !== "undefined" && navigator.onLine === false) throw e;
        const msg = String(e?.message || "");
        // 4xx answers won't change on retry (auth, rate limit, validation).
        if (msg === "AUTH_REQUIRED" || /failed: (400|401|403|409|422|429)\b/.test(msg)) {
          throw e;
        }
        const hasStatus = /^API \S+ failed: \d+/.test(msg);
        // A 503 saying storage isn't migrated yet won't fix itself on retry.
        const storeNotReady = /not ready|migrations/i.test(msg);
        const transient = !hasStatus || (!storeNotReady && /failed: (408|500|502|503|504)\b/.test(msg));
        if (!transient || i >= maxAttempts - 1) throw e;
        // 0.8s, 1.6s, 3.2s, 6.4s, then 10s caps — rides out a cold-start 502 burst.
        await new Promise((r) => setTimeout(r, Math.min(800 * Math.pow(2, i), 10000)));
      }
    }
    throw lastErr;
  } finally {
    endNet();
  }
}

async function streamChat(
  path: string,
  body: unknown,
  onTrace?: (trace: ChatTrace) => void
): Promise<ChatResponse> {
  const API_URL = resolveApiUrl();
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (session) headers.Authorization = `Bearer ${session.access_token}`;
  let lastErr: any;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 180000);
    beginNet();
    try {
      const res = await fetch(`${API_URL}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      markServerAwake();
      if (res.status === 401) throw new Error("AUTH_REQUIRED");
      // Older backend without /api/chat/stream: fall back to the classic endpoint.
      if (res.status === 404 || res.status === 405) {
        return await retryFetch<ChatResponse>("/api/chat", {
          method: "POST",
          body: JSON.stringify(body),
        });
      }
      if (!res.ok) {
        let detail = "";
        try {
          const j = await res.json();
          if (j?.detail) detail = `: ${typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail)}`;
        } catch {
          /* non-JSON error body */
        }
        const err: any = new Error(`API ${path} failed: ${res.status}${detail}`);
        err.httpStatus = res.status;
        throw err;
      }
      const reader = res.body?.getReader();
      if (!reader) throw new Error("Streaming is not supported in this browser.");
      const decoder = new TextDecoder();
      let buffer = "";
      let final: ChatResponse | null = null;
      let streamError: any = null;
      const handleLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let evt: any;
        try {
          evt = JSON.parse(trimmed);
        } catch {
          return;
        }
        if (evt.type === "trace" && evt.trace) onTrace?.(evt.trace as ChatTrace);
        else if (evt.type === "answer" && evt.answer) final = evt.answer as ChatResponse;
        else if (evt.type === "error") {
          const e: any = new Error(
            `API ${path} failed: ${evt.status || 500}: ${evt.detail || "Request failed."}`
          );
          e.httpStatus = evt.status || 500;
          streamError = e;
        }
      };
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          handleLine(buffer.slice(0, idx));
          buffer = buffer.slice(idx + 1);
        }
        if (streamError) throw streamError;
      }
      buffer += decoder.decode();
      if (buffer.trim()) handleLine(buffer);
      if (streamError) throw streamError;
      if (!final) throw new Error("Empty response from assistant stream.");
      return final;
    } catch (e: any) {
      lastErr = e;
      const msg = String(e?.message || "");
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      const status = Number(e?.httpStatus || 0);
      if (
        msg === "AUTH_REQUIRED" ||
        /failed: (400|401|403|409|422|429)\b/.test(msg) ||
        (status >= 400 && status < 500) ||
        e?.name === "AbortError" ||
        offline ||
        attempt > 0
      ) {
        throw e;
      }
      await new Promise((r) => setTimeout(r, 800));
    } finally {
      clearTimeout(timeout);
      endNet();
    }
  }
  throw lastErr;
}

/** True when a failure looks like no internet / unreachable server. */
export function isConnectivityError(e: unknown): boolean {
  const msg = String((e as { message?: unknown } | null)?.message || "").toLowerCase();
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  return (
    offline ||
    /load failed|failed to fetch|networkerror|network request failed|fetch failed|timed out|timeout|offline|econn|network connection/.test(msg)
  );
}

/** Turn raw fetch/API errors into a plain cause the user can act on. */
export function friendlyApiError(e: unknown, fallback = "Something went wrong. Try again."): string {
  const raw = String((e as { message?: unknown } | null)?.message || "").trim();
  if (isConnectivityError(e)) {
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    return offline
      ? "No internet connection. Check Wi-Fi or mobile data, then try again."
      : "Can't reach the Purch server. Check your internet connection, then try again.";
  }
  if (!raw) return fallback;
  if (/^API \S+ failed: 5\d\d/.test(raw)) {
    return "The Purch server had a problem. Wait a moment and try again.";
  }
  return raw;
}

export interface ServerChatMeta {
  id: string;
  title: string;
  pinned: boolean;
  generating: boolean;
  turnCount: number;
  updatedAt: number;
}

export interface ServerChat {
  id: string;
  title: string;
  pinned: boolean;
  generating: boolean;
  updatedAt: number;
  turns: any[];
}

export interface WalletRow {
  id: number;
  name: string;
  balance: number;
  balance_display: string;
  wallet_type: string;
  note?: string;
  color?: string;
  is_archived?: boolean;
}

export interface WalletCreate {
  name: string;
  wallet_type: string;
  balance: string;
  note: string;
  color: string;
}

export interface ChatMessage {
  role: "user" | "purch" | "assistant";
  text: string;
  meta?: string;
  is_error?: boolean;
  time?: string;
  alert?: any;
  transaction?: { transaction_id: number; amount: number; item: string };
}

export interface ChatUsage {
  used_5h: number;
  limit_5h: number;
  remaining_5h: number;
  /** Epoch seconds when the oldest ask in the 5-hour window frees a slot. */
  reset_5h: number | null;
  used_day: number;
  limit_day: number;
  remaining_day: number;
  /** Epoch seconds when the oldest ask in the 24-hour window frees a slot. */
  reset_day: number | null;
  blocked: boolean;
  blocked_by?: string;
}

export interface ChatSource {
  title: string;
  url: string;
  site?: string;
}

export interface ChatTraceStep {
  id?: string;
  label: string;
  detail?: string;
  href?: string;
  status?: "pending" | "running" | "done" | "error";
}

export interface ChatTrace {
  status: "running" | "done" | "error" | "cancelled";
  started_at?: number;
  duration_ms?: number;
  steps: ChatTraceStep[];
  queries: string[];
  sources: ChatSource[];
  search_status?: string;
}

export interface ChatResponse {
  response?: string;
  message?: string;
  thread_turn_count?: number;
  meta?: string;
  is_error?: boolean;
  transaction?: { transaction_id: number; amount: number; item: string };
  tones?: string[];
  action?: string;
  wallet_choices?: WalletRow[];
  awaiting_wallet?: boolean;
  require_wallet?: boolean;
  pending_wallet?: any;
  pending_conversion?: any;
  pending_edit?: any;
  alert?: any;
  history?: Array<{ role: string; content: string }>;
  client_request_id?: string;
  usage?: ChatUsage | null;
  /** Mascot expression: idle | curious | happy | alert | oops. */
  mood?: string;
  sources?: ChatSource[];
  trace?: ChatTrace | null;
}

export interface AnalyticsResponse {
  kpi: { tx_count: number; total: number };
  income_total?: number;
  trend: Array<{ day: string; iso: string; total: number; count: number }>;
  trend_peak: number;
  categories: Array<{ category: string; total: number; count: number; pct_of_total: number }>;
  top_category: string;
  top_category_amount: number;
  budgets: Array<{ category: string; limit_amount: number; spent: number; pct: number; remaining: number; status: string }>;
  budget_used_pct: number;
  budget_limit_total: number;
  budget_spent_total: number;
  recent: Array<{ item: string; amount: number; category: string; tx_timestamp: string }>;
  month_label: string;
  available_months: string[];
  unavailable?: boolean;
}

export interface BudgetStatusRow {
  category: string;
  limit_amount: number;
  spent: number;
  pct: number;
  remaining: number;
  status: string;
}

export interface TransactionRow {
  transaction_id: number;
  item: string;
  amount: number;
  amount_display?: string;
  category: string;
  transaction_type?: string;
  wallet?: string;
  fee_pct?: number;
  tx_timestamp: string;
  /** True for an offline-created row waiting to sync. */
  pending?: boolean;
}

export interface ToneResponse {
  tone: string;
}

// Short in-memory read cache so moving between pages shows data immediately.
// Mutations clear the affected keys; TTL keeps stale data from living long.
const readCache = new Map<string, { at: number; data: any }>();
// Same-key reads share one request, so a preload and a page mounting at the
// same time don't fetch the same endpoint twice.
const inFlight = new Map<string, Promise<any>>();
let cacheEpoch = 0;
const READ_TTL = 45_000;

function cachedJson<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const hit = readCache.get(key);
  if (hit && Date.now() - hit.at < READ_TTL) return Promise.resolve(hit.data as T);
  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;
  const epoch = cacheEpoch;
  let promise: Promise<T>;
  promise = fetcher().then(
    (data) => {
      // Skip caching if something invalidated the cache while this was in flight.
      if (epoch === cacheEpoch) readCache.set(key, { at: Date.now(), data });
      if (inFlight.get(key) === promise) inFlight.delete(key);
      return data;
    },
    (error) => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
      throw error;
    }
  );
  inFlight.set(key, promise);
  return promise;
}

function invalidateRead(...prefixes: string[]) {
  cacheEpoch += 1;
  for (const key of Array.from(readCache.keys())) {
    if (prefixes.some((p) => key.startsWith(p))) readCache.delete(key);
  }
  for (const key of Array.from(inFlight.keys())) {
    if (prefixes.some((p) => key.startsWith(p))) inFlight.delete(key);
  }
}

export function invalidateClientCache() {
  cacheEpoch += 1;
  readCache.clear();
  inFlight.clear();
}

/**
 * Synchronous read of a previously fetched response (up to 24h old) so pages
 * can paint cached numbers instantly, then refresh them silently in the
 * background via the normal api call. Never used for offline-only flows.
 */
export function peekCache<T = any>(key: string, maxAgeMs = 24 * 60 * 60 * 1000): T | undefined {
  const hit = readCache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > maxAgeMs) return undefined;
  return hit.data as T;
}

function patchCachedProfileHistory(res: { checkins: string[]; no_spend_days: string[] }) {
  cacheEpoch += 1;
  const cached = readCache.get("profile")?.data as ProfileResponse | undefined;
  if (cached?.profile) {
    readCache.set("profile", {
      at: Date.now(),
      data: {
        ...cached,
        profile: { ...cached.profile, checkins: res.checkins, no_spend_days: res.no_spend_days },
      },
    });
  } else {
    invalidateRead("profile");
  }
}

function after<T>(promise: Promise<T>, ...prefixes: string[]): Promise<T> {
  return promise.then((res) => {
    invalidateRead(...prefixes);
    return res;
  });
}

export const api = {
  chat: {
    send: (body: ChatResponse) =>
      retryFetch<ChatResponse>("/api/chat", { method: "POST", body: JSON.stringify(body) }),
    stream: (body: ChatResponse, onTrace?: (trace: ChatTrace) => void) =>
      streamChat("/api/chat/stream", body, onTrace),
    chooseWallet: (body: { wallet_id: number; pending_wallet: object }) =>
      retryFetch("/api/chat/choose-wallet", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    promptChips: () => retryFetch<any>("/api/chat/prompt-chips"),
    usage: () => retryFetch<ChatUsage>("/api/chat/usage"),
  },
  chats: {
    list: () => retryFetch<{ chats: ServerChatMeta[] }>("/api/chats"),
    get: (id: string, getAttempts = 4) =>
      retryFetch<{ chat: ServerChat }>(`/api/chats/${encodeURIComponent(id)}`, {}, 3, getAttempts),
    save: (id: string, body: { title: string; pinned: boolean; generating: boolean; turns: any[] }) =>
      retryFetch<{ ok: boolean; updatedAt: number }>(`/api/chats/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    remove: (id: string) =>
      retryFetch<{ ok: boolean }>(`/api/chats/${encodeURIComponent(id)}`, { method: "DELETE" }),
  },
  wallets: {
    list: (includeArchived = false) =>
      cachedJson(`wallets:${includeArchived}`, () => retryFetch<any>(`/api/wallets?include_archived=${includeArchived}`)),
    summary: () => retryFetch<any>("/api/wallets/summary"),
    create: (body: WalletCreate) =>
      after(retryFetch("/api/wallets", { method: "POST", body: JSON.stringify(body) }), "wallets"),
    update: (id: number, body: WalletCreate) =>
      after(retryFetch(`/api/wallets/${id}`, { method: "PUT", body: JSON.stringify(body) }), "wallets"),
    favorite: (id: number) =>
      retryFetch(`/api/wallets/${id}/favorite`, { method: "POST" }),
    archive: (id: number) =>
      after(retryFetch(`/api/wallets/${id}/archive`, { method: "POST" }), "wallets"),
    restore: (id: number) =>
      after(retryFetch(`/api/wallets/${id}/restore`, { method: "POST" }), "wallets"),
    delete: (id: number) =>
      after(retryFetch(`/api/wallets/${id}`, { method: "DELETE" }), "wallets"),
  },
  transactions: {
    list: (opts: { category?: string | null; q?: string | null; limit?: number } = {}) => {
      const params = new URLSearchParams();
      if (opts.category) params.set("category", opts.category);
      if (opts.q) params.set("q", opts.q);
      if (opts.limit) params.set("limit", String(opts.limit));
      const qs = params.toString();
      return cachedJson(`transactions:${qs}`, () => retryFetch<any>(`/api/transactions${qs ? `?${qs}` : ""}`));
    },
    create: (body: {
      item: string;
      amount: number;
      category: string;
      transaction_type?: string;
      wallet_id?: number | null;
      to_wallet_id?: number | null;
      splits?: { wallet_id: number; amount: number }[];
      fee_pct?: number;
      tx_date?: string;
    }) =>
      // Not retried: a retried POST could duplicate an entry.
      after(
        authedFetch("/api/transactions", { method: "POST", body: JSON.stringify(body) }) as Promise<{
          ok: boolean;
          transaction_id: number;
          transaction_ids?: number[];
          transaction_type?: string;
          wallet_balance?: number | null;
          fee_pct?: number;
          fee_amount?: number;
        }>,
        "transactions", "analytics", "wallets"
      ),
    update: (id: number, body: { item?: string; amount?: number; category?: string; wallet_id?: number; to_wallet_id?: number; fee_pct?: number }) =>
      after(
        retryFetch(`/api/transactions/${id}`, {
          method: "PUT",
          body: JSON.stringify(body),
        }),
        "transactions", "analytics", "wallets"
      ),
    delete: (id: number) =>
      after(retryFetch(`/api/transactions/${id}`, { method: "DELETE" }), "transactions", "analytics", "wallets"),
  },
  analytics: {
    get: (year: number, month: number) =>
      cachedJson(`analytics:${year}:${month}`, () => retryFetch<AnalyticsResponse>(`/api/analytics?year=${year}&month=${month}`)),
    months: () => retryFetch<AnalyticsResponse>(`/api/analytics?year=0&month=0`),
  },
  profile: {
    get: () => cachedJson("profile", () => retryFetch<ProfileResponse>("/api/profile")),
    save: async (data: Profile, onboarding_complete?: boolean) => {
      const res = await retryFetch<{ ok: boolean; onboarding_complete: boolean }>("/api/profile", {
        method: "PUT",
        body: JSON.stringify({ data, ...(onboarding_complete === undefined ? {} : { onboarding_complete }) }),
      });
      // Write-through cache: keep Home/Plan/Settings instant after saving.
      // Only the profile changed (transaction analytics did not), so keep
      // analytics cached too. Bump epoch so stale in-flight reads can't win.
      invalidateRead("profile");
      const cachedProfile: ProfileResponse = {
        profile: data,
        onboarding_complete: Boolean(res?.onboarding_complete ?? onboarding_complete ?? true),
        exists: true,
      };
      readCache.set("profile", { at: Date.now(), data: cachedProfile });
      return res;
    },
    markNoSpend: async (date: string) => {
      const res = await retryFetch<{ ok: boolean; date: string; checkins: string[]; no_spend_days: string[] }>(
        "/api/profile/no-spend",
        { method: "POST", body: JSON.stringify({ date }) }
      );
      patchCachedProfileHistory(res);
      return res;
    },
    checkinToday: async () => {
      const res = await retryFetch<{ ok: boolean; date: string; checkins: string[]; no_spend_days: string[]; changed: boolean }>(
        "/api/profile/checkin",
        { method: "POST" }
      );
      patchCachedProfileHistory(res);
      return res;
    },
  },
  tone: {
    get: () => retryFetch<ToneResponse>("/api/tone"),
    set: (tone: string) =>
      retryFetch("/api/tone", {
        method: "POST",
        body: JSON.stringify({ tone }),
      }),
  },
  budgets: {
    list: () => retryFetch<any[]>("/api/budgets"),
    create: (body: { category: string; limit_amount: number; period?: string }) =>
      retryFetch("/api/budgets", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    update: (id: number, body: { category?: string; limit_amount?: number }) =>
      retryFetch(`/api/budgets/${id}`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    delete: (id: number) =>
      retryFetch(`/api/budgets/${id}`, { method: "DELETE" }),
  },
  push: {
    key: () => retryFetch<{ publicKey: string; supported: boolean }>("/api/push/key"),
    subscribe: (body: { endpoint: string; keys: { p256dh: string; auth: string }; expirationTime?: number | null }) =>
      authedFetch("/api/push/subscribe", { method: "POST", body: JSON.stringify(body) }),
    unsubscribe: (endpoint: string) =>
      authedFetch("/api/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint }) }),
    test: () => authedFetch("/api/push/test", { method: "POST" }) as Promise<{ ok: boolean; sent?: number }>,
  },
};

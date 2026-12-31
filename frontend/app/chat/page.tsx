"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Menu, Send, Trash2, X } from "lucide-react";
import { api, ChatResponse, ChatSource, ChatTrace, ChatUsage, ServerChatMeta, WalletRow, invalidateClientCache } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { useOnline } from "@/lib/useOnline";
import { PageShell } from "@/lib/ui";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Textarea } from "@/components/hairline/textarea";
import { MessageEdit } from "@/components/hairline/message-edit";
import { UsageMeter } from "@/components/hairline/usage-meter";
import { ChatHistory } from "@/components/hairline/chat-history";
import { ThinkingTrace, type ThinkingStatus, type ThinkingStep, type ThinkingStepStatus } from "@/components/hairline/thinking-trace";
import { WebResearch, type ResearchSource, type ResearchStatus } from "@/components/hairline/web-research";
import { PouchMascot, isMascotMood, type MascotMood } from "@/components/PouchMascot";
import { autoCheckInToday } from "@/lib/checkin";
import { readChatCache, writeChatCache } from "@/lib/chat-cache";

// Chat memory lives in IndexedDB per signed-in user so the advisor keeps
// context across reloads and tabs. localStorage is only read for one-time
// migration: full chat bodies overflowed Safari's ~5MB quota.
const CHATS_PREFIX = "purch:chats:v1:";
const OLD_CHAT_PREFIX = "purch:chat:v4:";
const HISTORY_LIMIT = 16; // messages (user + assistant) sent for context
const MAX_HISTORY_CHARS = 700; // trim long replies so context stays cheap
const MAX_TURNS_PER_CHAT = 60;
const MAX_STORED_CHATS = 40;
// Fast answers bypass the thinking trace; slower ones show honest steps + timing.
const TRACE_MIN_MS = 900;
const CHIPS = [
  "Coffee 150 gcash",
  "How much did I spend this week?",
  "Set food budget to 3000",
  "What's my total balance?",
];

type Answer = {
  text: string;
  time: string;
  meta?: string;
  mood?: string;
  pendingWallet?: Record<string, unknown> | null;
  walletChoices?: WalletRow[];
  awaitingWallet?: boolean;
  sources?: ChatSource[];
  trace?: ChatTrace | null;
};
type Version = { text: string; time: string; answer: Answer | null };
type Turn = { id: string; versions: Version[]; active: number };
type Chat = {
  id: string;
  title: string;
  pinned?: boolean;
  updatedAt: number;
  generating?: boolean;
  turns: Turn[];
  syncedAt?: number; // server updatedAt (ms) this copy matches
  needsLoad?: boolean; // metadata from another device; full turns not fetched yet
};
type ChatCache = { activeId: string; chats: Chat[] };
type HistoryItem = { role: "user" | "assistant"; content: string };

function normalizeTurns(input: unknown): Turn[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter((t: any) => t && typeof t.id === "string" && Array.isArray(t.versions) && t.versions.length > 0)
    .map((t: any) => ({
      ...t,
      active: Math.min(Math.max(0, Number(t.active) || 0), t.versions.length - 1),
    }));
}

function newDraft(): Chat {
  return { id: newId(), title: "", updatedAt: Date.now(), generating: true, turns: [] };
}

/** Short automatic chat title from the first message (4–6 words). */
function autoTitle(text: string): string {
  const clean = (text || "").replace(/\s+/g, " ").trim().replace(/[?!.]+$/, "");
  if (!clean) return "New chat";
  const words = clean.split(" ");
  let out = words.slice(0, 6).join(" ");
  if (out.length > 42) out = out.slice(0, 42).replace(/\s+\S*$/, "");
  if (out.length < clean.length) out += "…";
  return out.charAt(0).toUpperCase() + out.slice(1);
}

function cacheSnapshot(chats: Chat[], activeId: string): ChatCache {
  const keep = chats
    .filter((c) => c.turns.length > 0)
    .slice(0, MAX_STORED_CHATS)
    .map((c) => ({
      ...c,
      needsLoad: false,
      turns: c.turns.slice(-MAX_TURNS_PER_CHAT),
    }));
  return { activeId, chats: keep };
}

function normalizeChats(raw: any[]): Chat[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((c: any) => c && typeof c.id === "string" && Array.isArray(c.turns))
    .map((c: any) => ({
      id: String(c.id),
      title: typeof c.title === "string" ? c.title : "",
      pinned: !!c.pinned,
      updatedAt: Number(c.updatedAt) || Date.now(),
      generating: !!c.generating,
      syncedAt: c.syncedAt ? Number(c.syncedAt) : undefined,
      needsLoad: false,
      turns: normalizeTurns(c.turns),
    }));
}

function loadChatStore(userId: string): { chats: Chat[]; activeId: string } {
  if (typeof window === "undefined") return { chats: [], activeId: "" };
  try {
    const raw = localStorage.getItem(`${CHATS_PREFIX}${userId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as { chats?: any[]; activeId?: string };
      const chats = normalizeChats(parsed.chats || []);
      const activeId = chats.some((c) => c.id === parsed.activeId) ? String(parsed.activeId) : chats[0]?.id || "";
      return { chats, activeId };
    }
    // Migrate the earlier single-thread storage once.
    const oldRaw = localStorage.getItem(`${OLD_CHAT_PREFIX}${userId}`);
    if (oldRaw) {
      const parsed = JSON.parse(oldRaw) as { turns?: Turn[] };
      const turns = normalizeTurns(parsed?.turns || []);
      if (turns.length > 0) {
        const first = turns[0]?.versions?.[turns[0].active ?? 0]?.text || "";
        const chat: Chat = { id: newId(), title: autoTitle(first), updatedAt: Date.now(), turns };
        localStorage.removeItem(`${OLD_CHAT_PREFIX}${userId}`);
        return { chats: [chat], activeId: chat.id };
      }
    }
  } catch {
    /* ignore corrupt storage */
  }
  return { chats: [], activeId: "" };
}

function newId() {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
function timeNow() {
  return new Date().toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" });
}
function isDebit(type: string) {
  return type !== "Lent" && type !== "Borrowed" && type !== "Debt" && type !== "Loan";
}
function cleanErr(e: any): string {
  const raw = String(e?.message || "Request failed. Try again.");
  if (raw === "AUTH_REQUIRED") return "Session expired — please sign in again.";
  const clean = raw.replace(/^API \S+ failed: \d+:\s*/, "").trim();
  return clean || "Request failed. Try again.";
}
function answerFrom(res: ChatResponse): Answer {
  const trace = res.trace && typeof res.trace === "object" ? res.trace : null;
  const visibleTrace =
    trace && (trace.status === "error" || Number(trace.duration_ms || 0) >= TRACE_MIN_MS) ? trace : null;
  return {
    text: res.response || res.message || "",
    time: timeNow(),
    meta: res.meta || "",
    mood: isMascotMood(res.mood) ? res.mood : undefined,
    pendingWallet: (res.pending_wallet as Record<string, unknown> | null) ?? null,
    walletChoices: res.wallet_choices || [],
    awaitingWallet: !!res.awaiting_wallet,
    sources: res.sources || [],
    trace: visibleTrace,
  };
}
function sourceLabel(src: ChatSource): string {
  if (src.site) return src.site;
  try {
    return new URL(src.url).hostname.replace(/^www\./, "");
  } catch {
    return src.title || "Source";
  }
}
function researchStatusFor(trace: ChatTrace): ResearchStatus {
  const s = trace.search_status || "";
  if (s === "error") return "error";
  if (s === "searching") return "searching";
  if (s === "reading") return "reading";
  if (s === "done") return "done";
  if (trace.status === "cancelled") return "cancelled";
  if (trace.status === "running") return "searching";
  return "done";
}
function thinkingStatusFor(trace: ChatTrace): ThinkingStatus {
  if (trace.status === "error") return "error";
  if (trace.status === "cancelled") return "cancelled";
  if (trace.status === "running") return "running";
  return "done";
}
function AssistantTrace({ trace }: { trace: ChatTrace }) {
  const steps: ThinkingStep[] = (trace.steps || []).map((s) => ({
    label: s.label,
    detail: s.detail || undefined,
    href: s.href,
    status: (s.status || "done") as ThinkingStepStatus,
  }));
  const researchSources: ResearchSource[] = (trace.sources || []).map((s) => ({
    url: s.url,
    title: s.title,
  }));
  const status = thinkingStatusFor(trace);
  const running = status === "running";
  return (
    <div className="w-full max-w-[560px] rounded-[18px] border border-[#e9e9ee] bg-white px-3 py-1.5 shadow-[0_1px_2px_rgba(16,16,24,0.04)]">
      {trace.queries.length > 0 && (
        <WebResearch
          status={researchStatusFor(trace)}
          queries={trace.queries}
          sources={researchSources}
        />
      )}
      {steps.length > 0 && (
        <ThinkingTrace
          variant="steps"
          status={status}
          startedAt={trace.started_at}
          duration={running ? undefined : trace.duration_ms}
          steps={steps}
          label="Thinking"
        />
      )}
    </div>
  );
}
/** Fallback for saved answers from before the server sent `mood`. */
function deriveMood(text: string): MascotMood {
  const t = (text || "").toLowerCase();
  if (/over .*budget|only has|can't |cannot |limit reached/.test(t)) return "alert";
  if (/couldn't|not done|could not|no wallet|failed|went wrong|try again/.test(t)) return "oops";
  if (/^(logged|added to|moved |set to|renamed|emptied|took |added |created |deleted|updated)/.test(t.trim())) return "happy";
  if (/\?|which wallet|what should|how much|confirm|try “/.test(t)) return "curious";
  return "idle";
}
function moodForAnswer(a: Answer): MascotMood {
  return isMascotMood(a.mood) ? a.mood : deriveMood(a.text);
}
function balanceLabel(w: WalletRow) {
  return typeof w.balance === "number"
    ? `₱${w.balance.toLocaleString("en-PH", { maximumFractionDigits: 2 })}`
    : w.balance_display;
}

export default function ChatPage() {
  const auth = useAuthGuard();
  const online = useOnline();
  const [chats, setChats] = useState<Chat[]>([]);
  const [activeId, setActiveId] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [liveTrace, setLiveTrace] = useState<ChatTrace | null>(null);
  const [traceReady, setTraceReady] = useState(false);
  const [firstName, setFirstName] = useState("there");
  const [usage, setUsage] = useState<ChatUsage | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState("");
  const [retryNonce, setRetryNonce] = useState(0);
  const [hasDebitWallets, setHasDebitWallets] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const busyRef = useRef(false);
  const charged = useRef(false);
  const firstScroll = useRef(true);
  const restored = useRef(false);
  const cloudOk = useRef(true); // false once the server says chat storage isn't migrated yet

  const activeChat = chats.find((c) => c.id === activeId) ?? null;
  const turns = activeChat?.turns ?? [];
  const activeNeedsLoad = !!activeChat?.needsLoad;
  const threadFull = turns.length >= MAX_TURNS_PER_CHAT;
  const chatsRef = useRef(chats);
  chatsRef.current = chats;

  // Restore this user's saved chats once auth is known (IndexedDB, migrating old localStorage).
  useEffect(() => {
    if (!auth.ready) return;
    let cancelled = false;
    (async () => {
      let store: ChatCache | null = null;
      try {
        store = await readChatCache<ChatCache>(auth.userId);
      } catch {
        store = null;
      }
      if (!store) store = loadChatStore(auth.userId);
      if (cancelled) return;
      restored.current = true;
      let list = normalizeChats(store.chats || []);
      let active = store.activeId || "";
      if (!list.some((c) => c.id === active)) {
        const fresh = newDraft();
        list = [fresh, ...list];
        active = fresh.id;
      }
      setChats(list);
      setActiveId(active);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [auth.ready, auth.userId]);

  // Keep a valid active chat: pick the newest remaining one, or a fresh draft.
  useEffect(() => {
    if (!loaded) return;
    if (chats.some((c) => c.id === activeId)) return;
    if (chats.length > 0) setActiveId(chats[0].id);
    else {
      const fresh = newDraft();
      setChats([fresh]);
      setActiveId(fresh.id);
    }
  }, [chats, activeId, loaded]);

  // One-time per session: display name, wallet gate, usage meter.
  useEffect(() => {
    if (!auth.ready || charged.current || !online) return;
    charged.current = true;
    const fallback = (auth.name || "").trim().split(/\s+/)[0];
    if (fallback) setFirstName(fallback);
    api.profile.get().then((p) => {
      const name = p.profile?.display_name?.trim().split(/\s+/)[0];
      if (name) setFirstName(name);
    }).catch(() => {});
    api.wallets.list(true).then((w) => {
      setHasDebitWallets((w.wallets || []).some((x: WalletRow) => !x.is_archived && isDebit(x.wallet_type)));
    }).catch(() => {});
    api.chat.usage().then((u) => {
      if (u && typeof u.used_5h === "number") setUsage(u);
    }).catch(() => {});
  }, [auth.ready, auth.name, online]);

  useEffect(() => {
    if (!auth.ready || !loaded || !auth.userId) return;
    const timer = window.setTimeout(() => {
      const payload = cacheSnapshot(chats, activeId);
      void writeChatCache(auth.userId, payload)
        .then(() => {
          try {
            localStorage.removeItem(`${CHATS_PREFIX}${auth.userId}`);
          } catch {
            /* ignore */
          }
        })
        .catch(() => {
          /* private mode / quota on IndexedDB: chats still sync to account */
        });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [chats, activeId, auth.ready, auth.userId, loaded]);

  // ---- Cross-device sync: merge the account's server chats on load -------
  useEffect(() => {
    if (!auth.ready || !loaded || !auth.userId || !online) return;
    let cancelled = false;
    api.chats
      .list()
      .then((res) => {
        if (cancelled || !res?.chats) return;
        const metas = res.chats as ServerChatMeta[];
        const byId = new Map(metas.map((m) => [m.id, m]));
        setChats((prev) => {
          const next = prev.map((c) => {
            const meta = byId.get(c.id);
            if (!meta) return c;
            const remoteAt = Number(meta.updatedAt) || 0;
            const base = { ...c, syncedAt: Math.max(c.syncedAt || 0, remoteAt) };
            const remoteNewer = remoteAt > c.updatedAt + 1200;
            if (meta.turnCount > 0 && (c.turns.length === 0 ? remoteAt >= c.updatedAt - 1200 : remoteNewer)) {
              return { ...base, title: meta.title || c.title, pinned: !!meta.pinned, updatedAt: remoteAt, needsLoad: true };
            }
            return base;
          });
          const known = new Set(next.map((c) => c.id));
          for (const m of metas) {
            if (!m.turnCount || known.has(m.id)) continue;
            next.push({
              id: m.id,
              title: m.title || "",
              pinned: !!m.pinned,
              updatedAt: Number(m.updatedAt) || Date.now(),
              generating: false,
              syncedAt: Number(m.updatedAt) || 0,
              turns: [],
              needsLoad: true,
            });
          }
          return next;
        });
      })
      .catch(() => {
        /* server history not available yet: stay local-only, stop hammering */
        cloudOk.current = false;
      });
    return () => {
      cancelled = true;
    };
  }, [auth.ready, auth.userId, loaded, online]);

  // Fetch full turns when the active chat came from another device.
  useEffect(() => {
    if (!loaded || !activeId || !online) return;
    const target = chatsRef.current.find((c) => c.id === activeId);
    if (!target || !target.needsLoad) {
      setThreadError("");
      return;
    }
    let cancelled = false;
    setThreadLoading(true);
    setThreadError("");
    api.chats
      .get(activeId, 4)
      .then((res) => {
        if (cancelled) return;
        const remote = res?.chat;
        setChats((prev) =>
          prev.map((x) =>
            x.id === activeId
              ? {
                  ...x,
                  needsLoad: false,
                  title: remote?.title || x.title,
                  pinned: !!remote?.pinned,
                  updatedAt: Number(remote?.updatedAt) || x.updatedAt,
                  syncedAt: Math.max(x.syncedAt || 0, Number(remote?.updatedAt) || 0),
                  turns: normalizeTurns(remote?.turns || []),
                }
              : x
          )
        );
        setThreadError("");
      })
      .catch((e: any) => {
        // Keep needsLoad true so the chat can be retried; never masquerade as empty.
        if (!cancelled) setThreadError(cleanErr(e));
      })
      .finally(() => {
        if (!cancelled) setThreadLoading(false);
      });
    return () => {
      cancelled = true;
      setThreadLoading(false);
    };
  }, [loaded, activeId, online, activeNeedsLoad, retryNonce]);

  // Debounced push of locally changed chats to the account's server history.
  useEffect(() => {
    if (!auth.ready || !loaded || !auth.userId || !cloudOk.current) return;
    const dirty = chats.filter((c) => c.turns.length > 0 && (!c.syncedAt || c.updatedAt > c.syncedAt));
    if (dirty.length === 0) return;
    const timer = window.setTimeout(() => {
      for (const c of dirty) {
        const sentAt = c.updatedAt;
        api.chats
          .save(c.id, {
            title: c.title,
            pinned: !!c.pinned,
            generating: !!c.generating,
            turns: c.turns.slice(-MAX_TURNS_PER_CHAT),
          })
          .then((res) => {
            const serverAt = Number(res?.updatedAt) || Date.now();
            setChats((prev) =>
              prev.map((x) =>
                x.id === c.id ? { ...x, syncedAt: Math.max(sentAt, serverAt) } : x
              )
            );
          })
          .catch((e: any) => {
            /* offline / table not migrated yet: local copy stays */
            if (/failed: 503\b/.test(String(e?.message || ""))) cloudOk.current = false;
          });
      }
    }, 650);
    return () => window.clearTimeout(timer);
  }, [chats, auth.ready, auth.userId, loaded]);

  // Keep the newest message in view only while the reader is at the bottom.
  // No smooth scrolling on trace updates: that kept sliding the chat down on
  // its own while steps were streaming in.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (firstScroll.current) {
      firstScroll.current = false;
      stickRef.current = true;
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (stickRef.current) el.scrollTop = el.scrollHeight;
  }, [turns, error, loaded]);

  // Fast replies bypass the trace: only reveal live steps after TRACE_MIN_MS.
  useEffect(() => {
    if (!busy) {
      setTraceReady(false);
      return;
    }
    setTraceReady(false);
    const timer = window.setTimeout(() => setTraceReady(true), TRACE_MIN_MS);
    return () => window.clearTimeout(timer);
  }, [busy]);

  // While out of asks, refresh the meter when a slot is due to open.
  useEffect(() => {
    if (!usage?.blocked) return;
    const now = Date.now();
    const next = [usage.reset_5h, usage.reset_day]
      .filter((x): x is number => typeof x === "number")
      .map((s) => s * 1000)
      .filter((ms) => ms > now)
      .sort((a, b) => a - b)[0];
    const delay = Math.max(1500, Math.min(next ? next - now + 500 : 45_000, 45_000));
    const timer = window.setTimeout(() => {
      api.chat.usage().then((u) => {
        if (u && typeof u.used_5h === "number") setUsage(u);
      }).catch(() => {});
    }, delay);
    return () => window.clearTimeout(timer);
  }, [usage]);

  const lastTurn = turns[turns.length - 1];
  const lastVersion = lastTurn?.versions[lastTurn.active];
  const pendingWallet = lastVersion?.answer?.pendingWallet ?? null;
  const walletChoices = lastVersion?.answer?.walletChoices ?? [];
  const awaitingWallet = !!lastVersion?.answer?.awaitingWallet;
  const overLimit = !!usage?.blocked;
  const low5h = !!usage && usage.limit_5h > 0 && usage.remaining_5h / usage.limit_5h <= 0.2;
  const lowDay = !!usage && usage.limit_day > 0 && usage.remaining_day / usage.limit_day <= 0.2;
  const showLimitBars = overLimit || low5h || lowDay;

  function begin() {
    busyRef.current = true;
    setBusy(true);
  }
  function end() {
    busyRef.current = false;
    setBusy(false);
  }

  function clearChat() {
    if (busyRef.current) return;
    const id = activeId;
    setChats((prev) =>
      prev.map((c) =>
        c.id === activeId
          ? { ...c, title: "", generating: true, updatedAt: Date.now(), turns: [], syncedAt: undefined, needsLoad: false }
          : c
      )
    );
    void api.chats.remove(id).catch(() => {});
    setDraft("");
    setError("");
    setThreadError("");
    firstScroll.current = true;
    api.chat.usage().then((u) => {
      if (u && typeof u.used_5h === "number") setUsage(u);
    }).catch(() => {});
  }

  function newChat() {
    if (busyRef.current || threadLoading) return;
    const current = chats.find((c) => c.id === activeId);
    if (!current || current.turns.length > 0 || current.title) {
      const fresh = newDraft();
      setChats((prev) => [fresh, ...prev]);
      setActiveId(fresh.id);
    }
    setDraft("");
    setError("");
    setThreadError("");
    firstScroll.current = true;
    setSidebarOpen(false);
  }

  function selectChat(id: string) {
    if (busyRef.current) {
      setSidebarOpen(false);
      return;
    }
    if (id !== activeId) {
      setActiveId(id);
      setDraft("");
      setError("");
      setThreadError("");
      firstScroll.current = true;
    }
    setSidebarOpen(false);
  }

  function renameChat(id: string, title: string) {
    const next = title.trim().slice(0, 60);
    if (!next) return;
    setChats((prev) => prev.map((c) => (c.id === id ? { ...c, title: next, generating: false } : c)));
  }

  function pinChat(id: string, pinned: boolean) {
    setChats((prev) => prev.map((c) => (c.id === id ? { ...c, pinned } : c)));
  }

  function deleteChat(id: string) {
    setChats((prev) => prev.filter((c) => c.id !== id));
    void api.chats.remove(id).catch(() => {});
    if (id === activeId) {
      setActiveId("");
      firstScroll.current = true;
    }
  }

  function buildHistory(list: Turn[]): HistoryItem[] {
    const out: HistoryItem[] = [];
    for (const t of list) {
      const v = t.versions[t.active];
      if (!v) continue;
      out.push({ role: "user", content: v.text.slice(0, MAX_HISTORY_CHARS) });
      if (v.answer?.text) out.push({ role: "assistant", content: v.answer.text.slice(0, MAX_HISTORY_CHARS) });
    }
    return out.slice(-HISTORY_LIMIT);
  }

  function putAnswer(turnId: string, versionIndex: number, res: ChatResponse) {
    if (res.usage) setUsage(res.usage);
    setLiveTrace(null);
    const answer = answerFrom(res);
    // Logging a transaction today keeps the streak alive automatically.
    if (/^(Logged\b|Logged \()|^Logged:/m.test(answer.text.trim())) {
      void autoCheckInToday();
    }
    setChats((prev) =>
      prev.map((c) => {
        if (!c.turns.some((t) => t.id === turnId)) return c;
        const nextTurns = c.turns.map((t) =>
          t.id !== turnId
            ? t
            : { ...t, versions: t.versions.map((v, i) => (i === versionIndex ? { ...v, answer } : v)) }
        );
        let title = c.title;
        let generating = c.generating;
        if (answer.text) {
          if (!title) {
            const firstTurn = c.turns[0];
            const firstText = firstTurn?.versions[firstTurn.active]?.text || "";
            title = autoTitle(firstText);
          }
          generating = false;
        }
        return { ...c, title, generating, updatedAt: Date.now(), turns: nextTurns };
      })
    );
  }

  async function ask(opts: {
    turnId: string;
    versionIndex: number;
    text: string;
    history: HistoryItem[];
    threadTurnCount: number;
  }) {
    if (!online) {
      setError("You're offline. AI chat is paused — manual logging in Logs still works.");
      return;
    }
    setLiveTrace(null);
    try {
      const res = await api.chat.stream(
        {
          message: opts.text,
          history: opts.history,
          client_request_id: newId(),
          thread_turn_count: opts.threadTurnCount,
          pending_wallet: null,
          wallet_choices: [],
          awaiting_wallet: false,
          require_wallet: hasDebitWallets,
        },
        (trace) => setLiveTrace(trace)
      );
      putAnswer(opts.turnId, opts.versionIndex, res);
      invalidateClientCache();
    } catch (e: any) {
      setError(cleanErr(e));
      // Keep the meter honest (e.g. after a 429 or if it was stale).
      api.chat.usage().then((u) => {
        if (u && typeof u.used_5h === "number") setUsage(u);
      }).catch(() => {});
    } finally {
      setLiveTrace(null);
    }
  }

  async function send(value?: string) {
    const text = (value ?? draft).trim();
    if (!online || !text || busyRef.current || awaitingWallet || overLimit || threadLoading || threadFull) return;
    const id = newId();
    const chatId = activeId;
    const turnCount = turns.length;
    const history = buildHistory(turns);
    const turn: Turn = { id, versions: [{ text, time: timeNow(), answer: null }], active: 0 };
    stickRef.current = true;
    setDraft("");
    setError("");
    begin();
    setChats((prev) =>
      prev.map((c) =>
        c.id === chatId ? { ...c, updatedAt: Date.now(), turns: [...c.turns, turn] } : c
      )
    );
    try {
      await ask({ turnId: id, versionIndex: 0, text, history, threadTurnCount: turnCount });
    } finally {
      end();
    }
  }

  // Edit-and-resend: branch this message in place, keep old branches, drop later turns.
  async function resend(turnId: string, next: string) {
    const text = next.trim();
    if (!online || !text || busyRef.current || threadFull) return;
    const idx = turns.findIndex((t) => t.id === turnId);
    if (idx < 0) return;
    const turn = turns[idx];
    const current = turn.versions[turn.active];
    if (current && current.text.trim() === text) return;
    const versionIndex = turn.versions.length;
    const history = buildHistory(turns.slice(0, idx));
    const updated: Turn = {
      ...turn,
      active: versionIndex,
      versions: [...turn.versions, { text, time: timeNow(), answer: null }],
    };
    stickRef.current = true;
    setError("");
    begin();
    const chatId = activeId;
    setChats((prev) =>
      prev.map((c) =>
        c.id === chatId
          ? { ...c, updatedAt: Date.now(), turns: [...c.turns.slice(0, idx), updated] }
          : c
      )
    );
    try {
      await ask({ turnId, versionIndex, text, history, threadTurnCount: idx + 1 });
    } finally {
      end();
    }
  }

  function stepVersion(turnId: string, index: number) {
    if (busyRef.current) return;
    setChats((prev) =>
      prev.map((c) => {
        if (!c.turns.some((t) => t.id === turnId)) return c;
        return {
          ...c,
          turns: c.turns.map((t) => {
            if (t.id !== turnId) return t;
            const active = Math.max(0, Math.min(t.versions.length - 1, index));
            return active === t.active ? t : { ...t, active };
          }),
        };
      })
    );
  }

  async function chooseWallet(walletId: number) {
    if (!online || !pendingWallet || busyRef.current || !lastTurn) return;
    const turnId = lastTurn.id;
    const versionIndex = lastTurn.active;
    const pending = pendingWallet;
    setError("");
    begin();
    try {
      const res = (await api.chat.chooseWallet({ wallet_id: walletId, pending_wallet: pending })) as ChatResponse;
      putAnswer(turnId, versionIndex, res);
      invalidateClientCache();
    } catch (e: any) {
      setError(cleanErr(e));
    } finally {
      end();
    }
  }

  if (!auth.ready || !loaded) {
    return (
      <PageShell active="/chat">
        <PageSkeleton variant="chat" />
      </PageShell>
    );
  }

  const composerDisabled = !online || busy || awaitingWallet || overLimit || threadLoading || threadFull;
  // Live mood for the header / empty-state mascot: reacts to typing, waiting,
  // errors and the ask limit. Each finished answer keeps its own mood.
  const liveMood: MascotMood = overLimit
    ? "alert"
    : busy || threadLoading
      ? "thinking"
      : awaitingWallet || draft.trim().length > 0
        ? "curious"
        : error
          ? "oops"
          : "idle";
  const placeholder = !online
    ? "You're offline — AI chat is paused. Use Logs for manual entries."
    : threadLoading
      ? "Loading chat from your account…"
      : threadFull
        ? "This chat is full — start a new chat to continue."
        : awaitingWallet
          ? "Pick an account above to continue…"
          : overLimit
            ? "Ask limit reached — try again when it resets…"
            : "Ask about your money, or log an expense…";
  const historyItems = chats.map((c) => ({
    id: c.id,
    title: c.title || (c.needsLoad ? "Loading chat…" : c.generating ? undefined : "New chat"),
    updatedAt: c.updatedAt,
    pinned: !!c.pinned,
    generating: !!c.generating,
  }));

  return (
    <PageShell active="/chat">
      <div className="m-page">
        <header className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSidebarOpen((o) => !o)}
              aria-label={sidebarOpen ? "Close chat history" : "Open chat history"}
              aria-expanded={sidebarOpen}
              aria-controls="chat-history-panel"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#e8e8ee] bg-white text-[#2a2a35]"
            >
              {sidebarOpen ? <X size={18} /> : <Menu size={18} />}
            </button>
            {turns.length > 0 && (
              <PouchMascot mood={liveMood} size={34} className="-my-2 shrink-0" label={`Purch assistant, ${liveMood}`} />
            )}
            <div className="min-w-0">
              <h1 className="m-0 text-[26px] font-semibold leading-tight tracking-[-0.02em] text-[#14141f]">Personal Assistant</h1>
              <p className="m-0 mt-0.5 truncate text-[12.5px] text-[#63636f]">Log, plan, and move money in plain words.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={clearChat}
            disabled={turns.length === 0 || busy}
            aria-label="Clear chat"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#e8e8ee] bg-white text-[#5f5f6e] disabled:opacity-35"
          >
            <Trash2 size={16} />
          </button>
        </header>

        {/* One container: thread + wallet picker + composer */}
        <section
          aria-label="Chat with Purch"
          className="chat-shell relative mt-3 flex min-h-[420px] flex-col overflow-hidden rounded-[26px] border border-[#e8e8ee] bg-[#f6f6f8]"
        >
          {sidebarOpen && (
            <>
              <div
                className="absolute inset-0 z-20 bg-[#181925]/25"
                onClick={() => setSidebarOpen(false)}
                aria-hidden="true"
              />
              <aside
                id="chat-history-panel"
                aria-label="Chat history"
                className="absolute inset-y-0 left-0 z-30 flex w-[min(88%,330px)] flex-col border-r border-[#e8e8ee] bg-white shadow-[8px_0_28px_rgba(24,25,37,0.12)]"
              >
                <div className="flex items-center justify-between px-4 pb-1 pt-4">
                  <span className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[#7a7a87]">Chats</span>
                </div>
                <div className="chat-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-4">
                  <ChatHistory
                    chats={historyItems}
                    activeId={activeId}
                    onSelect={selectChat}
                    onNew={newChat}
                    onRename={renameChat}
                    onPin={pinChat}
                    onDelete={deleteChat}
                  />
                </div>
              </aside>
            </>
          )}
          <div
            ref={scrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
            className="chat-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-4"
          >
            {threadLoading ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <PouchMascot mood="thinking" size={76} />
                <p className="m-0 mt-2 text-[13px] font-medium text-[#5f5f6e]">Loading chat from your account…</p>
              </div>
            ) : threadError && activeNeedsLoad ? (
              <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                <PouchMascot mood="oops" size={76} />
                <p className="m-0 mt-2 text-[15px] font-semibold text-[#14141f]">Couldn&apos;t load this chat</p>
                <p className="m-0 mt-1 text-[13px] leading-relaxed text-[#5f5f6e]">{threadError}</p>
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="mt-3 rounded-full bg-[#181925] px-4 py-2 text-[13px] font-semibold text-white"
                >
                  Try again
                </button>
              </div>
            ) : turns.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <PouchMascot mood={liveMood} size={92} className="mb-1 shrink-0" label="Purch assistant mascot" />
                <p className="m-0 text-[18px] font-semibold tracking-[-0.02em] text-[#14141f]">
                  Hi {firstName}, what do you want to know?
                </p>
                <p className="m-0 mt-2 max-w-[330px] text-[14px] leading-relaxed text-[#5f5f6e]">
                  Log a purchase (“coffee 150 gcash”), move money between wallets, or ask where it went. I only answer from your own records and plan.
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {CHIPS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      disabled={busy || overLimit}
                      onClick={() => { void send(c); }}
                      className="rounded-full border border-[#e4e4ea] bg-white px-3.5 py-2 text-left text-[13px] font-medium text-[#2a2a35] disabled:opacity-50"
                    >
                      {c}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {turns.map((turn, ti) => {
                  const v = turn.versions[turn.active];
                  if (!v) return null;
                  const isLast = ti === turns.length - 1;
                  const thinking = busy && isLast && !v.answer;
                  return (
                    <div key={turn.id} className="flex flex-col gap-1.5">
                      <MessageEdit
                        text={v.text}
                        disabled={busy || threadFull}
                        versions={{
                          index: turn.active,
                          count: turn.versions.length,
                          onIndexChange: (i) => stepVersion(turn.id, i),
                        }}
                        onSubmit={(next) => { void resend(turn.id, next); }}
                      />
                      {v.answer ? (
                        <div className="flex flex-col items-start gap-1.5">
                          {v.answer.trace && <AssistantTrace trace={v.answer.trace} />}
                          <div className="flex max-w-[96%] items-end gap-2">
                            <PouchMascot
                              mood={moodForAnswer(v.answer)}
                              size={30}
                              className="mb-[20px] shrink-0"
                              label={`Purch assistant, ${moodForAnswer(v.answer)}`}
                            />
                            <div className="flex min-w-0 flex-col items-start">
                              <div className="whitespace-pre-wrap rounded-[20px] rounded-bl-md border border-[#e9e9ee] bg-white px-4 py-2.5 text-[14px] leading-relaxed text-[#181925] shadow-[0_1px_2px_rgba(16,16,24,0.04)]">
                                {v.answer.text}
                              </div>
                              {v.answer.sources && v.answer.sources.length > 0 && (
                                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 px-0.5">
                                  <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#8a8a96]">
                                    Sources
                                  </span>
                                  {v.answer.sources.slice(0, 8).map((src, i) => (
                                    <a
                                      key={`${src.url}-${i}`}
                                      href={src.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      title={src.title}
                                      className="inline-flex max-w-[210px] items-center rounded-full border border-[#e6e6ee] bg-white px-2.5 py-1 text-[11px] font-medium text-[#5b4bc4] hover:bg-[#f4f2ff]"
                                    >
                                      <span className="truncate">{sourceLabel(src)}</span>
                                    </a>
                                  ))}
                                </div>
                              )}
                              <div className="mt-1 flex items-center gap-2 px-1.5 text-[11px] text-[#7a7a87]">
                                {v.answer.time && <span>{v.answer.time}</span>}
                                {v.answer.meta && <span>· {v.answer.meta}</span>}
                              </div>
                            </div>
                          </div>
                        </div>
                      ) : thinking && traceReady ? (
                        <div className="flex w-full items-start gap-2 self-start">
                          <PouchMascot mood="thinking" size={30} className="mt-1 shrink-0" label="Purch assistant, working" />
                          <div className="min-w-0 flex-1">
                            {liveTrace ? (
                              <AssistantTrace trace={liveTrace} />
                            ) : (
                              <ThinkingTrace
                                variant="steps"
                                status="running"
                                steps={[{ label: "Thinking", status: "running" }]}
                                label="Thinking"
                              />
                            )}
                          </div>
                        </div>
                      ) : thinking ? (
                        <div className="flex items-center gap-2 self-start">
                          <PouchMascot mood="thinking" size={30} className="shrink-0" label="Purch assistant, thinking" />
                          <div className="rounded-[20px] rounded-bl-md border border-[#e9e9ee] bg-white px-4 py-2.5 text-[14px] text-[#63636f]">
                            Thinking…
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
                <div ref={endRef} />
              </div>
            )}
          </div>

          <div className="shrink-0 border-t border-[#e8e8ee] bg-white px-3 pb-3 pt-2.5">
            {showLimitBars && usage && (
              <div className="mb-2.5 flex flex-col gap-3 rounded-2xl border border-[#e8e8ee] bg-[#fafafc] px-3.5 py-3">
                {(overLimit || low5h) && (
                  <UsageMeter
                    variant="bar"
                    label="5-hour AI asks"
                    unit="asks"
                    used={usage.used_5h}
                    limit={usage.limit_5h}
                    resetAt={usage.reset_5h ? usage.reset_5h * 1000 : undefined}
                  />
                )}
                {(overLimit || lowDay) && (
                  <UsageMeter
                    variant="bar"
                    label="Daily AI asks"
                    unit="asks"
                    used={usage.used_day}
                    limit={usage.limit_day}
                    resetAt={usage.reset_day ? usage.reset_day * 1000 : undefined}
                  />
                )}
              </div>
            )}

            {awaitingWallet && walletChoices.length > 0 && (
              <div className="mb-2.5 rounded-2xl border border-[#e8e8ee] bg-[#f7f7f9] p-3">
                <div className="mb-2 text-[13px] font-medium text-[#14141f]">Which account was this from?</div>
                <div className="flex flex-wrap gap-2">
                  {walletChoices.map((w) => (
                    <button
                      key={w.id}
                      type="button"
                      disabled={busy}
                      onClick={() => { void chooseWallet(w.id); }}
                      className="max-w-full truncate rounded-full border border-[#e4e4ea] bg-white px-3.5 py-2 text-left text-[13px] font-medium text-[#14141f] disabled:opacity-50"
                    >
                      {w.name} <span className="font-normal text-[#63636f]">· {balanceLabel(w)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {!online && (
              <div role="status" className="mb-2 rounded-xl bg-[#fff8ec] px-3 py-2 text-[12.5px] leading-relaxed text-[#92400e]">
                You&apos;re offline. AI chat is paused. Manual logging still works in{" "}
                <Link href="/log" className="font-semibold underline">Logs</Link> and syncs when you&apos;re back online.
              </div>
            )}

            {error && (
              <div role="alert" className="mb-2 rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] leading-relaxed text-[#b91c1c]">
                {error}
              </div>
            )}

            {threadFull && (
              <div
                role="status"
                className="mb-2.5 flex items-center justify-between gap-3 rounded-2xl border border-[#e8e8ee] bg-[#fafafc] px-3.5 py-3 text-[13px] leading-relaxed text-[#3f3f4c]"
              >
                <span>This chat is full ({MAX_TURNS_PER_CHAT} messages). Start a new chat to continue.</span>
                <button
                  type="button"
                  onClick={newChat}
                  className="shrink-0 rounded-full bg-[#181925] px-3 py-1.5 text-[12px] font-semibold text-white"
                >
                  New chat
                </button>
              </div>
            )}

            <Textarea
              value={draft}
              onValueChange={setDraft}
              onSubmit={(v) => { void send(v); }}
              placeholder={placeholder}
              minRows={1}
              maxRows={5}
              disabled={composerDisabled}
              footer={usage ? (
                <div className="flex items-center gap-3 text-[11px] text-[#7a7a87]">
                  <span className="inline-flex items-center gap-1">
                    5h
                    <UsageMeter
                      variant="ring"
                      label="5-hour AI ask limit"
                      unit="asks"
                      used={usage.used_5h}
                      limit={usage.limit_5h}
                      resetAt={usage.reset_5h ? usage.reset_5h * 1000 : undefined}
                    />
                  </span>
                  <span className="inline-flex items-center gap-1">
                    Today
                    <UsageMeter
                      variant="ring"
                      label="Daily AI ask limit"
                      unit="asks"
                      used={usage.used_day}
                      limit={usage.limit_day}
                      resetAt={usage.reset_day ? usage.reset_day * 1000 : undefined}
                    />
                  </span>
                </div>
              ) : undefined}
              action={
                <button
                  type="button"
                  onClick={() => { void send(); }}
                  disabled={composerDisabled || !draft.trim()}
                  aria-label="Send message"
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-[#181925] text-white disabled:opacity-30"
                >
                  <Send size={16} />
                </button>
              }
            />
          </div>
        </section>

        <p className="m-0 mt-2 text-center text-[11px] text-[#7a7a87]">
          Purch answers from your saved records and plan — not a licensed financial adviser.
        </p>
      </div>
    </PageShell>
  );
}

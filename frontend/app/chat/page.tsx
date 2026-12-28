"use client";

import { useEffect, useRef, useState } from "react";
import { Send, Trash2 } from "lucide-react";
import { api, ChatResponse, ChatUsage, WalletRow, invalidateClientCache } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { PageShell } from "@/lib/ui";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Textarea } from "@/components/hairline/textarea";
import { MessageEdit } from "@/components/hairline/message-edit";
import { UsageMeter } from "@/components/hairline/usage-meter";

const CHAT_KEY = "purch:chat:v3";
const HISTORY_LIMIT = 6;
const TONE_OPTIONS = [
  { value: "nonchalant", label: "Nonchalant" },
  { value: "bestie", label: "Bestie" },
  { value: "sarcastic", label: "Sarcastic" },
  { value: "coach", label: "Coach" },
  { value: "rich tita", label: "Rich Tita" },
  { value: "kapampangan", label: "Kapampangan" },
];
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
  pendingWallet?: Record<string, unknown> | null;
  walletChoices?: WalletRow[];
  awaitingWallet?: boolean;
};
type Version = { text: string; time: string; answer: Answer | null };
type Turn = { id: string; versions: Version[]; active: number };
type HistoryItem = { role: "user" | "assistant"; content: string };

function saveChat(turns: Turn[]) {
  try {
    if (turns.length === 0) sessionStorage.removeItem(CHAT_KEY);
    else sessionStorage.setItem(CHAT_KEY, JSON.stringify({ turns }));
  } catch {
    /* quota / private mode */
  }
}

function loadTurns(): Turn[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = sessionStorage.getItem(CHAT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { turns?: Turn[] };
    if (!Array.isArray(parsed?.turns)) return [];
    return parsed.turns
      .filter((t) => t && typeof t.id === "string" && Array.isArray(t.versions) && t.versions.length > 0)
      .map((t) => ({
        ...t,
        active: Math.min(Math.max(0, Number(t.active) || 0), t.versions.length - 1),
      }));
  } catch {
    return [];
  }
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
  return {
    text: res.response || res.message || "",
    time: timeNow(),
    meta: res.meta || "",
    pendingWallet: (res.pending_wallet as Record<string, unknown> | null) ?? null,
    walletChoices: res.wallet_choices || [],
    awaitingWallet: !!res.awaiting_wallet,
  };
}
function balanceLabel(w: WalletRow) {
  return typeof w.balance === "number"
    ? `₱${w.balance.toLocaleString("en-PH", { maximumFractionDigits: 2 })}`
    : w.balance_display;
}

export default function ChatPage() {
  const auth = useAuthGuard();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tone, setTone] = useState("nonchalant");
  const [firstName, setFirstName] = useState("there");
  const [usage, setUsage] = useState<ChatUsage | null>(null);
  const [hasDebitWallets, setHasDebitWallets] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const charged = useRef(false);
  const firstScroll = useRef(true);

  // Restore this tab's thread after mount (avoids SSR/hydration mismatch).
  useEffect(() => {
    setTurns(loadTurns());
    setLoaded(true);
  }, []);

  // One-time per session: tone, display name, wallet gate, usage meter.
  useEffect(() => {
    if (!auth.ready || charged.current) return;
    charged.current = true;
    const fallback = (auth.name || "").trim().split(/\s+/)[0];
    if (fallback) setFirstName(fallback);
    api.profile.get().then((p) => {
      const name = p.profile?.display_name?.trim().split(/\s+/)[0];
      if (name) setFirstName(name);
    }).catch(() => {});
    api.tone.get().then((t) => {
      if (t?.tone && TONE_OPTIONS.some((o) => o.value === t.tone)) setTone(t.tone);
    }).catch(() => {});
    api.wallets.list(true).then((w) => {
      setHasDebitWallets((w.wallets || []).some((x: WalletRow) => !x.is_archived && isDebit(x.wallet_type)));
    }).catch(() => {});
    api.chat.usage().then((u) => {
      if (u && typeof u.used_5h === "number") setUsage(u);
    }).catch(() => {});
  }, [auth.ready, auth.name]);

  useEffect(() => {
    if (!auth.ready || !loaded) return;
    saveChat(turns);
  }, [turns, auth.ready, loaded]);

  // Pin the thread to the newest message.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (firstScroll.current) {
      firstScroll.current = false;
      el.scrollTop = el.scrollHeight;
      return;
    }
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [turns, busy, error, loaded]);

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

  function changeTone(next: string) {
    setTone(next);
    api.tone.set(next).catch(() => {});
  }

  function clearChat() {
    if (busyRef.current) return;
    setTurns([]);
    setDraft("");
    setError("");
    setUsage(null);
    api.chat.usage().then((u) => {
      if (u && typeof u.used_5h === "number") setUsage(u);
    }).catch(() => {});
    try { sessionStorage.removeItem(CHAT_KEY); } catch { /* ignore */ }
  }

  function buildHistory(list: Turn[]): HistoryItem[] {
    const out: HistoryItem[] = [];
    for (const t of list) {
      const v = t.versions[t.active];
      if (!v) continue;
      out.push({ role: "user", content: v.text });
      if (v.answer?.text) out.push({ role: "assistant", content: v.answer.text });
    }
    return out.slice(-HISTORY_LIMIT);
  }

  function putAnswer(turnId: string, versionIndex: number, res: ChatResponse) {
    if (res.usage) setUsage(res.usage);
    const answer = answerFrom(res);
    setTurns((prev) =>
      prev.map((t) =>
        t.id !== turnId
          ? t
          : { ...t, versions: t.versions.map((v, i) => (i === versionIndex ? { ...v, answer } : v)) }
      )
    );
  }

  async function ask(opts: {
    turnId: string;
    versionIndex: number;
    text: string;
    history: HistoryItem[];
  }) {
    try {
      const res = await api.chat.send({
        message: opts.text,
        history: opts.history,
        client_request_id: newId(),
        pending_wallet: null,
        wallet_choices: [],
        awaiting_wallet: false,
        require_wallet: hasDebitWallets,
      });
      putAnswer(opts.turnId, opts.versionIndex, res);
      invalidateClientCache();
    } catch (e: any) {
      setError(cleanErr(e));
      // Keep the meter honest (e.g. after a 429 or if it was stale).
      api.chat.usage().then((u) => {
        if (u && typeof u.used_5h === "number") setUsage(u);
      }).catch(() => {});
    }
  }

  async function send(value?: string) {
    const text = (value ?? draft).trim();
    if (!text || busyRef.current || awaitingWallet || overLimit) return;
    const id = newId();
    const history = buildHistory(turns);
    const turn: Turn = { id, versions: [{ text, time: timeNow(), answer: null }], active: 0 };
    setDraft("");
    setError("");
    begin();
    setTurns((prev) => [...prev, turn]);
    try {
      await ask({ turnId: id, versionIndex: 0, text, history });
    } finally {
      end();
    }
  }

  // Edit-and-resend: branch this message in place, keep old branches, drop later turns.
  async function resend(turnId: string, next: string) {
    const text = next.trim();
    if (!text || busyRef.current) return;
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
    setError("");
    begin();
    setTurns([...turns.slice(0, idx), updated]);
    try {
      await ask({ turnId, versionIndex, text, history });
    } finally {
      end();
    }
  }

  function stepVersion(turnId: string, index: number) {
    if (busyRef.current) return;
    setTurns((prev) =>
      prev.map((t) => {
        if (t.id !== turnId) return t;
        const active = Math.max(0, Math.min(t.versions.length - 1, index));
        return active === t.active ? t : { ...t, active };
      })
    );
  }

  async function chooseWallet(walletId: number) {
    if (!pendingWallet || busyRef.current || !lastTurn) return;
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

  const composerDisabled = busy || awaitingWallet || overLimit;
  const placeholder = awaitingWallet
    ? "Pick an account above to continue…"
    : overLimit
      ? "Ask limit reached — try again when it resets…"
      : "Ask about your money, or log an expense…";

  return (
    <PageShell active="/chat">
      <div className="m-page">
        <header className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="m-0 text-[26px] font-semibold leading-tight tracking-[-0.02em] text-[#14141f]">Advisor</h1>
            <p className="m-0 mt-0.5 truncate text-[12.5px] text-[#63636f]">Log, plan, and move money in plain words.</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <select
              aria-label="Reply style"
              value={tone}
              onChange={(e) => changeTone(e.target.value)}
              className="h-9 rounded-full border border-[#e8e8ee] bg-white px-2.5 text-[12.5px] font-medium text-[#14141f]"
            >
              {TONE_OPTIONS.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={clearChat}
              disabled={turns.length === 0 || busy}
              aria-label="Clear chat"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-[#e8e8ee] bg-white text-[#5f5f6e] disabled:opacity-35"
            >
              <Trash2 size={16} />
            </button>
          </div>
        </header>

        {/* One container: thread + wallet picker + composer */}
        <section
          aria-label="Chat with Purch"
          className="mt-3 flex h-[calc(100dvh-204px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] min-h-[420px] flex-col overflow-hidden rounded-[26px] border border-[#e8e8ee] bg-[#f6f6f8] sm:h-[calc(100dvh-248px)]"
        >
          <div
            ref={scrollRef}
            className="chat-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-4"
          >
            {turns.length === 0 ? (
              <div className="flex h-full flex-col justify-center">
                <p className="m-0 text-[18px] font-semibold tracking-[-0.02em] text-[#14141f]">
                  Hi {firstName}, what do you want to know?
                </p>
                <p className="m-0 mt-2 text-[14px] leading-relaxed text-[#5f5f6e]">
                  Log a purchase (“coffee 150 gcash”), move money between wallets, or ask where it went. I only answer from your own records and plan.
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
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
                        disabled={busy}
                        versions={{
                          index: turn.active,
                          count: turn.versions.length,
                          onIndexChange: (i) => stepVersion(turn.id, i),
                        }}
                        onSubmit={(next) => { void resend(turn.id, next); }}
                      />
                      {v.answer ? (
                        <div className="flex max-w-[92%] flex-col items-start">
                          <div className="whitespace-pre-wrap rounded-[20px] rounded-bl-md border border-[#e9e9ee] bg-white px-4 py-2.5 text-[14px] leading-relaxed text-[#181925] shadow-[0_1px_2px_rgba(16,16,24,0.04)]">
                            {v.answer.text}
                          </div>
                          <div className="mt-1 flex items-center gap-2 px-1.5 text-[11px] text-[#7a7a87]">
                            {v.answer.time && <span>{v.answer.time}</span>}
                            {v.answer.meta && <span>· {v.answer.meta}</span>}
                          </div>
                        </div>
                      ) : thinking ? (
                        <div className="self-start rounded-[20px] rounded-bl-md border border-[#e9e9ee] bg-white px-4 py-2.5 text-[14px] text-[#63636f]">
                          Thinking…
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

            {error && (
              <div role="alert" className="mb-2 rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] leading-relaxed text-[#b91c1c]">
                {error}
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

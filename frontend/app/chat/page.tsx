"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Send, Trash2 } from "lucide-react";
import { api, ChatMessage, ChatResponse, WalletRow, invalidateClientCache } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { PageShell } from "@/lib/ui";
import { Textarea } from "@/components/hairline/textarea";

const CHAT_KEY = "purch:chat:v2";
const TONES = ["neutral", "bestie", "sarcastic"] as const;
const CHIPS = [
  "Coffee 150 gcash",
  "How much did I spend this week?",
  "Set food budget to 3000",
  "What's my total balance?",
];

type Persist = {
  messages: ChatMessage[];
  pendingWallet: Record<string, unknown> | null;
  walletChoices: WalletRow[];
  awaitingWallet: boolean;
};

function saveChat(s: Persist) {
  try {
    sessionStorage.setItem(CHAT_KEY, JSON.stringify(s));
  } catch {
    /* quota */
  }
}
function loadChat(): Persist | null {
  try {
    const raw = sessionStorage.getItem(CHAT_KEY);
    return raw ? (JSON.parse(raw) as Persist) : null;
  } catch {
    return null;
  }
}
function isDebit(type: string) {
  return type !== "Lent" && type !== "Borrowed" && type !== "Debt";
}
function timeNow() {
  return new Date().toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" });
}

export default function ChatPage() {
  const auth = useAuthGuard();
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadChat()?.messages ?? []);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pendingWallet, setPendingWallet] = useState<Record<string, unknown> | null>(() => loadChat()?.pendingWallet ?? null);
  const [walletChoices, setWalletChoices] = useState<WalletRow[]>(() => loadChat()?.walletChoices ?? []);
  const [awaitingWallet, setAwaitingWallet] = useState<boolean>(() => loadChat()?.awaitingWallet ?? false);
  const [hasDebitWallets, setHasDebitWallets] = useState(false);
  const [tone, setTone] = useState<string>("neutral");
  const [firstName, setFirstName] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const charged = useRef(false);

  // One-time per session: tone, wallet gate, display name.
  useEffect(() => {
    if (!auth.ready || charged.current) return;
    charged.current = true;
    setFirstName((auth.name || "").split(" ")[0] || "there");
    api.profile.get().then((p) => {
      if (p.profile.display_name) setFirstName(p.profile.display_name.trim().split(/\s+/)[0]);
    }).catch(() => {});
    api.tone.get().then((t) => { if (t?.tone) setTone(t.tone); }).catch(() => {});
    api.wallets.list(true).then((w) => {
      setHasDebitWallets((w.wallets || []).some((x: WalletRow) => !x.is_archived && isDebit(x.wallet_type)));
    }).catch(() => {});
  }, [auth.ready, auth.name]);

  useEffect(() => {
    if (!auth.ready) return;
    saveChat({ messages, pendingWallet, walletChoices, awaitingWallet });
  }, [messages, pendingWallet, walletChoices, awaitingWallet, auth.ready]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, busy]);

  async function changeTone(t: string) {
    setTone(t);
    api.tone.set(t).catch(() => {});
  }

  function clearChat() {
    setMessages([]);
    setDraft("");
    setPendingWallet(null);
    setWalletChoices([]);
    setAwaitingWallet(false);
    setError("");
    try { sessionStorage.removeItem(CHAT_KEY); } catch { /* ignore */ }
  }

  const send = useCallback(async (text?: string) => {
    const value = (text ?? draft).trim();
    if (!value || busy || awaitingWallet) return;
    setBusy(true);
    setError("");
    setDraft("");
    setMessages((m) => [...m, { role: "user", text: value, time: timeNow() }]);
    try {
      const requestId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const res = await api.chat.send({
        message: value,
        history: messages.slice(-6).map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: m.text })),
        client_request_id: requestId,
        pending_wallet: pendingWallet,
        wallet_choices: walletChoices,
        awaiting_wallet: awaitingWallet,
        require_wallet: hasDebitWallets,
      }) as ChatResponse;
      setMessages((m) => [...m, { role: "assistant", text: res.response || res.message || "", meta: res.meta, time: timeNow(), alert: res.alert as never }]);
      setPendingWallet((res.pending_wallet as Record<string, unknown> | null) ?? null);
      setWalletChoices(res.wallet_choices || []);
      setAwaitingWallet(!!res.awaiting_wallet);
      invalidateClientCache();
    } catch (e: any) {
      const msg = e?.message === "AUTH_REQUIRED" ? "Session expired — please sign in again." : (e?.message || "Request failed. Try again.");
      setError(String(msg).replace(/^API \/api\/chat failed: \d+:\s*/, ""));
    } finally {
      setBusy(false);
    }
  }, [draft, busy, awaitingWallet, pendingWallet, walletChoices, messages, hasDebitWallets]);

  async function chooseWallet(id: number) {
    if (!pendingWallet || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await api.chat.chooseWallet({ wallet_id: id, pending_wallet: pendingWallet }) as ChatResponse;
      setMessages((m) => [...m, { role: "assistant", text: res.response || res.message || "", meta: res.meta, time: timeNow(), alert: res.alert as never }]);
      setPendingWallet((res.pending_wallet as Record<string, unknown> | null) ?? null);
      setWalletChoices(res.wallet_choices || []);
      setAwaitingWallet(!!res.awaiting_wallet);
      invalidateClientCache();
    } catch (e: any) {
      setError(String(e?.message || "Could not pick that account.").replace(/^API \/api\/chat\/choose-wallet failed: \d+:\s*/, ""));
    } finally {
      setBusy(false);
    }
  }

  if (!auth.ready) {
    return (
      <PageShell active="/chat">
        <div className="m-page pt-24 text-center text-[13px] text-[#63636f]">Loading…</div>
      </PageShell>
    );
  }

  return (
    <PageShell active="/chat">
      <div className="m-page flex min-h-[calc(100dvh-230px)] flex-col">
        <header className="flex items-start justify-between gap-3">
          <div>
            <h1 className="m-0 text-[28px] font-semibold leading-tight tracking-[-0.02em] text-[#14141f]">Advisor</h1>
            <p className="m-0 mt-1 text-[13px] text-[#63636f]">Ask about your money, or log an expense in plain words.</p>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="Reply style"
              value={tone}
              onChange={(e) => changeTone(e.target.value)}
              className="rounded-full border border-[#e8e8ee] bg-white px-3 py-2 text-[13px] font-medium text-[#14141f]"
            >
              {TONES.map((t) => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
            </select>
            <button type="button" onClick={clearChat} disabled={messages.length === 0} aria-label="Clear chat" className="flex h-9 w-9 items-center justify-center rounded-full border border-[#e8e8ee] bg-white text-[#5f5f6e] disabled:opacity-35">
              <Trash2 size={16} />
            </button>
          </div>
        </header>

        <div className="mt-5 flex-1">
          {messages.length === 0 ? (
            <div className="rounded-2xl border border-[#e8e8ee] bg-white p-5">
              <p className="m-0 text-[16px] font-semibold text-[#14141f]">Hi {firstName}, what do you want to know?</p>
              <p className="m-0 mt-1.5 text-[14px] leading-relaxed text-[#5f5f6e]">
                Log a purchase (“coffee 150 gcash”), check a budget, or ask where your money went. I only answer from your own records and plan.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                {CHIPS.map((c) => (
                  <button key={c} type="button" disabled={busy} onClick={() => send(c)} className="rounded-full border border-[#e4e4ea] bg-[#f7f7f9] px-3.5 py-2 text-[13px] font-medium text-[#2a2a35] disabled:opacity-50">
                    {c}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {messages.map((m, i) => {
                const mine = m.role === "user";
                return (
                  <div key={i} className={`flex flex-col ${mine ? "items-end" : "items-start"}`}>
                    <div className={`max-w-[86%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-[14.5px] leading-relaxed ${mine ? "rounded-br-md bg-[#181925] text-white" : "rounded-bl-md border border-[#ebebef] bg-white text-[#14141f]"}`}>
                      {m.text}
                    </div>
                    <div className="mt-1 flex items-center gap-2 px-1 text-[11px] text-[#7a7a87]">
                      {m.time && <span>{m.time}</span>}
                      {!mine && m.meta && <span>· {m.meta}</span>}
                    </div>
                  </div>
                );
              })}
              {busy && <div className="self-start rounded-2xl rounded-bl-md border border-[#ebebef] bg-white px-4 py-2.5 text-[14px] text-[#63636f]">Thinking…</div>}
              <div ref={endRef} />
            </div>
          )}
        </div>

        <div className="mt-4">
          {awaitingWallet && walletChoices.length > 0 && (
            <div className="mb-3 rounded-2xl border border-[#e8e8ee] bg-white p-3">
              <div className="mb-2 text-[13px] font-medium text-[#14141f]">Which account was this from?</div>
              <div className="flex flex-wrap gap-2">
                {walletChoices.map((w) => (
                  <button key={w.id} type="button" disabled={busy} onClick={() => chooseWallet(w.id)} className="rounded-full border border-[#e4e4ea] bg-[#f7f7f9] px-3.5 py-2 text-left text-[13px] font-medium disabled:opacity-50">
                    {w.name} <span className="font-normal text-[#63636f]">· {typeof w.balance === "number" ? `₱${w.balance.toLocaleString("en-PH", { maximumFractionDigits: 2 })}` : w.balance_display}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {error && <div className="mb-2 rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] leading-relaxed text-[#b91c1c]">{error}</div>}
          <Textarea
            value={draft}
            onValueChange={setDraft}
            onSubmit={(v) => { void send(v); }}
            placeholder={awaitingWallet ? "Pick an account above to continue…" : "Ask about your money, or log an expense…"}
            minRows={1}
            maxRows={6}
            disabled={busy || awaitingWallet}
            footer={<span className="text-[12px] text-[#63636f]">{awaitingWallet ? "Waiting for an account" : "Try “coffee 120 gcash”"}</span>}
            action={
              <button
                type="button"
                onClick={() => send()}
                disabled={busy || awaitingWallet || !draft.trim()}
                aria-label="Send message"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[#181925] text-white disabled:opacity-30"
              >
                <Send size={16} />
              </button>
            }
          />
          <p className="m-0 mt-2 text-center text-[11px] text-[#7a7a87]">Purch answers from your saved records and plan — not a licensed financial adviser.</p>
        </div>
      </div>
    </PageShell>
  );
}

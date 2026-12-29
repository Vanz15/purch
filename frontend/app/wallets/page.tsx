"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Pipette, X } from "lucide-react";
import { api, WalletRow, peekCache } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { PageShell } from "@/lib/ui";
import { PageSkeleton } from "@/components/PageSkeleton";
import { num, peso } from "@/lib/profile";
import { WalletCardStack, WALLET_PALETTE, cardColors, inkFor, type StackCard } from "@/components/WalletCardStack";

const TYPES: { value: string; label: string }[] = [
  { value: "Cash", label: "Cash" },
  { value: "Bank", label: "Bank / e-wallet" },
  { value: "Savings", label: "Savings" },
  { value: "Debt", label: "Debt (what you owe)" },
  { value: "Loan", label: "Loan (what you owe)" },
  { value: "Lent", label: "Lent out (owed to you)" },
  { value: "Other", label: "Other" },
];
const TYPE_LABEL: Record<string, string> = Object.fromEntries(TYPES.map((t) => [t.value, t.label]));
const DEBT_TYPES = ["Debt", "Loan"];

const CLEAN_ERR = (e: any) => String(e?.message || "Something went wrong.").replace(/^API \/api\/wallets[^:]*: \d+:\s*/, "");

export default function WalletsPage() {
  const auth = useAuthGuard();
  const cachedWallets =
    peekCache<{ wallets: WalletRow[] }>("wallets:true") ??
    peekCache<{ wallets: WalletRow[] }>("wallets:false");
  const [wallets, setWallets] = useState<WalletRow[]>(() => cachedWallets?.wallets || []);
  const [loading, setLoading] = useState(() => !cachedWallets?.wallets);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<WalletRow | null>(null);
  const [name, setName] = useState("");
  const [type, setType] = useState("Cash");
  const [balance, setBalance] = useState("");
  const [note, setNote] = useState("");
  const [color, setColor] = useState(WALLET_PALETTE[1]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  const reload = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api.wallets.list(true);
      setWallets(res.wallets || []);
      setError("");
    } catch (e: any) {
      // Keep showing cached accounts if a silent refresh fails.
      if (!silent) setError(CLEAN_ERR(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // Action notes auto-dismiss after 5 seconds.
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(""), 5000);
    return () => clearTimeout(timer);
  }, [error]);

  useEffect(() => {
    if (!auth.ready) return;
    // Paint cached wallets instantly, then refresh balances silently.
    const cached =
      peekCache<{ wallets: WalletRow[] }>("wallets:true") ??
      peekCache<{ wallets: WalletRow[] }>("wallets:false");
    if (cached?.wallets) {
      setWallets(cached.wallets);
      setLoading(false);
      void reload(true);
    } else {
      void reload(false);
    }
  }, [auth.ready, reload]);

  const active = useMemo(() => wallets.filter((w) => !w.is_archived), [wallets]);
  const archived = useMemo(() => wallets.filter((w) => w.is_archived), [wallets]);
  const assets = active.filter((w) => !DEBT_TYPES.includes(w.wallet_type)).reduce((s, w) => s + num(w.balance), 0);
  const debts = active.filter((w) => DEBT_TYPES.includes(w.wallet_type)).reduce((s, w) => s + num(w.balance), 0);
  const netWorth = assets - debts;
  const selected = active.find((w) => w.id === selectedId) ?? active[0] ?? null;
  const stackCards: StackCard[] = active.map((w, i) => {
    const c = cardColors(i, w.color);
    return { id: w.id, name: w.name, typeLabel: TYPE_LABEL[w.wallet_type] || w.wallet_type, balance: num(w.balance), note: w.note, color: c.color, ink: c.ink };
  });
  const customColorSelected = !WALLET_PALETTE.some((hex) => hex.toLowerCase() === color.toLowerCase());

  const sections = [
    { key: "cash", title: "Cash", types: ["Cash"] },
    { key: "bank", title: "Bank & E-Wallets", types: ["Bank", "Other"] },
    { key: "savings", title: "Savings", types: ["Savings"] },
    { key: "lent", title: "Owed to You", types: ["Lent"] },
    { key: "debt", title: "Debts", types: ["Debt", "Loan"] },
  ];

  function openAdd() {
    setEditing(null);
    setName("");
    setType("Cash");
    setBalance("");
    setNote("");
    setColor(cardColors(active.length).color);
    setFormError("");
    setSheetOpen(true);
  }

  function openEdit(w: WalletRow) {
    const idx = active.findIndex((x) => x.id === w.id);
    setEditing(w);
    setName(w.name);
    setType(TYPE_LABEL[w.wallet_type] ? w.wallet_type : "Other");
    setBalance(String(w.balance ?? ""));
    setNote(w.note || "");
    setColor(cardColors(idx >= 0 ? idx : 0, w.color).color);
    setFormError("");
    setSheetOpen(true);
  }

  function closeSheet() {
    if (!saving) setSheetOpen(false);
  }

  async function save() {
    if (!name.trim()) return setFormError("Give this account a name you’ll recognize.");
    const amount = num(balance);
    if (amount < 0) return setFormError("Balance can’t be negative — use a Debt account for what you owe.");
    setSaving(true);
    setFormError("");
    const body = { name: name.trim(), wallet_type: type, balance: String(amount), note: note.trim(), color };
    try {
      if (editing?.id != null) await api.wallets.update(editing.id, body);
      else await api.wallets.create(body);
      await reload(true);
      setSheetOpen(false);
    } catch (e: any) {
      setFormError(CLEAN_ERR(e));
    } finally {
      setSaving(false);
    }
  }

  async function archive() {
    if (!editing?.id) return;
    setSaving(true);
    try {
      await api.wallets.archive(editing.id);
      await reload(true);
      setSheetOpen(false);
    } catch (e: any) {
      setFormError(CLEAN_ERR(e));
    } finally {
      setSaving(false);
    }
  }

  async function restore(w: WalletRow) {
    try { await api.wallets.restore(w.id); await reload(true); } catch (e: any) { setError(CLEAN_ERR(e)); }
  }

  async function remove() {
    const target = editing;
    if (!target?.id) return;
    if (!window.confirm(`Delete “${target.name}”? This cannot be undone.`)) return;
    setSaving(true);
    try {
      await api.wallets.delete(target.id);
      await reload(true);
      setSheetOpen(false);
    } catch (e: any) {
      setFormError(CLEAN_ERR(e));
    } finally {
      setSaving(false);
    }
  }

  if (!auth.ready || loading) {
    return (
      <PageShell active="/wallets">
        <PageSkeleton />
      </PageShell>
    );
  }

  return (
    <PageShell active="/wallets">
      <div className="m-page">
        <div className="flex items-end justify-between pt-1">
          <div>
            <div className="text-[12px] font-medium uppercase tracking-[0.1em] text-[color:var(--purch-taupe)]">Where your money sits</div>
            <h1 className="m-0 mt-1 text-[30px] font-semibold tracking-tight">Accounts</h1>
          </div>
          <button type="button" onClick={openAdd} className="rounded-full bg-[#181925] px-4 py-2 text-[13px] font-semibold text-white">+ Add</button>
        </div>

        {error && <div className="mt-4 rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] text-[#b91c1c]">{error}</div>}

        {active.length > 0 && (
          <div className="mt-6">
            <WalletCardStack
              cards={stackCards}
              selectedId={selected?.id ?? null}
              onSelect={setSelectedId}
              onOpen={(id) => {
                const w = active.find((x) => x.id === id);
                if (w) openEdit(w);
              }}
              holder={auth.name && auth.name !== "there" ? auth.name : undefined}
            />
          </div>
        )}

        <div className="mt-6 grid grid-cols-3 gap-2.5">
          <div className="rounded-2xl bg-[#15151f] p-3.5 text-white">
            <div className="text-[12px] text-white/65">Net worth</div>
            <div className="mt-1 text-[17px] font-semibold tabular-nums">{peso(netWorth)}</div>
          </div>
          <div className="rounded-2xl border border-[#e8e8ee] bg-white p-3.5">
            <div className="text-[12px] text-[#63636f]">Assets</div>
            <div className="mt-1 text-[17px] font-semibold tabular-nums">{peso(assets)}</div>
          </div>
          <div className="rounded-2xl border border-[#e8e8ee] bg-white p-3.5">
            <div className="text-[12px] text-[#63636f]">Debts</div>
            <div className="mt-1 text-[17px] font-semibold tabular-nums">{peso(debts)}</div>
          </div>
        </div>

        {active.length === 0 && (
          <div className="mt-6 rounded-2xl border border-[#e8e8ee] bg-white p-5 text-[14px] leading-relaxed text-[#5f5f6e]">
            No accounts yet. Add where your money sits — Cash, GCash or a bank — so Quick Log can subtract from it.
          </div>
        )}

        {sections.map((sec) => {
          const rows = active.filter((w) => sec.types.includes(w.wallet_type));
          if (rows.length === 0) return null;
          return (
            <section key={sec.key} className="mt-7">
              <div className="mb-2.5 flex items-baseline justify-between">
                <h2 className="m-0 text-[18px] font-semibold tracking-[-0.01em]">{sec.title}</h2>
                <span className="text-[13px] tabular-nums text-[#63636f]">{peso(rows.reduce((s, w) => s + num(w.balance), 0))}</span>
              </div>
              <div className="rounded-2xl border border-[#e8e8ee] bg-white px-4">
                {rows.map((w) => (
                  <button key={w.id} type="button" onClick={() => openEdit(w)} className="flex w-full items-center justify-between gap-3 border-b border-[#f0f0f3] py-4 text-left last:border-0">
                    <div className="min-w-0">
                      <div className="truncate text-[15px] font-medium text-[#14141f]">{w.name}</div>
                      <div className="mt-0.5 truncate text-[13px] text-[#63636f]">{TYPE_LABEL[w.wallet_type] || w.wallet_type}{w.note ? ` · ${w.note}` : ""}</div>
                    </div>
                    <div className="whitespace-nowrap text-[15px] font-semibold tabular-nums">{peso(num(w.balance), 2)}</div>
                  </button>
                ))}
              </div>
            </section>
          );
        })}

        {archived.length > 0 && (
          <section className="mt-7">
            <h2 className="m-0 mb-2.5 text-[15px] font-semibold text-[#5f5f6e]">Archived</h2>
            <div className="rounded-2xl border border-[#e8e8ee] bg-white px-4">
              {archived.map((w) => (
                <div key={w.id} className="flex items-center justify-between gap-3 border-b border-[#f0f0f3] py-3.5 last:border-0">
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-medium text-[#5f5f6e]">{w.name}</div>
                    <div className="text-[12px] text-[#7a7a87]">{TYPE_LABEL[w.wallet_type] || w.wallet_type} · {peso(num(w.balance), 2)}</div>
                  </div>
                  <button type="button" onClick={() => restore(w)} className="text-[13px] font-semibold text-[#5b4bc4]">Restore</button>
                </div>
              ))}
            </div>
          </section>
        )}

        <p className="mt-6 text-center text-[11px] text-[#7a7a87]">Balances update automatically when you log an expense or receive money in chat.</p>
      </div>

      {sheetOpen && (
        <div className="m-sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeSheet(); }}>
          <div className="m-sheet" role="dialog" aria-modal="true" aria-label={editing ? "Edit account" : "Add account"}>
            <div className="flex items-center justify-between">
              <h2 className="m-0 text-[20px] font-semibold tracking-tight">{editing ? "Edit account" : "Add account"}</h2>
              <button type="button" onClick={closeSheet} className="flex h-9 w-9 items-center justify-center rounded-full bg-[#f0f0f3]" aria-label="Close"><X size={18} /></button>
            </div>
            <div className="mt-4 flex flex-col gap-3">
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Account name</span>
                <input className="m-input" value={name} maxLength={40} placeholder="e.g. GCash, UnionBank payroll, Cash on hand" onChange={(e) => setName(e.target.value)} autoFocus />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Type</span>
                <select className="m-input" value={type} onChange={(e) => setType(e.target.value)}>
                  {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Balance today (₱)</span>
                <input className="m-input" type="number" inputMode="decimal" min={0} step="any" placeholder="0" value={balance} onChange={(e) => setBalance(e.target.value)} />
                <span className="mt-1 block text-[12px] text-[#7a7a87]">{editing ? "Editing this sets the current balance." : "What is in this account right now."}</span>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Note (optional)</span>
                <input className="m-input" value={note} maxLength={80} placeholder="e.g. salary account, emergency fund" onChange={(e) => setNote(e.target.value)} />
              </label>
              <div>
                <span className="mb-2 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Card color</span>
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Card color">
                  {WALLET_PALETTE.map((hex, i) => {
                    const selected = color.toLowerCase() === hex;
                    return (
                      <button
                        key={hex}
                        type="button"
                        aria-label={`Card color ${i + 1} (${hex})`}
                        aria-pressed={selected}
                        title={hex}
                        onClick={() => setColor(hex)}
                        className="flex h-9 w-9 items-center justify-center rounded-full border-2 transition-transform active:scale-95"
                        style={{
                          background: hex,
                          borderColor: selected ? "#181925" : "rgba(24,25,37,0.08)",
                          boxShadow: selected ? "inset 0 0 0 2px #ffffff" : undefined,
                        }}
                      >
                        {selected && <Check size={14} color={inkFor(hex)} strokeWidth={3} aria-hidden="true" />}
                      </button>
                    );
                  })}
                  <label
                    title="Custom color"
                    className="relative inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border-2 transition-transform active:scale-95"
                    style={{
                      background: color,
                      borderColor: customColorSelected ? "#181925" : "rgba(24,25,37,0.10)",
                      boxShadow: customColorSelected ? "inset 0 0 0 2px #ffffff" : undefined,
                    }}
                  >
                    <input
                      type="color"
                      value={color}
                      aria-label="Custom card color"
                      onChange={(e) => setColor(e.target.value)}
                      className="absolute inset-0 h-full w-full cursor-pointer rounded-full border-0 p-0 opacity-0"
                    />
                    <span className="pointer-events-none relative flex h-full w-full items-center justify-center" style={{ color: inkFor(color) }}>
                      {customColorSelected ? (
                        <Check size={14} strokeWidth={3} aria-hidden="true" />
                      ) : (
                        <Pipette size={14} strokeWidth={2.5} aria-hidden="true" />
                      )}
                    </span>
                  </label>
                </div>
                <span className="mt-1.5 block text-[12px] text-[#7a7a87]">Pick a swatch or tap the last circle for any custom color.</span>
              </div>
              {formError && <div className="rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] text-[#b91c1c]">{formError}</div>}
              <div className="mt-1 flex flex-wrap gap-2.5">
                {editing && <button type="button" className="m-btn m-btn-ghost !w-auto px-4 text-[#c2410c]" disabled={saving} onClick={remove}>Delete</button>}
                {editing && !editing.is_archived && <button type="button" className="m-btn m-btn-ghost !w-auto px-4" disabled={saving} onClick={archive}>Archive</button>}
                <button type="button" className="m-btn" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Add account"}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </PageShell>
  );
}

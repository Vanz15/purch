"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { api, TransactionRow, WalletRow } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { PageShell } from "@/lib/ui";
import { PageSkeleton } from "@/components/PageSkeleton";
import { autoCheckInToday, localISODate } from "@/lib/checkin";
import { Category, CategoryKind, KIND_LABEL, KINDS, Profile, kindOf, normalizeProfile, num, peso } from "@/lib/profile";

const FALLBACK_CAT: Category = { name: "Other", kind: "need", monthly_limit: 0 };

/** "2026-12-28 21:05" → "9:05 PM" (the day is shown as the section header) */
function fmtTime(ts: string): string {
  const d = new Date(String(ts).replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" });
}

function dayKey(ts: string): string {
  return String(ts || "").slice(0, 10) || "unknown";
}

function dayLabel(key: string): string {
  if (key === "unknown") return "Earlier";
  const today = new Date();
  if (key === localISODate(today)) return "Today";
  const y = new Date(today);
  y.setDate(y.getDate() - 1);
  if (key === localISODate(y)) return "Yesterday";
  const d = new Date(key + "T00:00:00");
  if (Number.isNaN(d.getTime())) return key;
  const sameYear = d.getFullYear() === today.getFullYear();
  return d.toLocaleDateString("en-PH", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

export default function LogPage() {
  const router = useRouter();
  const auth = useAuthGuard();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [txs, setTxs] = useState<TransactionRow[]>([]);
  const [wallets, setWallets] = useState<WalletRow[]>([]);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<TransactionRow | null>(null);
  const [amount, setAmount] = useState("");
  const [item, setItem] = useState("");
  const [kind, setKind] = useState<CategoryKind>("need");
  const [category, setCategory] = useState("Other");
  const [walletId, setWalletId] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  const cats = useMemo<Category[]>(() => (profile?.categories?.length ? profile.categories : [FALLBACK_CAT]), [profile]);

  // Group the log by day (newest day first, newest entry first inside each day).
  const dayGroups = useMemo(() => {
    const map = new Map<string, TransactionRow[]>();
    for (const tx of txs) {
      const k = dayKey(tx.tx_timestamp);
      const rows = map.get(k);
      if (rows) rows.push(tx);
      else map.set(k, [tx]);
    }
    return Array.from(map.entries())
      .map(([key, rows]) => ({
        key,
        label: dayLabel(key),
        total: rows.reduce((sum, r) => sum + num(r.amount), 0),
        rows: [...rows].sort((a, b) => String(b.tx_timestamp).localeCompare(String(a.tx_timestamp))),
      }))
      .sort((a, b) => {
        if (a.key === "unknown") return 1;
        if (b.key === "unknown") return -1;
        return b.key.localeCompare(a.key);
      });
  }, [txs]);

  const refresh = useCallback(async () => {
    const [t, w] = await Promise.all([api.transactions.list({ limit: 200 }), api.wallets.list(false)]);
    const list = t.transactions || [];
    setTxs(list);
    setWallets(w.wallets || []);
    setUpdatedAt(new Date());
    // Logging a transaction for today keeps the daily streak alive automatically.
    const today = localISODate(new Date());
    if (list.some((tx: any) => String(tx.tx_timestamp || "").slice(0, 10) === today)) {
      void autoCheckInToday();
    }
    return list;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.profile.get();
      if (!res.onboarding_complete) {
        router.replace("/onboarding");
        return;
      }
      const p = normalizeProfile(res.profile);
      setProfile(p);
      await refresh();
      if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("add") === "1") {
        const first = (p.categories?.[0] || FALLBACK_CAT);
        setEditing(null);
        setAmount("");
        setItem("");
        setKind(first.kind);
        setCategory(first.name);
        setWalletId("");
        setFormError("");
        setSheetOpen(true);
      }
    } catch (e: any) {
      setError(e?.message || "Could not load your log.");
    } finally {
      setLoading(false);
    }
  }, [router, refresh]);

  useEffect(() => {
    if (auth.ready) load();
  }, [auth.ready, load]);

  function openAdd() {
    const first = cats[0] || FALLBACK_CAT;
    setEditing(null);
    setAmount("");
    setItem("");
    setKind(first.kind);
    setCategory(first.name);
    setWalletId("");
    setFormError("");
    setSheetOpen(true);
  }

  function openEdit(tx: TransactionRow) {
    setEditing(tx);
    setAmount(String(tx.amount));
    setItem(tx.item);
    setKind(kindOf(profile as Profile, tx.category) || "want");
    setCategory(tx.category);
    setWalletId("");
    setFormError("");
    setSheetOpen(true);
  }

  function closeSheet() {
    if (saving) return;
    setSheetOpen(false);
    setFormError("");
  }

  function chooseKind(k: CategoryKind) {
    setKind(k);
    const first = cats.find((c) => c.kind === k);
    if (first) setCategory(first.name);
  }

  async function save() {
    const amt = num(amount);
    const name = item.trim();
    if (!(amt > 0)) return setFormError("Enter an amount greater than zero.");
    if (!name) return setFormError("Add a short description.");
    if (!category) return setFormError("Pick a category.");
    setSaving(true);
    setFormError("");
    try {
      if (editing?.transaction_id != null) {
        await api.transactions.update(editing.transaction_id, { item: name, amount: amt, category });
      } else {
        await api.transactions.create({ item: name, amount: amt, category, wallet_id: walletId ? Number(walletId) : null });
      }
      await refresh();
      setSheetOpen(false);
    } catch (e: any) {
      setFormError(String(e?.message || "Could not save. Try again.").replace(/^API \/api\/transactions failed: \d+:\s*/, ""));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!editing?.transaction_id) return;
    if (!window.confirm("Delete this expense? The account balance will be corrected.")) return;
    setSaving(true);
    setFormError("");
    try {
      await api.transactions.delete(editing.transaction_id);
      await refresh();
      setSheetOpen(false);
    } catch (e: any) {
      setFormError(String(e?.message || "Could not delete. Try again.").replace(/^API \/api\/transactions failed: \d+:\s*/, ""));
    } finally {
      setSaving(false);
    }
  }

  const filteredCats = cats.filter((c) => c.kind === kind);
  const activeWallet = wallets.find((w) => String(w.id) === walletId);

  if (!auth.ready || loading) {
    return (
      <PageShell active="/log">
        <PageSkeleton />
      </PageShell>
    );
  }

  return (
    <PageShell active="/log">
      <div className="m-page">
        <div className="flex items-end justify-between pt-2">
          <div>
            <div className="text-[12px] font-medium uppercase tracking-[0.1em] text-[color:var(--purch-taupe)]">Everything you logged</div>
            <h1 className="m-0 mt-1 text-[30px] font-semibold tracking-tight">Log</h1>
            <div className="mt-1 text-[13px] text-[#63636f]">
              {updatedAt ? `Last updated ${updatedAt.toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" })}` : "Updating…"}
            </div>
          </div>
          <button type="button" onClick={openAdd} className="rounded-full bg-[color:var(--purch-ink)] px-4 py-2 text-[13px] font-semibold text-white">+ Add</button>
        </div>

        {error && <div className="mt-5 rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] text-[#dc2626]">{error}</div>}

        {txs.length === 0 ? (
          <div className="m-card mt-6 p-5 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">
            No expenses yet. Tap <span className="font-semibold text-[color:var(--purch-ink)]">+ Add</span> or the + button in the dock, or type “coffee 150 gcash” in Chat.
          </div>
        ) : (
          <div className="mt-6 flex flex-col gap-5">
            {dayGroups.map((g) => (
              <section key={g.key}>
                <div className="mb-2 flex items-baseline justify-between gap-2 px-1">
                  <h2 className="m-0 text-[14px] font-semibold tracking-[-0.01em] text-[color:var(--purch-ink)]">{g.label}</h2>
                  <span className="whitespace-nowrap text-[12px] tabular-nums text-[color:var(--purch-taupe)]">
                    {peso(g.total, 2)} · {g.rows.length} {g.rows.length === 1 ? "entry" : "entries"}
                  </span>
                </div>
                <div className="m-card px-2">
                  {g.rows.map((tx) => (
                    <button key={tx.transaction_id ?? `${tx.item}-${tx.tx_timestamp}`} type="button" onClick={() => openEdit(tx)} className="m-row w-full bg-transparent text-left">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-medium text-[color:var(--purch-ink)]">{tx.item}</span>
                        <span className="block truncate text-[12px] text-[color:var(--purch-taupe)]">{tx.category}{tx.wallet ? ` · ${tx.wallet}` : ""} · {fmtTime(tx.tx_timestamp)}</span>
                      </span>
                      <span className="text-[14px] font-semibold tabular-nums">{peso(tx.amount, 2)}</span>
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      {sheetOpen && (
        <div className="m-sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeSheet(); }}>
          <div className="m-sheet" role="dialog" aria-modal="true" aria-label={editing ? "Edit expense" : "Add expense"}>
            <div className="flex items-center justify-between">
              <h2 className="m-0 text-[20px] font-semibold tracking-tight">{editing ? "Edit expense" : "Add expense"}</h2>
              <button type="button" onClick={closeSheet} className="flex h-9 w-9 items-center justify-center rounded-full bg-[#f0f0f3]" aria-label="Close"><X size={18} /></button>
            </div>

            <div className="mt-4 flex flex-col gap-3">
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Amount (₱)</span>
                <input className="m-input text-[24px] font-semibold" type="number" inputMode="decimal" min={0} step="any" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">What was it for?</span>
                <input className="m-input" value={item} maxLength={80} placeholder="e.g. Coffee, jeepney fare" onChange={(e) => setItem(e.target.value)} enterKeyHint="done" />
              </label>

              <div>
                <div className="mb-1.5 text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Kind</div>
                <div className="flex flex-wrap gap-2">
                  {KINDS.map((k) => (
                    <button key={k} type="button" className="m-chip" data-on={kind === k} onClick={() => chooseKind(k)}>{KIND_LABEL[k]}</button>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-1.5 text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Category</div>
                <div className="flex flex-wrap gap-2">
                  {(filteredCats.length ? filteredCats : cats).map((c) => (
                    <button key={c.name} type="button" className="m-chip" data-on={category === c.name} onClick={() => setCategory(c.name)}>{c.name}</button>
                  ))}
                </div>
              </div>

              {!editing && (
                <label className="block">
                  <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Paid from (optional)</span>
                  <select className="m-input" value={walletId} onChange={(e) => setWalletId(e.target.value)}>
                    <option value="">No account (just track the spend)</option>
                    {wallets.filter((w) => !w.is_archived).map((w) => (
                      <option key={w.id} value={w.id}>{w.name} — {peso(Number(w.balance), 2)}</option>
                    ))}
                  </select>
                  {activeWallet && <span className="mt-1 block text-[12px] text-[color:var(--purch-taupe)]">Saving will subtract {peso(num(amount), 2)} from {activeWallet.name}.</span>}
                </label>
              )}
              {editing?.wallet && (
                <p className="m-0 text-[12px] text-[color:var(--purch-taupe)]">Account stays the same: {editing.wallet}. Changing the amount also corrects that account.</p>
              )}

              {formError && <div className="rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] text-[#dc2626]">{formError}</div>}

              <div className="mt-1 flex gap-3">
                {editing && (
                  <button type="button" className="m-btn m-btn-ghost !w-auto px-5 text-[#c2410c]" disabled={saving} onClick={remove}>Delete</button>
                )}
                <button type="button" className="m-btn" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Save expense"}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </PageShell>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { api, TransactionRow, WalletRow, friendlyApiError } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { PageShell } from "@/lib/ui";
import { PageSkeleton } from "@/components/PageSkeleton";
import { autoCheckInToday, localISODate } from "@/lib/checkin";
import { Category, CategoryKind, KIND_LABEL, KINDS, Profile, kindOf, normalizeProfile, num, peso } from "@/lib/profile";
import { cardColors } from "@/components/WalletCardStack";
import { useOnline } from "@/lib/useOnline";
import {
  flushOfflineQueue,
  localTimestamp,
  nextTempTransactionId,
  queueOfflineCreate,
  readOfflineQueue,
  readOfflineSnapshot,
  removeQueuedByTempId,
  writeOfflineSnapshot,
  type QueuedTxBody,
} from "@/lib/offline";

const FALLBACK_CAT: Category = { name: "Other", kind: "need", monthly_limit: 0 };

type TxType = "purchase" | "received" | "transfer" | "borrowed" | "lent" | "given";
const TX_TYPES: TxType[] = ["purchase", "received", "transfer", "borrowed", "lent", "given"];
const TX_LABEL: Record<TxType, string> = {
  purchase: "Expense",
  received: "Income",
  transfer: "Transfer",
  borrowed: "Borrowed",
  lent: "Lent",
  given: "Given",
};
const INCOME_CATS = ["Salary", "Allowance", "Freelance", "Refund", "Gift", "Other Income"];
const BORROW_CATS = ["Loan", "From Friend", "From Family", "Cash Advance", "Other"];

type SplitRow = { key: number; walletId: string; amount: string };

function normalizeTxType(value?: string | null): TxType {
  const t = String(value || "purchase").toLowerCase();
  return (TX_TYPES as string[]).includes(t) ? (t as TxType) : "purchase";
}
function isInflowType(t: TxType): boolean {
  return t === "received" || t === "borrowed";
}
function isOutflowType(t: TxType): boolean {
  return t === "purchase" || t === "lent" || t === "given";
}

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

function wantsAddFromUrl(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("add") === "1";
}

function clearAddParam(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (url.searchParams.get("add") !== "1") return;
  url.searchParams.delete("add");
  window.history.replaceState({}, "", url.pathname + (url.search ? url.search : ""));
}

export default function LogPage() {
  const router = useRouter();
  const auth = useAuthGuard();
  const online = useOnline();
  const userId = auth.userId;
  const [profile, setProfile] = useState<Profile | null>(null);
  const [budgetCats, setBudgetCats] = useState<string[]>([]);
  const [txs, setTxs] = useState<TransactionRow[]>([]);
  const [wallets, setWallets] = useState<WalletRow[]>([]);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(true);
  const [logLoaded, setLogLoaded] = useState(false);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  const [syncing, setSyncing] = useState(false);

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<TransactionRow | null>(null);
  const [txType, setTxType] = useState<TxType>("purchase");
  const [amount, setAmount] = useState("");
  const [item, setItem] = useState("");
  const [kind, setKind] = useState<CategoryKind>("need");
  const [category, setCategory] = useState("Other");
  const [walletId, setWalletId] = useState("");
  const [toWalletId, setToWalletId] = useState("");
  const [feePct, setFeePct] = useState("");
  const [splits, setSplits] = useState<SplitRow[]>([]);
  const splitKeyRef = useRef(0);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  // Log categories = user's own budget categories + commitments (e.g. giving
  // commitments like "Tithes & Offering") so manual entries can pick them.
  const cats = useMemo<Category[]>(() => {
    const base: Category[] = profile?.categories?.length ? [...profile.categories] : [];
    const seen = new Set(base.map((c) => c.name.trim().toLowerCase()));
    for (const cm of profile?.commitments || []) {
      const name = String(cm.name || "").trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      const ck: CategoryKind = cm.kind === "giving" ? "giving" : "need";
      base.push({ name, kind: ck, monthly_limit: 0 });
      seen.add(name.toLowerCase());
    }
    for (const raw of budgetCats) {
      const name = String(raw || "").trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      base.push({ name, kind: "need", monthly_limit: 0 });
      seen.add(name.toLowerCase());
    }
    return base.length ? base : [FALLBACK_CAT];
  }, [profile, budgetCats]);
  const activeWallets = useMemo(() => wallets.filter((w) => !w.is_archived), [wallets]);

  // Wallet name → card colour, matching the Accounts stack. A transaction's
  // row gets a colour accent for the wallet that paid or received it.
  const walletColors = useMemo(() => {
    const map = new Map<string, string>();
    activeWallets.forEach((w, i) => {
      map.set(String(w.name || "").trim().toLowerCase(), cardColors(i, w.color).color);
    });
    wallets.forEach((w) => {
      const key = String(w.name || "").trim().toLowerCase();
      if (key && !map.has(key)) map.set(key, cardColors(0, w.color).color);
    });
    return map;
  }, [wallets, activeWallets]);

  function walletColor(name?: string | null): string | null {
    if (!name) return null;
    // Transfers store "From → To"; colour by the source account.
    const first = String(name).split("→")[0].trim().toLowerCase();
    return walletColors.get(first) ?? walletColors.get(String(name).trim().toLowerCase()) ?? null;
  }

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
      .map(([key, rows]) => {
        let totalOut = 0;
        let totalIn = 0;
        for (const r of rows) {
          const t = normalizeTxType(r.transaction_type);
          if (isOutflowType(t)) totalOut += num(r.amount);
          else if (isInflowType(t)) totalIn += num(r.amount);
        }
        totalOut = Math.round(totalOut * 100) / 100;
        totalIn = Math.round(totalIn * 100) / 100;
        const bits: string[] = [];
        if (totalOut > 0) bits.push(`${peso(totalOut, 2)} out`);
        if (totalIn > 0) bits.push(`${peso(totalIn, 2)} in`);
        bits.push(`${rows.length} ${rows.length === 1 ? "entry" : "entries"}`);
        return {
          key,
          label: dayLabel(key),
          rows: [...rows].sort((a, b) => String(b.tx_timestamp).localeCompare(String(a.tx_timestamp))),
          summary: bits.join(" · "),
        };
      })
      .sort((a, b) => {
        if (a.key === "unknown") return 1;
        if (b.key === "unknown") return -1;
        return b.key.localeCompare(a.key);
      });
  }, [txs]);

  const refresh = useCallback(async () => {
    const [t, w] = await Promise.all([api.transactions.list({ limit: 200 }), api.wallets.list(false)]);
    const serverList = (t.transactions || []) as TransactionRow[];
    // Keep any still-pending offline entries on top until the queue drains.
    const pending = readOfflineQueue(userId).map((q) => q.tempTx);
    const merged = [...pending, ...serverList];
    const walletList = (w.wallets || []) as WalletRow[];
    setTxs(merged);
    setWallets(walletList);
    setUpdatedAt(new Date());
    setLogLoaded(true);
    writeOfflineSnapshot(userId, { transactions: merged, wallets: walletList });
    // Logging a transaction for today keeps the daily streak alive automatically.
    const today = localISODate(new Date());
    if (serverList.some((tx) => String(tx.tx_timestamp || "").slice(0, 10) === today)) {
      void autoCheckInToday();
    }
    return merged;
  }, [userId]);

  function startAdd(list: Category[]) {
    const listCats = list.length ? list : [FALLBACK_CAT];
    const first = listCats.find((c) => c.kind === "need") || listCats[0];
    setEditing(null);
    setTxType("purchase");
    setAmount("");
    setItem("");
    setKind(first.kind);
    setCategory(first.name);
    setWalletId("");
    setToWalletId("");
    setFeePct("");
    setSplits([]);
    setFormError("");
    setSheetOpen(true);
  }

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const offlineNow = typeof navigator !== "undefined" && navigator.onLine === false;
    const snap = readOfflineSnapshot(userId);

    // Normal load: show the saved local log immediately (no empty-state flash),
    // then refresh quietly in the background.
    if (snap?.profile) {
      setProfile((cur) => cur ?? snap.profile!);
      setTxs(snap.transactions || []);
      setWallets(snap.wallets || []);
      if (snap.savedAt) setUpdatedAt((cur) => cur ?? new Date(snap.savedAt!));
      setLogLoaded(true);
    }

    if (offlineNow) {
      if (wantsAddFromUrl()) {
        clearAddParam();
        startAdd(snap?.profile?.categories || []);
      }
      if (!snap?.profile) {
        setError("You're offline. Connect once to load your log — you can still add an entry and it will sync later.");
        setLogLoaded(true);
      }
      setLoading(false);
      return;
    }

    try {
      const res = await api.profile.get();
      if (!res.onboarding_complete) {
        router.replace("/onboarding");
        return;
      }
      const p = normalizeProfile(res.profile);
      setProfile(p);
      writeOfflineSnapshot(userId, { profile: p });
      // Include every monthly category even if it exists only in budgets.
      api.budgets
        .list()
        .then((rows: any) => {
          const list = Array.isArray(rows) ? rows : rows?.budgets || [];
          setBudgetCats(
            list
              .filter((b: any) => !b?.period || b.period === "monthly")
              .map((b: any) => String(b?.category || "").trim())
              .filter(Boolean)
          );
        })
        .catch(() => {});
      // Open the Add sheet as soon as the profile is ready — never wait for
      // transactions/wallets just to show the form.
      if (wantsAddFromUrl()) {
        clearAddParam();
        startAdd(p.categories || []);
      }
      setLoading(false);
      // Background: replay offline queue (if any), then load fresh entries.
      (async () => {
        let flushRes = null;
        if (readOfflineQueue(userId).length > 0) {
          flushRes = await flushOfflineQueue(userId);
        }
        if (flushRes && flushRes.remaining > 0) {
          setSyncError(flushRes.lastError || "Pending entry not synced yet.");
        } else {
          setSyncError("");
        }
        await refresh();
      })()
        .then(() => {
          setError((cur) => (/internet connection|can't reach/i.test(cur) ? "" : cur));
        })
        .catch((e: any) => {
          setError(friendlyApiError(e, "Could not refresh your log. Showing saved data."));
          setLogLoaded(true);
        });
    } catch (e: any) {
      // Network hiccup / server asleep: fall back to the saved snapshot.
      const fallback = snap ?? readOfflineSnapshot(userId);
      const message = friendlyApiError(e, "Could not load your log.");
      if (fallback?.profile) {
        setProfile(fallback.profile);
        setTxs(fallback.transactions || []);
        setWallets(fallback.wallets || []);
        setUpdatedAt(new Date(fallback.savedAt || Date.now()));
        if (wantsAddFromUrl()) {
          clearAddParam();
          startAdd(fallback.profile.categories || []);
        }
        setError(`${message} Showing saved data — new entries sync when you're back online.`);
      } else {
        setError(message);
      }
      setLogLoaded(true);
      setLoading(false);
    }
  }, [router, refresh, userId]);

  useEffect(() => {
    if (auth.ready) load();
  }, [auth.ready, load]);

  // Page-level action notes fade out after 5 seconds (sync banner has its own).
  useEffect(() => {
    if (!error || !profile) return;
    const timer = setTimeout(() => setError(""), 5000);
    return () => clearTimeout(timer);
  }, [error, profile]);

  // Mobile dock + while already on Log: open the Add sheet directly.
  useEffect(() => {
    if (!auth.ready || loading) return;
    const onAdd = () => openAdd();
    window.addEventListener("purch:add-entry", onAdd);
    return () => window.removeEventListener("purch:add-entry", onAdd);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.ready, loading, cats]);

  // Offline → online only: replay the queue + refresh quietly (no skeleton).
  useEffect(() => {
    const onSync = () => {
      setSyncError("");
      if (navigator.onLine) refresh().catch(() => {});
    };
    const onSyncStatus = (e: Event) => {
      const detail = (e as CustomEvent<{ remaining?: number; lastError?: string }>).detail || {};
      if ((detail.remaining || 0) > 0) {
        setSyncError(detail.lastError || "Pending entry not synced yet.");
      } else {
        setSyncError("");
      }
    };
    const onBackOnline = () => {
      if (typeof navigator === "undefined" || !navigator.onLine) return;
      if (!profile) {
        void load();
        return;
      }
      void (async () => {
        try {
          let flushRes = null;
          if (readOfflineQueue(userId).length > 0) flushRes = await flushOfflineQueue(userId);
          setSyncError(flushRes && flushRes.remaining > 0 ? flushRes.lastError || "Pending entry not synced yet." : "");
          await refresh();
          setError("");
        } catch (e: any) {
          setError(friendlyApiError(e, "Could not refresh your log."));
        }
      })();
    };
    window.addEventListener("purch:offline-sync", onSync);
    window.addEventListener("purch:offline-sync-status", onSyncStatus);
    window.addEventListener("online", onBackOnline);
    return () => {
      window.removeEventListener("purch:offline-sync", onSync);
      window.removeEventListener("purch:offline-sync-status", onSyncStatus);
      window.removeEventListener("online", onBackOnline);
    };
  }, [load, profile, refresh, userId]);

  function openAdd() {
    startAdd(cats);
  }

  function openEdit(tx: TransactionRow) {
    if (tx.pending) {
      if (window.confirm(`"${tx.item}" hasn't synced yet. Discard this offline entry?`)) {
        removeQueuedByTempId(userId, Number(tx.transaction_id));
        setSyncError("");
        setTxs((prev) => prev.filter((x) => x.transaction_id !== tx.transaction_id));
      }
      return;
    }
    const t = normalizeTxType(tx.transaction_type);
    setEditing(tx);
    setTxType(t);
    setAmount(String(tx.amount));
    setItem(tx.item);
    setKind(
      cats.find((c) => c.name.toLowerCase() === String(tx.category || "").toLowerCase())?.kind ||
        kindOf(profile as Profile, tx.category) ||
        "need"
    );
    setFeePct(tx.fee_pct ? String(tx.fee_pct) : "");
    setCategory(
      tx.category || (t === "transfer" ? "Transfer" : t === "received" ? INCOME_CATS[0] : t === "borrowed" ? BORROW_CATS[0] : "Other")
    );
    // Prefill the current account(s) so the edit sheet can move the entry.
    const findWalletId = (name?: string) => {
      const key = String(name || "").trim().toLowerCase();
      if (!key) return "";
      const match = wallets.find((w) => String(w.name || "").trim().toLowerCase() === key);
      return match ? String(match.id) : "";
    };
    if (t === "transfer") {
      const parts = String(tx.wallet || "").split("→");
      setWalletId(findWalletId(parts[0]));
      setToWalletId(findWalletId(parts[1]));
    } else {
      setWalletId(findWalletId(tx.wallet));
      setToWalletId("");
    }
    setSplits([]);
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

  function chooseType(next: TxType) {
    setTxType(next);
    setSplits([]);
    setToWalletId("");
    if (next === "transfer") {
      setCategory("Transfer");
      return;
    }
    setFeePct("");
    if (next === "received") {
      setCategory(INCOME_CATS[0]);
      return;
    }
    if (next === "borrowed") {
      setCategory(BORROW_CATS[0]);
      return;
    }
    // Expense / Lent / Given use the user's own categories.
    const preferredKind: CategoryKind = next === "purchase" ? kind : "giving";
    const pool = cats.filter((c) => c.kind === preferredKind);
    const pick = (pool.length ? pool : cats.length ? cats : [FALLBACK_CAT])[0];
    setKind(pool.length ? preferredKind : pick.kind);
    setCategory(pick.name);
  }

  function addSplit() {
    const used = new Set<string>([walletId, ...splits.map((s) => s.walletId)].filter(Boolean));
    const next = activeWallets.find((w) => !used.has(String(w.id)));
    if (!next) return;
    splitKeyRef.current += 1;
    setSplits((prev) => [...prev, { key: splitKeyRef.current, walletId: String(next.id), amount: "" }]);
  }

  function updateSplit(key: number, patch: Partial<SplitRow>) {
    setSplits((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  }

  function removeSplit(key: number) {
    setSplits((prev) => prev.filter((s) => s.key !== key));
  }

  const categoryOptions = useMemo(() => {
    let base: string[];
    if (txType === "transfer") base = ["Transfer"];
    else if (txType === "received") base = INCOME_CATS;
    else if (txType === "borrowed") base = BORROW_CATS;
    else {
      const filtered = cats.filter((c) => c.kind === kind).map((c) => c.name);
      base = filtered.length ? filtered : cats.map((c) => c.name);
    }
    if (category && !base.includes(category)) base = [...base, category];
    return base;
  }, [txType, kind, cats, category]);

  const isInflowTx = isInflowType(txType);
  const isTransferTx = txType === "transfer";
  const showKind = txType === "purchase" || txType === "lent" || txType === "given";
  // On edit, keep the currently linked account selectable even if archived.
  const formWallets = useMemo(() => {
    if (!editing) return activeWallets;
    const extra = wallets.filter(
      (w) =>
        !activeWallets.some((a) => a.id === w.id) &&
        (String(w.id) === walletId || String(w.id) === toWalletId)
    );
    return [...activeWallets, ...extra];
  }, [editing, activeWallets, wallets, walletId, toWalletId]);
  const activeWallet = formWallets.find((w) => String(w.id) === walletId) ?? null;
  const toWallet = formWallets.find((w) => String(w.id) === toWalletId) ?? null;
  const totalAmount = num(amount);
  const transferFeeRate = txType === "transfer" ? num(feePct) : 0;
  const transferFeeAmount = Math.round(totalAmount * transferFeeRate) / 100;
  const transferTotalDebit = Math.round((totalAmount + transferFeeAmount) * 100) / 100;
  const splitTotal = Math.round(splits.reduce((s, x) => s + num(x.amount), 0) * 100) / 100;
  const primaryRemainder = Math.round((totalAmount - splitTotal) * 100) / 100;
  const usedWalletIds = new Set<string>([walletId, ...splits.map((s) => s.walletId)].filter(Boolean));
  const canAddSplit = activeWallets.some((w) => !usedWalletIds.has(String(w.id)));

  let allocationNote = "";
  if (isInflowTx && splits.length > 0) {
    if (primaryRemainder < -0.004) {
      allocationNote = `Splits are ${peso(-primaryRemainder, 2)} more than the total.`;
    } else if (activeWallet) {
      allocationNote =
        primaryRemainder > 0.004
          ? `${activeWallet.name} gets ${peso(primaryRemainder, 2)} after splits.`
          : `Splits cover the full ${peso(totalAmount, 2)}.`;
    } else if (Math.abs(primaryRemainder) <= 0.004) {
      allocationNote = `Fully split across ${splits.length} wallet${splits.length === 1 ? "" : "s"}.`;
    } else if (totalAmount > 0) {
      allocationNote = `Pick a primary account for the remaining ${peso(Math.max(0, primaryRemainder), 2)}, or split it too.`;
    }
  }

  async function save() {
    const amt = num(amount);
    let name = item.trim();
    if (!(amt > 0)) return setFormError("Enter an amount greater than zero.");
    if (txType !== "transfer" && !name) return setFormError("Add a short description.");
    if (txType !== "transfer" && !category) return setFormError("Pick a category.");
    if (!online && editing?.transaction_id != null) {
      return setFormError("You're offline. Editing or deleting existing entries needs a connection — you can still add a new transaction.");
    }

    if (txType === "transfer") {
      if (!walletId || !toWalletId) return setFormError("Pick the account to move money from and to.");
      if (walletId === toWalletId) return setFormError("Pick two different accounts for a transfer.");
      const src = formWallets.find((w) => String(w.id) === walletId);
      const dst = formWallets.find((w) => String(w.id) === toWalletId);
      const feeRate = num(feePct);
      if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate > 100) {
        return setFormError("Transfer fee % must be between 0 and 100.");
      }
      const feeAmt = Math.round(amt * feeRate) / 100;
      const totalDebit = Math.round((amt + feeAmt) * 100) / 100;
      // On edit the backend reverses the old transfer before checking funds;
      // only pre-check on a new online transfer where balances are final.
      if (online && !editing && src && num(src.balance) + 0.005 < totalDebit) {
        return setFormError(
          `${src.name} only has ${peso(num(src.balance), 2)}. Can't move ${peso(amt, 2)}${feeAmt > 0 ? ` + ${peso(feeAmt, 2)} fee` : ""}.`
        );
      }
      if (!name && dst) name = `Transfer to ${dst.name}`;
    }

    let allocations: { wallet_id: number; amount: number }[] | undefined;
    if (isInflowType(txType) && splits.length > 0) {
      const seen = new Set<string>();
      if (walletId) seen.add(walletId);
      let allocTotal = 0;
      const alloc: { wallet_id: number; amount: number }[] = [];
      for (const s of splits) {
        if (!s.walletId) return setFormError("Pick an account for each split.");
        if (seen.has(s.walletId)) return setFormError("Each account can only appear once.");
        seen.add(s.walletId);
        const a = num(s.amount);
        if (!(a > 0)) return setFormError("Enter an amount greater than zero for each split.");
        const a2 = Math.round(a * 100) / 100;
        allocTotal += a2;
        alloc.push({ wallet_id: Number(s.walletId), amount: a2 });
      }
      allocTotal = Math.round(allocTotal * 100) / 100;
      if (allocTotal > amt + 0.004) return setFormError("Split amounts are more than the total.");
      if (!walletId && Math.abs(allocTotal - amt) > 0.005) {
        return setFormError("Pick a primary account for the remainder, or split the full amount.");
      }
      const remainder = Math.round((amt - allocTotal) * 100) / 100;
      if (walletId && remainder > 0.004) alloc.unshift({ wallet_id: Number(walletId), amount: remainder });
      if (alloc.length === 0) return setFormError("Enter a split amount first.");
      allocations = alloc;
    }

    const createBody: QueuedTxBody =
      txType === "transfer"
        ? {
            item: name,
            amount: amt,
            category: "Transfer",
            transaction_type: "transfer",
            wallet_id: Number(walletId),
            to_wallet_id: Number(toWalletId),
            fee_pct: num(feePct),
          }
        : {
            item: name,
            amount: amt,
            category,
            transaction_type: txType,
            wallet_id: walletId ? Number(walletId) : null,
            splits: allocations,
          };

    // Offline manual logging: save locally now, replay through the API when
    // the connection returns. Editing/deleting existing rows stays online-only.
    if (!online) {
      const tempId = nextTempTransactionId();
      let walletLabel = "";
      if (txType === "transfer") {
        const from = formWallets.find((w) => String(w.id) === walletId);
        const to = formWallets.find((w) => String(w.id) === toWalletId);
        walletLabel = `${from?.name || "From"} → ${to?.name || "To"}`;
      } else if (allocations && allocations.length > 1) {
        const names = allocations
          .map((a) => wallets.find((w) => Number(w.id) === Number(a.wallet_id))?.name)
          .filter(Boolean)
          .join(", ");
        walletLabel = `Split: ${names}`;
      } else if (walletId) {
        walletLabel = activeWallet?.name || wallets.find((w) => String(w.id) === walletId)?.name || "";
      }
      const tempTx: TransactionRow = {
        transaction_id: tempId,
        item: name,
        amount: amt,
        category: txType === "transfer" ? "Transfer" : category,
        transaction_type: txType,
        wallet: walletLabel,
        fee_pct: txType === "transfer" ? num(feePct) : 0,
        tx_timestamp: localTimestamp(),
        pending: true,
      };
      queueOfflineCreate(userId, createBody, tempTx);
      if (profile) writeOfflineSnapshot(userId, { profile });
      setSyncError("");
      setTxs((prev) => [tempTx, ...prev]);
      setSheetOpen(false);
      return;
    }

    setSaving(true);
    setFormError("");
    try {
      if (editing?.transaction_id != null) {
        const editCategory = txType === "transfer" ? editing.category || "Transfer" : category;
        if (txType === "transfer") {
          await api.transactions.update(editing.transaction_id, {
            item: name || editing.item,
            amount: amt,
            category: editCategory,
            wallet_id: Number(walletId),
            to_wallet_id: Number(toWalletId),
            fee_pct: num(feePct),
          });
        } else {
          await api.transactions.update(editing.transaction_id, {
            item: name || editing.item,
            amount: amt,
            category: editCategory,
            wallet_id: walletId ? Number(walletId) : 0,
          });
        }
      } else {
        await api.transactions.create(createBody);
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
    if (!online) return setFormError("You're offline. Deleting entries needs a connection — tap a pending offline entry to discard it.");
    if (!window.confirm("Delete this transaction? Any linked account balance will be corrected.")) return;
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

  async function retrySync() {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setSyncError("You're offline. Pending entries sync when you're back online.");
      return;
    }
    setSyncing(true);
    setSyncError("");
    try {
      const res = await flushOfflineQueue(userId);
      await refresh();
      if (res.remaining > 0) {
        setSyncError(res.lastError || "Still pending. Check your connection and try again.");
      }
    } catch (e: any) {
      setSyncError(friendlyApiError(e, "Could not sync pending entries."));
    } finally {
      setSyncing(false);
    }
  }

  const pendingCount = txs.filter((t) => t.pending).length;

  if (!auth.ready || loading) {
    return (
      <PageShell active="/log">
        <PageSkeleton />
      </PageShell>
    );
  }

  const saveLabel = saving
    ? "Saving…"
    : editing
      ? "Save changes"
      : txType === "transfer"
        ? "Save transfer"
        : txType === "received"
          ? "Save income"
          : txType === "purchase"
            ? "Save expense"
            : "Save entry";

  return (
    <PageShell active="/log">
      <div className="m-page">
        <div className="flex items-end justify-between pt-2">
          <div>
            <div className="text-[12px] font-medium uppercase tracking-[0.1em] text-[color:var(--purch-taupe)]">Everything you logged</div>
            <h1 className="m-0 mt-1 text-[30px] font-semibold tracking-tight">Logs</h1>
            <div className="mt-1 text-[13px] text-[#63636f]">
              {updatedAt ? `Last updated ${updatedAt.toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" })}` : "Updating…"}
            </div>
          </div>
          <button type="button" onClick={openAdd} className="rounded-full bg-[color:var(--purch-ink)] px-4 py-2 text-[13px] font-semibold text-white">+ Add</button>
        </div>

        {error && <div className="mt-5 rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] leading-relaxed text-[#dc2626]">{error}</div>}

        {pendingCount > 0 && (
          <div className="mt-4 flex items-start justify-between gap-3 rounded-2xl bg-[#fff8ec] px-3.5 py-3 text-[12.5px] leading-relaxed text-[#92400e]">
            <div className="min-w-0">
              <div className="font-semibold">
                {pendingCount} {pendingCount === 1 ? "entry is" : "entries are"} waiting to sync
              </div>
              <div className="mt-0.5">
                {!online
                  ? "You're offline. Saved on this device and will sync when you're back online."
                  : syncError || "Syncing automatically…"}
              </div>
            </div>
            {online && (
              <button
                type="button"
                onClick={() => { void retrySync(); }}
                disabled={syncing}
                className="shrink-0 rounded-full bg-[#181925] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-40"
              >
                {syncing ? "Syncing…" : "Retry Sync"}
              </button>
            )}
          </div>
        )}

        {!logLoaded ? (
          <div className="mt-6 flex flex-col gap-5" aria-label="Loading transactions">
            <div>
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="h-4 w-20 animate-pulse rounded-full bg-[#e8e8ee]" />
                <span className="h-3 w-32 animate-pulse rounded-full bg-[#ececf1]" />
              </div>
              <div className="m-card px-4 py-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex-1">
                    <div className="h-4 w-2/3 animate-pulse rounded-full bg-[#e2e2e9]" />
                    <div className="mt-2 h-3 w-1/2 animate-pulse rounded-full bg-[#ececf1]" />
                  </div>
                  <div className="h-4 w-16 animate-pulse rounded-full bg-[#e2e2e9]" />
                </div>
                <div className="mt-4 flex items-center justify-between gap-3">
                  <div className="flex-1">
                    <div className="h-4 w-1/2 animate-pulse rounded-full bg-[#e2e2e9]" />
                    <div className="mt-2 h-3 w-2/5 animate-pulse rounded-full bg-[#ececf1]" />
                  </div>
                  <div className="h-4 w-14 animate-pulse rounded-full bg-[#e2e2e9]" />
                </div>
              </div>
            </div>
          </div>
        ) : txs.length === 0 ? (
          <div className="m-card mt-6 p-5 text-[14px] leading-relaxed text-[color:var(--purch-muted-ink)]">
            No transactions yet. Tap <span className="font-semibold text-[color:var(--purch-ink)]">+ Add</span> or the + button in the dock, or type “coffee 150 gcash” in Chat.
          </div>
        ) : (
          <div className="mt-6 flex flex-col gap-5">
            {dayGroups.map((g) => (
              <section key={g.key}>
                <div className="mb-2 flex items-baseline justify-between gap-2 px-1">
                  <h2 className="m-0 shrink-0 text-[14px] font-semibold tracking-[-0.01em] text-[color:var(--purch-ink)]">{g.label}</h2>
                  <span className="text-right text-[12px] tabular-nums text-[color:var(--purch-taupe)]">{g.summary}</span>
                </div>
                <div className="m-card px-2">
                  {g.rows.map((tx) => {
                    const t = normalizeTxType(tx.transaction_type);
                    const accent = walletColor(tx.wallet);
                    const isTransfer = t === "transfer";
                    const inflow = isInflowType(t);
                    const outflow = isOutflowType(t);
                    const pending = !!tx.pending;
                    const prefix =
                      t === "received" ? "Income · " : t === "borrowed" ? "Borrowed · " : t === "given" ? "Given · " : t === "lent" ? "Lent · " : "";
                    const amountText = `${inflow ? "+" : outflow ? "−" : ""}${peso(tx.amount, 2)}`;
                    const barColor = pending ? "#d97706" : accent ?? (isTransfer ? "#c7b8ff" : "transparent");
                    const amountClass = pending
                      ? "text-[#92400e]"
                      : inflow
                        ? "text-[#15803d]"
                        : isTransfer
                          ? "text-[#5b4bc4]"
                          : "text-[color:var(--purch-ink)]";
                    return (
                      <button key={tx.transaction_id ?? `${tx.item}-${tx.tx_timestamp}`} type="button" onClick={() => openEdit(tx)} className="m-row w-full bg-transparent text-left">
                        <span aria-hidden="true" className="h-8 w-[3px] shrink-0 rounded-full" style={{ background: barColor }} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 text-[14px] font-medium text-[color:var(--purch-ink)]">
                            <span className="truncate">{tx.item}</span>
                            {pending && (
                              <span className="shrink-0 rounded-full bg-[#fef3c7] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-[#92400e]">
                                Pending sync
                              </span>
                            )}
                          </span>
                          <span className="block truncate text-[12px] text-[color:var(--purch-taupe)]">
                            {prefix}{tx.category}
                            {tx.wallet ? (
                              <>
                                {" · "}
                                <span className="inline-block h-1.5 w-1.5 translate-y-[-1px] rounded-full" style={{ background: accent ?? "#b8b8c2" }} aria-hidden="true" />
                                {" "}{tx.wallet}
                              </>
                            ) : null}
                            {" · "}{fmtTime(tx.tx_timestamp)}
                          </span>
                        </span>
                        <span className={`text-[14px] font-semibold tabular-nums ${amountClass}`}>{amountText}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      {sheetOpen && (
        <div className="m-sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeSheet(); }}>
          <div className="m-sheet" role="dialog" aria-modal="true" aria-label={editing ? "Edit transaction" : "Add transaction"}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 flex items-center gap-2 text-[20px] font-semibold tracking-tight">
                {editing ? "Edit transaction" : "Add transaction"}
                {editing && (
                  <span className="rounded-full bg-[#f0f0f3] px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5f5f6e]">
                    {TX_LABEL[txType]}
                  </span>
                )}
              </h2>
              <button type="button" onClick={closeSheet} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#f0f0f3]" aria-label="Close"><X size={18} /></button>
            </div>

            <div className="mt-4 flex flex-col gap-3">
              {!online && (
                <div className="rounded-xl bg-[#fff8ec] px-3 py-2 text-[12.5px] leading-relaxed text-[#92400e]">
                  You&apos;re offline. New entries are saved on this device and sync automatically when you&apos;re back
                  online. AI chat is paused.
                </div>
              )}
              {!editing && (
                <div>
                  <div className="mb-1.5 text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Type</div>
                  <div className="flex flex-wrap gap-1.5">
                    {TX_TYPES.map((t) => (
                      <button key={t} type="button" className="m-chip !px-3.5 !py-2" data-on={txType === t} onClick={() => chooseType(t)}>
                        {TX_LABEL[t]}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">
                  {isTransferTx ? "Amount to move (₱)" : "Amount (₱)"}
                </span>
                <input className="m-input text-[24px] font-semibold" type="number" inputMode="decimal" min={0} step="any" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
              </label>

              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">
                  {isTransferTx ? "Note (optional)" : isInflowTx ? "Source / description" : "What was it for?"}
                </span>
                <input
                  className="m-input"
                  value={item}
                  maxLength={80}
                  placeholder={
                    isTransferTx
                      ? "e.g. Move to savings"
                      : txType === "received"
                        ? "e.g. December salary"
                        : txType === "borrowed"
                          ? "e.g. Loan from Maya"
                          : txType === "lent"
                            ? "e.g. Lent to Maria"
                            : txType === "given"
                              ? "e.g. Help for mom"
                              : "e.g. Coffee, jeepney fare"
                  }
                  onChange={(e) => setItem(e.target.value)}
                  enterKeyHint="done"
                />
              </label>

              {!isTransferTx && (
                <>
                  {showKind && (
                    <div>
                      <div className="mb-1.5 text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Kind</div>
                      <div className="flex flex-wrap gap-2">
                        {KINDS.map((k) => (
                          <button key={k} type="button" className="m-chip" data-on={kind === k} onClick={() => chooseKind(k)}>{KIND_LABEL[k]}</button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="mb-1.5 text-[13px] font-medium text-[color:var(--purch-muted-ink)]">Category</div>
                    <div className="flex flex-wrap gap-2">
                      {categoryOptions.map((c) => (
                        <button key={c} type="button" className="m-chip" data-on={category === c} onClick={() => setCategory(c)}>{c}</button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* Transfer: From → To (new or edit) */}
              {isTransferTx && (
                <>
                  <label className="block">
                    <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">From</span>
                    <select
                      className="m-input"
                      value={walletId}
                      onChange={(e) => {
                        const v = e.target.value;
                        setWalletId(v);
                        if (v && toWalletId === v) setToWalletId("");
                      }}
                    >
                      <option value="">Pick an account</option>
                      {formWallets.map((w) => (
                        <option key={w.id} value={w.id}>{w.name} — {peso(Number(w.balance), 2)}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">To</span>
                    <select className="m-input" value={toWalletId} onChange={(e) => setToWalletId(e.target.value)}>
                      <option value="">Pick an account</option>
                      {formWallets.filter((w) => String(w.id) !== walletId).map((w) => (
                        <option key={w.id} value={w.id}>{w.name} — {peso(Number(w.balance), 2)}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">
                      Transfer fee (%) <span className="font-normal text-[#8a8a96]">optional</span>
                    </span>
                    <input
                      className="m-input"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={100}
                      step="0.01"
                      placeholder="e.g. 1"
                      value={feePct}
                      onChange={(e) => setFeePct(e.target.value)}
                    />
                  </label>
                  {activeWallet && toWallet ? (
                    <span className="block text-[12px] text-[color:var(--purch-taupe)]">
                      {transferFeeAmount > 0
                        ? `Fee ${transferFeeRate}% = ${peso(transferFeeAmount, 2)}. ${activeWallet.name} loses ${peso(transferTotalDebit, 2)}; ${toWallet.name} gets ${peso(totalAmount, 2)}.`
                        : `Moves ${peso(totalAmount, 2)} from ${activeWallet.name} to ${toWallet.name}. Both balances update; not counted as spending.`}
                      {editing ? " Old accounts are corrected automatically." : ""}
                    </span>
                  ) : formWallets.length < 2 ? (
                    <span className="block text-[12px] text-[color:var(--purch-taupe)]">Add at least two accounts in Accounts to log a transfer.</span>
                  ) : null}
                </>
              )}

              {/* Outflow: paid from / linked account */}
              {isOutflowType(txType) && (
                <label className="block">
                  <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">
                    {editing ? "Account" : "Paid from (optional)"}
                  </span>
                  <select className="m-input" value={walletId} onChange={(e) => setWalletId(e.target.value)}>
                    <option value="">No account (just track it)</option>
                    {formWallets.map((w) => (
                      <option key={w.id} value={w.id}>{w.name} — {peso(Number(w.balance), 2)}</option>
                    ))}
                  </select>
                  {editing ? (
                    <span className="mt-1 block text-[12px] text-[color:var(--purch-taupe)]">
                      {activeWallet
                        ? `Linked to ${activeWallet.name}. Changing this moves the entry and corrects both account balances.`
                        : "No account linked. Picking one applies this entry's balance effect there."}
                    </span>
                  ) : activeWallet ? (
                    <span className="mt-1 block text-[12px] text-[color:var(--purch-taupe)]">
                      Saving will subtract {peso(totalAmount, 2)} from {activeWallet.name}.
                    </span>
                  ) : null}
                </label>
              )}

              {/* Inflow: deposit to / linked account + optional split (new only) */}
              {isInflowTx && (
                <>
                  <label className="block">
                    <span className="mb-1.5 block text-[13px] font-medium text-[color:var(--purch-muted-ink)]">
                      {editing ? "Account" : "Deposit to (optional)"}
                    </span>
                    <select
                      className="m-input"
                      value={walletId}
                      onChange={(e) => {
                        const v = e.target.value;
                        setWalletId(v);
                        if (v) setSplits((prev) => prev.filter((s) => s.walletId !== v));
                      }}
                    >
                      <option value="">{editing ? "No account (just track it)" : "No primary account"}</option>
                      {formWallets.map((w) => (
                        <option key={w.id} value={w.id}>{w.name} — {peso(Number(w.balance), 2)}</option>
                      ))}
                    </select>
                    {editing ? (
                      <span className="mt-1 block text-[12px] text-[color:var(--purch-taupe)]">
                        {activeWallet
                          ? `Linked to ${activeWallet.name}. Changing this moves the entry and corrects both account balances.`
                          : "No account linked. Picking one adds this entry's amount to that account."}
                      </span>
                    ) : activeWallet ? (
                      <span className="mt-1 block text-[12px] text-[color:var(--purch-taupe)]">
                        Adds {splits.length > 0 ? "what remains" : peso(totalAmount, 2)} to {activeWallet.name}.
                      </span>
                    ) : null}
                  </label>

                  {!editing && (activeWallets.length > 0 ? (
                    <div className="rounded-2xl border border-[#e8e8ee] bg-[#fafafa] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-medium text-[color:var(--purch-muted-ink)]">
                          Split to other wallets <span className="font-normal text-[#7a7a87]">(optional)</span>
                        </span>
                        <button
                          type="button"
                          onClick={addSplit}
                          disabled={!canAddSplit}
                          className="shrink-0 text-[12.5px] font-semibold text-[#5b4bc4] disabled:opacity-40"
                        >
                          + Add wallet
                        </button>
                      </div>

                      {splits.length === 0 ? (
                        <p className="m-0 mt-1.5 text-[12px] leading-relaxed text-[#7a7a87]">
                          Send part of this {txType === "borrowed" ? "money" : "income"} straight to another bank or wallet — each one gets its own record and balance update.
                        </p>
                      ) : (
                        <div className="mt-2.5 flex flex-col gap-2">
                          {splits.map((s) => (
                            <div key={s.key} className="flex w-full min-w-0 items-center gap-2">
                              <select
                                className="m-input min-w-0 flex-1 !py-2"
                                style={{ flex: "1 1 0%", width: "auto", minWidth: 0 }}
                                value={s.walletId}
                                aria-label="Split wallet"
                                onChange={(e) => updateSplit(s.key, { walletId: e.target.value })}
                              >
                                <option value="">Pick a wallet</option>
                                {activeWallets.map((w) => (
                                  <option key={w.id} value={w.id}>{w.name}</option>
                                ))}
                              </select>
                              <input
                                className="m-input shrink-0 !py-2 text-right"
                                style={{ width: 92, flex: "0 0 92px", minWidth: 0 }}
                                type="number"
                                inputMode="decimal"
                                min={0}
                                step="any"
                                placeholder="₱0"
                                aria-label="Split amount"
                                value={s.amount}
                                onChange={(e) => updateSplit(s.key, { amount: e.target.value })}
                              />
                              <button
                                type="button"
                                onClick={() => removeSplit(s.key)}
                                aria-label="Remove split"
                                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#f0f0f3] text-[#5f5f6e]"
                              >
                                <X size={15} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {allocationNote && (
                        <div
                          className="mt-2 text-[12px] leading-relaxed"
                          style={{ color: allocationNote.includes("more than") ? "#b91c1c" : "#5f5f6e" }}
                        >
                          {allocationNote}
                        </div>
                      )}
                    </div>
                  ) : (
                    <span className="block text-[12px] text-[color:var(--purch-taupe)]">
                      Add an account in Accounts first if you want this to update a wallet balance or split across wallets.
                    </span>
                  ))}
                </>
              )}

              {editing && isInflowTx && (
                <p className="m-0 text-[12px] text-[color:var(--purch-taupe)]">
                  Tip: split income entries show as separate records per wallet — edit or delete each one on its own.
                </p>
              )}

              {formError && <div className="rounded-xl bg-[#fef2f2] px-3 py-2 text-[13px] text-[#dc2626]">{formError}</div>}

              <div className="mt-1 flex gap-3">
                {editing && (
                  <button type="button" className="m-btn m-btn-ghost !w-auto px-5 text-[#c2410c]" disabled={saving} onClick={remove}>Delete</button>
                )}
                <button type="button" className="m-btn" disabled={saving} onClick={save}>{saveLabel}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </PageShell>
  );
}

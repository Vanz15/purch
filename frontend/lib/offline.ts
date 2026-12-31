"use client";

import type { TransactionRow, WalletRow } from "@/lib/api";
import type { Profile } from "@/lib/profile";

/** Local snapshot + sync queue for manual Log entries created while offline. */

export interface OfflineSnapshot {
  profile?: Profile;
  transactions?: TransactionRow[];
  wallets?: WalletRow[];
  savedAt?: number;
}

export interface QueuedTxBody {
  item: string;
  amount: number;
  category: string;
  transaction_type?: string;
  wallet_id?: number | null;
  to_wallet_id?: number | null;
  splits?: { wallet_id: number; amount: number }[];
  fee_pct?: number;
  tx_date?: string;
}

export interface QueuedCreate {
  queueId: string;
  tempId: number;
  createdAt: number;
  body: QueuedTxBody;
  tempTx: TransactionRow;
  attempts?: number;
  lastError?: string;
}

export interface FlushResult {
  synced: number;
  remaining: number;
  lastError?: string;
}

export interface OfflineSyncStatus {
  syncing: boolean;
  pending: number;
  synced: number;
  remaining: number;
  lastError?: string;
  updatedAt: number;
}

const SNAP_PREFIX = "purch:offline:snapshot:v1:";
const QUEUE_PREFIX = "purch:offline:queue:v1:";
const statusByUid = new Map<string, OfflineSyncStatus>();
const statusListeners = new Map<string, Set<(status: OfflineSyncStatus) => void>>();
const activeSyncStops = new Map<string, () => void>();

function emitStatus(uid: string, patch: Partial<OfflineSyncStatus>) {
  if (!uid) return;
  const current = statusByUid.get(uid) || { syncing: false, pending: 0, synced: 0, remaining: 0, updatedAt: 0 };
  const next = { ...current, ...patch, updatedAt: Date.now() };
  statusByUid.set(uid, next);
  for (const listener of statusListeners.get(uid) || []) listener(next);
}

export function getOfflineStatus(uid: string): OfflineSyncStatus {
  const current = statusByUid.get(uid);
  if (current) return current;
  const pending = readOfflineQueue(uid).length;
  return { syncing: false, pending, synced: 0, remaining: pending, updatedAt: 0 };
}

export function subscribeOffline(uid: string, listener: (status: OfflineSyncStatus) => void): () => void {
  if (!uid) return () => {};
  let set = statusListeners.get(uid);
  if (!set) {
    set = new Set();
    statusListeners.set(uid, set);
  }
  set.add(listener);
  listener(getOfflineStatus(uid));
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) statusListeners.delete(uid);
  };
}

/** Pending rows merged ahead of server rows for Log's optimistic view. */
export function mergePendingTransactions(uid: string, serverList: TransactionRow[]): TransactionRow[] {
  return [...readOfflineQueue(uid).map((q) => q.tempTx), ...serverList];
}

const snapKey = (uid: string) => `${SNAP_PREFIX}${uid}`;
const queueKey = (uid: string) => `${QUEUE_PREFIX}${uid}`;

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or private mode — offline cache is best effort */
  }
}

export function readOfflineSnapshot(uid: string): OfflineSnapshot | null {
  if (!uid) return null;
  return readJson<OfflineSnapshot | null>(snapKey(uid), null);
}

export function writeOfflineSnapshot(uid: string, patch: Partial<OfflineSnapshot>): OfflineSnapshot | null {
  if (!uid) return null;
  const current = readOfflineSnapshot(uid) || {};
  const next: OfflineSnapshot = { ...current, ...patch, savedAt: Date.now() };
  writeJson(snapKey(uid), next);
  return next;
}

export function readOfflineQueue(uid: string): QueuedCreate[] {
  if (!uid) return [];
  const list = readJson<QueuedCreate[]>(queueKey(uid), []);
  return Array.isArray(list) ? list : [];
}

function writeOfflineQueue(uid: string, queue: QueuedCreate[]): void {
  writeJson(queueKey(uid), queue);
}

export function nextTempTransactionId(): number {
  return -(Date.now() * 1000 + Math.floor(Math.random() * 1000));
}

export function localTimestamp(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Persist a pending manual Log entry and show it immediately in the snapshot. */
export function queueOfflineCreate(uid: string, body: QueuedTxBody, tempTx: TransactionRow): QueuedCreate | null {
  if (!uid) return null;
  const item: QueuedCreate = {
    queueId: `q_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
    tempId: Number(tempTx.transaction_id),
    createdAt: Date.now(),
    body,
    tempTx,
  };
  const queue = [...readOfflineQueue(uid), item];
  writeOfflineQueue(uid, queue);
  const snap = readOfflineSnapshot(uid) || {};
  writeOfflineSnapshot(uid, { transactions: [tempTx, ...(snap.transactions || [])] });
  emitStatus(uid, { pending: queue.length, remaining: queue.length });
  return item;
}

/** Remove one queued entry (e.g. user discards a pending row before sync). */
export function removeQueuedByTempId(uid: string, tempId: number): void {
  if (!uid) return;
  const queue = readOfflineQueue(uid).filter((q) => q.tempId !== tempId);
  writeOfflineQueue(uid, queue);
  const snap = readOfflineSnapshot(uid);
  if (snap) {
    writeOfflineSnapshot(uid, { transactions: (snap.transactions || []).filter((t) => t.transaction_id !== tempId) });
  }
  emitStatus(uid, { pending: queue.length, remaining: queue.length, lastError: undefined });
}

/**
 * Replay queued creates oldest-first through the normal API. Stops on the
 * first error so later entries are not reordered relative to it. Returns how
 * many synced and how many (if any) remain queued.
 */
function syncErrorMessage(e: unknown): string {
  const raw = String((e as { message?: unknown } | null)?.message || e || "").trim();
  if (raw === "AUTH_REQUIRED" || /failed: 401\b/.test(raw)) {
    return "Session expired. Sign out and sign in again to sync.";
  }
  if (/abort|failed to fetch|load failed|networkerror|network request failed|timed out|timeout/i.test(raw)) {
    return "Connection problem. It will retry automatically.";
  }
  return raw.replace(/^API \/api\/transactions failed: \d+:\s*/, "") || "Sync failed. Tap Retry Sync.";
}

function markQueueError(uid: string, queueId: string, message: string): void {
  const next = readOfflineQueue(uid).map((q) =>
    q.queueId === queueId ? { ...q, attempts: (q.attempts || 0) + 1, lastError: message } : q
  );
  writeOfflineQueue(uid, next);
}

const flushing = new Map<string, Promise<FlushResult>>();

export function flushOfflineQueue(uid: string): Promise<FlushResult> {
  if (!uid || typeof navigator === "undefined" || !navigator.onLine) {
    return Promise.resolve({ synced: 0, remaining: readOfflineQueue(uid).length });
  }
  const inFlight = flushing.get(uid);
  if (inFlight) return inFlight;
  emitStatus(uid, { syncing: true, pending: readOfflineQueue(uid).length });
  const job = (async (): Promise<FlushResult> => {
    let queue = readOfflineQueue(uid);
    if (queue.length === 0) return { synced: 0, remaining: 0 };
    let synced = 0;
    let lastError: string | undefined;
    for (const item of [...queue]) {
      try {
        const { api } = await import("@/lib/api");
        await api.transactions.create(item.body);
      } catch (e) {
        lastError = syncErrorMessage(e);
        markQueueError(uid, item.queueId, lastError);
        break;
      }
      queue = readOfflineQueue(uid).filter((q) => q.queueId !== item.queueId);
      writeOfflineQueue(uid, queue);
      const snap = readOfflineSnapshot(uid);
      if (snap) {
        writeOfflineSnapshot(uid, {
          transactions: (snap.transactions || []).filter((t) => t.transaction_id !== item.tempId),
        });
      }
      synced += 1;
    }
    return { synced, remaining: readOfflineQueue(uid).length, lastError };
  })().finally(() => {
    flushing.delete(uid);
  });
  flushing.set(uid, job);
  return job.then((res) => {
    const prev = getOfflineStatus(uid);
    emitStatus(uid, {
      syncing: false,
      pending: res.remaining,
      remaining: res.remaining,
      synced: prev.synced + res.synced,
      lastError: res.lastError,
    });
    return res;
  });
}

/** Explicit retry from Log; still goes through the one offline module. */
export function syncOfflineNow(uid: string): Promise<FlushResult> {
  return flushOfflineQueue(uid);
}

/** Start the one background sync loop for a signed-in account. */
export function startOfflineSync(uid: string): () => void {
  if (!uid) return () => {};
  const existing = activeSyncStops.get(uid);
  if (existing) return existing;
  let alive = true;
  const run = () => {
    if (!alive || typeof navigator === "undefined" || navigator.onLine === false) return;
    if (readOfflineQueue(uid).length === 0) return;
    void flushOfflineQueue(uid);
  };
  const onVisible = () => {
    if (document.visibilityState === "visible") run();
  };
  run();
  const timer = window.setInterval(run, 5000);
  window.addEventListener("online", run);
  window.addEventListener("focus", run);
  window.addEventListener("pageshow", run);
  document.addEventListener("visibilitychange", onVisible);
  const stop = () => {
    alive = false;
    window.clearInterval(timer);
    window.removeEventListener("online", run);
    window.removeEventListener("focus", run);
    window.removeEventListener("pageshow", run);
    document.removeEventListener("visibilitychange", onVisible);
    activeSyncStops.delete(uid);
  };
  activeSyncStops.set(uid, stop);
  return stop;
}

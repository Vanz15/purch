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
  tx_date?: string;
}

export interface QueuedCreate {
  queueId: string;
  tempId: number;
  createdAt: number;
  body: QueuedTxBody;
  tempTx: TransactionRow;
}

const SNAP_PREFIX = "purch:offline:snapshot:v1:";
const QUEUE_PREFIX = "purch:offline:queue:v1:";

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
  writeOfflineQueue(uid, [...readOfflineQueue(uid), item]);
  const snap = readOfflineSnapshot(uid) || {};
  writeOfflineSnapshot(uid, { transactions: [tempTx, ...(snap.transactions || [])] });
  return item;
}

/** Remove one queued entry (e.g. user discards a pending row before sync). */
export function removeQueuedByTempId(uid: string, tempId: number): void {
  if (!uid) return;
  writeOfflineQueue(uid, readOfflineQueue(uid).filter((q) => q.tempId !== tempId));
  const snap = readOfflineSnapshot(uid);
  if (snap) {
    writeOfflineSnapshot(uid, { transactions: (snap.transactions || []).filter((t) => t.transaction_id !== tempId) });
  }
}

/**
 * Replay queued creates oldest-first through the normal API. Stops on the
 * first error so later entries are not reordered relative to it. Returns how
 * many synced and how many (if any) remain queued.
 */
const flushing = new Map<string, Promise<{ synced: number; remaining: number }>>();

export function flushOfflineQueue(uid: string): Promise<{ synced: number; remaining: number }> {
  if (!uid || typeof navigator === "undefined" || !navigator.onLine) {
    return Promise.resolve({ synced: 0, remaining: readOfflineQueue(uid).length });
  }
  const inFlight = flushing.get(uid);
  if (inFlight) return inFlight;
  const job = (async () => {
    let queue = readOfflineQueue(uid);
    if (queue.length === 0) return { synced: 0, remaining: 0 };
    let synced = 0;
    for (const item of [...queue]) {
      try {
        const { api } = await import("@/lib/api");
        await api.transactions.create(item.body);
      } catch {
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
    return { synced, remaining: readOfflineQueue(uid).length };
  })().finally(() => {
    flushing.delete(uid);
  });
  flushing.set(uid, job);
  return job;
}

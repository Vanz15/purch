"use client";

import { useEffect, useRef } from "react";
import { useAuthGuard } from "@/lib/useAuth";
import { flushOfflineQueue, readOfflineQueue } from "@/lib/offline";

/**
 * Replays offline-created Log entries whenever the account is online and the
 * app is open. Rendered by PageShell so pending entries sync from any screen.
 */
export function OfflineSync() {
  const auth = useAuthGuard();
  const busy = useRef(false);

  useEffect(() => {
    if (!auth.ready || !auth.userId) return;
    let alive = true;
    async function run() {
      if (!alive || busy.current || typeof navigator === "undefined" || !navigator.onLine) return;
      const uid = auth.userId;
      if (readOfflineQueue(uid).length === 0) return;
      busy.current = true;
      try {
        const res = await flushOfflineQueue(uid);
        if (!alive) return;
        if (res.synced > 0) {
          window.dispatchEvent(new CustomEvent("purch:offline-sync", { detail: res }));
        }
      } finally {
        busy.current = false;
      }
    }
    void run();
    window.addEventListener("online", run);
    return () => {
      alive = false;
      window.removeEventListener("online", run);
    };
  }, [auth.ready, auth.userId]);

  return null;
}

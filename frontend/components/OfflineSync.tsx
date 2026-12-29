"use client";

import { useEffect, useRef } from "react";
import { useAuthGuard } from "@/lib/useAuth";
import { flushOfflineQueue, readOfflineQueue } from "@/lib/offline";

/**
 * Replays offline-created Log entries whenever the account is online and the
 * app is open. Rendered by PageShell so pending entries sync from any screen.
 *
 * iOS PWAs do not always fire the `online` event when connectivity returns,
 * so this also retries on focus/visibility and on a light 5s timer while a
 * queue exists (localStorage read only; no network when the queue is empty).
 */
export function OfflineSync() {
  const auth = useAuthGuard();
  const busy = useRef(false);

  useEffect(() => {
    if (!auth.ready || !auth.userId) return;
    const uid = auth.userId;
    let alive = true;

    async function run() {
      if (!alive || busy.current) return;
      if (typeof navigator === "undefined" || navigator.onLine === false) return;
      if (readOfflineQueue(uid).length === 0) return;
      busy.current = true;
      try {
        const res = await flushOfflineQueue(uid);
        if (!alive) return;
        if (res.synced > 0) {
          window.dispatchEvent(new CustomEvent("purch:offline-sync", { detail: res }));
        } else if (res.remaining > 0) {
          window.dispatchEvent(new CustomEvent("purch:offline-sync-status", { detail: res }));
        }
      } finally {
        busy.current = false;
      }
    }

    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };

    void run();
    const timer = window.setInterval(() => { void run(); }, 5000);
    window.addEventListener("online", run);
    window.addEventListener("focus", run);
    window.addEventListener("pageshow", run);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("online", run);
      window.removeEventListener("focus", run);
      window.removeEventListener("pageshow", run);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [auth.ready, auth.userId]);

  return null;
}

"use client";

import { useEffect } from "react";
import { useAuthGuard } from "@/lib/useAuth";
import { startOfflineSync } from "@/lib/offline";

/** Starts the one offline sync lifecycle owned by lib/offline. */
export function OfflineSync() {
  const auth = useAuthGuard();
  useEffect(() => {
    if (!auth.ready || !auth.userId) return;
    return startOfflineSync(auth.userId);
  }, [auth.ready, auth.userId]);
  return null;
}

"use client";

import { createClient } from "@/lib/supabase/client";
import { disablePushOnSignOut } from "@/lib/push";

/** Shared sign-out: removes this device's push subscription, signs out, goes home. */
export async function signOutPurch(): Promise<void> {
  await disablePushOnSignOut();
  try {
    await createClient().auth.signOut();
  } catch {
    /* ignore network failure; still redirect */
  }
  window.location.href = "/";
}

"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export interface AuthState {
  ready: boolean;
  userId: string;
  email: string;
  name: string;
  avatarUrl: string;
}

const EMPTY: AuthState = { ready: false, userId: "", email: "", name: "", avatarUrl: "" };
const AUTH_CACHE_KEY = "purch:auth:v1";
// Survives client-side navigation so returning users skip the loading gate.
let cachedAuth: AuthState | null = null;

function readCachedAuth(): AuthState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(AUTH_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthState;
    if (parsed && parsed.ready && parsed.userId) return parsed;
  } catch {
    /* ignore */
  }
  return null;
}

function saveCachedAuth(state: AuthState | null): void {
  if (typeof window === "undefined") return;
  try {
    if (state?.ready) window.localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify(state));
    else window.localStorage.removeItem(AUTH_CACHE_KEY);
  } catch {
    /* ignore */
  }
}

/** Client guard: sends signed-out visitors to the login page. */
export function useAuthGuard(): AuthState {
  const router = useRouter();
  const [state, setState] = useState<AuthState>(cachedAuth ?? EMPTY);

  useEffect(() => {
    if (cachedAuth?.ready) return;
    // Offline relaunch: supabase-js may not be able to refresh an expired
    // token, so trust the last known local identity and let cached Log data
    // work. Online requests still require a valid session.
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      const saved = readCachedAuth();
      if (saved) {
        cachedAuth = saved;
        setState(saved);
        return;
      }
    }
    const supabase = createClient();
    let alive = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!alive) return;
      const session = data.session;
      if (!session) {
        const saved = typeof navigator !== "undefined" && navigator.onLine === false ? readCachedAuth() : null;
        if (saved) {
          cachedAuth = saved;
          setState(saved);
          return;
        }
        cachedAuth = null;
        saveCachedAuth(null);
        router.replace("/auth/login");
        return;
      }
      const user = session.user;
      const name =
        (user.user_metadata?.full_name as string | undefined) ||
        (user.user_metadata?.name as string | undefined) ||
        (user.email || "").split("@")[0] ||
        "there";
      const avatarUrl =
        (user.user_metadata?.avatar_url as string | undefined) ||
        (user.user_metadata?.picture as string | undefined) ||
        "";
      const next = { ready: true, userId: user.id, email: user.email || "", name, avatarUrl };
      cachedAuth = next;
      saveCachedAuth(next);
      setState(next);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || !session) {
        cachedAuth = null;
        saveCachedAuth(null);
        router.replace("/auth/login");
      }
    });
    return () => { alive = false; sub.subscription.unsubscribe(); };
  }, [router]);

  return state;
}

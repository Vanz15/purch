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
// Survives client-side navigation so returning users skip the loading gate.
let cachedAuth: AuthState | null = null;

/** Client guard: sends signed-out visitors to the login page. */
export function useAuthGuard(): AuthState {
  const router = useRouter();
  const [state, setState] = useState<AuthState>(cachedAuth ?? EMPTY);

  useEffect(() => {
    if (cachedAuth?.ready) return;
    const supabase = createClient();
    let alive = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!alive) return;
      const session = data.session;
      if (!session) {
        cachedAuth = null;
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
      setState(next);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || !session) {
        cachedAuth = null;
        router.replace("/auth/login");
      }
    });
    return () => { alive = false; sub.subscription.unsubscribe(); };
  }, [router]);

  return state;
}

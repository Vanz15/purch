"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export interface AuthState {
  ready: boolean;
  userId: string;
  email: string;
  name: string;
}

/** Client guard: sends signed-out visitors to the login page. */
export function useAuthGuard(): AuthState {
  const router = useRouter();
  const [state, setState] = useState<AuthState>({ ready: false, userId: "", email: "", name: "" });

  useEffect(() => {
    const supabase = createClient();
    let alive = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!alive) return;
      const session = data.session;
      if (!session) {
        router.replace("/auth/login");
        return;
      }
      const user = session.user;
      const name =
        (user.user_metadata?.full_name as string | undefined) ||
        (user.user_metadata?.name as string | undefined) ||
        (user.email || "").split("@")[0] ||
        "there";
      setState({ ready: true, userId: user.id, email: user.email || "", name });
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) router.replace("/auth/login");
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, [router]);

  return state;
}

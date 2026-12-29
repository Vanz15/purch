import { api } from "@/lib/api";
import { createClient } from "@/lib/supabase/client";

// Routes worth warming while the launch screen writes "purch".
const ROUTES = ["/home", "/chat", "/wallets", "/log", "/plan", "/settings", "/install"];

let routesWarmed = false;
let dataWarmed = false;

/**
 * Best-effort warm-up during the launch animation:
 *  1. prefetch the core route bundles + RSC payloads for instant tab switches
 *  2. if signed in, fill the client read cache with what Home / Log / Wallets /
 *     Chat ask for first (same-key calls share the request via cachedJson)
 * Never throws; pages still load on their own if anything fails.
 */
export async function preloadApp(router: { prefetch: (href: string) => void }): Promise<void> {
  if (!routesWarmed) {
    routesWarmed = true;
    for (const href of ROUTES) {
      try {
        router.prefetch(href);
      } catch {
        /* prefetch is best-effort */
      }
    }
  }
  if (dataWarmed) return;
  try {
    const supabase = createClient();
    const { data } = await supabase.auth.getSession();
    if (!data.session) return;
    dataWarmed = true;
    await Promise.allSettled([
      api.profile.get(),
      api.analytics.get(0, 0),
      api.wallets.list(true),
      api.wallets.list(false),
      api.transactions.list({ limit: 200 }),
    ]);
  } catch {
    /* preload is best-effort */
  }
}

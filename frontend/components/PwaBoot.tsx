"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

/**
 * Registers the Purch service worker (production), warms cached routes for
 * offline navigation, and exposes the Android/desktop install prompt via
 * window event so the Install page can show a one-tap button.
 */
export function PwaBoot() {
  const router = useRouter();

  useEffect(() => {
    function onBeforeInstall(e: Event) {
      e.preventDefault();
      (window as unknown as { __purchInstallPrompt?: InstallPromptEvent }).__purchInstallPrompt = e as InstallPromptEvent;
      window.dispatchEvent(new CustomEvent("purch:install-available"));
    }
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    return () => window.removeEventListener("beforeinstallprompt", onBeforeInstall);
  }, []);

  // Notification taps: the service worker asks us to run the same action as
  // the mobile dock "+" button (open Add on Log, or route to /log?add=1).
  // Acknowledge so the SW skips its full-page-navigation fallback.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    function onMessage(event: MessageEvent) {
      const data = event.data as { type?: string } | null;
      if (!data || data.type !== "PURCH_OPEN_ADD") return;
      const port = event.ports && event.ports[0];
      try {
        if (window.location.pathname === "/log") {
          window.dispatchEvent(new CustomEvent("purch:add-entry"));
        } else {
          router.push("/log?add=1");
        }
        port?.postMessage("ok");
      } catch {
        /* unacknowledged: the service worker falls back to navigation */
      }
    }
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [router]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV !== "production") return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function warmAfterReady() {
      if (cancelled) return;
      try {
        // Touching the prefetch links after the SW controls this page lets it
        // cache the RSC payloads used by offline client-side navigation.
        if (navigator.onLine) {
          for (const href of ["/home", "/log", "/wallets", "/plan"]) {
            try {
              router.prefetch(href);
            } catch {
              /* best effort */
            }
          }
        }
      } catch {
        /* ignore */
      }
    }

    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then((reg) => {
        if (cancelled) return;
        if (reg.waiting) {
          reg.waiting.postMessage({ type: "SKIP_WAITING" });
        }
        reg.addEventListener("updatefound", () => {
          const next = reg.installing;
          if (!next) return;
          next.addEventListener("statechange", () => {
            if (next.state === "installed" && navigator.serviceWorker.controller) {
              // New version ready; it activates on next load. Don't reload mid-form.
            }
          });
        });
        navigator.serviceWorker.ready.then(() => {
          if (cancelled) return;
          timer = setTimeout(warmAfterReady, 1200);
        });
      })
      .catch(() => {
        /* service worker optional; app still works online */
      });

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [router]);

  return null;
}

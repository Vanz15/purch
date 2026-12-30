"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { LightWriting } from "@/components/hairline/light-writing";
import { preloadApp } from "@/lib/preload";

// Deep violet → lavender → light violet, matching the Purch purple palette.
export const LAUNCH_COLORS = ["#5b4bc4", "#7c6edc", "#a78bfa"];

/**
 * Entrance splash: plays on every full page load (root layout mounts once per
 * SPA session, so tab switches inside the app don't replay it). While "purch"
 * writes, preloadApp warms the core routes and data caches.
 */
export function LaunchScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const initialPath = useRef(pathname);
  const [phase, setPhase] = useState<"hidden" | "writing" | "leaving">("hidden");
  const timers = useRef<number[]>([]);
  const started = useRef(false);
  const dismissed = useRef(false);

  const later = useCallback((fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  }, []);

  const dismiss = useCallback(() => {
    if (dismissed.current) return;
    dismissed.current = true;
    setPhase("leaving");
    later(() => setPhase("hidden"), 520);
  }, [later]);

  useEffect(() => {
    // Landing page loads straight into the hero, no splash. Check the initial
    // URL only so client-side navigation from "/" never replays the intro.
    if (initialPath.current === "/") return;
    if (started.current) return;
    started.current = true;
    setPhase("writing");
    // While "purch" writes, warm the next screens so they open with less loading.
    void preloadApp(router);
    // Safety net: never trap the page if the canvas can't run.
    later(() => dismiss(), 4500);
    return () => {
      timers.current.forEach((id) => window.clearTimeout(id));
      timers.current = [];
    };
  }, [dismiss, later, router]);

  if (phase === "hidden") return null;

  return (
    <div
      role="presentation"
      aria-label="Purch"
      className={`launch-screen fixed inset-0 z-[300] flex items-center justify-center bg-white transition-opacity duration-500 ease-out ${
        phase === "leaving" ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
    >
      <LightWriting
        text="purch"
        colors={LAUNCH_COLORS}
        speed={0.85}
        weight={0.42}
        glow={0.85}
        change="morph"
        loop={false}
        onWritten={() => later(() => dismiss(), 650)}
        className="w-[min(76vw,420px)]"
      />
    </div>
  );
}

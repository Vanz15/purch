"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { getNetActivity, subscribeNet } from "@/lib/api";
import { PouchMascot } from "@/components/PouchMascot";

// Only appears while we are waiting for the Render instance (first load, or
// after a long idle gap that lets the free server sleep). Regular API waits —
// chat answers, page switches, dashboard refreshes — never trigger it, because
// by then the server has already answered once during this page load.
const SHOW_AFTER_MS = 4200;
const HIDE_FADE_MS = 400;
const EMPTY_NET = { active: 0, since: null as number | null, awake: false };
const STEPS = ["Connecting", "Waking the server", "Loading your data"];

function copyFor(elapsedMs: number) {
  if (elapsedMs < 9000) {
    return {
      step: 0,
      title: "Fetching data…",
      sub: "Connecting to your Purch workspace.",
    };
  }
  if (elapsedMs < 26000) {
    return {
      step: 1,
      title: "Waking up the server…",
      sub: "Purch sleeps when idle. First load after a break can take up to a minute — this is normal.",
    };
  }
  return {
    step: 2,
    title: "Personalizing your experience…",
    sub: "Almost there — loading your profile, wallets, budgets, and recent spending.",
  };
}

export function ServerWakeOverlay() {
  const net = useSyncExternalStore(subscribeNet, getNetActivity, () => EMPTY_NET);
  const [shown, setShown] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [startedAt, setStartedAt] = useState(0);
  const [now, setNow] = useState(0);
  // Eligible only while the server has not answered yet this load (cold start).
  const eligible = net.active > 0 && net.since != null && !net.awake;

  useEffect(() => {
    if (eligible && shown && leaving) {
      setLeaving(false);
      return;
    }
    if (eligible && !shown) {
      const since = net.since as number;
      const wait = Math.max(0, SHOW_AFTER_MS - (Date.now() - since));
      const timer = window.setTimeout(() => {
        setStartedAt(since);
        setNow(Date.now());
        setShown(true);
        setLeaving(false);
      }, wait);
      return () => window.clearTimeout(timer);
    }
    if (!eligible && shown && !leaving) {
      setLeaving(true);
      const timer = window.setTimeout(() => {
        setShown(false);
        setLeaving(false);
      }, HIDE_FADE_MS);
      return () => window.clearTimeout(timer);
    }
    if (!eligible && !shown && leaving) setLeaving(false);
  }, [eligible, shown, leaving, net.since]);

  useEffect(() => {
    if (!shown) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [shown]);

  if (!shown) return null;
  const elapsed = Math.max(0, now - startedAt);
  const copy = copyFor(elapsed);
  const seconds = Math.max(1, Math.round(elapsed / 1000));

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={`wake-overlay fixed inset-0 z-[280] flex items-center justify-center px-5 transition-opacity duration-300 ${
        leaving ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
    >
      <div className="wake-card w-full max-w-[330px] rounded-[28px] border border-[#e8e8ee] bg-white px-6 pb-5 pt-6 text-center shadow-[0_24px_60px_rgba(24,25,37,0.16)]">
        <div className="relative mx-auto flex h-[92px] w-[92px] items-center justify-center">
          <span className="wake-spinner absolute inset-0 rounded-full" aria-hidden="true" />
          <PouchMascot mood="thinking" size={56} />
        </div>
        <div className="mt-4 text-[17px] font-semibold tracking-[-0.02em] text-[#14141f]">{copy.title}</div>
        <p className="m-0 mt-1.5 text-[13px] leading-relaxed text-[#5f5f6e]">{copy.sub}</p>

        <div className="mt-4 flex items-center justify-center gap-1.5" aria-hidden="true">
          {STEPS.map((s, i) => (
            <span key={s} className="flex items-center gap-1.5">
              {i > 0 && <span className="h-px w-4 bg-[#e4e4ea]" />}
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  i < copy.step
                    ? "bg-[#7c6edc]"
                    : i === copy.step
                      ? "wake-dot bg-[#7c6edc]"
                      : "bg-[#dcdce4]"
                }`}
              />
            </span>
          ))}
        </div>
        <div className="mt-1.5 text-[11.5px] tabular-nums text-[#8a8a96]">
          {STEPS[copy.step]} · {seconds}s
        </div>
        <div className="mt-3 text-[11px] leading-relaxed text-[#9a9aa6]">
          No need to refresh — this closes on its own once your data arrives.
        </div>
      </div>
    </div>
  );
}

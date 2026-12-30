import type { Metadata } from "next";
import { WifiOff } from "lucide-react";

export const metadata: Metadata = {
  title: "Offline — Purch",
  description: "Purch offline fallback. Manual logging still works; AI chat is paused.",
};

export default function OfflinePage() {
  return (
    <main className="min-h-screen bg-[#F5F5F7] px-4 py-10">
      <div className="mx-auto flex min-h-[70vh] w-full max-w-[420px] flex-col justify-center">
        <div className="rounded-[28px] bg-white px-6 py-8 shadow-[0_10px_30px_rgba(24,25,37,0.08)]">
          <div className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-[#fff0d6] text-[#b45309]">
            <WifiOff size={20} aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-[26px] font-semibold tracking-[-0.03em] text-[#181925]">You&apos;re offline</h1>
          <p className="mt-2 text-[14px] leading-relaxed text-[#4b4b57]">
            Purch could not reach the internet. Manual logging in Logs still works and syncs when you are back online.
            The AI Personal Assistant is paused offline.
          </p>
          <div className="mt-6 flex flex-col gap-2.5">
            <a
              href="/log"
              className="inline-flex items-center justify-center rounded-full bg-[#181925] px-5 py-3 text-[14px] font-semibold no-underline"
              style={{ color: "#ffffff" }}
            >
              Open Logs
            </a>
            <a
              href="/home"
              className="inline-flex items-center justify-center rounded-full border border-[#e4e4ea] bg-white px-5 py-3 text-[14px] font-semibold no-underline"
              style={{ color: "#181925" }}
            >
              Open Home
            </a>
          </div>
          <p className="mt-5 text-[12px] leading-relaxed text-[#7a7a87]">
            Tip: if a page is not cached yet, connect once and open Purch to save it for offline use. Pull-to-refresh or
            reopen the app after reconnecting.
          </p>
        </div>
      </div>
    </main>
  );
}

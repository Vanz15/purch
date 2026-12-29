"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, Download, Share, Smartphone, WifiOff, Bell } from "lucide-react";
import { PushNotificationsCard } from "@/components/PushNotificationsCard";

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

function detectPlatform(): "ios" | "android" | "desktop" {
  if (typeof navigator === "undefined") return "desktop";
  const ua = navigator.userAgent || "";
  const ios = /iPhone|iPad|iPod/i.test(ua) || (ua.includes("Macintosh") && "ontouchend" in document);
  if (ios) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "desktop";
}

function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export function InstallHelp() {
  const [platform, setPlatform] = useState<"ios" | "android" | "desktop">("desktop");
  const [standalone, setStandalone] = useState(false);
  const [canPrompt, setCanPrompt] = useState(false);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    setPlatform(detectPlatform());
    setStandalone(isStandalone());
    const sync = () => {
      const prompt = (window as unknown as { __purchInstallPrompt?: InstallPrompt }).__purchInstallPrompt;
      setCanPrompt(!!prompt);
    };
    sync();
    const onInstalled = () => {
      setInstalled(true);
      setCanPrompt(false);
      (window as unknown as { __purchInstallPrompt?: InstallPrompt }).__purchInstallPrompt = undefined;
    };
    window.addEventListener("purch:install-available", sync);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("purch:install-available", sync);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  async function promptInstall() {
    const prompt = (window as unknown as { __purchInstallPrompt?: InstallPrompt }).__purchInstallPrompt;
    if (!prompt) return;
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice.outcome === "accepted") setInstalled(true);
      (window as unknown as { __purchInstallPrompt?: InstallPrompt }).__purchInstallPrompt = undefined;
      setCanPrompt(false);
    } catch {
      /* ignore */
    }
  }

  return (
    <main className="min-h-screen bg-[#F5F5F7] px-4 py-8 sm:py-12">
      <div className="mx-auto w-full max-w-[640px]">
        <div className="mb-4 flex items-center justify-between px-1">
          <Link href="/home" className="text-[13px] font-medium text-[#5f5f6e] no-underline hover:text-[#181925]">
            ← Back to Purch
          </Link>
          <span className="text-[12px] font-medium text-[#7a7a87]">Free · no App Store needed</span>
        </div>

        <div className="rounded-[28px] bg-white px-5 py-7 shadow-[0_10px_30px_rgba(24,25,37,0.07)] sm:px-8">
          <div className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-[#efeaff] text-[#5b4bc4]">
            <Smartphone size={20} aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-[28px] font-semibold leading-tight tracking-[-0.03em] text-[#181925]">
            Install Purch on Your Phone
          </h1>
          <p className="mt-2 text-[14px] leading-relaxed text-[#55555f]">
            Add Purch to your Home Screen and it opens full-screen with the pouch icon — like an app, without the App
            Store. Free for you and your friends.
          </p>

          {standalone ? (
            <div className="mt-5 flex items-center gap-2 rounded-2xl bg-[#eaf7ee] px-4 py-3 text-[13.5px] font-medium text-[#166534]">
              <Check size={17} aria-hidden="true" /> Purch is already installed on this device.
            </div>
          ) : (
            <>
              {installed && (
                <div className="mt-5 flex items-center gap-2 rounded-2xl bg-[#eaf7ee] px-4 py-3 text-[13.5px] font-medium text-[#166534]">
                  <Check size={17} aria-hidden="true" /> Installed. Open Purch from your Home Screen.
                </div>
              )}

              {canPrompt && (
                <button
                  type="button"
                  onClick={() => { void promptInstall(); }}
                  className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#181925] px-5 py-3 text-[14px] font-semibold text-white"
                >
                  <Download size={16} aria-hidden="true" /> Install Purch
                </button>
              )}

              <div className="mt-6 grid gap-3">
                <Step
                  active={platform === "ios"}
                  icon={<Share size={16} aria-hidden="true" />}
                  title="iPhone / iPad — Safari"
                  steps={[
                    "Open this page in Safari (if you're in another app, tap ••• → Open in Safari).",
                    "Tap the Share button (square with an arrow up).",
                    "Scroll down and tap Add to Home Screen, then tap Add.",
                    "Open the Purch icon, log in once, and you're set.",
                  ]}
                />
                <Step
                  active={platform === "android"}
                  icon={<Download size={16} aria-hidden="true" />}
                  title="Android — Chrome"
                  steps={[
                    "Tap the ⋮ menu in the top-right of Chrome.",
                    "Tap Install app (or Add to Home screen).",
                    "Confirm Install, then open Purch from your Home Screen.",
                    "Log in once inside the installed app.",
                  ]}
                />
                <Step
                  active={platform === "desktop"}
                  icon={<Download size={16} aria-hidden="true" />}
                  title="Computer — Chrome / Edge"
                  steps={[
                    "Look for the install icon in the address bar, or open the browser menu.",
                    "Choose Install Purch.",
                    "Open it from your apps / dock and log in.",
                  ]}
                />
              </div>
            </>
          )}

          <div className="mt-7 grid gap-3">
            <div className="rounded-2xl border border-[#e8e8ee] bg-[#fafafa] p-4">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[#14141f]">
                <WifiOff size={16} className="text-[#5b4bc4]" aria-hidden="true" /> Offline Use
              </div>
              <p className="m-0 mt-1.5 text-[12.5px] leading-relaxed text-[#63636f]">
                No signal? You can still add new transactions in <strong>Log</strong> — they are saved on this device
                with a “Pending sync” badge and sent to your account automatically when you reconnect. AI chat, chat
                history sync, and account edits pause offline.
              </p>
            </div>

            <PushNotificationsCard />

            <div className="rounded-2xl border border-[#e8e8ee] bg-[#fafafa] p-4">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[#14141f]">
                <Bell size={16} className="text-[#5b4bc4]" aria-hidden="true" /> Install First, Then Log In
              </div>
              <p className="m-0 mt-1.5 text-[12.5px] leading-relaxed text-[#63636f]">
                On iPhone, the Home Screen app keeps its own storage separate from Safari. Install first and sign in
                inside the installed Purch so your offline data and notifications stay on the right account. Each
                friend needs their own Purch account.
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap gap-2.5">
            <Link
              href="/log"
              className="inline-flex items-center justify-center rounded-full bg-[#181925] px-5 py-2.5 text-[13px] font-semibold no-underline"
              style={{ color: "#ffffff" }}
            >
              Open Log
            </Link>
            <Link
              href="/home"
              className="inline-flex items-center justify-center rounded-full border border-[#e4e4ea] bg-white px-5 py-2.5 text-[13px] font-semibold no-underline"
              style={{ color: "#181925" }}
            >
              Open Home
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}

function Step({
  active,
  icon,
  title,
  steps,
}: {
  active: boolean;
  icon: React.ReactNode;
  title: string;
  steps: string[];
}) {
  return (
    <div
      className="rounded-2xl border p-4"
      style={{
        borderColor: active ? "#c9befa" : "#ececf1",
        background: active ? "#f8f6ff" : "#fff",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[#14141f]">
          <span
            className="flex h-7 w-7 items-center justify-center rounded-full"
            style={{ background: active ? "#e5dcff" : "#f2f2f5", color: active ? "#4c3fc0" : "#63636f" }}
          >
            {icon}
          </span>
          {title}
        </div>
        {active && (
          <span className="rounded-full bg-[#5b4bc4] px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-white">
            This device
          </span>
        )}
      </div>
      <ol className="m-0 mt-3 flex list-decimal flex-col gap-1.5 pl-5 text-[12.5px] leading-relaxed text-[#55555f]">
        {steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
    </div>
  );
}

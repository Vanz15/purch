"use client";

import { useCallback, useEffect, useState } from "react";
import { Bell, BellRing, Check, Send } from "lucide-react";
import { api } from "@/lib/api";
import {
  disablePush,
  enablePush,
  getPushSubscription,
  pushSupport,
  resyncPushSubscription,
  type PushSupport,
} from "@/lib/push";

const SUPPORT_MESSAGE: Record<string, string> = {
  unsupported: "This browser doesn't support web push yet. Try Chrome, Edge, or add Purch to your Home Screen on iPhone.",
  insecure: "Push notifications need a secure HTTPS connection.",
  "not-standalone": "On iPhone and iPad, first add Purch to your Home Screen, then open the installed app and turn notifications on here.",
  "no-sw": "Service worker is unavailable in this browser.",
};

export function PushNotificationsCard() {
  const [support, setSupport] = useState<PushSupport | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [permission, setPermission] = useState<string>("default");
  const [busy, setBusy] = useState<"enable" | "disable" | "test" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const refreshState = useCallback(async () => {
    const s = pushSupport();
    setSupport(s);
    if (!s.ok) return;
    setPermission(typeof Notification !== "undefined" ? Notification.permission : "default");
    const sub = await getPushSubscription();
    setSubscribed(!!sub);
    // Shared-device login: if this browser already has a subscription, make
    // sure it points at the signed-in account (moves endpoint ownership).
    if (sub && Notification.permission === "granted") {
      void resyncPushSubscription();
    }
  }, []);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  async function onEnable() {
    setBusy("enable");
    setMessage("");
    setError("");
    const res = await enablePush();
    setBusy(null);
    if (res.ok) setMessage(res.message);
    else setError(res.message);
    await refreshState();
  }

  async function onDisable() {
    setBusy("disable");
    setMessage("");
    setError("");
    const res = await disablePush();
    setBusy(null);
    if (res.ok) setMessage(res.message);
    else setError(res.message);
    await refreshState();
  }

  async function onTest() {
    setBusy("test");
    setMessage("");
    setError("");
    try {
      const res = await api.push.test();
      const count = res?.sent ?? 1;
      setMessage(`Welcome Notification sent to ${count} device${count === 1 ? "" : "s"}.`);
    } catch (e: any) {
      setError(String(e?.message || "Could not send the Welcome Notification.").replace(/^API \/api\/push[^:]*: \d+:\s*/, ""));
    } finally {
      setBusy(null);
    }
  }

  const supported = !!support?.ok;
  const statusLabel = !support
    ? "Checking…"
    : !support.ok
      ? "Not Available Here"
      : subscribed
        ? "On for This Device"
        : permission === "denied"
          ? "Blocked"
          : "Off";
  const statusTone = !support
    ? "bg-[#f0f0f3] text-[#5f5f6e]"
    : !support.ok
      ? "bg-[#f0f0f3] text-[#5f5f6e]"
      : subscribed
        ? "bg-[#e6f7ec] text-[#166534]"
        : permission === "denied"
          ? "bg-[#fff0e6] text-[#9a3412]"
          : "bg-[#f0f0f3] text-[#5f5f6e]";

  return (
    <div className="overflow-hidden rounded-[26px] border border-[#e8e8ee] bg-white shadow-[0_8px_24px_rgba(24,25,37,0.04)]">
      <div className="bg-[linear-gradient(135deg,#f7f4ff_0%,#fffaf2_100%)] px-4 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white text-[#5b4bc4] shadow-[0_0_0_1px_#ece8fb]">
              {subscribed ? <BellRing size={18} aria-hidden="true" /> : <Bell size={18} aria-hidden="true" />}
            </span>
            <div>
              <h3 className="m-0 text-[15px] font-semibold tracking-[-0.01em] text-[#181925]">Push Notifications</h3>
              <p className="m-0 mt-1 text-[12.5px] leading-relaxed text-[#5f5f6e]">
                Friendly nudges for budgets and daily logging, only on the devices you choose.
              </p>
            </div>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${statusTone}`}>{statusLabel}</span>
          {supported && permission === "granted" && !subscribed && (
            <span className="text-[11.5px] text-[#7a7a87]">Permission granted — finish setup below.</span>
          )}
        </div>
      </div>

      <div className="px-4 py-4">
        {support && !support.ok && (
          <div className="rounded-2xl bg-[#fff8ec] px-3.5 py-3 text-[12.5px] leading-relaxed text-[#92400e]">
            {SUPPORT_MESSAGE[support.reason] || "Push notifications are not available on this device yet."}
          </div>
        )}

        {supported && !subscribed && (
          <div className="rounded-2xl border border-[#eceaf5] bg-[#fafafa] p-3.5">
            <div className="text-[13px] font-semibold text-[#181925]">Stay on Top of Your Money</div>
            <p className="m-0 mt-1 text-[12.5px] leading-relaxed text-[#63636f]">
              Turn on notifications to get a gentle heads-up when a category reaches 80% or goes over, plus reminders
              to log your transactions at the times you choose.
            </p>
            <button
              type="button"
              onClick={() => { void onEnable(); }}
              disabled={busy !== null || permission === "denied"}
              className="mt-3 inline-flex items-center justify-center rounded-full bg-[#181925] px-4 py-2.5 text-[13px] font-semibold text-white disabled:opacity-40"
            >
              {busy === "enable" ? "Turning On…" : "Enable Notifications"}
            </button>
          </div>
        )}

        {supported && subscribed && (
          <>
            <div className="flex items-start gap-2 rounded-2xl bg-[#f0fbf3] px-3.5 py-3 text-[12.5px] leading-relaxed text-[#166534]">
              <Check size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                <strong>This Device Is Connected.</strong> Budget alerts and log reminders will arrive here.
              </span>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => { void onTest(); }}
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#181925] px-4 py-2.5 text-[13px] font-semibold text-white disabled:opacity-40"
              >
                <Send size={13} aria-hidden="true" />
                {busy === "test" ? "Sending…" : "Send Welcome Notification"}
              </button>
              <button
                type="button"
                onClick={() => { void onDisable(); }}
                disabled={busy !== null}
                className="rounded-full border border-[#e4e4ea] bg-white px-4 py-2.5 text-[13px] font-semibold text-[#3c3c49] disabled:opacity-40"
              >
                {busy === "disable" ? "Turning Off…" : "Turn Off on This Device"}
              </button>
            </div>
          </>
        )}

        {permission === "denied" && (
          <p className="m-0 mt-3 rounded-2xl bg-[#fff8ec] px-3.5 py-2.5 text-[12px] leading-relaxed text-[#92400e]">
            Notifications are blocked for Purch. Allow them in your browser or phone settings for this site, then try
            again.
          </p>
        )}
        {message && (
          <p className="m-0 mt-3 rounded-2xl bg-[#f0fbf3] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[#166534]">
            {message}
          </p>
        )}
        {error && (
          <p className="m-0 mt-3 rounded-2xl bg-[#fef2f2] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[#b91c1c]">
            {error}
          </p>
        )}

        <div className="mt-4 border-t border-[#f0f0f3] pt-3">
          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#7a7a87]">Good to Know</div>
          <p className="m-0 mt-1 text-[11.5px] leading-relaxed text-[#7a7a87]">
            On iPhone and iPad, notifications work only after adding Purch to your Home Screen and opening the installed
            app (iOS 16.4+). On Android and desktop, they work in the browser once allowed. You can turn them off on any
            device anytime.
          </p>
        </div>
      </div>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { Bell, BellRing, Send } from "lucide-react";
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
  unsupported: "This browser does not support web push. Use Chrome, Edge, or add Purch to your Home Screen on iPhone.",
  insecure: "Push notifications need HTTPS.",
  "not-standalone": "On iPhone/iPad, first add Purch to your Home Screen, then open the installed app and turn notifications on here.",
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
      setMessage(`Test notification sent to ${res?.sent ?? 1} device${(res?.sent ?? 1) === 1 ? "" : "s"}.`);
    } catch (e: any) {
      setError(String(e?.message || "Could not send a test notification.").replace(/^API \/api\/push[^:]*: \d+:\s*/, ""));
    } finally {
      setBusy(null);
    }
  }

  const statusLabel = !support
    ? "Checking…"
    : !support.ok
      ? "Not available here"
      : subscribed
        ? "On for this device"
        : permission === "denied"
          ? "Blocked in browser"
          : "Off";

  return (
    <div className="rounded-2xl border border-[#e8e8ee] bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#efeaff] text-[#5b4bc4]">
            {subscribed ? <BellRing size={16} aria-hidden="true" /> : <Bell size={16} aria-hidden="true" />}
          </span>
          <div>
            <div className="text-[14px] font-semibold text-[#14141f]">Push notifications</div>
            <p className="m-0 mt-1 text-[12.5px] leading-relaxed text-[#63636f]">
              Get a push when a category budget reaches 80% or goes over, plus a test notification. Only on devices
              where you turn it on.
            </p>
          </div>
        </div>
        <span className="shrink-0 rounded-full bg-[#f4f4f6] px-2.5 py-1 text-[11px] font-semibold text-[#5f5f6e]">
          {statusLabel}
        </span>
      </div>

      {support && !support.ok && (
        <p className="m-0 mt-3 rounded-xl bg-[#fff8ec] px-3 py-2 text-[12.5px] leading-relaxed text-[#92400e]">
          {SUPPORT_MESSAGE[support.reason] || "Push notifications are not available here."}
        </p>
      )}

      {support?.ok && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {!subscribed ? (
            <button
              type="button"
              onClick={() => { void onEnable(); }}
              disabled={busy !== null || permission === "denied"}
              className="rounded-full bg-[#181925] px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-40"
            >
              {busy === "enable" ? "Turning on…" : "Enable notifications"}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => { void onTest(); }}
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#181925] px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-40"
              >
                <Send size={13} aria-hidden="true" />
                {busy === "test" ? "Sending…" : "Send test"}
              </button>
              <button
                type="button"
                onClick={() => { void onDisable(); }}
                disabled={busy !== null}
                className="rounded-full border border-[#e4e4ea] bg-white px-4 py-2 text-[13px] font-semibold text-[#3c3c49] disabled:opacity-40"
              >
                {busy === "disable" ? "Turning off…" : "Turn off on this device"}
              </button>
            </>
          )}
        </div>
      )}

      {permission === "denied" && (
        <p className="m-0 mt-3 text-[12px] leading-relaxed text-[#92400e]">
          Notifications are blocked for Purch. Allow them in your browser / phone settings for this site, then try again.
        </p>
      )}
      {message && <p className="m-0 mt-3 text-[12.5px] leading-relaxed text-[#166534]">{message}</p>}
      {error && <p className="m-0 mt-3 text-[12.5px] leading-relaxed text-[#b91c1c]">{error}</p>}
      <p className="m-0 mt-3 text-[11.5px] leading-relaxed text-[#7a7a87]">
        iPhone/iPad: notifications work only after adding Purch to your Home Screen and opening the installed app
        (iOS 16.4+). Android/desktop: works in the browser once allowed.
      </p>
    </div>
  );
}

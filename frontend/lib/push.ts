"use client";

import { api } from "@/lib/api";

export type PushSupport =
  | { ok: true }
  | { ok: false; reason: "unsupported" | "insecure" | "not-standalone" | "no-sw" };

export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return { ok: false, reason: "unsupported" };
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return { ok: false, reason: "unsupported" };
  }
  if (!window.isSecureContext) return { ok: false, reason: "insecure" };

  const ua = navigator.userAgent || "";
  const ios = /iPhone|iPad|iPod/i.test(ua) || (ua.includes("Macintosh") && "ontouchend" in document);
  if (ios) {
    // iOS only allows Web Push for Home Screen (standalone) web apps.
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as unknown as { standalone?: boolean }).standalone === true;
    if (!standalone) return { ok: false, reason: "not-standalone" };
  }
  return { ok: true };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) output[i] = rawData.charCodeAt(i);
  return output;
}

async function getRegistration(): Promise<ServiceWorkerRegistration> {
  if (!("serviceWorker" in navigator)) throw new Error("Service worker not supported.");
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  return reg;
}

export async function getPushSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    if (!reg) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/** Ask permission, subscribe this device, and store it on the account. */
export async function enablePush(): Promise<{ ok: boolean; message: string }> {
  const support = pushSupport();
  if (!support.ok) {
    const messages: Record<string, string> = {
      unsupported: "This browser does not support web push. Try Chrome, Edge, or an installed Home Screen app on iPhone.",
      insecure: "Push notifications need HTTPS.",
      "not-standalone": "On iPhone/iPad, add Purch to your Home Screen first, then open the installed app to turn on notifications.",
      "no-sw": "Service worker unavailable.",
    };
    return { ok: false, message: messages[support.reason] };
  }
  if (Notification.permission === "denied") {
    return { ok: false, message: "Notifications are blocked for Purch in your browser settings. Allow them, then try again." };
  }
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") {
    return { ok: false, message: "Notification permission was not granted." };
  }
  try {
    const reg = await getRegistration();
    const keyRes = await api.push.key();
    if (!keyRes?.publicKey) throw new Error("Push key unavailable. Try again shortly.");
    const existing = await reg.pushManager.getSubscription();
    const applicationServerKey = urlBase64ToUint8Array(keyRes.publicKey);
    let sub = existing;
    if (sub) {
      // If the server key changed, replace the old subscription.
      const currentKey = sub.options?.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
      const same = currentKey && currentKey.length === applicationServerKey.length && currentKey.every((v, i) => v === applicationServerKey[i]);
      if (!same) {
        await sub.unsubscribe().catch(() => {});
        sub = null;
      }
    }
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey as BufferSource,
      });
    }
    const json = sub.toJSON();
    const p256dh = json.keys?.p256dh || "";
    const auth = json.keys?.auth || "";
    if (!json.endpoint || !p256dh || !auth) throw new Error("Browser did not return complete push keys.");
    await api.push.subscribe({
      endpoint: json.endpoint,
      keys: { p256dh, auth },
      expirationTime: json.expirationTime ?? null,
    });
    return { ok: true, message: "Notifications are on for this device." };
  } catch (e: any) {
    const msg = String(e?.message || "Could not enable notifications.");
    return { ok: false, message: msg.replace(/^API \/api\/push[^:]*: \d+:\s*/, "") };
  }
}

/** Unsubscribe this device and remove it from the account on the server. */
export async function disablePush(): Promise<{ ok: boolean; message: string }> {
  try {
    const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration("/") : null;
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      await api.push.unsubscribe(sub.endpoint).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    }
    return { ok: true, message: "Notifications are off for this device." };
  } catch {
    return { ok: false, message: "Could not turn off notifications. Try again." };
  }
}

/** Re-register an existing browser subscription after login on a shared device. */
export async function resyncPushSubscription(): Promise<void> {
  try {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    if (!("serviceWorker" in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!sub) return;
    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return;
    await api.push.subscribe({
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      expirationTime: json.expirationTime ?? null,
    });
  } catch {
    /* best effort */
  }
}

/** Best-effort cleanup when signing out of a shared device. */
export async function disablePushOnSignOut(): Promise<void> {
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!sub) return;
    await api.push.unsubscribe(sub.endpoint).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  } catch {
    /* ignore */
  }
}

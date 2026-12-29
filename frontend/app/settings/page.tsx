"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, friendlyApiError, peekCache } from "@/lib/api";
import { useAuthGuard } from "@/lib/useAuth";
import { PageShell } from "@/lib/ui";
import { PageSkeleton } from "@/components/PageSkeleton";
import { PushNotificationsCard } from "@/components/PushNotificationsCard";
import { ReminderTimesEditor } from "@/components/ReminderTimesEditor";
import { ProfileMenu } from "@/components/ProfileMenu";
import { normalizeProfile, normalizeReminderTimes, type Profile } from "@/lib/profile";
import { signOutPurch } from "@/lib/signout";

export default function SettingsPage() {
  const router = useRouter();
  const auth = useAuthGuard();
  const cachedProfileRes = peekCache<{ profile: any; onboarding_complete: boolean }>("profile");
  const initialProfile = cachedProfileRes?.onboarding_complete ? normalizeProfile(cachedProfileRes.profile) : null;
  const [profile, setProfile] = useState<Profile | null>(() => initialProfile);
  const [times, setTimes] = useState<string[]>(() => initialProfile?.reminder_times || []);
  const [loading, setLoading] = useState(() => !initialProfile);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  useEffect(() => {
    if (!auth.ready) return;
    let alive = true;
    // Warm the Home caches so Plan/Settings → Home is instant.
    api.analytics.get(0, 0).catch(() => {});
    api.wallets.list(false).catch(() => {});
    api.profile
      .get()
      .then((res) => {
        if (!alive) return;
        if (!res.onboarding_complete) {
          router.replace("/onboarding");
          return;
        }
        const p = normalizeProfile(res.profile);
        setProfile(p);
        setTimes(p.reminder_times || []);
      })
      .catch((e: unknown) => {
        if (alive) setError(friendlyApiError(e, "Could not load your settings."));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [auth.ready, router]);

  // Action notes stay for 5 seconds, then disappear and give the space back.
  useEffect(() => {
    if (!profile || (!saved && !error)) return;
    const timer = setTimeout(() => {
      setSaved("");
      setError("");
    }, 5000);
    return () => clearTimeout(timer);
  }, [saved, error, profile]);

  async function saveReminders() {
    if (!profile) return;
    if (times.some((t) => !t)) {
      setSaved("");
      return setError("Pick a time for each reminder, or remove the empty row.");
    }
    const cleaned = normalizeReminderTimes(times);
    setSaving(true);
    setError("");
    setSaved("");
    try {
      const next = { ...profile, reminder_times: cleaned };
      await api.profile.save(next);
      setProfile(next);
      setTimes(cleaned);
      setSaved(
        cleaned.length > 0
          ? `${cleaned.length} reminder${cleaned.length === 1 ? "" : "s"} saved.`
          : "Reminders are off."
      );
    } catch (e: unknown) {
      setError(friendlyApiError(e, "Could not save your reminders."));
    } finally {
      setSaving(false);
    }
  }

  if (!auth.ready || loading) {
    return (
      <PageShell active="/settings">
        <PageSkeleton />
      </PageShell>
    );
  }

  return (
    <PageShell active="/settings">
      <div className="m-page">
        <header className="flex items-center justify-between pb-1 pt-2">
          <ProfileMenu />
          <span className="text-[13px] font-medium text-[#63636f]">
            {new Date().toLocaleDateString("en-PH", { weekday: "short", month: "short", day: "numeric" })}
          </span>
        </header>
        <div className="mt-6">
          <div className="text-[12px] font-medium uppercase tracking-[0.1em] text-[color:var(--purch-taupe)]">Your Account</div>
          <h1 className="m-0 mt-1 text-[30px] font-semibold tracking-tight">Settings</h1>
          <p className="m-0 mt-2 text-[13px] leading-relaxed text-[color:var(--purch-muted-ink)]">
            Reminders, notifications, and app preferences.
          </p>
        </div>

        {!profile && error && (
          <div className="mt-5 rounded-2xl bg-[#fef2f2] px-3.5 py-3 text-[13px] leading-relaxed text-[#b91c1c]">
            {error}
          </div>
        )}

        <section className="mt-6">
          <h2 className="m-0 mb-1 text-[15px] font-semibold">Log Reminders</h2>
          <p className="m-0 mb-3 text-[12.5px] leading-relaxed text-[color:var(--purch-taupe)]">
            Pick times for a friendly reminder to log your transactions. Add more than one if you like. Reminders arrive
            as push notifications — enable notifications on each device where you want them.
          </p>
          <div className="w-full min-w-0 max-w-full overflow-hidden rounded-[26px] border border-[#e8e8ee] bg-white p-4 shadow-[0_8px_24px_rgba(24,25,37,0.04)]">
            <ReminderTimesEditor value={times} onChange={(next) => { setTimes(next); setSaved(""); }} disabled={saving || !profile} />
            <p className="m-0 mt-3 text-[11.5px] leading-relaxed text-[#7a7a87]">
              Times follow Philippines time (Asia/Manila). Deliveries can arrive a few minutes after the chosen time.
            </p>
            {error && (
              <div className="mt-3 rounded-2xl bg-[#fef2f2] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[#b91c1c]">{error}</div>
            )}
            {saved && (
              <div className="mt-3 rounded-2xl bg-[#f0fbf3] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[#166534]">{saved}</div>
            )}
            <button type="button" className="m-btn mt-3" disabled={saving || !profile} onClick={() => { void saveReminders(); }}>
              {saving ? "Saving…" : "Save Reminders"}
            </button>
          </div>
        </section>

        <section className="mt-7">
          <h2 className="m-0 mb-3 text-[15px] font-semibold">Push Notifications</h2>
          <PushNotificationsCard />
        </section>

        <section className="mt-7">
          <h2 className="m-0 mb-3 text-[15px] font-semibold">Install App</h2>
          <div className="m-card px-2">
            <Link href="/install" className="m-row" style={{ textDecoration: "none", color: "inherit" }}>
              <span className="flex-1 text-[13px] font-medium">Install on Your Phone</span>
              <span className="text-[12px] text-[color:var(--purch-taupe)]">Open →</span>
            </Link>
          </div>
        </section>

        <section className="mt-7">
          <h2 className="m-0 mb-3 text-[15px] font-semibold">Account</h2>
          <div className="m-card px-2">
            <div className="m-row">
              <span className="flex-1 text-[13px] text-[color:var(--purch-muted-ink)]">Signed In As</span>
              <span className="max-w-[60%] truncate text-[13px] font-medium">{auth.email || "Account"}</span>
            </div>
            <Link href="/onboarding" className="m-row" style={{ textDecoration: "none", color: "inherit" }}>
              <span className="flex-1 text-[13px] font-medium">Redo Setup Questions</span>
              <span className="text-[12px] text-[color:var(--purch-taupe)]">Open →</span>
            </Link>
            <button
              type="button"
              onClick={() => { void signOutPurch(); }}
              className="m-row w-full bg-transparent text-left text-[13px] font-medium text-[#c2410c]"
            >
              Sign Out
            </button>
          </div>
        </section>

        <p className="mt-5 text-center text-[11px] leading-relaxed text-[color:var(--purch-taupe)]">
          Purch is a personal budgeting tool, not a licensed financial adviser.
        </p>
      </div>
    </PageShell>
  );
}

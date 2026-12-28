import { api } from "@/lib/api";
import { normalizeProfile } from "@/lib/profile";

export function localISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

let inflight: Promise<boolean> | null = null;
let doneFor = "";

/**
 * Marks today's daily check-in when the user just logged a transaction for
 * today (from Quick Log or Chat). Deduped per page load; the profile save
 * invalidates the read cache so Home shows the updated streak on next visit.
 */
export function autoCheckInToday(): Promise<boolean> {
  const today = localISODate(new Date());
  if (doneFor === today) return Promise.resolve(false);
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = await api.profile.get();
      const p = res?.profile;
      if (!p) return false;
      const checkins = Array.isArray(p.checkins) ? p.checkins : [];
      if (checkins.includes(today)) {
        doneFor = today;
        return false;
      }
      const next = normalizeProfile({ ...p, checkins: [...checkins, today].slice(-400) });
      await api.profile.save(next, true);
      doneFor = today;
      return true;
    } catch {
      return false;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

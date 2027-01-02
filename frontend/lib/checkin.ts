import { api } from "@/lib/api";
import type { Profile } from "@/lib/profile";

/** One owner for local date keys, check-ins, No-Spend Days, grace and streak rules. */

export interface CheckinDelta {
  ok: boolean;
  date: string;
  checkins: string[];
  no_spend_days: string[];
  changed?: boolean;
}

export interface ActivityState {
  todayStr: string;
  yesterdayStr: string;
  checkins: string[];
  noSpendDays: string[];
  activityDays: string[];
  streak: number;
  gracePending: boolean;
  todayNoSpend: boolean;
  todayChecked: boolean;
  yesterdayChecked: boolean;
  noSpendOpen: boolean;
  canConfirmToday: boolean;
  showGrace: boolean;
  canConfirmYesterday: boolean;
}

export function localISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function currentStreak(dates: string[], today = localISODate(new Date())): { count: number; gracePending: boolean } {
  const set = new Set(dates);
  const cursor = new Date(`${today}T00:00:00`);
  const yesterdayDate = new Date(cursor);
  yesterdayDate.setDate(cursor.getDate() - 1);
  const yesterday = localISODate(yesterdayDate);
  // Today is still open; yesterday can be covered by the 1-day grace.
  if (!set.has(today)) cursor.setDate(cursor.getDate() - 1);
  let run = 0;
  let graceUsed = false;
  let gracePending = false;
  while (true) {
    const d = localISODate(cursor);
    if (set.has(d)) {
      run += 1;
      cursor.setDate(cursor.getDate() - 1);
      continue;
    }
    if (d === yesterday && !graceUsed) {
      graceUsed = true;
      gracePending = true;
      cursor.setDate(cursor.getDate() - 1);
      continue;
    }
    break;
  }
  return { count: run, gracePending: gracePending && run > 0 };
}

export function deriveActivityState(
  profile: Pick<Profile, "checkins" | "no_spend_days"> | null | undefined,
  opts: { now?: Date; hasTxToday?: boolean; hasTxYesterday?: boolean } = {}
): ActivityState {
  const now = opts.now || new Date();
  const todayStr = localISODate(now);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayStr = localISODate(tomorrow);
  const checkins = profile?.checkins || [];
  const noSpendDays = profile?.no_spend_days || [];
  const activityDays = Array.from(new Set([...checkins, ...noSpendDays]));
  const streakInfo = currentStreak(activityDays, todayStr);
  const hasTxToday = Boolean(opts.hasTxToday);
  const hasTxYesterday = Boolean(opts.hasTxYesterday);
  const todayNoSpend = noSpendDays.includes(todayStr) && !hasTxToday;
  const todayChecked = checkins.includes(todayStr);
  const yesterdayChecked = checkins.includes(yesterdayStr) || noSpendDays.includes(yesterdayStr);
  const noSpendOpen = now.getHours() >= 20;
  const canConfirmToday = noSpendOpen && !todayChecked && !todayNoSpend && !hasTxToday;
  const showGrace = !yesterdayChecked && !hasTxYesterday;
  return {
    todayStr,
    yesterdayStr,
    checkins,
    noSpendDays,
    activityDays,
    streak: streakInfo.count,
    gracePending: streakInfo.gracePending,
    todayNoSpend,
    todayChecked,
    yesterdayChecked,
    noSpendOpen,
    canConfirmToday,
    showGrace,
    // Yesterday is already final, so its 1-day grace is open all day today.
    canConfirmYesterday: showGrace,
  };
}

let inflight: Promise<CheckinDelta | null> | null = null;
let doneFor = "";

/** Marks today's activity check-in after a transaction is logged. Deduped per page load. */
export function autoCheckInToday(): Promise<CheckinDelta | null> {
  const today = localISODate(new Date());
  if (doneFor === today) return Promise.resolve(null);
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = await api.profile.checkinToday();
      doneFor = today;
      return res;
    } catch {
      return null;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function confirmNoSpendDay(target: "today" | "yesterday", now = new Date()): Promise<CheckinDelta> {
  const date = target === "today" ? localISODate(now) : localISODate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  return api.profile.markNoSpend(date);
}

"use client";

export type MascotMood = "idle" | "curious" | "thinking" | "happy" | "alert" | "oops";

export const MASCOT_MOODS: MascotMood[] = ["idle", "curious", "thinking", "happy", "alert", "oops"];

export function isMascotMood(v: unknown): v is MascotMood {
  return typeof v === "string" && (MASCOT_MOODS as string[]).includes(v);
}

/**
 * Purch's AI Assistant mascot: the pouch illustration (public/mascot.webp,
 * cropped from the approved artwork) in a soft cream tile. Moods are carried
 * by motion (bob, tilt, wobble, bounce, shake, droop) — see `.pouch-mascot`
 * in globals.css. Decorative unless `label` is passed.
 */
export function PouchMascot({
  mood = "idle",
  size = 40,
  className = "",
  label,
}: {
  mood?: MascotMood;
  size?: number;
  className?: string;
  label?: string;
}) {
  return (
    <span
      className={`pouch-mascot ${className}`}
      data-mood={mood}
      style={{ width: size, height: size }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/mascot.webp" alt="" width={size} height={size} draggable={false} decoding="async" />
    </span>
  );
}

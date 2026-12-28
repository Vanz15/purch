"use client";

import { useId } from "react";

export type MascotMood = "idle" | "curious" | "thinking" | "happy" | "alert" | "oops";

export const MASCOT_MOODS: MascotMood[] = ["idle", "curious", "thinking", "happy", "alert", "oops"];

export function isMascotMood(v: unknown): v is MascotMood {
  return typeof v === "string" && (MASCOT_MOODS as string[]).includes(v);
}

/**
 * Purch's AI Assistant face: a purple drawstring pouch that morphs its face
 * per mood (idle / curious / thinking / happy / alert / oops). Pure inline
 * SVG + CSS (see `.pouch-mascot` in globals.css); no animation library.
 * Decorative unless `label` is passed.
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
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, "");
  const bodyGrad = `${uid}-body`;
  const ruffleGrad = `${uid}-ruffle`;
  return (
    <svg
      viewBox="0 0 100 124"
      width={size}
      height={Math.round(size * 1.24)}
      className={`pouch-mascot ${className}`}
      data-mood={mood}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <defs>
        <linearGradient id={bodyGrad} gradientUnits="userSpaceOnUse" x1="50" y1="12" x2="50" y2="114">
          <stop offset="0" stopColor="#9484f0" />
          <stop offset="0.45" stopColor="#7c6edc" />
          <stop offset="1" stopColor="#5b4bc4" />
        </linearGradient>
        <linearGradient id={ruffleGrad} gradientUnits="userSpaceOnUse" x1="50" y1="14" x2="50" y2="48">
          <stop offset="0" stopColor="#c9bbff" />
          <stop offset="1" stopColor="#8b7be8" />
        </linearGradient>
      </defs>

      {/* ground shadow */}
      <ellipse className="m-shadow" cx="50" cy="118" rx="30" ry="4.5" fill="#181925" opacity="0.13" />

      {/* pouch body */}
      <g className="m-pouch">
        {/* gathered ruffle top */}
        <path
          d="M 30 46 C 27 36 32 28 36 19 C 40 25 43 27 46 15 C 50 23 52 25 55 14 C 59 24 62 26 65 18 C 69 27 72 36 70 46 Z"
          fill={`url(#${ruffleGrad})`}
        />
        {/* sack */}
        <path
          d="M 31 45 C 24 50 15 63 13 80 C 11 99 27 114 50 114 C 73 114 89 99 87 80 C 85 63 76 50 69 45 C 62 51 38 51 31 45 Z"
          fill={`url(#${bodyGrad})`}
        />
        {/* fabric creases + gloss */}
        <path d="M 40 46 L 38 35 M 50 47 L 50 31 M 60 46 L 62 35" stroke="#181925" strokeOpacity="0.16" strokeWidth="2" strokeLinecap="round" fill="none" />
        <path d="M 23 72 C 24 61 30 53 39 48" stroke="#ffffff" strokeOpacity="0.28" strokeWidth="4" strokeLinecap="round" fill="none" />

        {/* face */}
        <g className="m-face">
          <g className="m-brow m-brow-l">
            <path d="M 31 67 Q 37 64 43 67" stroke="#181925" strokeWidth="2.6" strokeLinecap="round" fill="none" opacity="0.85" />
          </g>
          <g className="m-brow m-brow-r">
            <path d="M 57 67 Q 63 64 69 67" stroke="#181925" strokeWidth="2.6" strokeLinecap="round" fill="none" opacity="0.85" />
          </g>

          <g className="m-eye-wrap m-eye-wrap-l">
            <g className="m-eye-blink">
              <ellipse cx="37" cy="78" rx="4.4" ry="5.8" fill="#181925" />
              <circle cx="35.6" cy="76.2" r="1.5" fill="#ffffff" opacity="0.85" />
            </g>
          </g>
          <g className="m-eye-wrap m-eye-wrap-r">
            <g className="m-eye-blink">
              <ellipse cx="63" cy="78" rx="4.4" ry="5.8" fill="#181925" />
              <circle cx="61.6" cy="76.2" r="1.5" fill="#ffffff" opacity="0.85" />
            </g>
          </g>

          {/* happy arc eyes */}
          <g className="m-happy-eyes">
            <path d="M 30.5 79 Q 37 71 43.5 79" stroke="#181925" strokeWidth="4" strokeLinecap="round" fill="none" />
            <path d="M 56.5 79 Q 63 71 69.5 79" stroke="#181925" strokeWidth="4" strokeLinecap="round" fill="none" />
          </g>

          <g className="m-cheeks">
            <ellipse cx="26.5" cy="89" rx="5" ry="3" fill="#ff9ec4" />
            <ellipse cx="73.5" cy="89" rx="5" ry="3" fill="#ff9ec4" />
          </g>

          {/* mouths */}
          <g className="m-mouth m-smile">
            <path d="M 45 89 Q 50 94 55 89" stroke="#181925" strokeWidth="3.2" strokeLinecap="round" fill="none" />
          </g>
          <g className="m-mouth m-open">
            <path d="M 42.5 87 Q 50 101 57.5 87 Z" fill="#181925" />
            <ellipse cx="50" cy="94" rx="4" ry="2.1" fill="#ff7aa2" />
          </g>
          <g className="m-mouth m-o">
            <ellipse cx="50" cy="91.5" rx="2.8" ry="3.4" fill="#181925" />
          </g>
          <g className="m-mouth m-wavy">
            <path d="M 43.5 91 Q 46.5 87.5 50 91 Q 53.5 94.5 56.5 91" stroke="#181925" strokeWidth="3" strokeLinecap="round" fill="none" />
          </g>
          <g className="m-mouth m-frown">
            <path d="M 45 93.5 Q 50 87.5 55 93.5" stroke="#181925" strokeWidth="3.2" strokeLinecap="round" fill="none" />
          </g>
        </g>

        {/* drawstring cord + hanging tassels */}
        <g className="m-tassels">
          <path d="M 79 45 C 83 52 82 59 86 65" stroke="#ffb020" strokeWidth="3" strokeLinecap="round" fill="none" />
          <path d="M 79 45 C 76 52 78 58 76 63" stroke="#ffb020" strokeWidth="3" strokeLinecap="round" fill="none" />
          <circle cx="86.5" cy="66.5" r="2.6" fill="#ffb020" />
          <circle cx="75.8" cy="64.4" r="2.6" fill="#ffb020" />
        </g>
        <path d="M 23 45 C 35 51 62 51 79 44" stroke="#ffb020" strokeWidth="4.2" strokeLinecap="round" fill="none" />
        <circle cx="79" cy="44" r="4.2" fill="#ffb020" stroke="#d98a00" strokeWidth="1.4" />
      </g>

      {/* peso coin popping out on happy */}
      <g className="m-coin">
        <circle cx="74" cy="16" r="9" fill="#ffb020" stroke="#d98a00" strokeWidth="1.6" />
        <circle cx="74" cy="16" r="6" fill="none" stroke="#ffffff" strokeOpacity="0.55" strokeWidth="1.4" />
        <text x="74" y="20" textAnchor="middle" fontSize="10" fontWeight="700" fill="#7a4b00" fontFamily="Inter, ui-sans-serif, sans-serif">
          ₱
        </text>
      </g>

      {/* sweat drop on alert */}
      <path
        className="m-sweat"
        d="M 86 48 C 89 53 91 56 91 59 A 5 5 0 0 1 81 59 C 81 56 83 53 86 48 Z"
        fill="#7cc4ff"
        stroke="#ffffff"
        strokeOpacity="0.85"
        strokeWidth="1.2"
      />

      {/* thought dots while thinking */}
      <g className="m-sparks">
        <circle className="m-spark" cx="18" cy="16" r="2.4" fill="#a78bfa" />
        <circle className="m-spark" cx="50" cy="5" r="3" fill="#a78bfa" />
        <circle className="m-spark" cx="82" cy="16" r="2.4" fill="#a78bfa" />
      </g>
    </svg>
  );
}

"use client";

export type MascotMood = "idle" | "curious" | "thinking" | "happy" | "alert" | "oops";

export const MASCOT_MOODS: MascotMood[] = ["idle", "curious", "thinking", "happy", "alert", "oops"];

export function isMascotMood(v: unknown): v is MascotMood {
  return typeof v === "string" && (MASCOT_MOODS as string[]).includes(v);
}

const INK = "#2f2544";
const CHEEK = "#df9f99";
const TONGUE = "#f08aa0";
const DROP = "#7cc4ff";
const THOUGHT = "#7c6edc";

/**
 * Purch's AI Assistant mascot: the approved pouch artwork (public/mascot-base.webp,
 * face removed) inside a cream tile, with an SVG expression layer drawn over the
 * face for each mood (idle, curious, thinking, happy, alert, oops) plus gentle
 * mood motion. Decorative unless `label` is passed.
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
      <span className="pouch-art">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/mascot-base.webp" alt="" width={size} height={size} draggable={false} decoding="async" />
        <svg className="mascot-face" viewBox="0 0 512 512" aria-hidden="true" focusable="false">
          {/* cheeks */}
          <g className="mf-cheeks">
            <ellipse cx="161" cy="279" rx="20" ry="15.5" fill={CHEEK} />
            <ellipse cx="349" cy="279" rx="20" ry="15.5" fill={CHEEK} />
          </g>
          {/* brows */}
          <g className="mf-brow mf-brow-l">
            <path d="M 168 216 Q 188 202 208 211" stroke={INK} strokeWidth="9" strokeLinecap="round" fill="none" />
          </g>
          <g className="mf-brow mf-brow-r">
            <path d="M 303 211 Q 323 202 343 216" stroke={INK} strokeWidth="9" strokeLinecap="round" fill="none" />
          </g>
          {/* open eyes */}
          <g className="mf-open">
            <g className="mf-blink">
              <ellipse cx="192" cy="248" rx="16.5" ry="20" fill={INK} />
              <circle cx="185.5" cy="240.5" r="5.4" fill="#ffffff" />
              <ellipse cx="319" cy="248" rx="16.5" ry="20" fill={INK} />
              <circle cx="312.5" cy="240.5" r="5.4" fill="#ffffff" />
            </g>
          </g>
          {/* happy arc eyes */}
          <g className="mf-happy-eyes">
            <path d="M 166 252 Q 192 224 218 252" stroke={INK} strokeWidth="11" strokeLinecap="round" fill="none" />
            <path d="M 293 252 Q 319 224 345 252" stroke={INK} strokeWidth="11" strokeLinecap="round" fill="none" />
          </g>
          {/* mouths */}
          <g className="mf-mouth mf-smile">
            <path d="M 235 267 Q 255 285 275 267" stroke={INK} strokeWidth="9" strokeLinecap="round" fill="none" />
          </g>
          <g className="mf-mouth mf-o">
            <ellipse cx="255" cy="273" rx="8" ry="9.5" fill={INK} />
          </g>
          <g className="mf-mouth mf-open-mouth">
            <path d="M 224 261 Q 255 305 286 261 Z" fill={INK} />
            <ellipse cx="255" cy="288" rx="13" ry="6.5" fill={TONGUE} />
          </g>
          <g className="mf-mouth mf-wavy">
            <path d="M 228 272 Q 241 259 255 272 Q 269 285 282 272" stroke={INK} strokeWidth="8.5" strokeLinecap="round" fill="none" />
          </g>
          <g className="mf-mouth mf-frown">
            <path d="M 237 282 Q 255 265 273 282" stroke={INK} strokeWidth="9" strokeLinecap="round" fill="none" />
          </g>
          {/* sweat drop (alert) */}
          <path
            className="mf-sweat"
            d="M 392 186 C 400 200 405 209 405 217 A 12.5 12.5 0 0 1 380 217 C 380 209 385 200 392 186 Z"
            fill={DROP}
            stroke="#ffffff"
            strokeWidth="3.2"
          />
          {/* thought dots (thinking) */}
          <g className="mf-dots">
            <circle className="mf-dot" cx="398" cy="152" r="7" fill={THOUGHT} />
            <circle className="mf-dot" cx="425" cy="124" r="9.5" fill={THOUGHT} />
            <circle className="mf-dot" cx="457" cy="94" r="12" fill={THOUGHT} />
          </g>
        </svg>
      </span>
    </span>
  );
}

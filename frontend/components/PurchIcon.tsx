"use client";

import { useId } from "react";

/**
 * Purch app icon: a lavender drawstring pouch with a gold peso coin on a
 * deep-violet glow. Full-bleed square by default (app icon / favicon);
 * `rounded` clips it to a soft squircle for in-app logo use.
 */
export function PurchIcon({
  size = 32,
  rounded = false,
  className = "",
  label,
}: {
  size?: number;
  rounded?: boolean;
  className?: string;
  label?: string;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const bg = `${uid}-bg`;
  const body = `${uid}-body`;
  const ruffle = `${uid}-ruffle`;
  const coin = `${uid}-coin`;
  const clip = `${uid}-clip`;
  return (
    <svg
      viewBox="0 0 200 200"
      width={size}
      height={size}
      className={className}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <defs>
        <radialGradient id={bg} cx="0.25" cy="0.2" r="1">
          <stop offset="0" stopColor="#8b7be8" stopOpacity="0.6" />
          <stop offset="0.55" stopColor="#2a2650" stopOpacity="0.92" />
          <stop offset="1" stopColor="#1b1930" />
        </radialGradient>
        <linearGradient id={body} x1="0" y1="0" x2="0.3" y2="1">
          <stop offset="0" stopColor="#b9a9ff" />
          <stop offset="0.45" stopColor="#7c6edc" />
          <stop offset="1" stopColor="#4f3fb8" />
        </linearGradient>
        <linearGradient id={ruffle} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#d9d0ff" />
          <stop offset="1" stopColor="#8b7be8" />
        </linearGradient>
        <radialGradient id={coin} cx="0.35" cy="0.3" r="0.9">
          <stop offset="0" stopColor="#ffe08a" />
          <stop offset="0.55" stopColor="#ffb020" />
          <stop offset="1" stopColor="#e08a00" />
        </radialGradient>
        {rounded && (
          <clipPath id={clip}>
            <rect width="200" height="200" rx="44" />
          </clipPath>
        )}
      </defs>
      <g clipPath={rounded ? `url(#${clip})` : undefined}>
        <rect width="200" height="200" fill={`url(#${bg})`} />
        <ellipse cx="98" cy="176" rx="64" ry="10" fill="#0d0c1c" opacity="0.45" />
        {/* gathered pouch top */}
        <path
          d="M 86 70 C 80 56 86 44 90 36 C 96 44 99 46 103 34 C 109 42 112 46 116 36 C 122 46 126 56 122 70 Z"
          fill={`url(#${ruffle})`}
        />
        {/* sack */}
        <path
          d="M 88 68 C 66 76 46 98 44 128 C 42 158 68 174 100 174 C 132 174 158 158 156 128 C 154 98 134 76 112 68 C 104 74 96 74 88 68 Z"
          fill={`url(#${body})`}
        />
        <path d="M 66 116 C 69 98 82 86 96 79" stroke="#ffffff" strokeOpacity="0.32" strokeWidth="7" strokeLinecap="round" fill="none" />
        <path d="M 80 68 C 92 76 110 76 122 66" stroke="#ffb020" strokeWidth="8" strokeLinecap="round" fill="none" />
        <circle cx="125" cy="67" r="8" fill="#ffb020" />
        {/* peso coin */}
        <circle cx="133" cy="149" r="27" fill="#0d0c1c" opacity="0.3" />
        <circle cx="131" cy="144" r="26" fill={`url(#${coin})`} stroke="#c97a00" strokeWidth="2" />
        <circle cx="131" cy="144" r="19" fill="none" stroke="#ffffff" strokeOpacity="0.5" strokeWidth="2.5" />
        <text x="131" y="154" textAnchor="middle" fontSize="28" fontWeight="800" fill="#7a4b00" fontFamily="Inter, ui-sans-serif, system-ui, sans-serif">
          ₱
        </text>
      </g>
    </svg>
  );
}

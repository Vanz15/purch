"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

export interface StackCard {
  id: number;
  name: string;
  typeLabel: string;
  balance: number;
  note?: string;
  color: string;
  ink: string;
}

/** Card colours offered in the wallet editor (all dark enough for white text). */
export const WALLET_PALETTE: string[] = [
  "#15151f", // Carbon
  "#5b4bc4", // Lavender
  "#1f6f54", // Pine
  "#9a5b1a", // Amber
  "#2c4f8a", // Sky
  "#6d28d9", // Violet
  "#b91c1c", // Ember
  "#0f766e", // Teal
  "#be185d", // Magenta
  "#475569", // Slate
];

const INK_LIGHT = "#ffffff";
const INK_DARK = "#181925";

/** Normalize #abc / #AABBCC to lowercase 6-digit hex, or null if not a hex colour. */
export function hexColor(raw?: string | null): string | null {
  const s = String(raw || "").trim();
  if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s)) return null;
  if (s.length === 4) return ("#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
  return s.toLowerCase();
}

/** Readable text colour on a card: dark ink on light custom colours, white otherwise. */
export function inkFor(hex: string): string {
  const color = hexColor(hex) ?? WALLET_PALETTE[0];
  const n = parseInt(color.slice(1), 16);
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const luminance = 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
  // Large balance text (26px semibold) needs 3:1 contrast; white gives 1.05/(L+0.05).
  return 1.05 / (luminance + 0.05) >= 3 ? INK_LIGHT : INK_DARK;
}

/** Colour + readable ink for the card at `index`; a saved hex overrides the palette. */
export function cardColors(index: number, override?: string | null): { color: string; ink: string } {
  const color = hexColor(override) ?? WALLET_PALETTE[((index % WALLET_PALETTE.length) + WALLET_PALETTE.length) % WALLET_PALETTE.length];
  return { color, ink: inkFor(color) };
}

const money = (n: number) => "₱" + Number(n || 0).toLocaleString("en-PH", { maximumFractionDigits: 2 });

const CARD_H = 170;
const PEEK = 22; // behind cards sit this far lower; with the scale they show ~15px each
const MAX_VISIBLE_BEHIND = 3;
const SWIPE_DISTANCE = 54; // px of vertical drag that commits a change
const SWIPE_VELOCITY = 0.45; // px/ms flick threshold

/**
 * Overlapping account card deck: cards sit stacked with the front one
 * full-size and the others peeking a little below it. Slide the front card
 * up or down (touch/pointer drag, wheel/trackpad, or arrow keys) to send it
 * to the back and bring the next card forward. Original component inspired
 * by prav.in's Wallet Stack — no paid code copied.
 */
export function WalletCardStack({
  cards,
  selectedId,
  onSelect,
  onOpen,
  holder,
}: {
  cards: StackCard[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  /** Called when the front card is tapped (not dragged) — opens its editor. */
  onOpen?: (id: number) => void;
  holder?: string;
}) {
  const count = cards.length;
  const initialIndex = Math.max(0, cards.findIndex((c) => c.id === selectedId));
  const [active, setActive] = useState(initialIndex);
  const [dy, setDy] = useState(0);
  const [dragging, setDragging] = useState(false);
  const activeRef = useRef(initialIndex);
  const draggingRef = useRef(false);
  const pointerRef = useRef<{ id: number; startY: number; startT: number } | null>(null);
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const deckRef = useRef<HTMLDivElement>(null);
  const lastSelected = useRef<number | null | undefined>(undefined);
  const lastCount = useRef(-1);
  const lastWheelAt = useRef(0);
  const suppressClickRef = useRef(false);

  const goTo = useCallback(
    (index: number, focusButton = false) => {
      const n = cards.length;
      if (n === 0) return;
      const i = ((index % n) + n) % n;
      const card = cards[i];
      activeRef.current = i;
      lastSelected.current = card.id;
      setActive(i);
      if (card.id !== selectedId) onSelect(card.id);
      if (focusButton) {
        window.requestAnimationFrame(() => btnRefs.current[i]?.focus({ preventScroll: true }));
      }
    },
    [cards, onSelect, selectedId]
  );

  // Follow selections from outside (first load, refresh, list shrinking).
  useEffect(() => {
    const selChanged = lastSelected.current !== selectedId;
    const countChanged = lastCount.current !== count;
    lastSelected.current = selectedId;
    lastCount.current = count;
    if (!selChanged && !countChanged) return;
    const found = cards.findIndex((c) => c.id === selectedId);
    const idx = found >= 0 ? found : 0;
    activeRef.current = idx;
    setActive(idx);
    setDy(0);
    setDragging(false);
    draggingRef.current = false;
    pointerRef.current = null;
  }, [cards, count, selectedId]);

  // Mouse wheel / trackpad: one card per gesture tick (throttled).
  useEffect(() => {
    const el = deckRef.current;
    if (!el || count < 2) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < 8) return;
      e.preventDefault();
      const now = performance.now();
      if (now - lastWheelAt.current < 420) return;
      lastWheelAt.current = now;
      goTo(activeRef.current + (e.deltaY > 0 ? 1 : -1));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [count, goTo]);

  function handlePointerDown(e: ReactPointerEvent<HTMLButtonElement>) {
    if (count < 2) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    suppressClickRef.current = false;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* older browsers */
    }
    pointerRef.current = { id: e.pointerId, startY: e.clientY, startT: performance.now() };
  }

  function handlePointerMove(e: ReactPointerEvent<HTMLButtonElement>) {
    const p = pointerRef.current;
    if (!p || p.id !== e.pointerId) return;
    const d = e.clientY - p.startY;
    if (!draggingRef.current) {
      if (Math.abs(d) < 5) return;
      draggingRef.current = true;
      setDragging(true);
    }
    setDy(d);
  }

  function finishDrag(e: ReactPointerEvent<HTMLButtonElement>) {
    const p = pointerRef.current;
    if (!p || p.id !== e.pointerId) return;
    pointerRef.current = null;
    if (!draggingRef.current) return;
    draggingRef.current = false;
    const d = e.clientY - p.startY;
    const dt = Math.max(1, performance.now() - p.startT);
    const velocity = d / dt;
    const commit = Math.abs(d) >= SWIPE_DISTANCE || Math.abs(velocity) >= SWIPE_VELOCITY;
    // A drag is never a tap: swallow the click the browser fires on release
    // so sliding the deck doesn't open the edit sheet.
    suppressClickRef.current = true;
    // Re-enable the transition first so the card eases to its new place
    // (front if snapped back, back of the deck if the swipe committed).
    setDragging(false);
    setDy(0);
    if (commit) goTo(activeRef.current + (d < 0 ? 1 : -1));
  }

  function cancelDrag(e: ReactPointerEvent<HTMLButtonElement>) {
    const p = pointerRef.current;
    if (!p || p.id !== e.pointerId) return;
    pointerRef.current = null;
    draggingRef.current = false;
    suppressClickRef.current = false;
    setDragging(false);
    setDy(0);
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (count < 2) return;
    let next: number | null = null;
    if (e.key === "ArrowDown") next = activeRef.current + 1;
    else if (e.key === "ArrowUp") next = activeRef.current - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = count - 1;
    if (next === null) return;
    e.preventDefault();
    goTo(next, true);
  }

  if (count === 0) return null;
  const safeActive = Math.min(active, count - 1);
  const multi = count > 1;
  const visibleBehind = Math.min(count - 1, MAX_VISIBLE_BEHIND);
  const draggingActive = dragging;

  return (
    <div
      ref={deckRef}
      tabIndex={0}
      role="group"
      aria-label="Accounts. Slide the front card up or down, or use the arrow keys, to bring another account to the front."
      className="wallet-deck relative mx-auto w-full max-w-[340px] rounded-[24px] outline-none focus-visible:ring-2 focus-visible:ring-[#c7b8ff] focus-visible:ring-offset-4"
      style={{ height: CARD_H + visibleBehind * PEEK + 6 }}
      onKeyDown={handleKeyDown}
    >
      {cards.map((card, i) => {
        const isActive = i === safeActive;
        const rank = (i - safeActive + count) % count;
        const hidden = rank > MAX_VISIBLE_BEHIND;
        let y = rank * PEEK;
        let scale = 1 - Math.min(rank, MAX_VISIBLE_BEHIND + 1) * 0.04;
        let opacity = hidden ? 0 : rank === 0 ? 1 : 0.96;
        let brightness = rank === 0 ? 1 : 0.86;
        let z = count - rank;
        if (isActive && draggingActive) {
          y = dy;
          scale = 1 - Math.min(Math.abs(dy) / 1600, 0.04);
          opacity = 1 - Math.min(Math.abs(dy) / 480, 0.22);
          brightness = 1;
          z = count + 1;
        }
        return (
          <div
            key={card.id}
            className="wallet-deck-card absolute inset-x-0 top-0"
            data-dragging={isActive && draggingActive ? "true" : undefined}
            style={{
              height: CARD_H,
              zIndex: z,
              opacity,
              transform: `translateY(${y}px) scale(${scale})`,
              transformOrigin: "top center",
              filter: `brightness(${brightness})`,
              pointerEvents: hidden ? "none" : "auto",
              transition: dragging ? "none" : undefined,
            }}
          >
            <button
              ref={(el) => {
                btnRefs.current[i] = el;
              }}
              type="button"
              tabIndex={isActive ? 0 : -1}
              aria-current={isActive ? "true" : undefined}
              aria-label={`${card.name}, ${card.typeLabel}, balance ${money(card.balance)}${isActive ? ". Activate to edit this account." : ". Select to bring to the front."}`}
              onClick={() => {
                if (suppressClickRef.current) {
                  suppressClickRef.current = false;
                  return;
                }
                if (!isActive) {
                  goTo(i);
                  return;
                }
                onOpen?.(card.id);
              }}
              onPointerDown={isActive ? handlePointerDown : undefined}
              onPointerMove={isActive ? handlePointerMove : undefined}
              onPointerUp={isActive ? finishDrag : undefined}
              onPointerCancel={isActive ? cancelDrag : undefined}
              className={`wallet-card relative block h-full w-full select-none rounded-[22px] p-5 text-left ${
                isActive && multi ? "wallet-deck-front" : ""
              }`}
              style={{
                background: card.color,
                color: card.ink,
                border: "1px solid rgba(255,255,255,0.10)",
                boxShadow: isActive
                  ? "0 18px 38px rgba(12, 12, 24, 0.26), 0 1px 0 rgba(255,255,255,0.14) inset"
                  : "0 6px 16px rgba(12, 12, 24, 0.10)",
                cursor: "pointer",
              }}
            >
              <div className="flex items-start justify-between gap-3">
                <span className="truncate text-[16px] font-semibold tracking-[-0.01em]">{card.name}</span>
                <span
                  className="whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium"
                  style={{ background: "rgba(255,255,255,0.14)" }}
                >
                  {card.typeLabel}
                </span>
              </div>
              <div className="mt-1.5 truncate text-[12px] opacity-70">
                {card.note || (isActive ? (multi ? "Tap to edit · slide to switch" : "Tap to edit") : "Balance today")}
              </div>
              <div className="absolute bottom-4 left-5 right-5 flex items-end justify-between gap-3">
                <span className="text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums">
                  {money(card.balance)}
                </span>
                {holder && (
                  <span className="max-w-[45%] truncate text-[10px] font-medium uppercase tracking-[0.14em] opacity-65">
                    {holder}
                  </span>
                )}
              </div>
            </button>
          </div>
        );
      })}
    </div>
  );
}

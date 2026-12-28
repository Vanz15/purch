"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

export interface StackCard {
  id: number;
  name: string;
  typeLabel: string;
  balance: number;
  note?: string;
  color: string;
  ink: string;
}

const PALETTE: [string, string][] = [
  ["#15151f", "#ffffff"],
  ["#5b4bc4", "#ffffff"],
  ["#1f6f54", "#ffffff"],
  ["#9a5b1a", "#ffffff"],
  ["#2c4f8a", "#ffffff"],
  ["#6d28d9", "#ffffff"],
];

export function cardColors(index: number): { color: string; ink: string } {
  const [color, ink] = PALETTE[index % PALETTE.length];
  return { color, ink };
}

const money = (n: number) => "₱" + Number(n || 0).toLocaleString("en-PH", { maximumFractionDigits: 2 });

const CARD_H = 168;
const GAP = 12;
const PEEK = 52; // shows the next card's full title row above the gap
const PITCH = CARD_H + GAP;

function prefersReducedMotion() {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Vertical account card deck: slide (touch, wheel, trackpad) or use ↑/↓ to
 * bring the next account to the front. The active card sits full-size in the
 * middle with every label visible; neighbours peek above/below, dimmed.
 * Original component inspired by prav.in's Wallet Stack — no paid code copied.
 */
export function WalletCardStack({
  cards,
  selectedId,
  onSelect,
  holder,
}: {
  cards: StackCard[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  holder?: string;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const count = cards.length;
  const initialIndex = Math.max(0, cards.findIndex((c) => c.id === selectedId));
  const [active, setActive] = useState(initialIndex);
  const activeRef = useRef(initialIndex);
  const suppress = useRef(false);
  const suppressTimer = useRef<number | null>(null);
  const lastSelected = useRef<number | null | undefined>(undefined);
  const lastCount = useRef(-1);

  const goTo = useCallback(
    (index: number, scroll = true, focusButton = false) => {
      const n = cards.length;
      if (n === 0) return;
      const i = Math.max(0, Math.min(n - 1, index));
      const card = cards[i];
      activeRef.current = i;
      lastSelected.current = card?.id ?? null;
      setActive(i);
      if (card && card.id !== selectedId) onSelect(card.id);
      const el = scrollerRef.current;
      if (el && scroll && n > 1) {
        suppress.current = true;
        if (suppressTimer.current) window.clearTimeout(suppressTimer.current);
        suppressTimer.current = window.setTimeout(() => {
          suppress.current = false;
        }, 480);
        el.scrollTo({
          top: i * PITCH,
          behavior: prefersReducedMotion() ? "auto" : "smooth",
        });
      }
      if (focusButton) {
        window.requestAnimationFrame(() => btnRefs.current[i]?.focus({ preventScroll: true }));
      }
    },
    [cards, onSelect, selectedId]
  );

  // Follow selections that come from outside (initial load, data refresh,
  // the list shrinking after a delete) without fighting an in-progress swipe.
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
    const el = scrollerRef.current;
    if (!el) return;
    const target = idx * PITCH;
    if (Math.abs(el.scrollTop - target) > 2) {
      suppress.current = true;
      if (suppressTimer.current) window.clearTimeout(suppressTimer.current);
      el.scrollTop = target;
      suppressTimer.current = window.setTimeout(() => {
        suppress.current = false;
      }, 120);
    }
  }, [cards, count, selectedId]);

  useEffect(
    () => () => {
      if (suppressTimer.current) window.clearTimeout(suppressTimer.current);
    },
    []
  );

  function handleScroll() {
    if (suppress.current) return;
    const el = scrollerRef.current;
    if (!el || count === 0) return;
    const i = Math.max(0, Math.min(count - 1, Math.round(el.scrollTop / PITCH)));
    if (i !== activeRef.current) {
      activeRef.current = i;
      lastSelected.current = cards[i]?.id ?? null;
      setActive(i);
      if (cards[i]) onSelect(cards[i].id);
    }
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
    goTo(next, true, true);
  }

  if (count === 0) return null;
  const safeActive = Math.min(active, count - 1);
  const multi = count > 1;
  const pad = multi ? PEEK : 0;

  return (
    <div
      ref={scrollerRef}
      tabIndex={0}
      role="group"
      aria-label="Accounts. Slide up or down, or use the arrow keys, to bring another account to the front."
      className="wallet-slider relative mx-auto w-full max-w-[340px] overflow-y-auto rounded-[24px]"
      style={{
        height: CARD_H + pad * 2,
        paddingTop: pad,
        paddingBottom: pad,
        scrollSnapType: multi ? "y mandatory" : "none",
      }}
      onScroll={handleScroll}
      onKeyDown={handleKeyDown}
    >
      {cards.map((card, i) => {
        const isActive = i === safeActive;
        return (
          <div
            key={card.id}
            className="wallet-snap"
            style={{
              height: CARD_H,
              marginBottom: i < count - 1 ? GAP : 0,
              scrollSnapAlign: "center",
              scrollSnapStop: "always",
            }}
          >
            <button
              ref={(el) => {
                btnRefs.current[i] = el;
              }}
              type="button"
              tabIndex={isActive ? 0 : -1}
              aria-current={isActive ? "true" : undefined}
              aria-label={`${card.name}, ${card.typeLabel}, balance ${money(card.balance)}${isActive ? " (front card)" : ". Select to bring to the front."}`}
              onClick={() => {
                if (!isActive) goTo(i, true, false);
              }}
              className="wallet-card relative block h-full w-full rounded-[22px] p-5 text-left"
              style={{
                background: card.color,
                color: card.ink,
                border: "1px solid rgba(255,255,255,0.10)",
                transform: `scale(${isActive ? 1 : 0.93})`,
                transformOrigin: "center center",
                opacity: isActive ? 1 : 0.62,
                boxShadow: isActive
                  ? "0 18px 38px rgba(12, 12, 24, 0.26), 0 1px 0 rgba(255,255,255,0.14) inset"
                  : "0 6px 16px rgba(12, 12, 24, 0.10)",
                cursor: isActive ? "default" : "pointer",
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
                {card.note || (isActive ? "Balance today" : "Slide up or down to switch")}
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

"use client";

import { useEffect, useState } from "react";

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

/**
 * Stacked account cards: tap to fan out, pick one and it lifts to the front.
 * Original lightweight adaptation inspired by prav.in's Wallet Stack — no paid code copied.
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
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (cards.length <= 1) setOpen(false);
  }, [cards.length]);
  if (cards.length === 0) return null;

  const selected = cards.find((c) => c.id === selectedId) ?? cards[0];
  const CARD_H = 174;
  const STEP = 64;
  const rest = cards.filter((c) => c.id !== selected.id);
  const ordered = open ? [...rest, selected] : [selected, ...rest];
  const height = open ? CARD_H + (cards.length - 1) * STEP + 8 : CARD_H + 22;

  return (
    <div
      role="group"
      aria-label="Accounts"
      className="wallet-stack relative mx-auto w-full max-w-[340px]"
      style={{ height, transition: "height 0.34s cubic-bezier(0.2, 0.8, 0.2, 1)" }}
      onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
    >
      {ordered.map((card, i) => {
        const top = open ? i * STEP : i * 8;
        const scale = open ? 1 : 1 - i * 0.035;
        const dim = !open && i > 0;
        return (
          <button
            key={card.id}
            type="button"
            tabIndex={dim || (open && i < ordered.length - 1) ? -1 : 0}
            aria-hidden={dim || undefined}
            aria-expanded={!open && i === 0 ? open : undefined}
            aria-label={open ? `Choose ${card.name}, balance ${money(card.balance)}` : `Open accounts. Current: ${card.name}, balance ${money(card.balance)}`}
            onClick={() => {
              if (!open) { if (cards.length > 1) setOpen(true); return; }
              onSelect(card.id);
              setOpen(false);
            }}
            className="wallet-card absolute inset-x-0 rounded-[22px] p-5 text-left"
            style={{
              top,
              height: CARD_H,
              zIndex: ordered.length - i,
              transform: `scale(${scale})`,
              transformOrigin: "top center",
              opacity: dim && i > 2 ? 0 : 1,
              pointerEvents: dim ? "none" : "auto",
              background: card.color,
              color: card.ink,
              boxShadow: "0 14px 34px rgba(12, 12, 24, 0.22), 0 1px 0 rgba(255,255,255,0.12) inset",
              border: "1px solid rgba(255,255,255,0.10)",
              cursor: "pointer",
            }}
          >
            <div className="flex items-start justify-between gap-3">
              <span className="truncate text-[16px] font-semibold tracking-[-0.01em]">{card.name}</span>
              <span className="whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium" style={{ background: "rgba(255,255,255,0.14)" }}>
                {card.typeLabel}
              </span>
            </div>
            <div className="mt-1.5 truncate text-[12px] opacity-70">{card.note || (open ? (card.id === selected.id ? "Selected" : "Tap to choose") : cards.length > 1 ? "Tap to fan out" : "Balance today")}</div>
            <div className="absolute bottom-4 left-5 right-5 flex items-end justify-between gap-3">
              <span className="text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums">{money(card.balance)}</span>
              {holder && <span className="max-w-[45%] truncate text-[10px] font-medium uppercase tracking-[0.14em] opacity-65">{holder}</span>}
            </div>
          </button>
        );
      })}
    </div>
  );
}

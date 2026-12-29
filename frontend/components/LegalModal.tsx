"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { LegalContent } from "@/components/LegalContent";

export type LegalDoc = "terms" | "privacy";

/** In-page modal for Terms & Conditions / Privacy Policy (registration). */
export function LegalModal({
  doc,
  onChangeDoc,
  onClose,
}: {
  doc: LegalDoc;
  onChangeDoc: (doc: LegalDoc) => void;
  onClose: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => {
    const timer = setTimeout(() => {
      const container = scrollRef.current;
      const target = document.getElementById(doc);
      if (!container || !target) return;
      const top = target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 12;
      container.scrollTo({ top: Math.max(0, top), behavior: "auto" });
    }, 30);
    return () => clearTimeout(timer);
  }, [doc]);

  return (
    <div
      className="fixed inset-0 z-[120] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={doc === "terms" ? "Terms & Conditions" : "Privacy Policy"}
        className="flex max-h-[92dvh] w-full max-w-[780px] flex-col overflow-hidden rounded-t-[26px] bg-white shadow-[0_24px_60px_rgba(0,0,0,0.28)] sm:rounded-[26px]"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#eeeef3] px-4 py-3 sm:px-6">
          <div className="flex items-center gap-1.5 rounded-full bg-[#f4f4f6] p-1">
            {(
              [
                ["terms", "Terms & Conditions"],
                ["privacy", "Privacy Policy"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => onChangeDoc(key)}
                aria-pressed={doc === key}
                className={`rounded-full px-3 py-1.5 text-[12.5px] font-semibold transition-colors ${
                  doc === key ? "bg-white text-[#181925] shadow-sm" : "text-[#63636f]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#f0f0f3] text-[#3c3c49]"
          >
            <X size={18} />
          </button>
        </div>
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          <LegalContent showIntro={false} />
        </div>
      </div>
    </div>
  );
}

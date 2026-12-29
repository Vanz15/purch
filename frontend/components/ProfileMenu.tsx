"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ClipboardList, LogOut, Settings } from "lucide-react";
import { useAuthGuard } from "@/lib/useAuth";
import { signOutPurch } from "@/lib/signout";

/** Round profile avatar + menu: Signed In As email, Plan, Settings, Sign Out. */
export function ProfileMenu({ className = "" }: { className?: string }) {
  const auth = useAuthGuard();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const initial = (auth.name || auth.email || "U").trim().charAt(0).toUpperCase() || "U";

  return (
    <div className={`relative ${className}`} ref={rootRef}>
      <button
        type="button"
        aria-label="Open profile menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex h-11 w-11 items-center justify-center overflow-hidden rounded-full border border-[#e4e4ea] bg-[#f3f3f7] text-[16px] font-semibold text-[#2a2a35]"
      >
        {auth.avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={auth.avatarUrl} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
        ) : (
          <span className="leading-none">{initial}</span>
        )}
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Profile menu"
          className="absolute left-0 top-[calc(100%+8px)] z-50 w-64 overflow-hidden rounded-2xl border border-[#e8e8ee] bg-white p-1.5 shadow-[0_14px_36px_rgba(24,25,37,0.16)]"
        >
          <div className="px-2.5 pb-2 pt-1.5">
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#7a7a87]">Signed In As</div>
            <div className="mt-0.5 truncate text-[13px] font-medium text-[#181925]">{auth.email || auth.name || "Account"}</div>
          </div>
          <div className="my-1 h-px bg-[#f0f0f3]" />
          <Link
            href="/plan"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-[13.5px] font-medium text-[#181925] no-underline hover:bg-[#f6f6f8]"
          >
            <ClipboardList size={16} className="text-[#5f5f6e]" aria-hidden="true" /> Plan
          </Link>
          <Link
            href="/settings"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-[13.5px] font-medium text-[#181925] no-underline hover:bg-[#f6f6f8]"
          >
            <Settings size={16} className="text-[#5f5f6e]" aria-hidden="true" /> Settings
          </Link>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void signOutPurch();
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left text-[13.5px] font-medium text-[#c2410c] hover:bg-[#fff5f2]"
          >
            <LogOut size={16} aria-hidden="true" /> Sign Out
          </button>
        </div>
      )}
    </div>
  );
}

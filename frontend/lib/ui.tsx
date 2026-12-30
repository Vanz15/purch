"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MessageCircle, Home, Wallet, ReceiptText, Plus } from "lucide-react";
import { OfflineSync } from "@/components/OfflineSync";
import { createContext, useContext, useCallback, useEffect, useRef, useState, useMemo } from "react";

// Shared class fragments matching the Purch redesign palette + type scale.

export const pageClass =
  "min-h-screen w-full bg-[color:var(--purch-bg)] text-[color:var(--purch-ink)]";

export const eyebrow =
  "text-[11px] uppercase tracking-[0.1em] text-[color:var(--purch-taupe)]";

export const displayHeading =
  "font-sans font-extrabold tracking-tight text-[color:var(--purch-ink)]";

export const primaryButton =
  "inline-flex items-center justify-center gap-2 rounded-full " +
  "bg-[color:var(--purch-accent)] hover:opacity-90 " +
  "text-white font-medium px-5 py-2.5 transition-opacity";

export const outlineButton =
  "inline-flex items-center justify-center gap-2 rounded-full " +
  "border border-[color:var(--purch-line)] bg-white " +
  "text-[color:var(--purch-ink)] hover:border-[color:var(--purch-accent)] " +
  "transition-colors font-medium px-5 py-2.5";

export const ghostButton =
  "inline-flex items-center justify-center gap-2 rounded-full " +
  "text-[color:var(--purch-muted-ink)] hover:text-[color:var(--purch-accent)] " +
  "transition-colors font-medium px-4 py-2.5";

export const TONES = [
  "Nonchalant",
  "Bestie",
  "Sarcastic",
  "Coach",
  "Rich Tita",
  "Kapampangan",
];

// Redesign palette (kept in sync with globals.css :root).
export const C = {
  ink: "#1D1D1F",
  paper: "#EAEAEA",
  rust: "#0A84FF",   // NOTE: keeping the key name "rust" to avoid renaming every call site;
                      // the VALUE is now the new accent blue.
  pine: "#2FA88A",
  gold: "#FFB020",
  taupe: "#86868B",
};

export function Brand({
  size = "md",
  showBeta = true,
  mark = false,
}: {
  size?: "sm" | "md" | "lg";
  showBeta?: boolean;
  mark?: boolean;
}) {
  const sizeCls =
    size === "lg" ? "text-[26px]" : size === "sm" ? "text-[20px]" : "text-[22px]";
  return (
    <div className="flex items-center gap-2">
      {mark && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src="/icon-192.png"
          alt=""
          width={28}
          height={28}
          className="h-7 w-7 rounded-lg object-cover"
        />
      )}
      <span
        className={`${sizeCls} font-semibold`}
        style={{ fontFamily: "'Playfair Display', Georgia, serif", fontWeight: 600, fontStyle: "italic", letterSpacing: "-0.02em", color: "#171717" }}
      >
        purch
      </span>
      {showBeta && (
        <span className="purch-beta-badge" style={{ background: C.pine }}>
          BETA
        </span>
      )}
    </div>
  );
}

export function ToneChip({ tone }: { tone: string }) {
  return (
    <span
      className="inline-flex items-center rounded-[20px] border px-3 py-1.5 text-xs"
      style={{ borderColor: C.taupe, color: "var(--purch-muted-ink)" }}
    >
      {tone}
    </span>
  );
}

// Dock order: Home · Wallets · + · Chat · Logs. Plan lives behind the profile icon.
const NAV = [
  { href: "/wallets", label: "Wallets", icon: Wallet },
  { href: "/chat", label: "Chat", icon: MessageCircle },
  { href: "/log", label: "Logs", icon: ReceiptText },
];
const HOME_ITEM = { href: "/home", label: "Home", icon: Home };

function DockLink({ item, active }: { item: (typeof NAV)[number]; active?: string }) {
  const Icon = item.icon;
  return (
    <Link href={item.href} className="purch-dock-item" data-active={active === item.href}>
      <Icon size={20} />
      <span>{item.label}</span>
    </Link>
  );
}

function DockAddButton() {
  const router = useRouter();
  const pathname = usePathname();
  function openAdd() {
    if (pathname === "/log") {
      // Already on Log: the route wouldn't remount for "?add=1", so ask the
      // page to open its Add sheet directly (instant, no navigation).
      window.dispatchEvent(new CustomEvent("purch:add-entry"));
    } else {
      router.push("/log?add=1");
    }
  }
  return (
    <button type="button" onClick={openAdd} className="purch-dock-plus" aria-label="Add transaction">
      <Plus size={26} strokeWidth={2.5} />
    </button>
  );
}

export function MobileDock({ active }: { active?: string }) {
  return (
    <nav className="purch-mobile-dock" aria-label="Main navigation">
      <DockLink item={HOME_ITEM} active={active} />
      <DockLink item={NAV[0]} active={active} />
      <DockAddButton />
      <DockLink item={NAV[1]} active={active} />
      <DockLink item={NAV[2]} active={active} />
    </nav>
  );
}

export function PageShell({
  children,
  active,
}: {
  children: React.ReactNode;
  active?: string;
}) {
  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-[color:var(--purch-bg)] md:h-[calc(100dvh-24px)]">
      <main className="purch-main px-4 pb-6 pt-4 sm:px-8 sm:pb-8 sm:pt-6">{children}</main>
      <OfflineSync />
      <MobileDock active={active} />
    </div>
  );
}


// --------------------------------------------------------------------------- //
// Global toast notification — a SINGLE live alert that slides in from the
// right (like a phone notification), sits at top-right, and auto-dismisses
// after 5s. Only one is shown at a time so it never stacks or fills the page.
// Mount <ToastProvider> once in layout.tsx; call useToast().push(msg).
// --------------------------------------------------------------------------- //
type ToastKind = "info" | "success" | "warning" | "danger";
interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

const ToastCtx = createContext<{ push: (message: string, kind?: ToastKind) => void } | null>(null);

export function useToast() {
  const ctx = useContext(ToastCtx);
  if (!ctx) {
    return { push: (_m: string, _k?: ToastKind) => {} };
  }
  return ctx;
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<ToastItem | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const push = useCallback((message: string, kind: ToastKind = "info") => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ id: Date.now() + Math.random(), kind, message });
    timer.current = setTimeout(() => setToast(null), 5000);
  }, []);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  // Memoize the context value so consumers' effects don't re-run every render
  // (an unstable object here caused an infinite setState loop → "Maximum
  // update depth exceeded" and broke the 5s auto-dismiss).
  const value = useMemo(() => ({ push }), [push]);

  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="fixed top-3 right-3 z-[100] pointer-events-none">
        {toast && (
          <div
            key={toast.id}
            className="purch-toast pointer-events-auto max-w-[88vw] sm:max-w-[360px] w-full rounded-lg px-4 py-3 text-[13.5px] font-medium shadow-lg"
            style={{
              background:
                toast.kind === "danger"
                  ? "var(--purch-rust)"
                  : toast.kind === "warning"
                  ? "var(--purch-gold)"
                  : toast.kind === "success"
                  ? "var(--purch-pine)"
                  : "var(--purch-ink)",
              color: toast.kind === "warning" ? "var(--purch-ink)" : "var(--purch-paper)",
            }}
            role="status"
          >
            {toast.message}
          </div>
        )}
      </div>
    </ToastCtx.Provider>
  );
}



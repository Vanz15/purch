"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

/* ── Visitors Design Tokens (landing page only) ── */
const V = {
  carbon: "#181925",
  paper: "#ffffff",
  linen: "#fafafa",
  mist: "#f5f5f5",
  fog: "#e8e8e8",
  ash: "#999999",
  graphite: "#666666",
  lavender: "#7c6edc",
  iris: "#8575e8",
  mint: "#33c758",
  amber: "#ffa600",
  sky: "#2c78fc",
};

const NAV_LINKS = [
  { label: "Features", href: "#features" },
  { label: "How it works", href: "#how-it-works" },
];

const FEATURES = [
  {
    accent: "#5b4bc4",
    wash: "#efeaff",
    title: "Chat-first logging",
    desc: "Type \"milk tea 85 gcash\" and Purch records it. It handles expenses, income, lending, borrowing, and transfers from a chat message.",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    accent: "#0f766e",
    wash: "#e4f4f1",
    title: "Wallets & transfers",
    desc: "Track cash, bank accounts, e-wallets, savings, and debts in one place. Each account has its own balance and color, and you can move money between accounts from chat.",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="5" width="19" height="14" rx="3" stroke="currentColor" strokeWidth="1.6" />
        <path d="M2.5 10h19" stroke="currentColor" strokeWidth="1.6" />
        <path d="M16.5 14.5h2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    accent: "#b45309",
    wash: "#fff1dc",
    title: "Budgets that warn early",
    desc: "Set a monthly limit for each category. Purch tracks spending against it and sends a warning at 80%, in chat and on Home.",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Z" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M10 21a2 2 0 0 0 4 0" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    accent: "#6d28d9",
    wash: "#f0e9ff",
    title: "A Personal Assistant that’s honest",
    desc: "Ask \"should I buy this?\" Purch compares the purchase with your balances, budgets, bills, and goals, then gives you options and a recommendation. It uses your chat history for context and checks the web when the answer depends on current prices or rates.",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 3l1.7 4.6L18 9.3l-4.3 1.7L12 15.6l-1.7-4.6L6 9.3l4.3-1.7L12 3Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    accent: "#be185d",
    wash: "#fde8f1",
    title: "Rules and streaks that stick",
    desc: "Choose money rules in your plan, like building your emergency fund first, avoiding new consumer debt, and capping risky investments. The Assistant flags choices that conflict with those rules. Daily check-ins keep a streak.",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 22c4.2 0 7-2.8 7-6.8 0-2.8-1.6-5.2-4.2-7.2-.2 1.7-1 2.9-2.2 3.6.3-3.4-1-6.3-4.1-8.6.2 2.9-.9 5.2-2.6 7.4C4.7 12 5 13.5 5 15.2 5 19.2 7.8 22 12 22Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    accent: "#1d4ed8",
    wash: "#e8efff",
    title: "Phone, laptop, same money",
    desc: "Sign in on your phone or laptop. Your wallets, logs, category limits, and chat history sync through your account, so Purch shows the same data on both.",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="4.5" width="13" height="10" rx="2" stroke="currentColor" strokeWidth="1.6" />
        <path d="M7 19h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <rect x="16.5" y="9" width="5" height="10.5" rx="1.6" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    ),
  },
];

const STEPS = [
  {
    num: "1",
    title: "Create your account",
    desc: "Sign up with email or Google. It’s free during soft launch — no credit card needed.",
  },
  {
    num: "2",
    title: "Tell Purch about your money",
    desc: "A quick setup for take-home pay, bills, emergency fund, and monthly limits per category. Accept the rules that fit your plan.",
  },
  {
    num: "3",
    title: "Log, check in, and ask",
    desc: "Chat your spending, watch Home and Plan track your limits, and ask the Personal Assistant whenever you need a straight answer.",
  },
];

/* ── Button styles ── */
const pillBtn: React.CSSProperties = {
  borderRadius: 9999,
  fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
  fontWeight: 500,
  fontSize: 14,
  letterSpacing: "-0.023em",
  padding: "11px 20px",
  border: "none",
  cursor: "pointer",
  transition: "opacity 0.15s, transform 0.15s, background 0.15s",
};
const primaryBtn: React.CSSProperties = {
  ...pillBtn,
  background: V.lavender,
  color: "#fff",
  boxShadow: "rgba(0,0,0,0.08) 0px 1px 1px 1px, rgba(0,0,0,0.06) 0px 0px 0px 0.5px",
};
const outlineBtn: React.CSSProperties = {
  ...pillBtn,
  background: "#fff",
  color: V.carbon,
  border: `1px solid ${V.fog}`,
};

function Navbar() {
  return (
    <header
      style={{
        position: "fixed",
        top: 16,
        left: 0,
        right: 0,
        zIndex: 30,
        display: "flex",
        justifyContent: "center",
        padding: "0 16px",
      }}
    >
      <nav
        style={{
          display: "flex",
          alignItems: "center",
          gap: 4,
          background: "#1a1a2e",
          borderRadius: 9999,
          padding: "8px 8px 8px 16px",
          boxShadow: "0 4px 24px rgba(0,0,0,0.2)",
          maxWidth: "100%",
        }}
      >
        <Link href="/" aria-label="Purch home" style={{ display: "flex", alignItems: "center", gap: 8, textDecoration: "none", marginRight: 8 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/icon-192.png"
            alt=""
            width={30}
            height={30}
            style={{ width: 30, height: 30, borderRadius: "50%", display: "block", background: "#fff" }}
          />
          <span style={{ fontSize: 15, fontWeight: 700, color: "#fff", letterSpacing: "-0.02em" }}>Purch</span>
        </Link>

        <div className="hidden md:flex items-center gap-1">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.label}
              href={link.href}
              style={{
                fontSize: 13,
                fontWeight: 500,
                color: "rgba(255,255,255,0.7)",
                padding: "6px 12px",
                borderRadius: 9999,
                letterSpacing: "-0.023em",
                textDecoration: "none",
              }}
            >
              {link.label}
            </Link>
          ))}
        </div>

        <Link
          href="/auth/login"
          className="inline-flex purch-btn-ghost"
          style={{ fontSize: 13, fontWeight: 500, padding: "6px 12px", borderRadius: 9999, letterSpacing: "-0.023em", textDecoration: "none" }}
        >
          Login
        </Link>

        <Link
          href="/auth/register"
          className="purch-btn-primary"
          style={{ fontSize: 13, fontWeight: 600, padding: "8px 18px", borderRadius: 9999, letterSpacing: "-0.023em", textDecoration: "none", marginLeft: 4, whiteSpace: "nowrap" }}
        >
          Register
        </Link>
      </nav>
    </header>
  );
}

export default function LandingPage() {
  const router = useRouter();
  const [isAuthed, setIsAuthed] = useState(false);
  const [heroText, setHeroText] = useState("");
  const heroLines = ["Talk to your money.", "Track every peso", "without lifting a finger."];
  const fullText = heroLines.join("\n");

  // Typewriter for hero headline
  useEffect(() => {
    let idx = 0;
    const timer = setInterval(() => {
      idx++;
      setHeroText(fullText.slice(0, idx));
      if (idx >= fullText.length) clearInterval(timer);
    }, 35);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const supabase = createClient();
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) {
        setIsAuthed(true);
        router.replace("/home");
      }
    });

    // Scroll reveal
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) entry.target.classList.add("is-visible");
          else entry.target.classList.remove("is-visible");
        });
      },
      { threshold: 0.15 }
    );
    const timer = setTimeout(() => {
      document.querySelectorAll(".purch-reveal").forEach((el) => observer.observe(el));
    }, 50);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [router]);

  if (isAuthed) return null;

  const renderedLines = heroText.split("\n");

  return (
    <main style={{ fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif", background: V.paper, color: V.carbon }}>
      <Navbar />

      {/* ── Hero ── */}
      <section
        className="purch-reveal"
        style={{
          paddingTop: 136,
          paddingBottom: 72,
          background: "radial-gradient(900px 440px at 50% -100px, rgba(124,110,220,0.14), transparent 70%)",
        }}
      >
        <div style={{ maxWidth: 1120, margin: "0 auto", padding: "0 24px", textAlign: "center" }}>
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              background: V.paper,
              border: `1px solid ${V.fog}`,
              borderRadius: 9999,
              padding: "6px 14px",
              marginBottom: 30,
              fontSize: 13.5,
              fontWeight: 500,
              color: V.carbon,
              letterSpacing: "-0.02em",
              boxShadow: "rgba(0,0,0,0.04) 0px 1px 2px",
            }}
          >
            <span style={{ width: 7, height: 7, borderRadius: "50%", background: V.mint, boxShadow: "0 0 0 3px rgba(51,199,88,0.16)" }} />
            Built for Filipino money habits
            <span style={{ color: V.ash }}>·</span>
            <span style={{ color: V.lavender, fontWeight: 600 }}>Free during soft launch</span>
          </div>

          <h1
            style={{
              fontSize: "clamp(2.35rem,6vw,60px)",
              lineHeight: 1.12,
              letterSpacing: "-0.05em",
              fontWeight: 600,
              color: V.carbon,
              margin: "0 0 22px",
              padding: 0,
              minHeight: "3.36em",
            }}
          >
            {renderedLines.map((line, i) => (
              <span key={i}>
                {i === 2 ? <span style={{ color: V.lavender }}>{line}</span> : line}
                {i < renderedLines.length - 1 && <br />}
              </span>
            ))}
            {heroText.length < fullText.length && (
              <span
                style={{
                  display: "inline-block",
                  width: 3,
                  height: "0.85em",
                  background: V.lavender,
                  marginLeft: 2,
                  verticalAlign: "baseline",
                  animation: "blink 0.6s step-end infinite",
                }}
              />
            )}
          </h1>

          <p
            style={{
              fontSize: 17,
              lineHeight: 1.6,
              letterSpacing: "-0.2px",
              color: V.graphite,
              maxWidth: 580,
              margin: "0 auto 34px",
            }}
          >
            Purch is your chat-first money tracker. Log expenses in plain language, keep your wallets straight, set
            category limits that warn you early, and get honest advice from a Personal Assistant that remembers your
            context.
          </p>

          <div style={{ display: "flex", flexDirection: "row", justifyContent: "center", gap: 12, flexWrap: "wrap", marginBottom: 44 }}>
            <Link href="/auth/register" style={{ ...primaryBtn, display: "inline-flex", alignItems: "center", gap: 6, textDecoration: "none" }}>
              Start free <ArrowRight size={15} />
            </Link>
            <Link href="#how-it-works" style={{ ...outlineBtn, display: "inline-flex", alignItems: "center", gap: 6, textDecoration: "none" }}>
              See how it works
            </Link>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 18,
              flexWrap: "wrap",
              opacity: 0.62,
              fontSize: 12,
              fontWeight: 600,
              color: V.graphite,
              letterSpacing: "0.07em",
              textTransform: "uppercase",
            }}
          >
            <span>Freelancers</span>
            <span style={{ width: 4, height: 4, borderRadius: "50%", background: V.fog }} />
            <span>Students</span>
            <span style={{ width: 4, height: 4, borderRadius: "50%", background: V.fog }} />
            <span>Households</span>
            <span style={{ width: 4, height: 4, borderRadius: "50%", background: V.fog }} />
            <span>First-jobbers</span>
          </div>
        </div>
      </section>

      {/* ── Features ── */}
      <section className="purch-reveal" style={{ background: V.paper, padding: "88px 24px 96px" }} id="features">
        <div style={{ maxWidth: 1120, margin: "0 auto" }}>
          <div style={{ textAlign: "center", marginBottom: 52 }}>
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", color: V.lavender, marginBottom: 14 }}>
              What Purch does today
            </div>
            <h2
              style={{
                fontSize: "clamp(1.6rem,4vw,38px)",
                lineHeight: 1.2,
                letterSpacing: "-0.035em",
                fontWeight: 600,
                color: V.carbon,
                margin: "0 0 14px",
              }}
            >
              Money management that fits how you actually talk.
            </h2>
            <p style={{ fontSize: 16.5, lineHeight: 1.6, color: V.graphite, maxWidth: 580, margin: "0 auto" }}>
              No spreadsheets, no friction, no judgment. Every feature below is live in Purch now.
            </p>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", gap: 18 }}>
            {FEATURES.map((f, i) => (
              <div
                key={f.title}
                className="purch-reveal"
                style={{
                  textAlign: "left",
                  padding: "26px 24px 28px",
                  borderRadius: 20,
                  background: V.linen,
                  border: "1px solid #efeef4",
                  transitionDelay: `${(i + 1) * 70}ms`,
                }}
              >
                <div
                  style={{
                    width: 42,
                    height: 42,
                    borderRadius: 14,
                    background: f.wash,
                    color: f.accent,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    marginBottom: 16,
                  }}
                >
                  {f.icon}
                </div>
                <h3 style={{ fontSize: 17.5, fontWeight: 600, color: V.carbon, letterSpacing: "-0.025em", margin: "0 0 8px" }}>
                  {f.title}
                </h3>
                <p style={{ fontSize: 14.5, lineHeight: 1.65, color: V.graphite, letterSpacing: "-0.1px", margin: 0 }}>{f.desc}</p>
              </div>
            ))}
          </div>

          <p style={{ textAlign: "center", fontSize: 13, color: V.ash, margin: "28px auto 0", maxWidth: 640, lineHeight: 1.6 }}>
            Purch is a personal budgeting and record-keeping tool with an AI assistant — not a bank, lender, or licensed
            financial adviser. AI answers can be wrong; verify important figures.
          </p>
        </div>
      </section>

      {/* ── Steps ── */}
      <section className="purch-reveal" style={{ background: V.linen, padding: "88px 24px 96px" }} id="how-it-works">
        <div style={{ maxWidth: 1120, margin: "0 auto" }}>
          <div style={{ textAlign: "center", marginBottom: 48 }}>
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", color: V.lavender, marginBottom: 14 }}>
              How it works
            </div>
            <h2
              style={{
                fontSize: "clamp(1.6rem,4vw,38px)",
                lineHeight: 1.2,
                letterSpacing: "-0.035em",
                fontWeight: 600,
                color: V.carbon,
                margin: 0,
              }}
            >
              Get started in three quick steps.
            </h2>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(270px, 1fr))", gap: 18, maxWidth: 1040, margin: "0 auto" }}>
            {STEPS.map((step, i) => (
              <div
                key={step.num}
                className="purch-reveal"
                style={{
                  padding: 28,
                  borderRadius: 20,
                  background: V.paper,
                  border: "1px solid #eceaf3",
                  transitionDelay: `${(i + 1) * 90}ms`,
                }}
              >
                <div
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 12,
                    background: "#efeaff",
                    color: V.lavender,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 16,
                    fontWeight: 700,
                    marginBottom: 18,
                  }}
                >
                  {step.num}
                </div>
                <h3 style={{ fontSize: 17.5, fontWeight: 600, color: V.carbon, letterSpacing: "-0.025em", margin: "0 0 8px" }}>
                  {step.title}
                </h3>
                <p style={{ fontSize: 14.5, lineHeight: 1.65, color: V.graphite, letterSpacing: "-0.1px", margin: 0 }}>{step.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Install on phone ── */}
      <section className="purch-reveal" style={{ padding: "72px 20px 80px", background: V.paper }} id="install">
        <div style={{ maxWidth: 1080, margin: "0 auto" }}>
          <div style={{ textAlign: "center", marginBottom: 30 }}>
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.13em", textTransform: "uppercase", color: V.lavender, marginBottom: 12 }}>
              Install free · no App Store
            </div>
            <h2
              style={{
                fontSize: "clamp(1.65rem,4vw,40px)",
                lineHeight: 1.12,
                letterSpacing: "-0.04em",
                fontWeight: 600,
                color: V.carbon,
                margin: 0,
              }}
            >
              Add Purch to your Home Screen
            </h2>
            <p style={{ fontSize: 15, lineHeight: 1.6, color: V.graphite, maxWidth: 560, margin: "12px auto 0" }}>
              Full-screen, fast, and free. Pick your phone and follow the steps.
            </p>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 18 }}>
            <article style={{ border: "1px solid #e5efe7", borderRadius: 24, padding: "20px 18px 22px", background: "linear-gradient(180deg, #fff 0%, #f8fcf9 100%)", boxShadow: "0 10px 30px rgba(24,25,37,0.045)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 11, marginBottom: 18 }}>
                <div style={{ width: 38, height: 38, borderRadius: 12, display: "flex", alignItems: "center", justifyContent: "center", background: "#e9f7ee", color: "#1f9d55", flex: "0 0 auto" }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="6" y="3.5" width="12" height="17" rx="2.6" stroke="currentColor" strokeWidth="1.7" /><path d="M10 17.5h4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: 16, letterSpacing: "-0.02em", color: V.carbon }}>Android</h3>
                  <p style={{ margin: "1px 0 0", fontSize: 12, color: V.graphite }}>Chrome browser</p>
                </div>
                <span style={{ marginLeft: "auto", fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", padding: "5px 9px", borderRadius: 999, background: "#f1f0f5", color: "#6b6a78", whiteSpace: "nowrap" }}>3 steps</span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10, alignItems: "start", maxWidth: 680, margin: "0 auto" }}>
                {[
                  { src: "/install-steps/android-step1.webp", alt: "Android Chrome: tap the three-dot menu on the Purch landing page", n: "1", text: <>Open site in Chrome. Tap <b>⋮</b> top-right.</> },
                  { src: "/install-steps/android-step2.webp", alt: "Android Chrome menu: tap Install app", n: "2", text: <>Tap <b>Install app</b>.</> },
                  { src: "/install-steps/android-step3.webp", alt: "Android install app dialog: tap Install", n: "3", text: <>Tap <b>Install</b>. Open Purch from Home Screen.</> },
                ].map((s) => (
                  <div key={s.n} style={{ minWidth: 0 }}>
                    <div style={{ borderRadius: 16, overflow: "hidden", border: "3px solid #1b1b22", background: "#fff", boxShadow: "0 8px 18px rgba(24,25,37,0.14)" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={s.src} alt={s.alt} loading="lazy" decoding="async" style={{ display: "block", width: "100%", height: "auto" }} />
                    </div>
                    <p style={{ margin: "9px 0 0", fontSize: 11, lineHeight: 1.4, color: V.graphite }}>
                      <span style={{ display: "inline-flex", width: 17, height: 17, alignItems: "center", justifyContent: "center", borderRadius: 999, background: V.carbon, color: "#fff", fontSize: 9, fontWeight: 700, marginRight: 3, verticalAlign: 1 }}>{s.n}</span>
                      {s.text}
                    </p>
                  </div>
                ))}
              </div>
            </article>

            <article style={{ border: "1px solid #ece7fb", borderRadius: 24, padding: "20px 18px 22px", background: "linear-gradient(180deg, #fff 0%, #fbfaff 100%)", boxShadow: "0 10px 30px rgba(24,25,37,0.045)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 11, marginBottom: 18 }}>
                <div style={{ width: 38, height: 38, borderRadius: 12, display: "flex", alignItems: "center", justifyContent: "center", background: "#efeaff", color: "#5b4bc4", flex: "0 0 auto" }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="6" y="3" width="12" height="18" rx="3" stroke="currentColor" strokeWidth="1.7" /><path d="M10 18h4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: 16, letterSpacing: "-0.02em", color: V.carbon }}>iPhone &amp; iPad</h3>
                  <p style={{ margin: "1px 0 0", fontSize: 12, color: V.graphite }}>Safari browser</p>
                </div>
                <span style={{ marginLeft: "auto", fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", padding: "5px 9px", borderRadius: 999, background: "#f1f0f5", color: "#6b6a78", whiteSpace: "nowrap" }}>4 steps</span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8, alignItems: "start", maxWidth: 800, margin: "0 auto" }}>
                {[
                  { src: "/install-steps/ios-step1.webp", alt: "iPhone Safari: tap the three-dot Page Menu on the Purch landing page", n: "1", text: <>Open site in Safari. Tap <b>•••</b> bottom-right.</> },
                  { src: "/install-steps/ios-step2.webp", alt: "iPhone Safari share sheet: tap Share", n: "2", text: <>Tap <b>Share</b>.</> },
                  { src: "/install-steps/ios-step3.webp", alt: "iPhone share options: tap Add to Home Screen", n: "3", text: <>Scroll, tap <b>Add to Home Screen</b>.</> },
                  { src: "/install-steps/ios-step4.webp", alt: "iPhone Add to Home Screen dialog: keep Open as Web App on and tap Add", n: "4", text: <>Keep <b>Open as Web App</b> on. Tap <b>Add</b>.</> },
                ].map((s) => (
                  <div key={s.n} style={{ minWidth: 0 }}>
                    <div style={{ borderRadius: 16, overflow: "hidden", background: "#fff", boxShadow: "0 8px 18px rgba(24,25,37,0.10)" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={s.src} alt={s.alt} loading="lazy" decoding="async" style={{ display: "block", width: "100%", height: "auto" }} />
                    </div>
                    <p style={{ margin: "9px 0 0", fontSize: 11, lineHeight: 1.4, color: V.graphite }}>
                      <span style={{ display: "inline-flex", width: 17, height: 17, alignItems: "center", justifyContent: "center", borderRadius: 999, background: V.carbon, color: "#fff", fontSize: 9, fontWeight: 700, marginRight: 3, verticalAlign: 1 }}>{s.n}</span>
                      {s.text}
                    </p>
                  </div>
                ))}
              </div>
            </article>
          </div>

          <div style={{ marginTop: 16, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", border: "1px solid #eceaf3", borderRadius: 16, background: V.linen, padding: "12px 16px" }}>
            <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: V.graphite }}>
              <b style={{ color: V.carbon, fontWeight: 650 }}>iPhone/iPad:</b> use Safari. Push alerts need iOS 16.4+ and Home Screen install. <b style={{ color: V.carbon, fontWeight: 650 }}>Open Purch from the Home Screen</b>, then sign in once.
            </p>
          </div>
        </div>
      </section>

      {/* ── CTA banner ── */}
      <section style={{ padding: "72px 24px 84px", background: V.paper }} className="purch-reveal">
        <div
          style={{
            maxWidth: 1040,
            margin: "0 auto",
            textAlign: "center",
            borderRadius: 28,
            padding: "56px 24px",
            background: "radial-gradient(700px 300px at 50% 0%, rgba(124,110,220,0.35), transparent 70%), #181925",
            color: "#fff",
          }}
        >
          <h2
            style={{
              fontSize: "clamp(1.6rem,4vw,36px)",
              lineHeight: 1.2,
              letterSpacing: "-0.035em",
              fontWeight: 600,
              color: "#fff",
              margin: "0 0 14px",
            }}
          >
            Ready to stop guessing with your money?
          </h2>
          <p style={{ fontSize: 16, lineHeight: 1.6, color: "rgba(255,255,255,0.72)", margin: "0 auto 28px", maxWidth: 480 }}>
            Create your account, log your first expense in seconds, and ask your Personal Assistant anything.
          </p>
          <div style={{ display: "flex", justifyContent: "center", gap: 12, flexWrap: "wrap" }}>
            <Link href="/auth/register" style={{ ...primaryBtn, display: "inline-flex", alignItems: "center", gap: 6, textDecoration: "none" }}>
              Create free account <ArrowRight size={15} />
            </Link>
            <Link
              href="/auth/login"
              style={{
                ...pillBtn,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                textDecoration: "none",
                color: "#fff",
                background: "rgba(255,255,255,0.08)",
                border: "1px solid rgba(255,255,255,0.22)",
              }}
            >
              Log in
            </Link>
          </div>
        </div>
      </section>

      {/* ── Footer ── */}
      <footer id="footer" style={{ background: V.linen, borderTop: `1px solid ${V.fog}`, padding: "56px 24px 32px" }}>
        <div style={{ maxWidth: 1120, margin: "0 auto" }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 40, marginBottom: 40 }}>
            <div style={{ maxWidth: 320 }}>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 9 }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/icon-192.png"
                  alt=""
                  width={34}
                  height={34}
                  style={{ width: 34, height: 34, borderRadius: 12, display: "block", boxShadow: "0 4px 12px rgba(91,75,196,0.18)" }}
                />
                <span
                  style={{
                    fontFamily: "'Playfair Display', Georgia, serif",
                    fontWeight: 700,
                    fontStyle: "italic",
                    fontSize: 24,
                    background: "linear-gradient(135deg, #5b4bc4, #8575e8)",
                    WebkitBackgroundClip: "text",
                    WebkitTextFillColor: "transparent",
                    letterSpacing: "-0.02em",
                  }}
                >
                  Purch
                </span>
              </div>
              <p style={{ fontSize: 12.5, lineHeight: 1.6, color: V.ash, marginTop: 8 }}>
                Created by Aivann Herald Martinez. Built for Filipino money habits.
              </p>
              <div style={{ display: "flex", gap: 14, marginTop: 12 }}>
                <a href="https://github.com/vanzmhl" target="_blank" rel="noopener noreferrer" style={{ color: V.graphite }} aria-label="GitHub">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" /></svg>
                </a>
                <a href="mailto:aivann.martinez@gmail.com" style={{ color: V.graphite }} aria-label="Email">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2" /><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" /></svg>
                </a>
                <a href="https://linkedin.com/in/aivannmartinez" target="_blank" rel="noopener noreferrer" style={{ color: V.graphite }} aria-label="LinkedIn">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.607H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" /></svg>
                </a>
              </div>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 40 }}>
              <div>
                <h4 style={{ fontSize: 11.5, fontWeight: 600, color: V.ash, textTransform: "uppercase", letterSpacing: "0.08em", margin: "0 0 12px" }}>Product</h4>
                <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                  <Link href="#features" style={{ fontSize: 14, color: V.graphite, textDecoration: "none" }}>Features</Link>
                  <Link href="#how-it-works" style={{ fontSize: 14, color: V.graphite, textDecoration: "none" }}>How it works</Link>
                  <Link href="/install" style={{ fontSize: 14, color: V.graphite, textDecoration: "none" }}>Install app</Link>
                </div>
              </div>
              <div>
                <h4 style={{ fontSize: 11.5, fontWeight: 600, color: V.ash, textTransform: "uppercase", letterSpacing: "0.08em", margin: "0 0 12px" }}>Account</h4>
                <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                  <Link href="/auth/login" style={{ fontSize: 14, color: V.graphite, textDecoration: "none" }}>Log in</Link>
                  <Link href="/auth/register" style={{ fontSize: 14, color: V.graphite, textDecoration: "none" }}>Create account</Link>
                </div>
              </div>
              <div>
                <h4 style={{ fontSize: 11.5, fontWeight: 600, color: V.ash, textTransform: "uppercase", letterSpacing: "0.08em", margin: "0 0 12px" }}>Legal</h4>
                <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                  <Link href="/legal/terms#terms" style={{ fontSize: 14, color: V.graphite, textDecoration: "none" }}>Terms &amp; Conditions</Link>
                  <Link href="/legal/terms#privacy" style={{ fontSize: 14, color: V.graphite, textDecoration: "none" }}>Privacy Policy</Link>
                </div>
              </div>
              <div>
                <h4 style={{ fontSize: 11.5, fontWeight: 600, color: V.ash, textTransform: "uppercase", letterSpacing: "0.08em", margin: "0 0 12px" }}>Contact</h4>
                <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                  <a href="mailto:aivann.martinez@gmail.com" style={{ fontSize: 14, color: V.graphite, textDecoration: "none" }}>Email us</a>
                </div>
              </div>
            </div>
          </div>
          <div style={{ borderTop: `1px solid ${V.fog}`, paddingTop: 22, display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "space-between", alignItems: "center" }}>
            <p style={{ fontSize: 12, color: V.ash, margin: 0 }}>© 2026 Purch. Built for Filipino money habits.</p>
            <p style={{ fontSize: 12, color: V.ash, margin: 0 }}>Personal budgeting tool — not a licensed financial adviser.</p>
          </div>
        </div>
      </footer>
    </main>
  );
}

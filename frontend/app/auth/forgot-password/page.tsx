"use client";

import { useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.includes("@")) {
      setError("Enter the email address you signed up with.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const supabase = createClient();
      const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/auth/callback?next=/auth/reset-password`,
      });
      if (err) setError(err.message);
      else setSent(true);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[#F5F5F7] px-4">
      <div className="w-full max-w-[400px] rounded-2xl bg-white p-8" style={{ boxShadow: "rgba(0,0,0,0.06) 0px 1px 3px 0px, rgba(0,0,0,0.06) 0px 8px 16px 0px" }}>
        <h1 className="m-0 text-center text-[22px] font-semibold tracking-tight text-[#181925]">Reset your password</h1>
        <p className="mb-6 mt-1 text-center text-[14px] text-[#8a8a8f]">We will email you a secure link to choose a new one.</p>
        {sent ? (
          <div className="rounded-xl bg-[#eaf7ee] px-3 py-3 text-center text-[13px] leading-relaxed text-[#166534]">
            If an account exists for <span className="font-semibold">{email.trim()}</span>, the reset link is on its way. Open it on this device.
          </div>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-3">
            {error && <div className="rounded-lg bg-[#fef2f2] px-3 py-2 text-[13px] text-[#dc2626]">{error}</div>}
            <input className="m-input" type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            <button type="submit" disabled={busy} className="m-btn mt-1">{busy ? "Sending…" : "Send reset link"}</button>
          </form>
        )}
        <p className="mb-0 mt-5 text-center text-[13px] text-[#8a8a8f]">
          <Link href="/auth/login" className="font-medium text-[color:var(--purch-accent)]">Back to log in</Link>
        </p>
      </div>
    </div>
  );
}

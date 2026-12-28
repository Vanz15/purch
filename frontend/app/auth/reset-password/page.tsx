"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [hasSession, setHasSession] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    createClient().auth.getSession().then(({ data }) => {
      setHasSession(!!data.session);
      setReady(true);
    });
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 6) return setError("Use at least 6 characters.");
    if (password !== confirm) return setError("The two passwords do not match.");
    setBusy(true);
    setError("");
    const { error: err } = await createClient().auth.updateUser({ password });
    if (err) {
      setError(err.message);
      setBusy(false);
      return;
    }
    setDone(true);
    setBusy(false);
    setTimeout(() => router.replace("/home"), 900);
  }

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[#F5F5F7] px-4">
      <div className="w-full max-w-[400px] rounded-2xl bg-white p-8" style={{ boxShadow: "rgba(0,0,0,0.06) 0px 1px 3px 0px, rgba(0,0,0,0.06) 0px 8px 16px 0px" }}>
        <h1 className="m-0 text-center text-[22px] font-semibold tracking-tight text-[#181925]">Choose a new password</h1>
        {!ready ? (
          <p className="mt-4 text-center text-[13px] text-[#8a8a8f]">Checking your reset link…</p>
        ) : !hasSession ? (
          <p className="mt-4 text-center text-[13px] leading-relaxed text-[#8a8a8f]">
            This reset link is invalid or expired. <Link href="/auth/forgot-password" className="font-medium text-[color:var(--purch-accent)]">Request a new one</Link>.
          </p>
        ) : done ? (
          <p className="mt-4 rounded-xl bg-[#eaf7ee] px-3 py-3 text-center text-[13px] text-[#166534]">Password updated. Taking you to Home…</p>
        ) : (
          <form onSubmit={submit} className="mt-5 flex flex-col gap-3">
            {error && <div className="rounded-lg bg-[#fef2f2] px-3 py-2 text-[13px] text-[#dc2626]">{error}</div>}
            <input className="m-input" type="password" autoComplete="new-password" placeholder="New password (min. 6 characters)" value={password} onChange={(e) => setPassword(e.target.value)} />
            <input className="m-input" type="password" autoComplete="new-password" placeholder="Repeat new password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            <button type="submit" disabled={busy} className="m-btn mt-1">{busy ? "Saving…" : "Update password"}</button>
          </form>
        )}
      </div>
    </div>
  );
}

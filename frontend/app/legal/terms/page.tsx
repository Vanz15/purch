import type { Metadata } from "next";
import Link from "next/link";
import { LegalContent } from "@/components/LegalContent";

export const metadata: Metadata = {
  title: "Terms & Conditions and Privacy Policy — Purch",
  description:
    "Purch Terms & Conditions and Privacy Policy, including how we handle personal data under the Philippine Data Privacy Act of 2012 (RA 10173).",
};

export default function LegalPage() {
  return (
    <main className="min-h-screen bg-[#F5F5F7] px-4 py-8 sm:py-12">
      <div className="mx-auto w-full max-w-[780px]">
        <div className="mb-4 flex items-center justify-between px-1">
          <Link href="/" className="text-[13px] font-medium text-[#5f5f6e] no-underline hover:text-[#181925]">
            ← Back to Purch
          </Link>
          <Link href="/auth/register" className="text-[13px] font-semibold text-[#5b4bc4] no-underline">
            Create account
          </Link>
        </div>

        <article className="rounded-[28px] bg-white px-5 py-7 shadow-[0_8px_30px_rgba(24,25,37,0.06)] sm:px-10 sm:py-10">
          <LegalContent />
        </article>

        <p className="mt-5 text-center text-[12px] text-[#8a8a96]">© 2026 Purch. Built for Filipino money habits.</p>
      </div>
    </main>
  );
}

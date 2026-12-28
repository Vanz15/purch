import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Terms & Conditions and Privacy Policy — Purch",
  description:
    "Purch Terms & Conditions and Privacy Policy, including how we handle personal data under the Philippine Data Privacy Act of 2012 (RA 10173).",
};

const EFFECTIVE = "December 29, 2026";
const CONTACT_EMAIL = "aivann.martinez@gmail.com";

function H3({ id, children }: { id?: string; children: React.ReactNode }) {
  return (
    <h3 id={id} className="mt-5 scroll-mt-6 text-[15px] font-semibold text-[#181925]">
      {children}
    </h3>
  );
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 text-[14px] leading-[1.7] text-[#4b4b57]">{children}</p>;
}

function UL({ children }: { children: React.ReactNode }) {
  return <ul className="mt-3 list-disc space-y-2 pl-5 text-[14px] leading-[1.7] text-[#4b4b57]">{children}</ul>;
}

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
          <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#7c6edc]">Purch Legal</div>
          <h1 className="mt-2 text-[28px] font-semibold leading-tight tracking-[-0.03em] text-[#181925] sm:text-[34px]">
            Terms &amp; Conditions and Privacy Policy
          </h1>
          <p className="mt-2 text-[13px] text-[#7a7a87]">
            Effective date: {EFFECTIVE} · Last updated: {EFFECTIVE}
          </p>

          <div className="mt-5 rounded-2xl border border-[#e8e8ee] bg-[#f8f7ff] p-4 text-[13.5px] leading-relaxed text-[#3c3c49]">
            <strong className="font-semibold text-[#181925]">Plain-language summary.</strong> Purch is a personal budgeting and
            record-keeping tool with an AI assistant. It is not a bank, lender, broker, or licensed financial adviser. AI answers
            can be wrong or outdated — check important facts before deciding. We handle your data under the Philippine Data
            Privacy Act of 2012 (RA 10173). You keep ownership of what you enter.
          </div>

          <nav aria-label="On this page" className="mt-5 flex flex-wrap gap-2 text-[12.5px]">
            <a href="#terms" className="rounded-full border border-[#e4e4ea] px-3 py-1.5 font-medium text-[#3c3c49] no-underline">Terms &amp; Conditions</a>
            <a href="#privacy" className="rounded-full border border-[#e4e4ea] px-3 py-1.5 font-medium text-[#3c3c49] no-underline">Privacy Policy</a>
            <a href="#contact" className="rounded-full border border-[#e4e4ea] px-3 py-1.5 font-medium text-[#3c3c49] no-underline">Contact &amp; DPO</a>
          </nav>

          <hr className="my-8 border-[#eeeef3]" />

          {/* ───────────────────────── TERMS ───────────────────────── */}
          <section aria-labelledby="terms">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#7c6edc]">Part A</div>
            <h2 id="terms" className="mt-1 scroll-mt-6 text-[24px] font-semibold tracking-[-0.025em] text-[#181925]">
              Terms &amp; Conditions
            </h2>
            <P>
              These Terms &amp; Conditions (&ldquo;Terms&rdquo;) govern your access to and use of the Purch website, web
              application, and related services (collectively, the &ldquo;Service&rdquo;), operated by Aivann Herald Martinez
              (&ldquo;Purch,&rdquo; &ldquo;we,&rdquo; &ldquo;us,&rdquo; or &ldquo;our&rdquo;) in the Philippines. By creating an
              account, accessing, or using the Service, you agree to be bound by these Terms and our Privacy Policy below. If you
              do not agree, do not use the Service.
            </P>

            <H3>1. The Service</H3>
            <P>
              Purch is a personal finance tracking and budgeting tool for Philippine users. Depending on the features available
              at the time, it lets you: log income and expenses through chat or forms; create and manage wallets/accounts;
              record transfers, debts, and receivables; set monthly category limits and commitments; view spending summaries;
              keep a daily check-in streak; and chat with an AI &ldquo;Personal Assistant&rdquo; that can answer questions and
              give general money information based on data you provide. The Service is currently offered free of charge during
              its soft-launch period.
            </P>
            <P>
              We may add, change, limit, suspend, or discontinue any part of the Service at any time. The Service is provided
              on a best-effort basis and may contain errors, experience downtime, lose data, or change without notice. It is not
              a payment service, bank, e-wallet, lending platform, or accounting system of record. Keep your own records of
              important transactions and official documents.
            </P>

            <H3>2. Eligibility and your account</H3>
            <UL>
              <li>You must be at least eighteen (18) years old and legally competent to enter into a contract. If you are a minor, you may use the Service only with the consent and supervision of your parent or legal guardian, who agrees to these Terms on your behalf.</li>
              <li>You must provide accurate, current, and complete registration information and keep it updated.</li>
              <li>You are responsible for all activity under your account and for keeping your login credentials and device secure. Do not share your account. Tell us immediately at <a className="font-medium text-[#5b4bc4]" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> if you suspect unauthorized access.</li>
              <li>We may suspend, restrict, or terminate accounts that violate these Terms, threaten the security or integrity of the Service, or are required to be restricted by law.</li>
            </UL>

            <H3>3. Not financial, investment, tax, or legal advice</H3>
            <P>
              Purch is not a bank, lender, payment processor, broker, investment adviser, insurer, or licensed financial
              adviser. Nothing in the Service — including calculations, projections, budget rules, articles, prompts, web search
              results, or replies from the Personal Assistant — is a recommendation, solicitation, or personalized advice to buy,
              sell, hold, borrow, lend, or invest in any product or asset. No fiduciary, advisory, or professional relationship
              is created.
            </P>
            <P>
              AI-generated content can be inaccurate, incomplete, outdated, or entirely wrong, including numbers, rates, prices,
              and legal or tax statements. Web lookup results are pulled from third-party search snippets and may be wrong or
              stale. Projections and rules rely on assumptions and inputs you provide and do not guarantee future results. Always
              verify important information with official sources (such as BSP, SEC, BIR, SSS, Pag-IBIG, PhilHealth, your bank,
              or your employer) and consult a licensed professional before making significant decisions. You are solely
              responsible for your financial decisions.
            </P>

            <H3>4. Your content and licence to us</H3>
            <P>
              You keep ownership of the information, text, amounts, wallet names, messages, and other content you submit
              (&ldquo;Your Content&rdquo;). You grant Purch a non-exclusive, worldwide, royalty-free licence to host, store,
              copy, process, transmit, display, and back up Your Content solely as needed to operate, secure, and improve the
              Service, comply with law, and enforce these Terms. You represent that you have the right to submit Your Content
              and that doing so does not violate any law or third-party right.
            </P>
            <P>
              Do not submit other people&rsquo;s personal or financial information unless you have their authority. Do not enter
              passwords, one-time PINs/OTPs, full bank or card numbers, or government-issued ID numbers into the chat. If you
              include sensitive personal information in free-text fields, it will be processed as part of the Service as
              described in the Privacy Policy.
            </P>

            <H3>5. Acceptable use</H3>
            <P>You agree not to, and not to allow anyone to:</P>
            <UL>
              <li>use the Service for unlawful, fraudulent, deceptive, or harmful purposes, including money laundering, tax evasion, or financing unlawful activity;</li>
              <li>violate any Philippine law, including RA 10175 (Cybercrime Prevention Act of 2012), RA 8792 (Electronic Commerce Act), RA 10173 (Data Privacy Act), or applicable consumer, intellectual property, and anti-fraud laws;</li>
              <li>impersonate any person, misrepresent your identity, or access another user&rsquo;s account or data;</li>
              <li>probe, scan, or test the vulnerability of the Service, bypass rate limits or security controls, scrape or overload our systems, or introduce malware;</li>
              <li>reverse engineer, copy, resell, sublicense, or commercially exploit the Service without our written permission; or</li>
              <li>upload or send content that is unlawful, defamatory, harassing, hateful, or infringes another person&rsquo;s rights.</li>
            </UL>

            <H3>6. AI Personal Assistant and usage limits</H3>
            <P>
              The Personal Assistant sends your message, a limited recent conversation context, and a snapshot of your account
              data (such as income, budgets, wallet balances, recent transactions, and your money rules) to third-party AI
              providers for processing, and may query a web search provider for time-sensitive questions. AI outputs are
              automated and may be inaccurate. To keep the Service available to everyone, AI asks are currently limited (for
              example, fifty asks per rolling five-hour window and two hundred per rolling twenty-four hours per account); we may
              adjust limits, and attempts to bypass them are a breach of these Terms. We may log technical details (such as
              response time, errors, and usage counts) to operate and secure the Service.
            </P>

            <H3>7. Intellectual property</H3>
            <P>
              The Service, including the Purch name, logo, pouch mascot, interface, design, text, graphics, and software, is
              owned by Purch or its licensors and protected by Philippine and international intellectual property laws. We grant
              you a limited, personal, non-exclusive, non-transferable, revocable licence to use the Service for your own
              personal, non-commercial purposes in accordance with these Terms. All rights not expressly granted are reserved.
            </P>

            <H3>8. Third-party services</H3>
            <P>
              The Service relies on third-party providers for authentication, database, hosting, content delivery, AI inference,
              and web search. Your use of the Service is also subject to any applicable terms of those providers. We are not
              responsible for third-party services, links, or content, and we do not control their availability. A list of the
              providers that process personal data is in the Privacy Policy.
            </P>

            <H3>9. Disclaimers</H3>
            <P>
              To the maximum extent permitted by Philippine law, the Service is provided &ldquo;as is&rdquo; and &ldquo;as
              available,&rdquo; without warranties of any kind, express or implied, including merchantability, fitness for a
              particular purpose, accuracy, completeness, title, non-infringement, uninterrupted or error-free operation, or
              that data will not be lost or corrupted. We do not warrant that any calculation, projection, AI reply, web result,
              or budget alert is accurate or suitable for your circumstances. Nothing in these Terms excludes or limits any
              right or warranty that cannot be waived or limited under the Consumer Act of the Philippines (RA 7394), the Data
              Privacy Act, or other applicable law.
            </P>

            <H3>10. Limitation of liability</H3>
            <P>
              To the maximum extent permitted by law, Purch and its owner, contributors, and service providers will not be
              liable for any indirect, incidental, special, consequential, exemplary, or punitive damages, or for any loss of
              profits, revenue, savings, data, goodwill, or opportunity, arising from or related to your use of or inability to
              use the Service, reliance on any AI or web content, or unauthorized access to your account, even if advised of the
              possibility. Our total aggregate liability for all claims relating to the Service will not exceed the greater of
              (a) the total fees you paid us for the Service in the twelve (12) months before the event giving rise to the claim,
              or (b) One Thousand Pesos (₱1,000.00). These limits do not apply to fraud, willful misconduct, gross negligence,
              death or personal injury, or any liability that cannot be limited by law.
            </P>

            <H3>11. Indemnity</H3>
            <P>
              To the extent permitted by law, you agree to indemnify and hold harmless Purch, its owner, and its service
              providers from claims, damages, losses, liabilities, and reasonable expenses (including legal fees) arising out of
              your breach of these Terms, your misuse of the Service, Your Content, or your violation of any law or third-party
              right.
            </P>

            <H3>12. Suspension, termination, and changes</H3>
            <P>
              You may stop using the Service at any time. We may suspend or terminate your access if you breach these Terms, if
              needed to protect users or the Service, or if required by law. We may update these Terms from time to time by
              posting the revised version with a new effective date; material changes will be notified through the Service or
              email where practicable. Continued use after the effective date means you accept the updated Terms. If you do not
              agree, stop using the Service.
            </P>

            <H3>13. Governing law and disputes</H3>
            <P>
              These Terms are governed by the laws of the Republic of the Philippines. Before filing a claim, you agree to
              contact us and attempt in good faith to resolve the dispute for at least thirty (30) days. Subject to any
              mandatory venue or consumer protection rules, the courts of Metro Manila shall have exclusive jurisdiction over
              disputes arising from these Terms or the Service. If any provision is held unenforceable, the rest remains in
              effect. Our failure to enforce a provision is not a waiver.
            </P>

            <H3>14. Contact</H3>
            <P>
              Questions about these Terms: Aivann Herald Martinez, <a className="font-medium text-[#5b4bc4]" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </P>
          </section>

          <hr className="my-10 border-[#eeeef3]" />

          {/* ───────────────────────── PRIVACY ───────────────────────── */}
          <section aria-labelledby="privacy">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#7c6edc]">Part B</div>
            <h2 id="privacy" className="mt-1 scroll-mt-6 text-[24px] font-semibold tracking-[-0.025em] text-[#181925]">
              Privacy Policy
            </h2>
            <P>
              This Privacy Policy explains how Purch collects, uses, stores, shares, and protects your personal data in
              accordance with the Data Privacy Act of 2012 (RA 10173), its Implementing Rules and Regulations, and issuances of
              the National Privacy Commission (&ldquo;NPC&rdquo;). It applies to the Purch website and web application.
            </P>

            <H3>1. Who is responsible for your data</H3>
            <P>
              Purch is operated by Aivann Herald Martinez, based in the Philippines, who acts as the Personal Information
              Controller for the data described here. For privacy requests and concerns, contact our Data Protection Officer
              (DPO) using the details in Section 14.
            </P>

            <H3>2. Principles and lawful basis</H3>
            <P>
              We process personal data fairly, lawfully, and transparently for legitimate and specified purposes, and we keep
              it accurate, relevant, and no longer than necessary. Depending on the activity, our lawful basis is: (a) performance
              of our contract with you (providing the Service); (b) your consent (creating an account, optional features, and any
              sensitive personal information you choose to enter); (c) our legitimate interests in securing, maintaining, and
              improving the Service and preventing abuse; and (d) compliance with legal obligations. You may withdraw consent at
              any time, without affecting processing that was lawful before withdrawal.
            </P>

            <H3>3. Personal data we collect</H3>
            <UL>
              <li><strong>Account data:</strong> email address, username/display name, password (stored in hashed form by our authentication provider), sign-in method, referral source, and — if you sign in with Google — your Google account name, email address, and profile picture.</li>
              <li><strong>Financial data you enter:</strong> income, transactions (items, amounts, categories, dates, wallet involved), wallet names and balances, budgets and monthly category limits, bills/commitments, emergency fund figures, goals, investment preferences and risk profile, and check-in dates.</li>
              <li><strong>Chat and AI data:</strong> messages you send, AI replies, conversation titles and history, and any content you include in them. Time-sensitive questions may trigger a web search using the text of your question.</li>
              <li><strong>Technical and usage data:</strong> IP address, device/browser type, timestamps, error and security logs, authentication tokens, usage counts for AI ask limits, and locally stored data (such as chat drafts/history and session information in your browser&rsquo;s localStorage).</li>
              <li><strong>Communications:</strong> messages you send us for support or privacy requests.</li>
            </UL>
            <P>
              We do not ask for and do not need your government-issued ID numbers, bank account or card numbers, passwords to
              other services, or health information. Please do not enter these, or another person&rsquo;s personal data, into the
              Service.
            </P>

            <H3>4. How we use your data</H3>
            <UL>
              <li>To create and secure your account, authenticate you, and sync your data across your devices.</li>
              <li>To provide the features you use: logging and totaling transactions, wallet balances, budgets, spending summaries, streak tracking, and category-limit alerts.</li>
              <li>To generate Personal Assistant replies: we send your message, recent conversation context, and an account snapshot to our AI providers (see Section 6).</li>
              <li>To enforce ask limits, prevent fraud and abuse, maintain security, debug errors, and measure performance.</li>
              <li>To respond to your requests, comply with legal obligations, and enforce our Terms.</li>
              <li>To improve the Service using aggregated or de-identified information that no longer identifies you.</li>
            </UL>
            <P>We do not sell, rent, or trade your personal data, and we do not use third-party advertising trackers in the Service.</P>

            <H3>5. Automated processing and AI</H3>
            <P>
              Your Personal Assistant replies are generated automatically. The account snapshot sent to the AI provider may
              include your name, take-home pay, emergency fund status, category limits, wallet balances, monthly spending,
              recent transactions, and your money rules. AI outputs may be inaccurate and are not decisions about your
              eligibility, creditworthiness, or legal rights. You can use Purch without the AI chat, using the manual log and
              profile features.
            </P>

            <H3>6. Service providers and sharing</H3>
            <P>We share personal data only as needed to run the Service, with providers bound to process it on our behalf:</P>
            <UL>
              <li><strong>Supabase</strong> — authentication and PostgreSQL database hosting.</li>
              <li><strong>Vercel</strong> — frontend website hosting and content delivery.</li>
              <li><strong>Render</strong> — backend API hosting.</li>
              <li><strong>OpenCode Go and Groq</strong> — AI model inference for Personal Assistant replies.</li>
              <li><strong>DuckDuckGo</strong> — web search when a question needs current information (search query text is sent).</li>
            </UL>
            <P>
              We may also disclose data if required by law, court order, subpoena, or a lawful request from the NPC or other
              competent authority; to investigate fraud, abuse, or security incidents; to protect our rights or user safety; or
              as part of a merger, acquisition, or sale of assets, with appropriate notice. We do not share your financial data
              with advertisers or data brokers.
            </P>

            <H3>7. Storage, security, and retention</H3>
            <P>
              Your data is stored in our Supabase PostgreSQL database and hosted infrastructure, which may be located outside
              the Philippines. We use technical and organizational safeguards including encrypted connections (HTTPS/TLS),
              row-level security policies to separate each account&rsquo;s data, hashed passwords handled by Supabase Auth, and
              restricted access to production credentials. No method of transmission or storage is completely secure; you use
              the Service at your own risk and should protect your device and credentials.
            </P>
            <P>
              We keep personal data while your account is active and as needed to provide the Service. When you request
              deletion, we will delete or anonymize your data within thirty (30) days unless we must keep it longer for legal,
              security, or dispute-resolution reasons. Backups may persist for a limited period before being overwritten. If a
              personal data breach occurs, we will notify the NPC and affected users as required by RA 10173, its IRR, and NPC
              issuances.
            </P>

            <H3>8. Cross-border transfers</H3>
            <P>
              Some of our providers process data outside the Philippines (for example, in the United States or Singapore). By
              using the Service, you acknowledge that your data may be transferred to and processed in other countries. We take
              reasonable steps to ensure transfers comply with the Data Privacy Act and that recipients protect your data under
              contractual or equivalent safeguards. We remain accountable for personal data transferred to our processors.
            </P>

            <H3>9. Your rights under RA 10173</H3>
            <P>Subject to the conditions and exceptions in the Data Privacy Act, you have the right to:</P>
            <UL>
              <li><strong>Be informed</strong> whether personal data relating to you is being or has been processed;</li>
              <li><strong>Object</strong> to processing based on consent or legitimate interests;</li>
              <li><strong>Access</strong> the contents of your personal data and how it is being processed;</li>
              <li><strong>Correct</strong> inaccurate or incomplete data, and request rectification;</li>
              <li><strong>Erasure or blocking</strong> of data on legal grounds, such as withdrawal of consent, unlawful processing, or no longer necessary for the purpose;</li>
              <li><strong>Damages</strong> for violations of your rights, as provided by law;</li>
              <li><strong>Data portability</strong> to obtain a copy of your data in an electronic or structured format where technically feasible; and</li>
              <li><strong>Complain</strong> to the National Privacy Commission, and to have your rights exercised by your heirs or lawful representative.</li>
            </UL>
            <P>
              To exercise these rights, email <a className="font-medium text-[#5b4bc4]" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
              We may verify your identity before acting. We will respond within fifteen (15) days of receiving a complete
              request, or as otherwise required by NPC rules, and will explain if we cannot act on a request and why.
            </P>

            <H3>10. Cookies and local storage</H3>
            <P>
              We use browser localStorage and session storage to keep you signed in, remember your preferences, and store chat
              history/drafts so the app works smoothly. We do not use advertising cookies. Your browser settings let you clear
              or block local storage, but some features (like local chat history or staying signed in) may stop working.
            </P>

            <H3>11. Children</H3>
            <P>
              The Service is intended for users eighteen (18) years old and above. Minors may use it only with the consent and
              supervision of a parent or legal guardian. If we learn that we collected personal data from a minor without
              guardian consent, we will delete it. If you believe a minor provided data without consent, contact us.
            </P>

            <H3>12. Sensitive personal information</H3>
            <P>
              Please do not submit government IDs, bank or card numbers, account passwords, OTPs, health records, or other
              sensitive personal information, or another person&rsquo;s personal data without authority. If you choose to include
              sensitive information in a message or free-text field, you consent to its processing as part of the Service for
              the purposes described here. You may ask us to delete it at any time.
            </P>

            <H3>13. Changes to this Privacy Policy</H3>
            <P>
              We may update this Privacy Policy from time to time. The revised version will be posted here with a new effective
              date, and we will notify you through the Service or email where the change is material. Your continued use after
              the effective date means you acknowledge the updated policy.
            </P>

            <H3 id="contact">14. Contact, DPO, and complaints</H3>
            <P>
              For questions, data subject requests, or complaints, contact our Data Protection Officer:
              <br />
              <strong>Aivann Herald Martinez</strong> — DPO / Privacy Contact
              <br />
              Email: <a className="font-medium text-[#5b4bc4]" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
            </P>
            <P>
              If you are not satisfied with our response, you may file a complaint with the National Privacy Commission:
              <br />
              National Privacy Commission, 5th Floor Delegation Building, PICC Complex, Roxas Boulevard, Pasay City<br />
              Email: <a className="font-medium text-[#5b4bc4]" href="mailto:complaints@privacy.gov.ph">complaints@privacy.gov.ph</a> ·
              Website: <a className="font-medium text-[#5b4bc4]" href="https://privacy.gov.ph" target="_blank" rel="noopener noreferrer">privacy.gov.ph</a>
            </P>
          </section>

          <hr className="my-8 border-[#eeeef3]" />
          <p className="text-[12px] leading-relaxed text-[#7a7a87]">
            By creating an account or continuing to use Purch, you confirm that you have read, understood, and agreed to these
            Terms &amp; Conditions and this Privacy Policy.
          </p>
        </article>

        <p className="mt-5 text-center text-[12px] text-[#8a8a96]">© 2026 Purch. Built for Filipino money habits.</p>
      </div>
    </main>
  );
}

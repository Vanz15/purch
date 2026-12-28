# Decisions, 2026-12-25

- Deployment: frontend and backend both run as separate Vercel projects from `vercel-migration`; Render is retired. Environment variables are managed in Vercel project settings.
- Model provider: OpenCode Go subscription (`OPENCODE_API_KEY`, default base `https://opencode.ai/inference/go/v1`, model `deepseek-v4.1-flash`). `GROQ_API_KEY` remains a fallback when no OpenCode key is set. User is the only site user, so internal-use terms apply.
- Chat retries: frontend sends `client_request_id`; backend keeps a bounded 10-minute in-memory response cache keyed by `(user_id, request_id)` and replays successful replies on retry.
- Model input: last 6 chat turns are sent as bounded context; category hints are free text and resolved against the user's real categories; query periods include yesterday, last week, last month, this year. Unclear categories and unsupported requests get explicit replies listing what Purch can do.
- Transaction direction: `transactions.transaction_type` (`purchase|given|received|lent|borrowed`, default `purchase`). Inflows (`received`, `borrowed`) add to wallet balance and are excluded from spending analytics/budgets/queries. Migration: `docs/migrations/2026-12-25_transaction_type.sql`.

## 2026-12-28 — 001 mobile-first shell

- Spec-driven: Spec Kit initialized (`specify 1.5.1`, opencode integration). Constitution in `.specify/memory/constitution.md`; feature 001 in `specs/001-mobile-advisor-shell/`.
- Profile stored as one JSONB document in `user_profiles` (`GET/PUT /api/profile`); validates money fields, paydays, category/commitment lists. Migration also enables RLS on `user_profiles`, `wallets`, `wallet_ledger` (policies match JWT email or uid).
- Transaction edits/deletes now reconcile linked wallets through `wallet_backend.revise_transaction_wallet` and `void_transaction_wallet`. Manual `POST /api/transactions` is the same write path as chat (not retried client-side to avoid duplicates).
- Onboarding is a 5-step wizard (You, Money, Plan, Commitments, Rules); onboarding accounts are managed from Plan → `/wallets` instead of being created in the wizard.
- Next: 002 grounded advisor context; 003 markets + reminders. Markets tab is not shown yet.

## 2026-12-28 — 002 guided onboarding, personalization, premium Home

- Onboarding is discovery-first (You → Income → Spending → Dues & savings → Goals & risk → Review). No seeded owner values, no universal rules list. Estimates allowed.
- Profile gains: age, living_with, dependents, income_type, essential_spending, wants_spending, giving_spending, crypto_enabled, fi_age, risk_reaction. Backward compatible: old profiles without discovery fields fall back to category totals; crypto_enabled derived from cap when missing.
- Crypto is opt-in (default off, cap 0). Rules and coach note from `analyzeProfile()` are derived from the user's own numbers.
- Hard cap (UI + API): category limits ≤ monthly take-home; categories + debt/bill dues ≤ take-home. Giving commitments are excluded from dues (already counted in giving_spending).
- Onboarding runs full-screen without the dock; safe-area top padding applied to mobile pages.
- Home redesigned: brand mark + avatar, date line, serif greeting, dark hero card for left-to-spend, Needs/Wants/Giving row, personalised next-move note, hairline plan rows, recent activity.
- Backend FastAPI version bumped to "002" as a deploy marker (checked via /openapi.json).

## 2026-12-28 — 004 Hairline UI components

- Added `components/hairline/` (spending-ring, balance-meter, streak-chain + number-roll, text-morph, ui-interaction-motion) from Hairline registry JSON (MIT). No new npm deps.
- shadcn tokens (`--background`, `--foreground`, `--muted`, `--border`, `--ring`, `--chart-1..5`) + `@theme inline` added to globals.css.
- Home now includes: SpendingRing (categories vs budget, drill into top items loaded per open from transactions API), BalanceMeter (take-home vs spent + dues), StreakChain (daily check-in, stored in `profile.checkins`).
- Profile accepts `checkins` (validated, sorted, max 400). FastAPI version marker 004.

## 2026-12-28 — 005 Composer, what-if split, account cards, chat + wallets redesign

- Chat rewritten: Inter thread, suggestion chips, wallet-pick chips, tone selector, clear, and Hairline `Textarea` composer (grows to 6 rows, Cmd/Ctrl+Enter submits) with send action. Chat writes clear the client read cache so Home/Log reflect them.
- Plan gains "What-if salary split": Hairline `RatioBalancer` with Needs/Wants/Savings/Giving; drag to explore ratios, peso amounts from take-home; not persisted.
- Accounts (`/wallets`) redesigned: net worth strip, grouped hairline lists, add/edit/archive/restore/delete sheet, and original `WalletCardStack` fan-out cards (inspired by prav.in Wallet Stack; no paid code/licence used).
- Home: SpendingRing now shows legend + category label for single-category months; profile icon is a UserRound glyph; StreakChain colors are purple (#5b4bc4 → #a78bfa).
- Log: each row shows date + time; header shows "Last updated <time>".

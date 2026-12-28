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

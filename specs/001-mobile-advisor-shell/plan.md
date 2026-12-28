# Implementation Plan: Mobile-first advisor shell and per-user onboarding

**Branch**: `001-mobile-advisor-shell` | **Date**: 2026-12-28 | **Spec**: [spec.md](./spec.md)

## Summary

Replace the chat-only three-tab layout with a mobile-first shell (Home, Log, Chat, Plan + centered quick-log button), add cloud-persisted per-user profiles and onboarding, add manual transaction creation and make transaction edits/deletes keep wallet balances correct. Chat stays as-is; grounded advisor context and markets/reminders follow in later features.

## Technical Context

**Language/Version**: TypeScript (Next.js 16.3.3, React 19.2.8, Tailwind 4) + Python 3.11+ (FastAPI) on Vercel

**Primary Dependencies**: existing `@supabase/ssr`, `@supabase/supabase-js`, `lucide-react`; backend FastAPI, SQLAlchemy, existing JWT deps. No new packages.

**Storage**: Supabase Postgres + Supabase Auth. New table `user_profiles(user_id text primary key, data jsonb, onboarding_complete boolean, created_at, updated_at)` with RLS. Migration SQL under `docs/migrations/`.

**Testing**: `cd frontend && npm run build`; `cd backend && .venv/Scripts/python -m pytest tests -q`; pytest tests for profile scoping and transaction/wallet correction added where SQLite mocks allow.

**Target Platform**: mobile web browsers (390px baseline) and desktop; Vercel frontend + backend.

**Project Type**: web application (existing repo `C:\Users\aivan\purch`).

**Performance Goals**: Home renders after one profile call + one analytics call; no blocking new endpoints.

**Constraints**: free tier only; no new dependency; no custom design system; keep existing API retry behavior; do not break chat flow; never trust client user_id.

**Scale/Scope**: 2 private users; 4 new pages (`/home`, `/onboarding`, `/log`, `/plan`) + 2 redirects; one new router; one new table; two migration concerns (new table + RLS enable for wallets/ledger).

## Constitution Check

- I. User Data Is Private: profile router scopes by `get_current_user_id`; RLS enabled for `user_profiles`, `wallets`, `wallet_ledger`. PASS.
- II. Database Owns Numbers: Home totals come from `/api/analytics` + `GET /api/profile`; manual and chat writes share `insert_transaction` + `wallet_backend.apply_transaction`. PASS.
- III. Mobile First: new pages use the mobile baseline (dvh, safe-area, 16px inputs, hover media query, dock with safe-area padding). PASS.
- IV. Smallest Change: profile stored as one JSONB document instead of 3 tables; no new dependencies; old pages redirect instead of rebuild. PASS.
- V. Spec Before Code: this plan follows spec 001. PASS.

Post-design re-check: same. No violations.

## Project Structure

### Documentation (this feature)

```text
specs/001-mobile-advisor-shell/
  spec.md
  plan.md
  research.md
  data-model.md
  quickstart.md
  contracts/api.md
  checklists/requirements.md
  tasks.md
```

### Source Code (repository root)

```text
backend/app/
  routers/profile.py            # NEW: GET/PUT /api/profile (JSONB document)
  routers/transactions.py       # ADD POST "" and wallet reconciliation on PUT/DELETE
  services/wallet_backend.py    # ADD revise/void helpers for transaction-linked ledger rows
  services/db_backend.py        # timezone fix for month/day windows if needed
  main.py                       # include profile router

frontend/
  app/home/page.tsx             # NEW: mobile-first Home (greeting, plan cards, recent)
  app/onboarding/page.tsx       # NEW: multi-step wizard -> PUT /api/profile (+ wallets)
  app/log/page.tsx              # NEW: quick-log sheet + transaction list + edit/delete
  app/plan/page.tsx             # NEW: edit plan fields, categories, commitments, rules
  app/analytics/page.tsx        # redirect -> /home
  app/wallets/page.tsx          # redirect -> /plan#accounts (or keep behind link)
  app/page.tsx                  # signed-in users redirect to /home; remove guest entry
  app/globals.css               # mobile-native baseline + dock/sheet styles
  lib/api.ts                    # add profile.get/save + transactions.create
  lib/profile.ts                # NEW: shared profile types/defaults
  lib/ui.tsx                    # NAV -> Home/Log/Chat/Plan; dark mobile dock with center +
  components/MobileDock.tsx     # (optional) dock stays inside ui.tsx if small

docs/migrations/
  2026-12-28_profiles_and_rls.sql   # user_profiles + RLS on profile/wallets/wallet_ledger
```

## Phases

1. **Foundations**: migration file, profile router, transaction create + wallet correction, timezone fix.
2. **Mobile shell**: CSS baseline, nav + dock, Home.
3. **Onboarding + Log + Plan**: wizard, quick-log, plan editor, redirects, auth cleanup.
4. **Verify**: build, pytest, manual 390px checks.

## Complexity Tracking

No constitution violations. Deferred: 002 grounded advisor context; 003 markets + reminders; password reset link is included as a small P2 task.

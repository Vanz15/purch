---
description: "Task list for 001 mobile advisor shell"
---

# Tasks: Mobile-first advisor shell and per-user onboarding

**Input**: `specs/001-mobile-advisor-shell/` (spec, plan, data-model, contracts)
**Tests**: backend pytest for new profile + transaction behavior; frontend `npm run build`; manual phone checks in quickstart.

## Phase 1: Foundations (backend)

- [x] T001 Add migration `docs/migrations/2026-12-28_profiles_and_rls.sql`: create `user_profiles` (user_id text PK, data jsonb, onboarding_complete bool, timestamps), enable RLS + owner policies on `user_profiles`, `wallets`, `wallet_ledger`.
- [x] T002 Add `backend/app/routers/profile.py` with `GET /api/profile` and `PUT /api/profile` (validated JSON document, upsert on user_id, default doc when absent, 503 if table missing).
- [x] T003 Register profile router in `backend/app/main.py`.
- [x] T004 Add `POST /api/transactions` in `backend/app/routers/transactions.py` (insert purchase; apply wallet outflow + ledger when wallet_id is owned).
- [x] T005 Add wallet reconciliation for transaction edits/deletes: `revise_transaction_wallet` + `void_transaction_wallet` in `backend/app/services/wallet_backend.py`; call from PUT/DELETE in transactions router.
- [x] T006 Fix Asia/Manila day/month boundaries in analytics queries (`backend/app/routers/analytics.py`, `services/db_backend.py` `pg_get_month_spent`).
- [x] T007 Add backend tests `backend/tests/test_profile_and_transactions.py` (profile validation/defaults; wallet revise/void math with fake engine or sqlite; run pytest).

## Phase 2: Mobile shell

- [x] T008 Add mobile-native baseline + inspo styles to `frontend/app/globals.css` (dvh, safe areas, 16px inputs, hover media query, tap highlight, dock/sheet/card classes).
- [x] T009 Update `frontend/lib/api.ts`: `profile.get/save`, `transactions.create`.
- [x] T010 Add `frontend/lib/profile.ts`: Profile types, defaults, kinds, normalisation, formatting helpers.
- [x] T011 Update `frontend/lib/ui.tsx`: NAV = Home, Log, Chat, Plan; dark mobile dock with centered "+" linking to `/log?add=1`; active states; safe-area padding; avatar menu link to `/plan` (sign out remains).
- [x] T012 Update `frontend/app/layout.tsx`: `viewport` export (viewport-fit=cover, theme-color) and mobile-friendly body wrapper; remove guest-only copy.

## Phase 3: Pages (P1)

- [x] T013 `frontend/app/home/page.tsx`: auth + profile fetch → redirect `/onboarding` if incomplete; greeting; spent vs plan; needs/wants/giving; EF progress; debt remaining; recent transactions; quiet bell/avatar header.
- [x] T014 `frontend/app/onboarding/page.tsx`: steps You → Money → Plan → Commitments → Rules; saves profile via PUT; accounts stay managed in `/wallets` from Plan; redirects Home.
- [x] T015 `frontend/app/log/page.tsx`: transaction list + quick-log sheet (amount, item, kind chips, category chips, account); edit and delete; `?add=1` opens sheet.
- [x] T016 `frontend/app/plan/page.tsx`: edit profile fields, category limits, commitments, rules; accounts section linking to wallets; save via PUT.
- [x] T017 Redirects & auth cleanup: `/analytics` → `/home`, `/wallets` stays reachable from Plan (or redirect to `/plan#accounts`), landing redirects signed-in users to `/home`, remove guest entry from landing + use `next=/home` after login/register. Forgot/reset password pages + login link.

## Phase 4: Verify

- [x] T018 Run backend pytest and frontend `npm run build`; fix failures.
- [x] T019 Update `README.md`, `docs/agent-wiki/decisions.md`, `known-issues.md`; commit changes (no push without go-ahead).

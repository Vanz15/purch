# Plan: 002 guided onboarding, personalization, premium Home

**Spec**: [spec.md](./spec.md) · **Date**: 2026-12-28

## Approach
- Extend the single JSON profile (no new tables). Backend `clean_profile` in `backend/app/routers/profile.py` validates new fields and the take-home caps; `_merge_defaults` treats legacy profiles (no `crypto_enabled`) as enabled only if `crypto_cap_pct > 0`.
- Frontend `frontend/lib/profile.ts`: new fields, `analyzeProfile()` (spending, dues, surplus, savings rate, EF target/gap/months, FI projection at 7% nominal, priority text, personalised rules), `TOTAL_CAP` helpers shared by onboarding and Plan.
- Rewrite `frontend/app/onboarding/page.tsx` as a 6-step discovery flow without the dock; Review generates categories from estimates and lets the user add/remove categories; block next/finish on validation and caps.
- Update `frontend/app/plan/page.tsx`: optional crypto cap toggle, same cap validation, labelled commitment fields (allow clear due day / payday), personalised rules list.
- Redesign `frontend/app/home/page.tsx` as editorial dashboard; CSS: safe-area top padding on mobile, serif display greeting, dark hero card; remove fake status pills and dead bell.
- Add `version="002"` to FastAPI app so deploy verification is observable.

## Files
`backend/app/routers/profile.py`, `backend/app/main.py`, `backend/tests/test_profile_and_transactions.py`, `frontend/lib/profile.ts`, `frontend/app/onboarding/page.tsx`, `frontend/app/plan/page.tsx`, `frontend/app/home/page.tsx`, `frontend/app/globals.css`, `specs/002-...`.

## Verify
`pytest tests -q` (backend), `npm run build` (frontend), manual: onboarding with no crypto → crypto absent from rules; add category above take-home blocked; clear due day allowed; Home personalised note matches answers.

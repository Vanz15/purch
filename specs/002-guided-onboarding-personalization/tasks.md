# Tasks: 002 guided onboarding, personalization, premium Home

- [x] T001 Backend: extend `DEFAULT_PROFILE` + `clean_profile` with discovery fields, optional crypto, take-home cap validation; legacy defaults in `_merge_defaults`.
- [x] T002 Backend: add `version="002"` to FastAPI app; extend tests for new fields, crypto off/on, cap violations; run pytest.
- [x] T003 Frontend `lib/profile.ts`: new fields + defaults, remove owner-specific default categories, add `analyzeProfile` (EF target/gap/months, surplus, savings rate, FI projection, priority, rules), helpers for cap validation.
- [x] T004 Rewrite `app/onboarding/page.tsx`: 6-step discovery (You, Income, Spending, Dues & savings, Goals & risk, Review), estimate hints, blank-able day fields with labels, crypto opt-in, generated categories with add/remove and cap enforcement, personalised analysis + rules, finish saves `onboarding_complete`.
- [x] T005 Update `app/plan/page.tsx`: crypto toggle, labelled commitments, clearable day fields, same cap validation, personalised rules list.
- [x] T006 Redesign `app/home/page.tsx` premium/editorial; update `globals.css` safe-area top padding and new utility styles.
- [x] T007 Verify: frontend build, backend pytest; commit, push, confirm Render/Vercel deploy version 002.

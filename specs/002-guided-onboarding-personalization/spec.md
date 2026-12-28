# Feature Specification: Guided discovery onboarding, personalization and premium Home

**Feature Branch**: `002-guided-onboarding-personalization` · **Created**: 2026-12-28 · **Status**: Approved for implementation

## User Scenarios

### US1 — Discovery onboarding (P1)
A new user is asked only what the adviser needs to know, can answer with estimates, and sees a short setup — not someone else's numbers.
- Steps: You (name, age, living with, dependents) → Income (take-home, two paydays, income type) → Spending (monthly essentials, wants, family/giving — estimates allowed) → Dues & savings (commitments with labelled fields, emergency savings today) → Goals & risk (optional FI age, reaction to a 30% drop) → Review (crypto opt-in, generated plan, rules, finish).
- No pre-filled personal limits, no pre-written rules from another person. Nothing about the app owner is hard-coded.

### US2 — Personalised analysis (P1)
From the answers the app derives: total spending, dues, surplus, savings rate, emergency-fund target (6 × essentials), EF gap and months-to-fill at current surplus, FI target (25 × annual spending) and projected corpus at the chosen age (7% nominal), a priority sentence, and a short list of rules tied to the user's own debt, EF, crypto choice and risk answer. Review step shows this before finishing; Home uses it.

### US3 — Optional crypto cap (P1)
Crypto is off by default. A user who does not want crypto never sees or sets a cap. Turning it on asks for a cap % (default 5). Turning it off stores 0 and removes crypto from the rules.

### US4 — Editable categories with a hard cap (P1)
Categories and limits are generated from the user's own estimates. Add / remove category in both onboarding Review and Plan. Category limits can never exceed monthly take-home pay, and category limits plus debt/bill dues can never exceed take-home. Enforced in the UI and in `PUT /api/profile`.

### US5 — Labelled commitments (P1)
Every commitment field has a visible label: Name, Amount (₱), Due day (1–31), Type (Debt payment / Bill). Due-day and payday fields can be cleared while typing and are validated on Continue/Save instead of snapping to 1.

### US6 — Premium Home (P1)
Home is redesigned as an editorial, restrained dashboard: brand mark + avatar, date and serif greeting, one dark hero card for "left to spend" with a thin progress bar and a quiet Needs/Wants/Giving row, one personalised priority note, "Your plan" hairline rows (EF, commitments, optional FI projection), and Recent activity. No fake status pills, no rainbow icons, no "how can I help" assistant cliché.

## Requirements
- FR-001 Profile document gains: `age`, `living_with`, `dependents`, `income_type`, `essential_spending`, `wants_spending`, `giving_spending`, `crypto_enabled`, `fi_age`, `risk_reaction`. Existing fields stay.
- FR-002 `clean_profile` validates ranges and enforces the take-home caps above; `crypto_enabled=false` forces `crypto_cap_pct=0`; enabled requires cap > 0.
- FR-003 Onboarding is a standalone full-screen flow without the bottom dock; safe-area top padding on all mobile pages.
- FR-004 Home and Plan read derived analysis from `analyzeProfile(profile)` in `lib/profile.ts`.
- FR-005 `GET /api/profile` stays backward compatible with profiles saved before feature 002.

## Success Criteria
- A new user can finish onboarding with estimates in under 2 minutes; no step shows another person's data.
- Adding a category or raising a limit beyond take-home (or take-home minus dues) is blocked with a clear message in UI and API.
- Build and backend tests pass; profile validation tests cover caps, crypto off, and new fields.

## Out of scope
Grounded advisor context (003), markets/reminders, multi-currency, changing legacy `/wallets` UI.

# Feature Specification: Flexible income sources, broader investing options, readable Home, cached navigation

**Feature Branch**: `003-flexible-sources-ux` · **Created**: 2026-12-28 · **Status**: Implemented

## Changes
- **Multiple income sources**: onboarding + Plan edit a list of income sources (name, monthly take-home, optional payday). `monthly_income` is the sum; `paydays` derive from the sources. Stored as `income_sources` in the profile document.
- **Investments beyond crypto**: replaces the crypto-only toggle with multi-select investments (`index`, `stocks`, `bonds`, `reits`, `crypto`, `gold`, `business`, `other`; default none). A cap appears only when a high-risk option (crypto or single stocks) is selected and applies to that bucket (`risk_cap_pct`, default 5). Rules mention the chosen investments; no crypto rule when crypto is not chosen.
- **Home legibility**: Inter everywhere (no serif headlines, no mono micro-labels); sentence-case labels at 12–15px; clearer contrast; greeting moved below the avatar/date row like the reference, in Inter; larger tabular numbers.
- **Faster navigation**: auth state and short-lived GET reads (profile, analytics, transactions, wallets) are cached in memory for 45s and invalidated on writes; Home warms transactions/wallets so Log opens instantly. No full-page loading flash when cached.
- Backend validates `income_sources`, `investments`, `risk_cap_pct`; legacy profiles derive `investments=["crypto"]` and `risk_cap_pct` from the old crypto fields. FastAPI version marker `003`.

## Out of scope
Grounded advisor context, markets, reminders.

# Feature: Hairline UI component adaptations

**Branch**: `004-hairline-adaptations` · **Date**: 2026-12-28 · **Status**: Implemented

Three MIT-licensed Hairline UI components were copied from their registry JSON into `frontend/components/hairline/` (no shadcn CLI init, no new npm deps; only existing `lucide-react` and React 19). Shared deps: `number-roll.tsx`, `text-morph.tsx`, `ui-interaction-motion.ts`. shadcn tokens mapped in `app/globals.css` (`@theme inline` + `:root` values for background, foreground, muted, border, ring, chart-1..5).

## Fit and adaptation
| Component | Where | Data | Adaptation |
|---|---|---|---|
| **SpendingRing** | Home → "Where it went" | `analytics.categories` (value = spent this month) + profile category limit as `budget`; `children` loaded on open from `GET /api/transactions?category=…` grouped by item (top 8) | Only shown when there is spending; ring 272px / 44px thick. Opens into top items (no sub-category model exists). |
| **BalanceMeter** | Home → "Cash flow this month" | inflow = take-home pay (`monthly_income`); outflow = month spending + debt/bill dues ("Spent + dues") | Displayed in PHP, en-PH. Shows cash-flow surplus/deficit; the plan's budget surplus stays in the hero/plan rows. |
| **StreakChain** | Home → "Daily money check-in" | New `profile.checkins: string[]` (YYYY-MM-DD, max 400) in the profile JSON; history built from days since first check-in; `best` computed client-side; `freezes=0` | Controlled `today`; `onCompleteToday` saves the profile via `PUT /api/profile` (failure re-opens the ring). No history before the first check-in so new users do not see fake missed days. |

## Rejected/deferred
- No nested merchant/sub-category persistence — children are derived per open from transactions; if categories grow, cache per month.
- No streak freeze mechanic; `freezes` always 0.
- Not used on Plan/Log yet; Home is the single showcase to avoid duplicate heavy components.

## Backend
`clean_profile` now accepts `checkins` (validated ISO dates, deduped, sorted). FastAPI version marker `004`.

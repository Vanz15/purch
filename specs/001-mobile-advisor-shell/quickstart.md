# Quickstart & Verification: 001

## Prerequisites

1. Supabase project restored; `/health` on backend returns `"postgres": true`.
2. Apply migrations in Supabase SQL editor:
   - `docs/migrations/2026-12-25_transaction_type.sql` (existing)
   - `docs/migrations/2026-12-28_profiles_and_rls.sql` (new)
3. Backend env vars present on Vercel; frontend env vars point to backend URL.

## Local run

```powershell
# backend
cd backend
.\.venv\Scripts\python -m pytest tests -q
uvicorn app.main:app --reload --port 8000

# frontend
cd frontend
npm run dev
```

## Verification scenarios

1. **Onboarding**: sign up a fresh account → `/home` redirects to `/onboarding` → complete wizard → lands on Home with greeting and zeros/saved values. Reload → data persists.
2. **Second user**: sign up another account → independent onboarding; none of user 1's transactions/wallets show.
3. **Quick log**: Home "+" → amount 120, "Coffee", Want/Dining Out, account Cash → save. Log shows row; Home spent +120; Cash balance −120.
4. **Edit/delete**: edit amount to 150 → balance −150; delete → balance restored.
5. **Chat**: log "coffee 150 gcash" in chat → appears in Log and Home totals.
6. **Mobile**: 390px width, no horizontal scroll on Home/Log/Chat/Plan/Onboarding; dock clears iPhone home indicator; inputs do not zoom (≥16px).
7. **Auth**: signed-out visit to `/home` redirects to `/auth/login`; guest button absent; forgot-password sends email and callback opens reset screen.

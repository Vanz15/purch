# Purch

Chat-based budget tracker. `frontend/` is Next.js on Vercel, `backend/` is FastAPI on Vercel, Supabase holds the data and logins. Setup is in `README.md`.

## Verify

- Frontend, from `frontend/`: `npm run build`
- Backend, from `backend/`: `python -m pytest tests -q`

`npm run lint` already fails with 49 errors. Do not add new ones.

## Rules

- Every query on user data filters by `user_id` from `get_current_user_id`. Never trust an id or pending state sent by the browser.
- A chat write must be safe to retry: `frontend/lib/api.ts` retries failed requests.
- Balances and totals come from the database. A model never calculates them.
- `backend/smoke_test.py` and `backend/verify_phase3.py` write to the configured database. Never run them against production.
- `backend/app/services/db_backend.py` replaces functions in `db/models.py` at startup. Change both, or the edit has no effect.
- Do not rename `REFLEX_DB_URL`. The Vercel backend deployment uses it.
- Read `frontend/AGENTS.md` before writing Next.js code.
- No push, deploy or production write unless the user asks. `vercel-migration` is the production branch; frontend and backend are separate Vercel projects with env vars set in the Vercel dashboard.

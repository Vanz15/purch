# Purch

Chat-based budget tracker. Type "coffee 150 gcash" and Purch logs the purchase, updates the wallet and watches the budget. Amounts are in Philippine pesos.

## Stack

| Path | What it is | Hosted on |
|---|---|---|
| `frontend/` | Next.js 16, React 19, Tailwind 4 | Vercel |
| `backend/` | FastAPI: chat, wallets, budgets, analytics, guest login | Vercel |
| Database and login | Supabase Postgres and Supabase Auth | Supabase |

The browser signs in with Supabase and sends its access token to the backend. The backend verifies the token and talks to Postgres. Guests get a token from the backend instead.

Inside `backend/app/`, `llm/` holds the model calls, `agent/` turns a message into actions, `services/` holds wallet and database logic, and `routers/` holds the HTTP routes.

## Run it locally

Backend, from `backend/`:

```bash
python -m venv .venv
.venv/Scripts/activate        # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env          # then fill it in
uvicorn app.main:app --reload --port 8000
```

`GET /health` returns `"postgres": true` when the database is connected.

Frontend, from `frontend/`:

```bash
npm ci
npm run dev
```

`frontend/.env.local` needs:

```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
NEXT_PUBLIC_API_URL=
```

`NEXT_PUBLIC_API_URL` is the backend URL. On localhost the frontend ignores it and uses port 8000.

## Backend environment variables

Set these in the backend Vercel project (Settings -> Environment Variables). Vercel deployment config is dashboard-managed; the repo has no platform manifest.

| Variable | Purpose |
|---|---|
| `REFLEX_DB_URL` or `DB_URL` | Postgres connection string. The first name is historical. |
| `SUPABASE_URL` | Verifies Supabase logins |
| `SUPABASE_JWT_SECRET` | Signs and verifies guest tokens |
| `OPENCODE_API_KEY` | Primary model provider: OpenCode Go subscription key |
| `OPENCODE_BASE_URL` | Optional; defaults to `https://opencode.ai/inference/go/v1` |
| `LLM_MODEL` | Optional model override; defaults to `deepseek-v4.1-flash` on OpenCode Go |
| `GROQ_API_KEY` | Fallback provider when `OPENCODE_API_KEY` is unset |
| `FRONTEND_ORIGIN` | Allowed browser origins, comma-separated |

## Database migrations

Run `docs/migrations/2026-12-25_transaction_type.sql` once in the Supabase SQL editor (or psql). It adds `transactions.transaction_type` so received/borrowed money is not counted as spending or subtracted from wallets. The backend still runs without it, but direction tracking stays off until it is applied.

## Check your changes

```bash
cd frontend && npm run build
cd backend && pip install pytest && python -m pytest tests -q
```

Tests that call the live model are skipped unless `GROQ_API_KEY` is set. `smoke_test.py` and `verify_phase3.py` write to the configured database, so never point them at production.

## Deployment

GitHub branch `vercel-migration` is production. Frontend and backend are separate Vercel projects built from this repo (project roots `frontend/` and `backend/`). The frontend Vercel project needs `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `NEXT_PUBLIC_API_URL` pointing at the backend Vercel URL. The backend project needs the environment variables above. Render is no longer used.

## History

The earlier Reflex app is at the git tag `reflex-final`, and the Streamlit app before it is at `streamlit-v1`.

## 001 mobile shell (2026-12-28)

- New screens: `/onboarding`, `/home`, `/log`, `/plan`. `/analytics` redirects to `/home`; `/wallets` stays reachable from Plan.
- Shell: dark mobile dock (Home · Log · + · Chat · Plan) rendered by `PageShell`; desktop keeps the pill navbar.
- Profile: one JSON document per user in `user_profiles` via `GET/PUT /api/profile` (`backend/app/routers/profile.py`).
- Manual entry: `POST /api/transactions` (optionally subtracts from a wallet). Editing/deleting a transaction now corrects the linked wallet through `wallet_backend.revise_transaction_wallet` / `void_transaction_wallet`.
- Apply `docs/migrations/2026-12-28_profiles_and_rls.sql` in Supabase (adds `user_profiles`, enables RLS on `user_profiles`, `wallets`, `wallet_ledger`).
- Guest fallback removed from `lib/api.ts`; login/register/callback now land on `/home`; password reset pages added.
- Spec, plan and tasks live in `specs/001-mobile-advisor-shell/`; Spec Kit files in `.specify/` and `.opencode/commands/speckit.*`.

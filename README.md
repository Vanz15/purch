# Purch

Chat-based budget tracker. Type "coffee 150 gcash" and Purch logs the purchase, updates the wallet and watches the budget. Amounts are in Philippine pesos.

## Stack

| Path | What it is | Hosted on |
|---|---|---|
| `frontend/` | Next.js 16, React 19, Tailwind 4 | Vercel |
| `backend/` | FastAPI: chat, wallets, budgets, analytics, guest login | Render (`render.yaml`) |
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

| Variable | Purpose |
|---|---|
| `REFLEX_DB_URL` or `DB_URL` | Postgres connection string. The first name is historical. |
| `SUPABASE_URL` | Verifies Supabase logins |
| `SUPABASE_JWT_SECRET` | Signs and verifies guest tokens |
| `GROQ_API_KEY` | Model provider |
| `FRONTEND_ORIGIN` | Allowed browser origins, comma-separated |

## Check your changes

```bash
cd frontend && npm run build
cd backend && pip install pytest && python -m pytest tests -q
```

Tests that call the live model are skipped unless `GROQ_API_KEY` is set. `smoke_test.py` and `verify_phase3.py` write to the configured database, so never point them at production.

## History

The earlier Reflex app is at the git tag `reflex-final`, and the Streamlit app before it is at `streamlit-v1`.

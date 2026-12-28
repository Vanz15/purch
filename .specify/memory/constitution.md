# Purch Constitution

## Core Principles

### I. User Data Is Private by Default
Every row a user owns is scoped by the authenticated `user_id` from `get_current_user_id`. Row Level Security is enabled on every user table before any second user is invited. The browser never supplies its own identity.
Rationale: the app is shared by two real people; a missing filter or policy leaks one person's money.

### II. The Database Owns the Numbers
Balances, spending totals, and plan progress are computed from stored data, never by a language model. Manual entry and chat entry call the same write path. Editing or deleting a money record keeps derived balances correct.
Rationale: wrong money numbers destroy trust faster than any missing feature.

### III. Mobile First, Native Feel
Every screen is designed at 390px first and checked against the mobile-native baseline: `100dvh`, safe-area insets, 16px inputs, no sticky hover, no tap highlight, `touch-action: manipulation`, thumb-reachable primary actions.
Rationale: the app is used on a phone at the counter, not on a laptop.

### IV. Smallest Change That Works
Prefer existing code, platform features and standard library. No new dependency for what a few lines do. No abstraction or option nobody asked for. Delete dead code and dead links instead of hiding them.
Rationale: it is a two-person finance tool and a portfolio piece; every line is maintained by one developer.

### V. Spec Before Code, Verify Before Done
Every feature has a spec, plan and task list under `specs/` before implementation. A task is done only after its stated check runs: `npm run build` in `frontend/`, `python -m pytest tests -q` in `backend/`, and the described manual check. No push or production write without the user's go-ahead.
Rationale: changes to money logic must be reviewable and reversible.

## Security Constraints
- All user-data queries filter by `user_id`; RLS on every table in Supabase.
- Secrets stay in Vercel environment variables; never committed.
- Transaction writes are retry-safe (`client_request_id` on chat).
- Guest mode is removed; only real Supabase accounts (email/password or Google).

## Development Workflow
- Spec Kit artifacts live in `.specify/` and `specs/NNN-feature/`.
- Tests: `cd backend && .venv\Scripts\python -m pytest tests -q`; build: `cd frontend && npm run build`.
- `frontend/lib/api.ts` retries failed requests; keep writes idempotent.
- Changing `app/services/db_backend.py` often requires changing `app/db/models.py` too.

## Governance
This constitution supersedes ad-hoc preferences. Amendments require a note in `docs/agent-wiki/decisions.md` and a version bump here.

**Version**: 1.0.0 | **Ratified**: 2026-12-28 | **Last Amended**: 2026-12-28

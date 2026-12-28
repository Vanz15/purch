# Known issues, 2026-12-25

Reproduced means a script showed it. The rest comes from reading the code.

## Blocks all use

1. Supabase was restored on 2026-12-25. Confirm `/health` reports `"postgres": true` after deploy.

## Money and data safety

2. Fixed 2026-12-25: "lent 300 to Maria" no longer returns 500 after saving. `send_message` initializes `result = {}`, and identical `client_request_id` retries replay the first response instead of writing again.
3. Fixed 2026-12-25: `update_transaction` and `delete_transaction` now require `user_id` and filter `WHERE id = :id AND user_id = :uid`. API routes return 404 when nothing matched.
4. The recorded schema has row level security off for `wallets` and `wallet_ledger`. If the public Supabase key has table access, anyone can read them. Check the live settings.
5. Fixed 2026-12-25: received/borrowed money adds to the wallet and is excluded from spending totals. Requires `docs/migrations/2026-12-25_transaction_type.sql` in Supabase; code falls back safely until it runs.
6. Deleting or editing a transaction does not correct the wallet balance.
7. When one message logs several purchases without a wallet, only the first gets a wallet prompt.

## Reliability

8. If Postgres is down at startup, the backend stays in fallback mode until restart.
9. Routes are `async` but make blocking database and model calls, so one slow chat stalls every user.
10. "Today" and "this month" use the server's UTC clock in DB queries, which is wrong in Manila until 08:00.
11. There is no rate limit on guest tokens or chat, so anyone can use up the model budget.

## Product and cost

12. One purchase still makes three or four model calls: split, extract, sometimes wallet, then comment. Now on OpenCode Go (`deepseek-v4.1-flash`) unless `GROQ_API_KEY` is the only key.
13. Recent chat turns (last 6) are now sent to the model; structured pending states still round-trip per request.
14. There is no password reset.
15. `npm run lint` reports 49 errors.

## 2026-12-28 — status after 001

- Fixed: edit/delete transaction now corrects the linked wallet balance (wallet_backend revise/void). Multi-purchase prompt and other items remain as above.
- RLS migration for `wallets`, `wallet_ledger`, `user_profiles` is written but must be applied in Supabase.
- Guest UI entry removed; `/api/guest-token` route still exists (unused by frontend). Rate limits still missing.
- Onboarding does not create wallets; add accounts from Plan → Manage accounts.
- New pages are client-rendered and need a manual phone pass (auth + Supabase env required).

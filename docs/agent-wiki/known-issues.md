# Known issues, 2026-12-25

Reproduced means a script showed it. The rest comes from reading the code.

## Blocks all use

1. The Supabase host in use does not resolve. The live backend reports `"postgres": false`.

## Money and data safety

2. Reproduced: "lent 300 to Maria" saves the loan, then returns 500, because `send_message` in `routers/chat.py` reads `result` on paths that never set it. The frontend sends the request three times, so 900 is saved. Wallet questions, currency replies and edit confirmations read it too.
3. `pg_update_transaction` and `pg_delete_transaction` filter by id only. A signed-in user or guest can change or delete anyone's transaction by its number.
4. The recorded schema has row level security off for `wallets` and `wallet_ledger`. If the public Supabase key has table access, anyone can read them. Check the live settings.
5. Received and borrowed money is subtracted from the wallet and counted as spending, since `transactions` has no direction column.
6. Deleting or editing a transaction does not correct the wallet balance.
7. When one message logs several purchases without a wallet, only the first gets a wallet prompt.

## Reliability

8. If Postgres is down at startup, the backend stays in fallback mode until restart.
9. Routes are `async` but make blocking database and model calls, so one slow chat stalls every user.
10. "Today" and "this month" use the server's UTC clock, which is wrong in Manila until 08:00.
11. There is no rate limit on guest tokens or chat, so anyone can use up the model budget.

## Product and cost

12. One purchase makes three or four model calls: split, extract, sometimes wallet, then comment.
13. Each message is handled without earlier turns, so follow-up questions fail.
14. There is no password reset.
15. `npm run lint` reports 49 errors.

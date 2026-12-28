# Research Notes: 001 Mobile advisor shell

- **Profile storage**: one `user_profiles` row with a JSONB document. Three normalized tables (categories, commitments, settings) add joins and migrations for no benefit at 2 users. Server validates the document on PUT.
- **Identity**: tokens are verified by the existing `get_current_user_id` (email or sub). New table keyed by the same text `user_id` used by wallets/transactions/budgets.
- **RLS**: Supabase REST is reachable with the public anon key, so `user_profiles`, `wallets` and `wallet_ledger` need RLS enabled plus owner policies. Backend uses the direct Postgres URL and still filters by `user_id`.
- **Wallet reconciliation**: `wallet_ledger` stores `transaction_id`, `amount_delta` and `entry_type`; reversing is `balance -= amount_delta` and removing the ledger row; revision is applying `new_delta - old_delta`.
- **Manual create**: reuse `backend.insert_transaction` then `wallet_backend.apply_transaction(user_id, wallet_id, amount, item, tx_id, "purchase")` — identical to chat writes.
- **Mobile baseline**: `100dvh`, `viewport-fit=cover` + `env(safe-area-inset-bottom)`, 16px inputs, hover only under `(hover:hover) and (pointer:fine)`, `-webkit-tap-highlight-color: transparent`, `touch-action: manipulation`, `overscroll-behavior:none` on root. Tailwind v4 `hover:` already compiles to hover-capable query; custom CSS uses the media query.
- **Visual direction (from reference)**: white canvas, large friendly greeting (first line ink, second line muted grey), light grey rounded list card with rows + colored status pills, dark pill composer/dock, big white circular "+" in the dock, avatar top-left, quiet bell top-right.
- **No new dependencies**: no chart lib yet, no state library; each page is a client component calling `lib/api.ts`. Keep TypeScript simple.
- **Old pages**: `/analytics` and `/wallets` become redirects; wallets UI is linked from Plan (accounts section) rather than being a tab. Guest mode removed from landing/login.

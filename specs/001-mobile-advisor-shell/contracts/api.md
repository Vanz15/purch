# API Contracts: 001 Mobile advisor shell

All routes require `Authorization: Bearer <Supabase access token>` and derive `user_id` from `get_current_user_id`. Errors: 401 bad token, 400 validation, 503 storage unavailable.

## GET /api/profile

Response 200:

```json
{
  "profile": {
    "display_name": "",
    "currency": "PHP",
    "timezone": "Asia/Manila",
    "monthly_income": 0,
    "paydays": [15, 30],
    "ef_current": 0,
    "ef_target": 0,
    "crypto_cap_pct": 5,
    "rules_accepted": false,
    "categories": [],
    "commitments": []
  },
  "onboarding_complete": false,
  "exists": false
}
```

`exists=false` when no row is stored yet; `profile` is then the server default.

## PUT /api/profile

Request:

```json
{ "data": { "...profile fields...": "..." }, "onboarding_complete": true }
```

Response 200: `{"ok": true, "onboarding_complete": true}`. Upserts on `user_id`. Invalid non-numeric/negative money fields → 400. Unknown keys ignored.

## POST /api/transactions

Request:

```json
{ "item": "Coffee", "amount": 120, "category": "Food & Groceries", "wallet_id": 3, "tx_date": "2026-12-28" }
```

- `amount` > 0; `item`, `category` non-empty trimmed strings; `wallet_id` optional.
- Inserts a `purchase` transaction for the user. If `wallet_id` is provided and owned by the user, applies a wallet outflow and ledger entry tied to the transaction id.
- Response 200: `{"ok": true, "transaction_id": 123, "wallet_balance": 880.0}` (`wallet_balance` omitted when no wallet).

## PUT /api/transactions/{id} (existing, extended)

Updates item/amount/category. If the transaction has a linked wallet ledger row and amount changed, the wallet balance and ledger delta are corrected by the difference.

## DELETE /api/transactions/{id} (existing, extended)

Deletes the transaction and reverses its linked ledger row so the wallet balance returns to what it would be without the purchase.

## Existing endpoints reused

- `GET /api/analytics?year=&month=` — month totals, categories, budgets, recent.
- `GET/POST /api/wallets` — accounts created during onboarding and managed from Plan.

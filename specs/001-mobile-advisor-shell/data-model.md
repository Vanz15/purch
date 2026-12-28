# Data Model: 001 Mobile advisor shell

## user_profiles (new)

| Column | Type | Notes |
|---|---|---|
| user_id | text PK | verified JWT identity (email/sub) from backend |
| data | jsonb not null default '{}' | profile document below |
| onboarding_complete | boolean not null default false | guards `/onboarding` redirect |
| created_at | timestamptz default now() | |
| updated_at | timestamptz default now() | |

RLS: enabled. Policies: select/insert/update/delete for `auth.uid()::text = user_id` (mirrors existing `users` table policies). Backend connects with the Postgres role and also filters every query by `user_id`.

### `data` document (validated server-side, unknown keys ignored)

```json
{
  "display_name": "Aivan",
  "currency": "PHP",
  "timezone": "Asia/Manila",
  "monthly_income": 18500,
  "paydays": [15, 30],
  "ef_current": 30000,
  "ef_target": 60000,
  "crypto_cap_pct": 5,
  "rules_accepted": true,
  "categories": [
    {"name": "Food & Groceries", "kind": "need", "monthly_limit": 4000},
    {"name": "Dining Out", "kind": "want", "monthly_limit": 1200},
    {"name": "Family Support", "kind": "giving", "monthly_limit": 2000}
  ],
  "commitments": [
    {"name": "SPayLater", "amount": 566.72, "due_day": 15, "kind": "debt", "end_date": "2027-06-15"},
    {"name": "TikTok PayLater", "amount": 37.5, "due_day": 15, "kind": "debt"},
    {"name": "Family support", "amount": 2000, "due_day": 15, "kind": "giving"}
  ]
}
```

Rules: `monthly_income`, `ef_current`, `ef_target`, `monthly_limit`, `amount` are non-negative numbers; `kind` in `need|want|giving` for categories and `debt|bill|giving` for commitments; `due_day` 1–31; `crypto_cap_pct` 0–100. Missing fields get client defaults.

## Existing tables touched

- **transactions**: manual create inserts `user_id, raw_text, item, amount, category, wallet, transaction_type='purchase'`. Edit/delete now also reconcile the linked wallet.
- **wallets / wallet_ledger**: RLS enabled by the new migration; ledger rows keyed by `transaction_id` are revised/removed with the transaction.
- **budgets**: unchanged; legacy chat budgets stay for `/api/analytics`. Profile category limits are the new plan source used by Home.

## Relationships

User (Supabase auth) 1—1 user_profiles; 1—N wallets, transactions, budgets. Wallet 1—N wallet_ledger rows; a ledger row optionally points to one transaction.

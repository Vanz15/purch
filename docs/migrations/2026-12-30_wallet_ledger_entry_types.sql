-- Widen wallet_ledger_entry_type_check to match every ledger entry type the app writes.
-- Symptom (after 2026-12-30_wallet_id_sequences.sql fixed ids):
--   CheckViolation: new row for relation "wallet_ledger" violates check constraint
--   "wallet_ledger_entry_type_check"
-- Failing row example: entry_type = 'income' (also affects 'initial' and
-- 'manual_adjustment' for wallet creation / balance edits).
-- The backend also runs this idempotently at startup (v020+). Run manually in
-- Supabase SQL Editor if the API DB role lacks DDL rights.

DO $$
DECLARE
  cdef text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO cdef
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'wallet_ledger'
    AND c.conname = 'wallet_ledger_entry_type_check';

  IF cdef IS NULL
     OR strpos(cdef, 'income') = 0
     OR strpos(cdef, 'initial') = 0
     OR strpos(cdef, 'manual_adjustment') = 0 THEN
    ALTER TABLE public.wallet_ledger DROP CONSTRAINT IF EXISTS wallet_ledger_entry_type_check;
    ALTER TABLE public.wallet_ledger
      ADD CONSTRAINT wallet_ledger_entry_type_check
      CHECK (entry_type IN ('purchase', 'income', 'transfer_in', 'transfer_out', 'initial', 'manual_adjustment'))
      NOT VALID;
  END IF;
END $$;

-- Verify:
-- select conname, pg_get_constraintdef(oid) as definition, convalidated
-- from pg_constraint
-- where conrelid = 'public.wallet_ledger'::regclass
--   and conname = 'wallet_ledger_entry_type_check';

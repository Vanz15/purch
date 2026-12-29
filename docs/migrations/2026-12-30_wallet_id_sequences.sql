-- Fix missing id defaults on Supabase wallets + wallet_ledger tables.
-- Symptom: pending offline sync fails with "Could not update the account
-- balance. Nothing was saved." because apply_transaction inserts into
-- wallet_ledger without an id and the id column has no default.
-- The backend also runs this idempotently at startup (v019+). Run manually in
-- Supabase SQL Editor if the API DB role lacks DDL rights.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'wallets' AND column_name = 'id'
      AND (is_identity = 'YES' OR column_default IS NOT NULL)
  ) THEN
    CREATE SEQUENCE IF NOT EXISTS public.wallets_id_seq;
    PERFORM setval('public.wallets_id_seq', COALESCE((SELECT MAX(id) FROM public.wallets), 0) + 1, false);
    ALTER TABLE public.wallets ALTER COLUMN id SET DEFAULT nextval('public.wallets_id_seq');
    ALTER SEQUENCE public.wallets_id_seq OWNED BY public.wallets.id;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'wallet_ledger' AND column_name = 'id'
      AND (is_identity = 'YES' OR column_default IS NOT NULL)
  ) THEN
    CREATE SEQUENCE IF NOT EXISTS public.wallet_ledger_id_seq;
    PERFORM setval('public.wallet_ledger_id_seq', COALESCE((SELECT MAX(id) FROM public.wallet_ledger), 0) + 1, false);
    ALTER TABLE public.wallet_ledger ALTER COLUMN id SET DEFAULT nextval('public.wallet_ledger_id_seq');
    ALTER SEQUENCE public.wallet_ledger_id_seq OWNED BY public.wallet_ledger.id;
  END IF;
END $$;

-- Verify:
-- select table_name, column_name, column_default, is_identity
-- from information_schema.columns
-- where table_schema = 'public' and table_name in ('wallets', 'wallet_ledger') and column_name = 'id';

-- Run once in the Supabase SQL editor (or psql) before deploying the backend
-- that records transaction direction. Safe to re-run.
ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS transaction_type text NOT NULL DEFAULT 'purchase';

ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS wallet text DEFAULT '';

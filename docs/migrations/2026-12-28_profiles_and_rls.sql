-- 001: per-user profile document + Row Level Security on profile and wallet tables.
-- Run once in the Supabase SQL editor (safe to re-run).

create table if not exists public.user_profiles (
  user_id text primary key,
  data jsonb not null default '{}'::jsonb,
  onboarding_complete boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_profiles enable row level security;

drop policy if exists "Profiles: owner can read" on public.user_profiles;
create policy "Profiles: owner can read" on public.user_profiles
  for select using (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id);

drop policy if exists "Profiles: owner can insert" on public.user_profiles;
create policy "Profiles: owner can insert" on public.user_profiles
  for insert with check (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id);

drop policy if exists "Profiles: owner can update" on public.user_profiles;
create policy "Profiles: owner can update" on public.user_profiles
  for update using (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id)
  with check (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id);

drop policy if exists "Profiles: owner can delete" on public.user_profiles;
create policy "Profiles: owner can delete" on public.user_profiles
  for delete using (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id);

-- Wallet tables were created without RLS. user_id stores the owner's email
-- (same convention as transactions), so match on the JWT email, falling back
-- to the auth uid for rows keyed by uuid.
alter table public.wallets enable row level security;
drop policy if exists "Wallets: owner full access" on public.wallets;
create policy "Wallets: owner full access" on public.wallets
  for all using (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id)
  with check (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id);

alter table public.wallet_ledger enable row level security;
drop policy if exists "Wallet ledger: owner full access" on public.wallet_ledger;
create policy "Wallet ledger: owner full access" on public.wallet_ledger
  for all using (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id)
  with check (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id);

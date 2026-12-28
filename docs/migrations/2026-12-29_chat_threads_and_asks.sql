-- 2026-12-29: cross-device chat history + persistent per-account AI ask limits.
-- Apply in Supabase SQL editor (or psql). Safe to re-run.

create table if not exists public.chat_threads (
  id text primary key,
  user_id text not null,
  title text not null default '',
  pinned boolean not null default false,
  generating boolean not null default false,
  turns jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists chat_threads_user_updated_idx
  on public.chat_threads (user_id, updated_at desc);

alter table public.chat_threads enable row level security;

drop policy if exists "Chat threads: owner full access" on public.chat_threads;
create policy "Chat threads: owner full access" on public.chat_threads
  for all
  using (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id)
  with check (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id);

-- One row per AI ask; used to enforce 50 asks / 5 hours and 200 asks / 24 hours
-- per account (across devices). Old rows are pruned by the backend.
create table if not exists public.chat_asks (
  id bigserial primary key,
  user_id text not null,
  asked_at timestamptz not null default now()
);

create index if not exists chat_asks_user_asked_idx
  on public.chat_asks (user_id, asked_at desc);

alter table public.chat_asks enable row level security;

drop policy if exists "Chat asks: owner full access" on public.chat_asks;
create policy "Chat asks: owner full access" on public.chat_asks
  for all
  using (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id)
  with check (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id);

-- Web Push subscriptions, VAPID key persistence, and budget alert dedupe.
-- The backend also runs these statements idempotently at startup; run this
-- manually in the Supabase SQL editor if the API DB role lacks DDL rights.

create table if not exists public.push_config (
    id integer primary key,
    public_key text not null,
    private_key text not null,
    updated_at timestamptz not null default now()
);

create table if not exists public.push_subscriptions (
    user_id text not null,
    endpoint text not null,
    p256dh text not null,
    auth text not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (user_id, endpoint)
);

create index if not exists push_subscriptions_user_idx
    on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
drop policy if exists "Push subscriptions: owner full access" on public.push_subscriptions;
create policy "Push subscriptions: owner full access" on public.push_subscriptions
    for all
    using (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id)
    with check (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id);

create table if not exists public.push_budget_alerts (
    user_id text not null,
    category text not null,
    month text not null,
    threshold integer not null,
    sent_at timestamptz not null default now(),
    primary key (user_id, category, month, threshold)
);

alter table public.push_budget_alerts enable row level security;
drop policy if exists "Push budget alerts: owner full access" on public.push_budget_alerts;
create policy "Push budget alerts: owner full access" on public.push_budget_alerts
    for all
    using (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id)
    with check (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id);

create table if not exists public.push_reminder_sends (
    user_id text not null,
    remind_date text not null,
    remind_time text not null,
    sent_at timestamptz not null default now(),
    primary key (user_id, remind_date, remind_time)
);

alter table public.push_reminder_sends enable row level security;
drop policy if exists "Push reminder sends: owner full access" on public.push_reminder_sends;
create policy "Push reminder sends: owner full access" on public.push_reminder_sends
    for all
    using (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id)
    with check (coalesce(auth.jwt() ->> 'email', auth.uid()::text) = user_id);

alter table public.push_config enable row level security;

-- Reliable free reminder scheduler using Supabase pg_cron + pg_net.
-- Run once in Supabase SQL Editor. Every minute it calls the Render API,
-- which wakes a sleeping Render instance and sends any reminders due in the
-- last 20 minutes. Dedupe in push_reminder_sends prevents duplicates.
--
-- If you set REMINDER_CRON_SECRET in Render, add the same header below:
--   headers := '{"Content-Type":"application/json","X-Cron-Secret":"YOUR_SECRET"}'::jsonb

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('purch-reminders')
where exists (select 1 from cron.job where jobname = 'purch-reminders');

select cron.schedule(
    'purch-reminders',
    '* * * * *',
    $$
    select net.http_post(
        url := 'https://purch-api.onrender.com/api/push/reminders/run',
        headers := '{"Content-Type":"application/json"}'::jsonb,
        body := '{}'::jsonb,
        timeout_milliseconds := 60000
    );
    $$
);

-- Check it: select jobid, schedule, jobname, active from cron.job where jobname = 'purch-reminders';

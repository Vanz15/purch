-- 2026-12-31: chat thread metadata count so listing chats never reads full turns JSONB.
-- Backend also best-effort applies this in chat_store._ensure_turn_count on first use.
alter table public.chat_threads
  add column if not exists turn_count integer not null default 0;

update public.chat_threads
set turn_count = jsonb_array_length(turns)
where turn_count = 0 and jsonb_array_length(turns) > 0;

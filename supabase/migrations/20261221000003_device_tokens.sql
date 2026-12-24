-- Phones that have the Chabuka app and asked for notifications. One row per device token; a token belongs to whoever
-- signed in on that phone last. Push is sent by the API (service role); people can only see and remove their own.
create table if not exists device_tokens (
  token text primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  platform text not null default 'android' check (platform in ('android', 'ios')),
  app_version text,
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

create index if not exists device_tokens_user_idx on device_tokens (user_id);

alter table device_tokens enable row level security;

drop policy if exists device_tokens_own_select on device_tokens;
create policy device_tokens_own_select on device_tokens for select using (user_id = auth.uid());
drop policy if exists device_tokens_own_delete on device_tokens;
create policy device_tokens_own_delete on device_tokens for delete using (user_id = auth.uid());

-- One switch for push. In-app notifications are unaffected.
alter table profiles add column if not exists push_enabled boolean not null default true;

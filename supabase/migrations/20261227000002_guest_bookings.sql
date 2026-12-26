-- Booking without signing up. The request waits here until the guest taps the link we email them; only then does it
-- reach the venue, under a passwordless account for that email address.
create table if not exists public.guest_bookings (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  name text not null,
  phone text not null,
  venue_id uuid not null references public.venues (id) on delete cascade,
  input jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent')),
  user_id uuid references public.profiles (id) on delete cascade,
  result jsonb,
  ip_hash text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists guest_bookings_email on public.guest_bookings (email, created_at);
create index if not exists guest_bookings_user on public.guest_bookings (user_id, venue_id);
alter table public.guest_bookings enable row level security;
-- No policies: only the server reads or writes it.

create or replace function public.user_id_by_email(p_email text) returns uuid
language sql stable security definer set search_path = '' as $$
  select id from auth.users where lower(email) = lower(p_email) limit 1
$$;
revoke all on function public.user_id_by_email(text) from public, anon, authenticated;
grant execute on function public.user_id_by_email(text) to service_role;

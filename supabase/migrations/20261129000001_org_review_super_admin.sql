-- School approval, director transfer support, and a super-admin level.
--
-- Organisations start as 'pending'. Until a platform admin approves one it cannot upload a roster, issue parent links,
-- create teams or enter a season: those handle children's data, so the organisation's identity is checked first.
-- Organisations that existed before this change are approved as they stand.
alter table organisations add column if not exists review_status text not null default 'pending'
  check (review_status in ('pending', 'approved', 'rejected'));
alter table organisations add column if not exists review_note text;
alter table organisations add column if not exists reviewed_by uuid references profiles (id) on delete set null;
alter table organisations add column if not exists reviewed_at timestamptz;

update organisations set review_status = 'approved', reviewed_at = now() where review_status = 'pending';
update organisations set verified = true where review_status = 'approved';

-- Admin levels: 'admin' reviews venues, schools and creators; 'super' also manages the other admins.
alter table platform_admins add column if not exists level text not null default 'admin' check (level in ('admin', 'super'));
alter table platform_admins add column if not exists added_by uuid references profiles (id) on delete set null;

-- Every admin change and every school or venue decision made through the admin screens, kept for good.
create table if not exists admin_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references profiles (id) on delete set null,
  action text not null,
  target text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_created_idx on admin_audit (created_at desc);
alter table admin_audit enable row level security;
-- No policies: only the server (service role) reads or writes it.

-- A client can never approve its own organisation or change its own admin level.
create or replace function organisations_guard_review() returns trigger
language plpgsql
as $$
begin
  if coalesce(auth.role(), 'service_role') = 'service_role' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.review_status := 'pending';
    new.verified := false;
  else
    new.review_status := old.review_status;
    new.review_note := old.review_note;
    new.reviewed_by := old.reviewed_by;
    new.reviewed_at := old.reviewed_at;
    new.verified := old.verified;
  end if;
  return new;
end;
$$;
drop trigger if exists organisations_guard_review_trg on organisations;
create trigger organisations_guard_review_trg before insert or update on organisations
  for each row execute function organisations_guard_review();

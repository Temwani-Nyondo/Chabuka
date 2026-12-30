-- Where a sale on WaitApp stands, so a pay link is shown only once the sale is live. No row means live (every sale made
-- before this, and every sale that needed no review). Written by the API only.
create table if not exists waitapp_sale_status (
  waitapp_event_id text primary key,
  status text not null check (status in ('pending', 'live', 'cancelled')),
  updated_at timestamptz not null default now()
);
alter table waitapp_sale_status enable row level security;
revoke all on waitapp_sale_status from anon, authenticated;

-- Under 18s cannot set themselves up (Data Protection Act No. 3 of 2021, s.17): a parent adds them. This stops a
-- signed-in person saving an under-18 date of birth on their own profile; child accounts made by a parent or school
-- are written by the API and are not affected.
create or replace function refuse_under_18_self() returns trigger language plpgsql as $$
begin
  if coalesce(auth.role(), '') <> 'authenticated' or coalesce(new.account_kind, '') = 'child' then return new; end if;
  if tg_op = 'UPDATE' and new.birth_date is not distinct from old.birth_date and new.birth_year is not distinct from old.birth_year then return new; end if;
  if (new.birth_date is not null and new.birth_date > (current_date - interval '18 years')::date)
     or (new.birth_date is null and new.birth_year is not null and extract(year from current_date)::int - new.birth_year < 18) then
    raise exception 'Chabuka accounts are for adults. A parent or guardian can add you from their own account.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists profiles_adults_only on profiles;
create trigger profiles_adults_only before insert or update on profiles for each row execute function refuse_under_18_self();

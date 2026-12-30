-- Plans (plan step 2). An organisation's or school's fee covers a set number of its own teams ("places"); a person gets
-- one free team period a year. Written and read by the API alone. Nothing here charges anyone while fees are off.

-- A place used in a fee year. year_key is the fee's paid-until date (1970-01-01 before anything is paid). No foreign key
-- on the team: a place used by a team that is later deleted stays used.
create table if not exists org_places (
  org_id uuid not null references organisations (id) on delete cascade,
  year_key date not null,
  team_id uuid not null,
  locked boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (org_id, year_key, team_id)
);
alter table org_places enable row level security;
revoke all on org_places from anon, authenticated;

-- Takes a place, or fixes one already held. False when they are all used. One at a time per organisation.
create or replace function take_org_place(p_org uuid, p_year date, p_team uuid, p_limit integer, p_lock boolean)
returns boolean language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_org::text, 41));
  if exists (select 1 from org_places where org_id = p_org and year_key = p_year and team_id = p_team) then
    if p_lock then update org_places set locked = true where org_id = p_org and year_key = p_year and team_id = p_team; end if;
    return true;
  end if;
  if (select count(*) from org_places where org_id = p_org and year_key = p_year) >= p_limit then return false; end if;
  insert into org_places (org_id, year_key, team_id, locked) values (p_org, p_year, p_team, p_lock);
  return true;
end $$;
revoke all on function take_org_place(uuid, date, uuid, integer, boolean) from public, anon, authenticated;
grant execute on function take_org_place(uuid, date, uuid, integer, boolean) to service_role;

-- Who has owned which team and since when, kept after a team is deleted, so deleting and remaking buys no new free month.
create table if not exists fee_trials (
  user_id uuid not null references profiles (id) on delete cascade,
  team_id uuid not null,
  started_at timestamptz not null default now(),
  primary key (user_id, team_id)
);
alter table fee_trials enable row level security;
revoke all on fee_trials from anon, authenticated;

create or replace function note_team_owner() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.role = 'owner' then
    insert into fee_trials (user_id, team_id) values (new.user_id, new.team_id) on conflict do nothing;
  end if;
  return new;
end $$;
drop trigger if exists team_members_note_owner on team_members;
create trigger team_members_note_owner after insert or update of role on team_members for each row execute function note_team_owner();
insert into fee_trials (user_id, team_id, started_at)
  select m.user_id, m.team_id, t.created_at from team_members m join teams t on t.id = m.team_id where m.role = 'owner'
  on conflict do nothing;

-- A team's earlier names stay in its history.
create table if not exists team_former_names (
  team_id uuid not null references teams (id) on delete cascade,
  name text not null,
  changed_at timestamptz not null default now()
);
create index if not exists team_former_names_team on team_former_names (team_id);
alter table team_former_names enable row level security;
revoke all on team_former_names from anon, authenticated;

create or replace function note_team_rename() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.name is distinct from old.name then insert into team_former_names (team_id, name) values (old.id, old.name); end if;
  return new;
end $$;
drop trigger if exists teams_note_rename on teams;
create trigger teams_note_rename after update of name on teams for each row execute function note_team_rename();

-- The yearly fee may now be an organisation's.
create or replace function apply_fee_payment(p_reference text, p_payer uuid, p_items jsonb, p_amount numeric, p_currency text, p_today date)
returns jsonb language plpgsql set search_path = public as $$
declare
  item jsonb;
  acc fee_accounts%rowtype;
  v_team uuid;
  v_org uuid;
  v_next date;
  v_periods jsonb := '[]'::jsonb;
  v_payment uuid;
begin
  insert into fee_payments (reference, payer_user_id, items, amount, currency)
  values (p_reference, (select id from profiles where id = p_payer), p_items, p_amount, p_currency)
  on conflict (reference) do nothing
  returning id into v_payment;
  if v_payment is null then return jsonb_build_object('duplicate', true, 'periods', '[]'::jsonb); end if;

  for item in select x from jsonb_array_elements(p_items) x order by x ->> 'id' loop
    v_team := case when item ->> 'kind' = 'team' then (item ->> 'id')::uuid end;
    v_org := case when item ->> 'kind' in ('school', 'organisation') then (item ->> 'id')::uuid end;
    -- A team or school deleted since the link was made: the payment is still recorded, for a refund.
    if not exists (select 1 from teams where id = v_team) and not exists (select 1 from organisations where id = v_org) then continue; end if;
    if v_team is not null then
      insert into fee_accounts (team_id) values (v_team) on conflict (team_id) do nothing;
      select * into acc from fee_accounts where team_id = v_team for update;
    else
      insert into fee_accounts (org_id) values (v_org) on conflict (org_id) do nothing;
      select * into acc from fee_accounts where org_id = v_org for update;
    end if;
    v_next := (case when acc.paid_until is not null and p_today <= acc.paid_until + 14 then acc.paid_until else p_today end + interval '12 months')::date;
    update fee_accounts set paid_until = v_next, updated_at = now() where id = acc.id;
    v_periods := v_periods || jsonb_build_object('account', acc.id, 'from', acc.paid_until, 'to', v_next);
  end loop;

  update fee_payments set periods = v_periods where id = v_payment;
  return jsonb_build_object('duplicate', false, 'periods', v_periods);
end;
$$;


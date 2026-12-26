-- Yearly fees (plan Part B, phase 6). One "paid until" date per team, or per school for all its teams. Money is taken
-- on WaitApp; Chabuka only records what WaitApp's signed message says was paid. Written and read by the API alone.

create table if not exists fee_accounts (
  id uuid primary key default gen_random_uuid(),
  team_id uuid unique references teams (id) on delete cascade,
  org_id uuid unique references organisations (id) on delete cascade,
  paid_until date,
  updated_at timestamptz not null default now(),
  constraint fee_accounts_one_owner check ((team_id is null) <> (org_id is null))
);

create table if not exists fee_payments (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  payer_user_id uuid references profiles (id) on delete set null,
  items jsonb not null,
  amount numeric(12, 2),
  currency text,
  status text not null default 'paid' check (status in ('paid', 'refunded')),
  periods jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  refunded_at timestamptz
);

create table if not exists fee_reminders (
  account_id uuid not null references fee_accounts (id) on delete cascade,
  paid_until date not null,
  days_before integer not null,
  sent_at timestamptz not null default now(),
  primary key (account_id, paid_until, days_before)
);

alter table fee_accounts enable row level security;
alter table fee_payments enable row level security;
alter table fee_reminders enable row level security;

-- All or nothing, and once per WaitApp payment. The date rule is the same as nextPaidUntil in packages/shared/src/fees.ts.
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
    v_org := case when item ->> 'kind' = 'school' then (item ->> 'id')::uuid end;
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

-- A refund removes the year it bought.
create or replace function refund_fee_payment(p_reference text) returns boolean language plpgsql set search_path = public as $$
declare
  pay fee_payments%rowtype;
  period jsonb;
begin
  select * into pay from fee_payments where reference = p_reference and status = 'paid' for update;
  if pay.id is null then return false; end if;
  for period in select x from jsonb_array_elements(pay.periods) x loop
    update fee_accounts set
      paid_until = case when paid_until = (period ->> 'to')::date then (period ->> 'from')::date
                        else (paid_until - interval '12 months')::date end,
      updated_at = now()
    where id = (period ->> 'account')::uuid;
  end loop;
  update fee_payments set status = 'refunded', refunded_at = now() where id = pay.id;
  return true;
end;
$$;

revoke all on function apply_fee_payment(text, uuid, jsonb, numeric, text, date) from public, anon, authenticated;
revoke all on function refund_fee_payment(text) from public, anon, authenticated;
grant execute on function apply_fee_payment(text, uuid, jsonb, numeric, text, date) to service_role;
grant execute on function refund_fee_payment(text) to service_role;

-- A captain's browser could add a competition entry directly, which would step past the fee. Entries go through the API.
drop policy if exists competition_entries_write_captain on competition_entries;

-- Billing for organisers (youth plan, phase 5). Paid through WaitApp exactly like race, golf and pool entries: the
-- organiser puts the fee on sale on WaitApp (one ticket type), and each payment carries a reference saying who paid:
--   "season:<seasonId><orgId>"          a school or club's registration fee for an association's season
--   "team:<competitionId><teamId>"      a team's entry fee for a competition
-- WaitApp's commission on the sale is how Chabuka earns from it.

alter table seasons add column if not exists waitapp_event_id text;
alter table seasons add column if not exists waitapp_checkout_url text;
-- The currency WaitApp sells in: the organiser's own WaitApp account currency (ZMW, MWK, KES, UGX...), recorded when
-- payments open. Chabuka shows fees in it; until then it falls back to Kwacha (Chabuka launched in Lusaka).
alter table seasons add column if not exists fee_currency text;
alter table competitions add column if not exists fee_currency text;

alter table season_members add column if not exists fee_status text not null default 'none';
alter table season_members drop constraint if exists season_members_fee_status_check;
alter table season_members add constraint season_members_fee_status_check check (fee_status in ('none', 'due', 'paid', 'refunded'));
alter table season_members add column if not exists paid_ref text;
alter table season_members add column if not exists ticket_ids text[] not null default '{}';
alter table season_members add column if not exists paid_at timestamptz;

-- A team entry fee for a competition (Kwacha, 0 = free). The existing entry_fee_note stays as free text.
alter table competitions add column if not exists team_entry_fee numeric not null default 0;
alter table competitions drop constraint if exists competitions_team_entry_fee_check;
alter table competitions add constraint competitions_team_entry_fee_check check (team_entry_fee >= 0);

alter table competition_entries add column if not exists fee_status text not null default 'none';
alter table competition_entries drop constraint if exists competition_entries_fee_status_check;
alter table competition_entries add constraint competition_entries_fee_status_check check (fee_status in ('none', 'due', 'paid', 'refunded'));
alter table competition_entries add column if not exists paid_ref text;
alter table competition_entries add column if not exists ticket_ids text[] not null default '{}';
alter table competition_entries add column if not exists paid_at timestamptz;

-- Pool tournaments that run themselves: names the organiser types in, cash paid at the bar, a frame start per player,
-- and matches given to one side. Everything here is additive; tournaments made before it keep working as they did.

-- A name the organiser typed (nobody has to have an account to play).
alter table pool_entries add column if not exists added_by uuid references profiles (id) on delete set null;
alter table pool_entries add column if not exists typed boolean not null default false;
-- "This typed name is me": waiting for the organiser to say yes.
alter table pool_entries add column if not exists claim_by uuid references profiles (id) on delete set null;
-- Paid in cash: a note for the organiser only. No money moves through Chabuka.
alter table pool_entries add column if not exists cash_paid_at timestamptz;
-- Frames this player begins every match with (only the difference between two players counts).
alter table pool_entries add column if not exists head_start integer not null default 0 check (head_start between 0 and 24);

-- An entry has a person, a guest's email, or is a typed name.
alter table pool_entries drop constraint if exists pool_entries_check;
alter table pool_entries add constraint pool_entries_check check (user_id is not null or guest_email is not null or typed);

-- Played, given (the other player never came) or stopped part way. Only played matches move ratings.
alter table pool_matches add column if not exists result_kind text not null default 'played' check (result_kind in ('played', 'walkover', 'retired'));
-- The start this match was played with, kept once it is reported, so changing a player's start later changes no result.
alter table pool_matches add column if not exists start_a integer check (start_a between 0 and 24);
alter table pool_matches add column if not exists start_b integer check (start_b between 0 and 24);

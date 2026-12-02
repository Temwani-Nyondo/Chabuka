-- Chabuka for Organisations, phase 1: events owned by organisations, more kinds of organisation, a public organisation
-- page, and charity verification (which later unlocks donations).

-- NGOs, companies (CSR teams), churches and other faith groups, and community groups join schools, clubs, academies and
-- associations.
alter table organisations drop constraint if exists organisations_kind_check;
alter table organisations add constraint organisations_kind_check
  check (kind in ('school', 'club', 'academy', 'association', 'ngo', 'corporate', 'faith', 'community'));

-- Shown on the public organisation page.
alter table organisations add column if not exists about text check (about is null or char_length(about) <= 1000);
alter table organisations add column if not exists website text check (website is null or char_length(website) <= 300);

-- Charity verification: an organisation that wants to raise money for a cause submits its registration (for example
-- Registrar of Societies or NGO registration), and a Chabuka admin checks it. Only 'verified' may take donations.
alter table organisations add column if not exists charity_status text not null default 'none'
  check (charity_status in ('none', 'submitted', 'verified', 'rejected'));
alter table organisations add column if not exists charity_registrar text check (charity_registrar is null or char_length(charity_registrar) <= 120);
alter table organisations add column if not exists charity_reg_number text check (charity_reg_number is null or char_length(charity_reg_number) <= 80);
alter table organisations add column if not exists charity_doc_url text check (charity_doc_url is null or char_length(charity_doc_url) <= 500);
alter table organisations add column if not exists charity_note text check (charity_note is null or char_length(charity_note) <= 300);
alter table organisations add column if not exists charity_reviewed_by uuid references profiles (id) on delete set null;
alter table organisations add column if not exists charity_reviewed_at timestamptz;

-- A client can never approve its own organisation or verify its own charity status.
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
    new.charity_status := 'none';
  else
    new.review_status := old.review_status;
    new.review_note := old.review_note;
    new.reviewed_by := old.reviewed_by;
    new.reviewed_at := old.reviewed_at;
    new.verified := old.verified;
    new.charity_status := old.charity_status;
    new.charity_reviewed_by := old.charity_reviewed_by;
    new.charity_reviewed_at := old.charity_reviewed_at;
  end if;
  return new;
end;
$$;

-- An event can belong to an organisation. Its directors and admins manage it alongside the person who created it, and
-- the event shows the organisation as its host.
alter table competitions add column if not exists org_id uuid references organisations (id) on delete set null;
create index if not exists competitions_org_idx on competitions (org_id) where org_id is not null;

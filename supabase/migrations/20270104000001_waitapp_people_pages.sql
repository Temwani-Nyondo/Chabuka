-- One page, one following across Chabuka and WaitApp.
-- A person who signs in on both sides and says so is counted once. API only: no client reads or writes it.
create table if not exists person_waitapp_links (
  user_id uuid primary key references profiles (id) on delete cascade,
  waitapp_uid text not null unique check (char_length(waitapp_uid) between 6 and 128),
  -- Which login they confirmed with, masked ("jo***@example.com"), so they can see what is connected.
  hint text check (hint is null or char_length(hint) <= 120),
  linked_at timestamptz not null default now()
);
alter table person_waitapp_links enable row level security;
revoke all on person_waitapp_links from anon, authenticated;

-- A circle's WhatsApp group is for its members. It goes on the public WaitApp page only when an admin says so.
alter table circles add column if not exists whatsapp_public boolean not null default false;

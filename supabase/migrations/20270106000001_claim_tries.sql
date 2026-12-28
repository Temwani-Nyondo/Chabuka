-- A school's claim link asks for the child's date of birth. Count the tries, so a forwarded link can't be guessed at.
alter table roster_claims add column if not exists failed_attempts int not null default 0;

-- A run or a ride needs no set number of players: the most who can come is now optional. No number means no limit.
alter table matches alter column capacity drop not null;
alter table match_series alter column capacity drop not null;

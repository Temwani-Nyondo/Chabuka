-- Cycling: everyday rides (club rides, group rides, training) and cycling events (fun rides, sportives, gravel, MTB).
-- One sport for both: a race whose sport is cycling is a ride (riders, km/h, feed zones). Additive only.
insert into sports (name, formats)
values ('cycling', array['group ride', 'road ride', 'gravel ride', 'mountain bike', 'training ride', 'social ride'])
on conflict (name) do nothing;

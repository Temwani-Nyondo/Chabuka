-- Broadcast links. Chabuka stores a link only, never video: an event and each court can point at a live stream on
-- YouTube, Twitch, Facebook, TikTok or elsewhere.
alter table competitions add column if not exists stream_url text;
alter table competition_courts add column if not exists stream_url text;

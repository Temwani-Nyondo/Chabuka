import type { SupabaseClient } from '@supabase/supabase-js';
import { readSportFeed } from './sportFeed.js';

// What a signed-out visitor may see on the landing page: what is coming up in
// each sport and approved venues, with no organiser or player identities. Read with the
// service client and trimmed here, so nothing private can leak through RLS.

/** Something coming up that anyone may see: an open game, a race, a golf day, a pool night, a league taking teams. */
export interface LandingItem {
  id: string;
  kind: 'game' | 'event' | 'race';
  sport: string;
  title: string;
  area: string | null;
  placeName: string | null;
  lat: number | null;
  lng: number | null;
  startsAt: string | null;
  priceLabel: string | null;
  spotsLeft: number | null;
  /** The event's page where it opens without an account; null where joining needs one. */
  path: string | null;
}

export interface LandingVenue {
  id: string;
  name: string;
  area: string | null;
  sports: string[];
  priceNote: string | null;
}

export interface LandingData {
  upcoming: LandingItem[];
  venues: LandingVenue[];
}

const VENUE_LIMIT = 8;
/** Races are announced months ahead. */
const DAYS_AHEAD = 180;

export async function readLanding(db: SupabaseClient, now = new Date()): Promise<LandingData> {
  // The same trimmed read WaitApp's Discover gets, so there is one rule for what a stranger may see.
  const feed = await readSportFeed(db, { days: DAYS_AHEAD, longest: DAYS_AHEAD }, now);
  const upcoming = feed.items
    .filter((i): i is typeof i & { kind: LandingItem['kind'] } => i.kind !== 'venue')
    .map((i) => ({
      id: i.id,
      kind: i.kind,
      sport: i.sport,
      title: i.title,
      area: i.area,
      placeName: i.placeName,
      lat: i.lat,
      lng: i.lng,
      startsAt: i.startsAt,
      priceLabel: i.priceLabel,
      spotsLeft: i.spotsLeft,
      path: i.kind === 'event' && !i.entry ? `/e/${i.id}` : null,
    }));

  const { data: venueRows, error: venueError } = await db
    .from('venues')
    .select('id,name,area,sports,price_note')
    .eq('status', 'approved')
    .order('name')
    .limit(VENUE_LIMIT);
  if (venueError) throw new Error(venueError.message);

  return {
    upcoming,
    venues: ((venueRows ?? []) as { id: string; name: string; area: string | null; sports: string[] | null; price_note: string | null }[]).map(
      (v) => ({ id: v.id, name: v.name, area: v.area, sports: v.sports ?? [], priceNote: v.price_note }),
    ),
  };
}

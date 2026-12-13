import { matchSchema, sportListSchema, venueListSchema } from '@chabuka/shared';
import type { Match, Sport, Venue } from '@chabuka/shared';
import { supabase } from './supabase';
import { fetchMyTickets, fetchTicketing } from './waitapp';
import type { MatchTicketing, MyTickets } from './waitapp';

export interface MatchListing {
  match: Match;
  sport: Sport | null;
  venue: Venue | null;
  joinedCount: number;
  isParticipant: boolean;
  isOrganiser: boolean;
  // Set when the game sells tickets through WaitApp.
  ticketing: MatchTicketing | null;
  // The signed-in player's own tickets for this game, if it sells them.
  myTickets: MyTickets | null;
}

async function buildListings(rows: unknown[], userId: string): Promise<MatchListing[]> {
  if (!supabase || rows.length === 0) return [];
  const matches = rows
    .map((row) => {
      const parsed = matchSchema.safeParse(row);
      return parsed.success ? parsed.data : null;
    })
    .filter((m): m is Match => m !== null);
  if (matches.length === 0) return [];

  const { data: sportRows } = await supabase.from('sports').select('id,name,formats');
  const sports = sportListSchema.safeParse(sportRows);
  const sportById = new Map<string, Sport>(
    sports.success ? sports.data.map((s) => [s.id, s]) : [],
  );

  const ids = matches.map((m) => m.id);
  const { data: parts } = await supabase
    .from('match_participants')
    .select('match_id,user_id,status')
    .in('match_id', ids)
    .eq('status', 'joined');

  const counts = new Map<string, number>();
  const mine = new Set<string>();
  for (const p of (parts ?? []) as { match_id: string; user_id: string }[]) {
    counts.set(p.match_id, (counts.get(p.match_id) ?? 0) + 1);
    if (p.user_id === userId) mine.add(p.match_id);
  }

  const [ticketingByMatch, myTicketsByMatch] = await Promise.all([fetchTicketing(ids), fetchMyTickets(ids, userId)]);

  const venueIds = [...new Set(matches.map((m) => m.venue_id).filter(Boolean))] as string[];
  const venueById = new Map<string, Venue>();
  if (venueIds.length > 0) {
    const { data: venueRows } = await supabase
      .from('venues')
      .select('id,name,area,lat,lng,sports,facility_types,price_note,contact,hours,waitapp_restaurant_id,photos')
      .in('id', venueIds);
    const venues = venueListSchema.safeParse(venueRows ?? []);
    if (venues.success) for (const v of venues.data) venueById.set(v.id, v);
  }

  return matches.map((match) => ({
    match,
    sport: sportById.get(match.sport_id) ?? null,
    venue: match.venue_id ? (venueById.get(match.venue_id) ?? null) : null,
    joinedCount: counts.get(match.id) ?? 0,
    isParticipant: mine.has(match.id),
    isOrganiser: match.organiser_id === userId,
    ticketing: ticketingByMatch.get(match.id) ?? null,
    myTickets: myTicketsByMatch.get(match.id) ?? null,
  }));
}

// Public, upcoming, joinable matches for Explore.
export async function fetchOpenMatches(userId: string): Promise<MatchListing[]> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data, error } = await supabase
    .from('matches')
    .select('*')
    .eq('visibility', 'public')
    .eq('kind', 'players')
    .in('status', ['open', 'full'])
    .gte('starts_at', new Date().toISOString())
    .order('starts_at', { ascending: true });
  if (error) throw new Error(error.message);
  return buildListings(data ?? [], userId);
}

// Matches I organise or have joined, soonest first, for Home.
export async function fetchMyMatches(userId: string): Promise<MatchListing[]> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data: myParts, error: partErr } = await supabase
    .from('match_participants')
    .select('match_id')
    .eq('user_id', userId)
    .eq('status', 'joined');
  if (partErr) throw new Error(partErr.message);
  const joinedIds = (myParts ?? []).map((p) => (p as { match_id: string }).match_id);

  const { data, error } = await supabase
    .from('matches')
    .select('*')
    .or(`organiser_id.eq.${userId}${joinedIds.length ? `,id.in.(${joinedIds.join(',')})` : ''}`)
    .gte('starts_at', new Date().toISOString())
    .order('starts_at', { ascending: true });
  if (error) throw new Error(error.message);
  return buildListings(data ?? [], userId);
}

// Games I played or hosted that have already started, newest first: the
// player's record and the "add the result" prompts both read this.
export async function fetchMyPastMatches(userId: string, limit = 30): Promise<MatchListing[]> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data: myParts } = await supabase
    .from('match_participants')
    .select('match_id')
    .eq('user_id', userId)
    .eq('status', 'joined');
  const joinedIds = (myParts ?? []).map((p) => (p as { match_id: string }).match_id);
  const { data, error } = await supabase
    .from('matches')
    .select('*')
    .or(`organiser_id.eq.${userId}${joinedIds.length ? `,id.in.(${joinedIds.join(',')})` : ''}`)
    .lt('starts_at', new Date().toISOString())
    .order('starts_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return buildListings(data ?? [], userId);
}

export interface MatchPerson {
  id: string;
  name: string | null;
  photoUrl: string | null;
}

export interface MatchSide {
  teamId: string;
  name: string;
  logoUrl: string | null;
}

export interface MatchDetail {
  listing: MatchListing;
  players: MatchPerson[];
  organiser: MatchPerson | null;
  // Team games made from an accepted challenge: home = the challenging team.
  sides: { home: MatchSide; away: MatchSide } | null;
}

/** Who has joined a game (names and photos from public profiles), plus the organiser's card. */
export async function fetchMatchPeople(matchId: string, organiserId: string): Promise<{ players: MatchPerson[]; people: Map<string, MatchPerson> }> {
  const people = new Map<string, MatchPerson>();
  if (!supabase) return { players: [], people };
  const { data: parts } = await supabase.from('match_participants').select('user_id').eq('match_id', matchId).eq('status', 'joined');
  const ids = [...new Set([...((parts ?? []) as { user_id: string }[]).map((p) => p.user_id), organiserId])];
  if (ids.length > 0) {
    const { data: profs } = await supabase.from('public_profiles').select('id,name,photo_url').in('id', ids);
    for (const p of (profs ?? []) as { id: string; name: string | null; photo_url: string | null }[]) {
      people.set(p.id, { id: p.id, name: p.name, photoUrl: p.photo_url });
    }
  }
  const players = ((parts ?? []) as { user_id: string }[]).map((p) => people.get(p.user_id) ?? { id: p.user_id, name: null, photoUrl: null });
  return { players, people };
}

export async function fetchMatchDetail(matchId: string, userId: string): Promise<MatchDetail | null> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data: row, error } = await supabase.from('matches').select('*').eq('id', matchId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) return null;
  const [listing] = await buildListings([row], userId);
  if (!listing) return null;

  const { players, people } = await fetchMatchPeople(matchId, listing.match.organiser_id);

  let sides: MatchDetail['sides'] = null;
  if (listing.match.kind === 'team-vs-team') {
    const { data: ch } = await supabase
      .from('challenges')
      .select('team_id,opponent_team_id')
      .eq('match_id', matchId)
      .maybeSingle();
    const c = ch as { team_id: string; opponent_team_id: string | null } | null;
    if (c?.opponent_team_id) {
      const { data: teams } = await supabase
        .from('teams')
        .select('id,name,logo_url')
        .in('id', [c.team_id, c.opponent_team_id]);
      const byId = new Map(((teams ?? []) as { id: string; name: string; logo_url: string | null }[]).map((t) => [t.id, t]));
      const h = byId.get(c.team_id);
      const a = byId.get(c.opponent_team_id);
      if (h && a) {
        sides = {
          home: { teamId: h.id, name: h.name, logoUrl: h.logo_url },
          away: { teamId: a.id, name: a.name, logoUrl: a.logo_url },
        };
      }
    }
  }

  return { listing, players, organiser: people.get(listing.match.organiser_id) ?? null, sides };
}

export async function fetchSports(): Promise<Sport[]> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data, error } = await supabase.from('sports').select('id,name,formats').order('name');
  if (error) throw new Error(error.message);
  const parsed = sportListSchema.safeParse(data);
  if (!parsed.success) throw new Error('Unexpected sports data from the server.');
  return parsed.data;
}

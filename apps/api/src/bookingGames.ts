import type { SupabaseClient } from '@supabase/supabase-js';
import { onlyThoseWhoFit } from './guardians.js';
import { venueTime, venueYmd, zoneOr } from '@chabuka/shared';
import { notifyUsers } from './actions.js';
import { change, commit, follows } from './lifecycle.js';
import type { LifecycleEvent, Write } from './lifecycle.js';
import { notes } from './notes.js';
import type { Told } from './notes.js';
import * as social from './social.js';

// A booking is a time at a venue; who it is for decides what happens next. Nothing is made and nobody else is told until
// the booking is certain (the venue confirmed it, or it is paid where payment comes first). Then a team session, team
// match, open game or private game is created once, tied to the booking.

export interface BookingPlan {
  kind: 'training' | 'match' | 'open' | 'private';
  teamId?: string;
  opponentTeamId?: string;
  sportId?: string;
  capacity?: number;
  level?: string;
  circleId?: string;
  crowd?: 'adults' | 'women' | 'men';
  title?: string;
}

export type BookingTable = 'bookings' | 'waitapp_bookings';

interface Row {
  id: string;
  venue_id: string;
  requester_id?: string;
  user_id?: string | null;
  starts_at: string;
  ends_at: string;
  status: string;
  total?: number | string | null;
  group_id: string | null;
  match_id: string | null;
  purpose: string | null;
  plan: BookingPlan | null;
  version?: number;
}

/** Sure enough to tell people: confirmed here; on WaitApp, paid, or accepted when there is nothing to pay. */
const certain = (table: BookingTable, r: Row) => (table === 'bookings' ? r.status === 'confirmed' : r.status === 'paid' || (r.status === 'accepted' && !Number(r.total ?? 0)));

async function rowsFor(svc: SupabaseClient, table: BookingTable, id: string): Promise<Row[]> {
  const { data } = await svc.from(table).select('*').eq('id', id).maybeSingle();
  const first = data as Row | null;
  if (!first) return [];
  if (!first.group_id) return [first];
  const { data: all } = await svc.from(table).select('*').eq('group_id', first.group_id);
  return (all ?? []) as Row[];
}

const members = async (svc: SupabaseClient, teamId: string) =>
  ((await svc.from('team_members').select('user_id,role').eq('team_id', teamId)).data ?? []) as { user_id: string; role: string }[];

/**
 * Makes the games a confirmed booking asked for, one per booked date, in one step. Safe to call again and again: a
 * booking that already has its game is left alone. Returns the ids of the games it made.
 */
export async function makeBookingGames(svc: SupabaseClient, table: BookingTable, bookingId: string): Promise<string[]> {
  return change(async () => {
    const rows = (await rowsFor(svc, table, bookingId))
      .filter((r) => r.plan && !r.match_id && certain(table, r) && new Date(r.starts_at).getTime() > Date.now())
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    if (!rows.length) return [];
    const plan = rows[0]!.plan!;
    const booker = (table === 'bookings' ? rows[0]!.requester_id : rows[0]!.user_id) ?? null;
    if (!booker) return [];

    const { data: venueRow } = await svc.from('venues').select('name,area').eq('id', rows[0]!.venue_id).maybeSingle();
    const venue = (venueRow ?? { name: 'the venue', area: null }) as { name: string; area: string | null };
    const teamRow = async (id: string | undefined) =>
      id ? ((await svc.from('teams').select('name,sport_id').eq('id', id).maybeSingle()).data as { name: string; sport_id: string } | null) : null;
    const team = await teamRow(plan.teamId);
    const opponent = await teamRow(plan.opponentTeamId);
    if (plan.teamId && !team) return []; // the team is gone; the booking stands on its own
    const sportId = team?.sport_id ?? plan.sportId;
    if (!sportId) return [];
    const { data: sportRow } = await svc.from('sports').select('name').eq('id', sportId).maybeSingle();
    const sport = (sportRow as { name?: string } | null)?.name ?? 'Game';
    const squad = plan.teamId ? await members(svc, plan.teamId) : [];
    const title =
      plan.title ||
      (plan.kind === 'training' ? `${team!.name} training` : plan.kind === 'match' ? (opponent ? `${team!.name} vs ${opponent.name}` : `${team!.name} match`) : `${sport} at ${venue.name}`);
    const capacity = plan.capacity ?? Math.max(10, squad.length);

    const made = rows.map((r) => ({ id: crypto.randomUUID(), row: r }));
    const writes: Write[] = [];
    for (const m of made) {
      writes.push(
        {
          op: 'insert',
          table: 'matches',
          row: {
            id: m.id,
            organiser_id: booker,
            sport_id: sportId,
            title: title.slice(0, 80),
            starts_at: m.row.starts_at,
            venue_id: m.row.venue_id,
            area: venue.area || venue.name,
            capacity: Math.min(100, Math.max(2, capacity)),
            level: plan.level ?? null,
            kind: 'players',
            visibility: plan.kind === 'open' ? 'public' : 'private',
            crowd: plan.kind === 'open' ? (plan.crowd ?? 'adults') : 'adults',
            status: 'open',
            circle_id: plan.circleId ?? null,
            team_id: plan.teamId ?? null,
          },
        },
        { op: 'insert', table: 'match_participants', row: { match_id: m.id, user_id: booker, status: 'joined' } },
        { op: 'update', table: table, where: { id: m.row.id }, set: { match_id: m.id }, expect: 1 },
      );
      // An opponent on Chabuka is challenged to this exact time and place. They answer; the pitch stays booked either way.
      if (plan.kind === 'match' && plan.opponentTeamId && opponent) {
        writes.push({
          op: 'insert',
          table: 'challenges',
          row: {
            id: crypto.randomUUID(),
            team_id: plan.teamId,
            target_team_id: plan.opponentTeamId,
            match_id: m.id,
            sport_id: sportId,
            level: plan.level ?? 'recreational',
            window_start: m.row.starts_at,
            window_end: m.row.ends_at,
            area: venue.area || venue.name,
            radius_km: 10,
            status: 'open',
            created_by: booker,
          },
        });
      }
    }

    const dates = made.map((m) => m.row.starts_at);
    const about = { matchId: made[0]!.id, venueId: rows[0]!.venue_id, venue: venue.name, title, startsAt: dates[0]!, dates };
    const told: (Told | null)[] = [];
    if (plan.teamId && team) {
      told.push({ to: squad.map((s) => s.user_id), type: 'team_booking', payload: { ...about, teamId: plan.teamId, teamName: team.name, kind: plan.kind } });
    }
    if (plan.kind === 'match' && plan.opponentTeamId && opponent && team) {
      const leaders = (await members(svc, plan.opponentTeamId)).filter((s) => s.role === 'owner' || s.role === 'captain').map((s) => s.user_id);
      told.push({ to: leaders, type: 'team_challenged', payload: { ...about, teamId: plan.opponentTeamId, teamName: team.name } });
    }
    if (plan.kind === 'open') {
      const followers = await onlyThoseWhoFit(svc, plan.crowd, await social.followersOf(svc, 'venue', rows[0]!.venue_id).catch(() => [] as string[]));
      // One message for a whole block of weeks.
      told.push({ to: followers, type: 'venue_new_game', payload: { matchId: made[0]!.id, venueId: rows[0]!.venue_id, title: venue.name, game: title, startsAt: dates[0]!, weeks: dates.length } });
    }

    await commit(svc, {
      checks: made.map((m) => ({ table: table, id: m.row.id, version: m.row.version, touch: false })),
      event: { entity: 'matches', entity_id: made[0]!.id, type: 'from_booking', actor_id: booker, data: { circleId: plan.circleId ?? null, title, dates, ...notes(booker, told) } },
      writes,
    });
    return made.map((m) => m.id);
  });
}

follows('matches:from_booking', [
  {
    name: 'notes',
    run: async (_svc: SupabaseClient, e: LifecycleEvent) => {
      for (const n of (e.data['notes'] as Told[] | undefined) ?? []) await notifyUsers(n.to, n.type, n.payload);
    },
  },
  {
    name: 'circle-post',
    run: async (svc: SupabaseClient, e: LifecycleEvent) => {
      const circleId = e.data['circleId'] as string | null;
      if (!circleId) return;
      const dates = e.data['dates'] as string[];
      const { data: m } = await svc.from('matches').select('time_zone').eq('id', e.entity_id).maybeSingle();
      const zone = zoneOr((m as { time_zone?: string | null } | null)?.time_zone);
      const when = `${venueYmd(dates[0]!, zone)} ${venueTime(dates[0]!, zone)}${dates.length > 1 ? `, and ${dates.length - 1} more weeks` : ''}`;
      await social.autoPost(svc, circleId, 'game', { type: 'match', id: e.entity_id }, `New game: ${String(e.data['title'])}, ${when}.`, e.actor_id);
    },
  },
]);

// However the booking became certain, here or by WaitApp's message, the same step makes its games.
follows('bookings:confirm', [{ name: 'booking-games', run: async (svc: SupabaseClient, e: LifecycleEvent) => void (await makeBookingGames(svc, 'bookings', e.entity_id)) }]);
follows(['waitapp_bookings:accepted', 'waitapp_bookings:paid'], [{ name: 'booking-games', run: async (svc: SupabaseClient, e: LifecycleEvent) => void (await makeBookingGames(svc, 'waitapp_bookings', e.entity_id)) }]);

/** The venue called a booking off: whoever was playing hears the game needs somewhere else. The game itself stays. */
export async function venueLost(svc: SupabaseClient, matchIds: string[], venueName: string, but: string | null): Promise<Told[]> {
  if (!matchIds.length) return [];
  const { data } = await svc.from('matches').select('id,title,starts_at,team_id,organiser_id,status').in('id', matchIds);
  const games = ((data ?? []) as { id: string; title: string; starts_at: string; team_id: string | null; organiser_id: string; status: string }[])
    .filter((m) => m.status !== 'cancelled')
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  if (!games.length) return [];
  const first = games[0]!;
  const { data: parts } = await svc.from('match_participants').select('user_id').in('match_id', games.map((g) => g.id)).eq('status', 'joined');
  const squad = first.team_id ? await members(svc, first.team_id) : [];
  // A match another team took up: they are playing there too.
  const { data: taken } = await svc.from('challenges').select('opponent_team_id').eq('match_id', first.id).eq('status', 'accepted').maybeSingle();
  const away = (taken as { opponent_team_id: string | null } | null)?.opponent_team_id;
  if (away) squad.push(...(await members(svc, away)));
  const to = [...new Set([first.organiser_id, ...((parts ?? []) as { user_id: string }[]).map((p) => p.user_id), ...squad.map((s) => s.user_id)])].filter((u) => u !== but);
  return [{ to, type: 'booking_game_unvenued', payload: { matchId: first.id, title: first.title, venue: venueName, startsAt: first.starts_at, count: games.length } }];
}

/**
 * A public pickup game has no court once its venue calls the booking off, so it stops taking players: it is postponed
 * until the host gives it a new time (or opens it again). Ticketed games follow their tickets instead.
 */
export async function holdOpenGames(svc: SupabaseClient, matchIds: string[]): Promise<Write[]> {
  if (!matchIds.length) return [];
  const { data } = await svc.from('matches').select('id,status,visibility,kind').in('id', matchIds);
  let ids = ((data ?? []) as { id: string; status: string; visibility: string; kind: string }[])
    .filter((m) => m.visibility === 'public' && m.kind === 'players' && (m.status === 'open' || m.status === 'full'))
    .map((m) => m.id);
  if (ids.length) {
    const { data: sold } = await svc.from('match_ticketing').select('match_id').in('match_id', ids);
    const ticketed = new Set(((sold ?? []) as { match_id: string }[]).map((t) => t.match_id));
    ids = ids.filter((id) => !ticketed.has(id));
  }
  return ids.map((id): Write => ({ op: 'update', table: 'matches', where: { id }, set: { status: 'postponed' } }));
}

// A venue that cancels on WaitApp reaches us only as that message. A cancel started from Chabuka tells its own people.
follows('waitapp_bookings:cancelled', [
  {
    name: 'game-unvenued',
    run: async (svc: SupabaseClient, e: LifecycleEvent) => {
      const { data } = await svc.from('waitapp_bookings').select('match_id,venue_id,cancelled_by').eq('id', e.entity_id).maybeSingle();
      const b = data as { match_id: string | null; venue_id: string; cancelled_by: string | null } | null;
      if (!b?.match_id || b.cancelled_by) return;
      const { data: v } = await svc.from('venues').select('name').eq('id', b.venue_id).maybeSingle();
      for (const n of await venueLost(svc, [b.match_id], (v as { name?: string } | null)?.name ?? 'The venue', null)) await notifyUsers(n.to, n.type, n.payload);
      const writes = await holdOpenGames(svc, [b.match_id]);
      if (writes.length) await commit(svc, { writes });
    },
  },
]);

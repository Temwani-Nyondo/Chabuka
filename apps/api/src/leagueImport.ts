import type { SupabaseClient } from '@supabase/supabase-js';
import { bringSeasonSchema, cuescoreId, cuescoreLinkSchema, teamNameKey } from '@chabuka/shared';
import { z } from 'zod';
import { ActionError } from './actions.js';
import { addGames, addLeagueTeam } from './leagues.js';
import { registerPlayers } from './teamClaims.js';

// A season that began somewhere else: its teams, games, results and players, saved in one go after the organiser has
// looked at every row. Sending the same season again adds only what is missing, so a stop half way is finished by
// pressing save again.

const GAMES_AT_ONCE = 500;
type Deps = { now?: Date };

export async function bringSeason(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const parsed = bringSeasonSchema.safeParse(raw);
  if (!parsed.success) throw new ActionError(400, parsed.error.issues[0]?.message ?? 'Check the list.');
  const input = parsed.data;
  if (!input.teams.length && !input.games.length && !input.squads.length) throw new ActionError(400, 'There is nothing to save.');
  const lower = (s: string) => s.trim().toLowerCase();
  const { data: es } = await svc.from('competition_entries').select('team_id,status').eq('competition_id', input.competitionId).eq('status', 'approved');
  const entered = ((es ?? []) as { team_id: string }[]).map((e) => e.team_id);
  const { data: ts } = entered.length ? await svc.from('teams').select('id,name').in('id', entered) : { data: [] };
  const ids = new Map(((ts ?? []) as { id: string; name: string }[]).map((t) => [lower(t.name), t.id]));
  const known = new Set([...ids.keys(), ...input.teams.map((t) => lower(t.name))]);
  const stranger = [...input.games.flatMap((g) => [g.home, g.away]), ...input.squads.map((s) => s.team)].find((n) => !known.has(lower(n)));
  if (stranger) throw new ActionError(400, `${stranger} is not in this league or in the list of new teams.`);
  if (input.games.some((g) => lower(g.home) === lower(g.away))) throw new ActionError(400, 'A team cannot play itself.');

  let teams = 0;
  for (const t of input.teams) {
    if (ids.has(lower(t.name))) continue;
    if (t.teamId && entered.includes(t.teamId)) {
      ids.set(lower(t.name), t.teamId);
      continue;
    }
    // The season's own games come with it, so none are made up here.
    const r = await addLeagueTeam(svc, userId, { competitionId: input.competitionId, name: t.name, ...(t.teamId ? { teamId: t.teamId } : {}), makeFixtures: false }, deps);
    ids.set(lower(t.name), r.teamId);
    teams += 1;
  }
  const games = { added: 0, updated: 0, skipped: 0 };
  const rows = input.games.map(({ home, away, ...g }) => ({ ...g, homeTeamId: ids.get(lower(home))!, awayTeamId: ids.get(lower(away))! }));
  for (let i = 0; i < rows.length; i += GAMES_AT_ONCE) {
    const r = await addGames(svc, userId, { competitionId: input.competitionId, games: rows.slice(i, i + GAMES_AT_ONCE) });
    games.added += r.added;
    games.updated += r.updated;
    games.skipped += r.skipped;
  }
  let players = 0;
  const notes: string[] = [];
  for (const s of input.squads) {
    try {
      players += (await registerPlayers(svc, userId, { competitionId: input.competitionId, teamId: ids.get(lower(s.team)), names: s.names }, deps)).added;
    } catch (err) {
      // One team's players can be refused (its captain registers them, or it is a youth side) without losing the rest.
      if (!(err instanceof ActionError)) throw err;
      notes.push(`${s.team}: ${err.message}`);
    }
  }
  return { teams, games, players, notes };
}

// --- CueScore ---------------------------------------------------------------------------------------------------------------
// Their open feed (api.cuescore.com, marked beta) gives a league's teams, matches, scores and dates. It is read once, when
// the organiser asks, and nothing is saved until they have seen it and said they run it. If the feed changes, pasting works.

const side = z.object({ teamId: z.number().optional(), name: z.string().optional() }).nullable().optional().or(z.array(z.unknown()));
const feedSchema = z.object({
  name: z.string(),
  owner: z.object({ name: z.string().optional() }).nullable().optional().or(z.array(z.unknown())),
  matches: z.array(z.object({
    playerA: side,
    playerB: side,
    scoreA: z.coerce.number().int().min(0).max(999).catch(0),
    scoreB: z.coerce.number().int().min(0).max(999).catch(0),
    matchstatus: z.string().catch(''),
    round: z.coerce.number().int().catch(0),
    starttime: z.string().nullable().catch(null),
  })),
});
const CHANGED = 'CueScore’s answer could not be read. Paste the results instead.';

export async function readCuescore(raw: unknown, fetcher: typeof fetch = fetch) {
  const { link } = cuescoreLinkSchema.parse(raw);
  const id = cuescoreId(link);
  if (!id) throw new ActionError(400, 'That is not a CueScore league link. It looks like cuescore.com/tournament/Name/12345678.');
  let body: unknown;
  try {
    const res = await fetcher(`https://api.cuescore.com/tournament/?id=${id}`, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(String(res.status));
    body = await res.json();
  } catch {
    throw new ActionError(502, 'CueScore did not answer. Try again, or paste the results instead.');
  }
  if (body && typeof body === 'object' && 'error' in body) throw new ActionError(404, 'CueScore has no open league at that link.');
  const feed = feedSchema.safeParse(body);
  if (!feed.success) throw new ActionError(502, CHANGED);
  const team = (s: z.infer<typeof side>) => (s && !Array.isArray(s) && s.teamId && s.name?.trim() ? s.name.replace(/\s+/g, ' ').trim().slice(0, 80) : null);
  const games = feed.data.matches.flatMap((m) => {
    const [home, away] = [team(m.playerA), team(m.playerB)];
    if (!home || !away || teamNameKey(home) === teamNameKey(away)) return [];
    const over = m.matchstatus === 'finished';
    const at = m.starttime ? new Date(m.starttime) : null;
    return [{ home, away, homeScore: over ? m.scoreA : null, awayScore: over ? m.scoreB : null, startsAt: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null, round: m.round >= 1 && m.round <= 200 ? m.round : null }];
  });
  if (!games.length) throw new ActionError(409, feed.data.matches.length ? 'That is for single players, not teams. Only team leagues can be brought over.' : 'That league has no matches yet.');
  const owner = feed.data.owner && !Array.isArray(feed.data.owner) ? feed.data.owner.name?.trim() : '';
  return { id, name: feed.data.name, owner: owner || 'someone on CueScore', games };
}

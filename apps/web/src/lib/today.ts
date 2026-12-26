import type { Team, TeamRole } from '@chabuka/shared';
import { supabase } from './supabase';
import { fetchMyTeams } from './teams';
import { fetchCircles, fetchCircleEvents } from './circles';
import type { CircleListing } from './circles';
import type { Match } from '@chabuka/shared';

export type Result = 'W' | 'D' | 'L';

export interface TeamGame {
  opponent: string;
  us: number | null;
  them: number | null;
  when: string | null;
  competition: string | null;
}

export interface TeamSummary {
  team: Team;
  role: TeamRole;
  form: Result[];
  last: TeamGame | null;
  next: TeamGame | null;
}

export interface CircleUpdate {
  circle: CircleListing['circle'];
  match: Match;
}

function resultOf(us: number, them: number): Result {
  return us > them ? 'W' : us < them ? 'L' : 'D';
}

// Fixtures (competitions) and accepted challenges (friendlies) for every team
// the player is in, folded into last result, next game and a 5-game form.
export async function fetchTeamSummaries(userId: string): Promise<TeamSummary[]> {
  const db = supabase;
  if (!db) return [];
  const mine = await fetchMyTeams(userId);
  if (mine.length === 0) return [];
  const ids = mine.map((m) => m.team.id);
  const idList = ids.join(',');

  const [{ data: fixRows }, { data: chRows }] = await Promise.all([
    db
      .from('fixtures')
      .select('competition_id,home_team_id,away_team_id,starts_at,home_score,away_score,status')
      .or(`home_team_id.in.(${idList}),away_team_id.in.(${idList})`)
      .order('starts_at', { ascending: false })
      .limit(120),
    db
      .from('challenges')
      .select('team_id,opponent_team_id,match_id,status')
      .or(`team_id.in.(${idList}),opponent_team_id.in.(${idList})`)
      .eq('status', 'accepted')
      .not('match_id', 'is', null)
      .limit(120),
  ]);
  const fixtures = (fixRows ?? []) as {
    competition_id: string;
    home_team_id: string;
    away_team_id: string;
    starts_at: string | null;
    home_score: number | null;
    away_score: number | null;
    status: string;
  }[];
  const challenges = (chRows ?? []) as { team_id: string; opponent_team_id: string; match_id: string }[];

  const matchIds = challenges.map((c) => c.match_id);
  const matchById = new Map<string, { starts_at: string; home_score: number | null; away_score: number | null; status: string }>();
  if (matchIds.length > 0) {
    const { data: mRows } = await db.from('matches').select('id,starts_at,home_score,away_score,status').in('id', matchIds);
    for (const m of (mRows ?? []) as { id: string; starts_at: string; home_score: number | null; away_score: number | null; status: string }[]) {
      matchById.set(m.id, m);
    }
  }

  const otherIds = new Set<string>();
  for (const f of fixtures) {
    otherIds.add(f.home_team_id);
    otherIds.add(f.away_team_id);
  }
  for (const c of challenges) {
    otherIds.add(c.team_id);
    otherIds.add(c.opponent_team_id);
  }
  const names = new Map<string, string>();
  const compNames = new Map<string, string>();
  const compIds = [...new Set(fixtures.map((f) => f.competition_id))];
  const [{ data: tRows }, { data: cRows }] = await Promise.all([
    otherIds.size ? db.from('teams').select('id,name').in('id', [...otherIds]) : Promise.resolve({ data: [] }),
    compIds.length ? db.from('competitions').select('id,name').in('id', compIds) : Promise.resolve({ data: [] }),
  ]);
  for (const t of (tRows ?? []) as { id: string; name: string }[]) names.set(t.id, t.name);
  for (const c of (cRows ?? []) as { id: string; name: string }[]) compNames.set(c.id, c.name);

  const now = Date.now();
  return mine.map(({ team, role }) => {
    const games: (TeamGame & { done: boolean; at: number })[] = [];
    for (const f of fixtures) {
      const home = f.home_team_id === team.id;
      if (!home && f.away_team_id !== team.id) continue;
      const done = f.status === 'finished' && f.home_score != null && f.away_score != null;
      games.push({
        opponent: names.get(home ? f.away_team_id : f.home_team_id) ?? 'Opponent',
        us: done ? (home ? f.home_score : f.away_score) : null,
        them: done ? (home ? f.away_score : f.home_score) : null,
        when: f.starts_at,
        competition: compNames.get(f.competition_id) ?? null,
        done,
        at: f.starts_at ? new Date(f.starts_at).getTime() : 0,
      });
    }
    for (const c of challenges) {
      const home = c.team_id === team.id;
      if (!home && c.opponent_team_id !== team.id) continue;
      const m = matchById.get(c.match_id);
      if (!m) continue;
      const done = m.home_score != null && m.away_score != null;
      games.push({
        opponent: names.get(home ? c.opponent_team_id : c.team_id) ?? 'Opponent',
        us: done ? (home ? m.home_score : m.away_score) : null,
        them: done ? (home ? m.away_score : m.home_score) : null,
        when: m.starts_at,
        competition: null,
        done,
        at: new Date(m.starts_at).getTime(),
      });
    }
    const played = games.filter((g) => g.done).sort((a, b) => b.at - a.at);
    const upcoming = games.filter((g) => !g.done && g.at >= now - 3 * 3600 * 1000).sort((a, b) => a.at - b.at);
    const form = played
      .slice(0, 5)
      .reverse()
      .map((g) => resultOf(g.us ?? 0, g.them ?? 0));
    const strip = (g: (typeof games)[number] | undefined): TeamGame | null =>
      g ? { opponent: g.opponent, us: g.us, them: g.them, when: g.when, competition: g.competition } : null;
    return { team, role, form, last: strip(played[0]), next: strip(upcoming[0]) };
  });
}

// The next games posted in circles I am in, soonest first.
export async function fetchCircleUpdates(userId: string): Promise<{ circles: CircleListing[]; updates: CircleUpdate[] }> {
  const all = await fetchCircles(userId).catch(() => []);
  const mine = all.filter((c) => c.isMember);
  const lists = await Promise.all(
    mine.slice(0, 6).map(async (c) => (await fetchCircleEvents(c.circle.id).catch(() => [])).map((match) => ({ circle: c.circle, match }))),
  );
  const updates = lists.flat().sort((a, b) => +new Date(a.match.starts_at) - +new Date(b.match.starts_at));
  return { circles: mine, updates: updates.slice(0, 5) };
}

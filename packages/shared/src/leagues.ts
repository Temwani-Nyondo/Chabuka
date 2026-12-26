import { z } from 'zod';
import type { TableRow } from './competitions.js';

// Leagues that last from season to season (plan 2026-12-25). Pure logic: reading pasted lists, matching team names,
// working out who goes up and down. The API applies it.

const uuid = z.string().uuid();
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date');

export const LEAGUE_ROLES = ['organiser', 'scorer'] as const;
export type LeagueRole = (typeof LEAGUE_ROLES)[number];
export const LEAGUE_ROLE_LABELS: Record<LeagueRole, string> = { organiser: 'Organiser', scorer: 'Scorer (results only)' };

export const RESULT_KINDS = ['played', 'walkover', 'abandoned', 'awarded'] as const;
export type ResultKind = (typeof RESULT_KINDS)[number];

// --- Reading pasted lists ------------------------------------------------------------------------------------------

/** One team per line (or comma separated on one line). Numbers and bullets in front are dropped, repeats too. */
export function parseTeamList(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const parts = lines.length === 1 && lines[0]!.includes(',') ? lines[0]!.split(',') : lines;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const name = p.replace(/^\s*(?:\d+\s*[.)\-:]|[-*•])\s*/, '').replace(/^["']|["',;]+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (name.length < 2 || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}

const FILLER = new Set(['fc', 'afc', 'cf', 'sc', 'club', 'football', 'the', 'team', 'nc', 'bc', 'rfc']);
/** A team name boiled down for comparing: "Matero United F.C." and "matero united" are the same. */
export function teamNameKey(name: string): string {
  const words = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\./g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  const kept = words.filter((w) => !FILLER.has(w)).map((w) => (w === 'utd' ? 'united' : w));
  return (kept.length ? kept : words).join(' ');
}

/** 'same' for the same name, 'similar' when they could well be the same team, null otherwise. */
export function compareTeamNames(a: string, b: string): 'same' | 'similar' | null {
  const ka = teamNameKey(a);
  const kb = teamNameKey(b);
  if (!ka || !kb) return null;
  if (ka === kb) return 'same';
  const wa = new Set(ka.split(' '));
  const wb = new Set(kb.split(' '));
  const shared = [...wa].filter((w) => wb.has(w));
  // "Matero" and "Matero United"; not "Matero United" and "Kabwata United", which only share a common word.
  const smaller = Math.min(wa.size, wb.size);
  if (shared.length === smaller && shared.some((w) => !['united', 'city', 'stars', 'rangers', 'academy', 'youth'].includes(w))) return 'similar';
  return null;
}

/** The team a pasted name means: an exact match first, then the only similar one. */
export function findTeam<T extends { id: string; name: string }>(name: string, teams: T[]): T | null {
  const same = teams.filter((t) => compareTeamNames(name, t.name) === 'same');
  if (same.length === 1) return same[0]!;
  const plain = teams.filter((t) => t.name.toLowerCase() === name.trim().toLowerCase());
  if (plain.length === 1) return plain[0]!;
  if (same.length > 1) return null;
  const similar = teams.filter((t) => compareTeamNames(name, t.name) === 'similar');
  return similar.length === 1 ? similar[0]! : null;
}

export interface PastedGame {
  line: number;
  homeTeamId: string;
  awayTeamId: string;
  homeScore: number | null;
  awayScore: number | null;
  date: string | null;
  time: string | null;
}

function readDate(text: string): { date: string | null; time: string | null; rest: string } {
  let rest = text;
  let date: string | null = null;
  let time: string | null = null;
  const iso = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(rest);
  const dmy = iso ? null : /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(rest);
  const hit = iso ?? dmy;
  if (hit) {
    const [y, m, d] = (iso ? [hit[1], hit[2], hit[3]] : [hit[3], hit[2], hit[1]]).map(Number) as [number, number, number];
    const check = new Date(Date.UTC(y, m - 1, d));
    if (check.getUTCMonth() === m - 1 && check.getUTCDate() === d) date = check.toISOString().slice(0, 10);
    rest = rest.replace(hit[0], ' ');
  }
  const t = /\b([01]?\d|2[0-3])[:h]([0-5]\d)\b/.exec(rest);
  if (t) {
    time = `${t[1]!.padStart(2, '0')}:${t[2]}`;
    rest = rest.replace(t[0], ' ');
  }
  return { date, time, rest };
}

/**
 * Fixtures and results as people write them, one per line:
 *   Matero United 2-1 Kabwata FC            02/11/2026 Matero United 2 - 1 Kabwata FC
 *   Matero United vs Kabwata FC 14/12/2026 15:00        2026-11-02, Matero United, 2, 1, Kabwata FC
 * Dates are day first. Names are matched to the league's own teams; anything unclear is reported, never guessed.
 */
export function parseGames(text: string, teams: { id: string; name: string }[]): { games: PastedGame[]; problems: { line: number; text: string; reason: string }[] } {
  const games: PastedGame[] = [];
  const problems: { line: number; text: string; reason: string }[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const original = raw.trim();
    if (!original || /^(date|home)\b.*\b(away|score)\b/i.test(original)) return;
    const { date, time, rest } = readDate(original);
    const cells = rest.split(/[,;\t]/).map((c) => c.trim()).filter(Boolean);
    let home = '';
    let away = '';
    let hs: number | null = null;
    let as: number | null = null;
    if (cells.length >= 4 && /^\d{1,3}$/.test(cells[1]!) && /^\d{1,3}$/.test(cells[2]!)) {
      [home, away] = [cells[0]!, cells[3]!];
      [hs, as] = [Number(cells[1]), Number(cells[2])];
    } else if (cells.length === 3 && /^\d{1,3}\s*[-–:]\s*\d{1,3}$/.test(cells[1]!)) {
      [home, away] = [cells[0]!, cells[2]!];
      [hs, as] = cells[1]!.split(/[-–:]/).map((x) => Number(x.trim())) as [number, number];
    } else if (cells.length === 2) {
      [home, away] = [cells[0]!, cells[1]!];
    } else {
      const flat = cells.join(' ').replace(/\s+/g, ' ').trim();
      const scored = /^(.+?)\s+(\d{1,3})\s*[-–:]\s*(\d{1,3})\s+(.+)$/.exec(flat);
      const versus = scored ? null : /^(.+?)\s+(?:vs?\.?|versus)\s+(.+)$/i.exec(flat);
      if (scored) {
        [home, away] = [scored[1]!, scored[4]!];
        [hs, as] = [Number(scored[2]), Number(scored[3])];
      } else if (versus) {
        [home, away] = [versus[1]!, versus[2]!];
      } else {
        problems.push({ line, text: original, reason: 'Write it as "Home 2-1 Away" or "Home vs Away".' });
        return;
      }
    }
    const h = findTeam(home, teams);
    const a = findTeam(away, teams);
    if (!h || !a) {
      problems.push({ line, text: original, reason: `${[!h ? home : null, !a ? away : null].filter(Boolean).join(' and ')} is not a team in this division.` });
      return;
    }
    if (h.id === a.id) {
      problems.push({ line, text: original, reason: 'A team cannot play itself.' });
      return;
    }
    games.push({ line, homeTeamId: h.id, awayTeamId: a.id, homeScore: hs, awayScore: as, date, time });
  });
  return { games, problems };
}

// --- Fixtures still to be made -----------------------------------------------------------------------------------------

/**
 * The pairs that still have no fixture: each pair once (one leg) or once at each home (two legs). Used at the start, for
 * the rest of a season that began elsewhere, and when a team joins late.
 */
export function missingPairs(teamIds: string[], existing: { home: string; away: string }[], legs: 1 | 2): { home: string; away: string }[] {
  const homeAway = new Set(existing.map((e) => `${e.home}>${e.away}`));
  const homeCount = new Map<string, number>(teamIds.map((t) => [t, existing.filter((e) => e.home === t).length]));
  const out: { home: string; away: string }[] = [];
  for (let i = 0; i < teamIds.length; i += 1) {
    for (let j = i + 1; j < teamIds.length; j += 1) {
      const a = teamIds[i]!;
      const b = teamIds[j]!;
      const ab = homeAway.has(`${a}>${b}`);
      const ba = homeAway.has(`${b}>${a}`);
      if (legs === 2) {
        if (!ab) out.push({ home: a, away: b });
        if (!ba) out.push({ home: b, away: a });
      } else if (!ab && !ba) {
        // Whoever has had fewer home games is at home.
        const aHome = (homeCount.get(a) ?? 0) <= (homeCount.get(b) ?? 0);
        const [home, away] = aHome ? [a, b] : [b, a];
        homeCount.set(home, (homeCount.get(home) ?? 0) + 1);
        out.push({ home, away });
      }
    }
  }
  return out;
}

/** Puts pairs into rounds where no team plays twice, starting after the rounds already used. */
export function intoRounds(pairs: { home: string; away: string }[], firstRound = 1): { round: number; home: string; away: string }[] {
  const rounds: Set<string>[] = [];
  const out: { round: number; home: string; away: string }[] = [];
  for (const p of pairs) {
    let at = rounds.findIndex((r) => !r.has(p.home) && !r.has(p.away));
    if (at === -1) {
      rounds.push(new Set());
      at = rounds.length - 1;
    }
    rounds[at]!.add(p.home).add(p.away);
    out.push({ round: firstRound + at, ...p });
  }
  return out.sort((a, b) => a.round - b.round);
}

// --- Next season ------------------------------------------------------------------------------------------------------

export interface DivisionResult {
  name: string | null;
  rank: number;
  table: Pick<TableRow, 'teamId'>[];
}

/** Suggested divisions for next season: the top `move` of each division swap with the bottom `move` of the one above. */
export function nextDivisions(divisions: DivisionResult[], move: number): { name: string | null; rank: number; teams: { teamId: string; change: 'up' | 'down' | null }[] }[] {
  const sorted = [...divisions].sort((a, b) => a.rank - b.rank);
  const next = sorted.map((d) => ({ name: d.name, rank: d.rank, teams: [] as { teamId: string; change: 'up' | 'down' | null }[] }));
  sorted.forEach((d, i) => {
    const ids = d.table.map((r) => r.teamId);
    // Never so many that a division's movers up and down overlap.
    const swaps = (other: DivisionResult | undefined) => (other ? Math.min(move, Math.floor(ids.length / 2), Math.floor(other.table.length / 2)) : 0);
    const up = swaps(sorted[i - 1]);
    const down = swaps(sorted[i + 1]);
    ids.forEach((teamId, at) => {
      if (at < up) next[i - 1]!.teams.push({ teamId, change: 'up' });
      else if (at >= ids.length - down) next[i + 1]!.teams.push({ teamId, change: 'down' });
      else next[i]!.teams.push({ teamId, change: null });
    });
  });
  return next;
}

/** A label that says the team is for under-18s: no typed player names, nothing public about its players. */
export function isYouthLabel(...labels: (string | null | undefined)[]): boolean {
  return labels.some((l) => {
    if (!l) return false;
    if (/\bjuniors?\b|\byouth\b|\bminis?\b|\bkids?\b|\bboys\b|\bgirls\b|\bprimary\b|\bsecondary\b|\bschools?\b/i.test(l)) return true;
    const age = /\b(?:u|under)[\s-]?(\d{1,2})s?\b/i.exec(l);
    return !!age && Number(age[1]) <= 18;
  });
}

// --- Inputs --------------------------------------------------------------------------------------------------------------

const leagueTeamSchema = z.object({ name: z.string().trim().min(2).max(80), teamId: uuid.optional() });
export const leagueDivisionInputSchema = z.object({
  name: z.string().trim().max(60).optional(),
  teams: z.array(leagueTeamSchema).max(64).default([]),
});
const seasonFields = {
  label: z.string().trim().min(1, 'Name the season, for example 2026/27').max(40),
  startsOn: ymd,
  endsOn: ymd.nullable().optional(),
};
export const createLeagueSchema = z.object({
  name: z.string().trim().min(2, 'Add the league name').max(80),
  sportId: uuid,
  area: z.string().trim().max(80).optional(),
  description: z.string().trim().max(2000).optional(),
  orgId: uuid.optional(),
  visibility: z.enum(['public', 'private']).default('public'),
  season: z.object(seasonFields),
  legs: z.union([z.literal(1), z.literal(2)]).default(2),
  pointsWin: z.number().int().min(0).max(10).default(3),
  pointsDraw: z.number().int().min(0).max(10).default(1),
  pointsLoss: z.number().int().min(0).max(10).default(0),
  divisions: z.array(leagueDivisionInputSchema).min(1).max(10),
});
export type CreateLeagueInput = z.infer<typeof createLeagueSchema>;

export const updateLeagueSchema = z.object({
  leagueId: uuid,
  name: z.string().trim().min(2).max(80).optional(),
  area: z.string().trim().max(80).optional(),
  description: z.string().trim().max(2000).optional(),
  logoUrl: z.string().url().max(2000).nullable().optional(),
  visibility: z.enum(['public', 'private']).optional(),
});

export const nextSeasonSchema = z.object({
  leagueId: uuid,
  fromSeasonId: uuid,
  ...seasonFields,
  divisions: z.array(z.object({ name: z.string().trim().max(60).nullable().optional(), rank: z.number().int().min(1).max(10), teamIds: z.array(uuid).max(64) })).min(1).max(10),
});

export const addLeagueTeamSchema = z.object({ competitionId: uuid, name: z.string().trim().min(2, 'Add the team name').max(80), teamId: uuid.optional(), makeFixtures: z.boolean().default(true) });
export const leaveLeagueSchema = z.object({ competitionId: uuid, teamId: uuid, mode: z.enum(['void', 'walkover']), walkoverScore: z.number().int().min(0).max(99).default(3) });

const gameRow = z.object({ homeTeamId: uuid, awayTeamId: uuid, homeScore: z.number().int().min(0).max(999).nullable().optional(), awayScore: z.number().int().min(0).max(999).nullable().optional(), startsAt: z.iso.datetime({ offset: true }).nullable().optional(), round: z.number().int().min(1).max(200).nullable().optional() });
export const addGamesSchema = z.object({ competitionId: uuid, games: z.array(gameRow).min(1).max(500) });

export const openingTableSchema = z.object({
  competitionId: uuid,
  rows: z
    .array(z.object({ teamId: uuid, played: z.number().int().min(0).max(200), won: z.number().int().min(0).max(200), drawn: z.number().int().min(0).max(200), lost: z.number().int().min(0).max(200), goalsFor: z.number().int().min(0).max(9999), goalsAgainst: z.number().int().min(0).max(9999), points: z.number().int().min(-200).max(999) }))
    .min(1)
    .max(64),
});
export const adjustPointsSchema = z.object({
  competitionId: uuid,
  teamId: uuid,
  points: z.number().int().min(-100).max(100).refine((n) => n !== 0, 'Say how many points'),
  reason: z.string().trim().min(3, 'Say why, so the team can see it').max(200),
});
export const awardResultSchema = z.object({
  fixtureId: uuid,
  kind: z.enum(['walkover', 'abandoned', 'awarded']),
  homeScore: z.number().int().min(0).max(999),
  awayScore: z.number().int().min(0).max(999),
  note: z.string().trim().max(200).optional(),
});

export const squadRulesSchema = z.object({
  competitionId: uuid,
  minSquad: z.number().int().min(1).max(60).nullable().optional(),
  maxSquad: z.number().int().min(1).max(60).nullable().optional(),
  /** After this, no changes except inside a transfer window. */
  squadLockAt: z.iso.datetime({ offset: true }).nullable().optional(),
  windows: z.array(z.object({ from: ymd, to: ymd })).max(6).optional(),
  maxTeamsPerPlayer: z.number().int().min(1).max(10).nullable().optional(),
});
export const registerPlayersSchema = z.object({
  competitionId: uuid,
  teamId: uuid,
  playerIds: z.array(uuid).max(60).default([]),
  names: z.array(z.string().trim().min(2).max(80)).max(60).default([]),
});
export const releasePlayerSchema = z.object({ squadId: uuid });

export const claimTeamSchema = z.object({ teamId: uuid, message: z.string().trim().max(300).optional() });
export const decideClaimSchema = z.object({ requestId: uuid, approve: z.boolean() });
export const mergeTeamsSchema = z.object({ keepTeamId: uuid, dropTeamId: uuid }).refine((v) => v.keepTeamId !== v.dropTeamId, 'Pick two different teams');
export const decideMergeSchema = z.object({ mergeId: uuid, approve: z.boolean() });

export const FOLLOW_ALERTS = ['kickoff', 'final', 'weekly'] as const;
export const followAlertsSchema = z.object({ subjectType: z.enum(['team', 'competition', 'league']), subjectId: uuid, kickoff: z.boolean().optional(), final: z.boolean().optional(), weekly: z.boolean().optional() });

/** Whether squads can change now: before the lock, or inside a transfer window. */
export function squadsOpen(rules: { squadLockAt?: string | null; windows?: { from: string; to: string }[] } | null | undefined, now: Date): boolean {
  if (!rules?.squadLockAt || now.getTime() <= new Date(rules.squadLockAt).getTime()) return true;
  const today = now.toISOString().slice(0, 10);
  return (rules.windows ?? []).some((w) => today >= w.from && today <= w.to);
}

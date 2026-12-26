import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseGames } from '@chabuka/shared';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

const sent: { to: string[]; type: string; payload: Row }[] = [];
const post = (rows: Row[]) => (sent.push({ to: rows.map((r) => String(r['user_id'])), type: String(rows[0]!['type']), payload: rows[0]!['payload'] as Row }), { data: [], error: null });
vi.mock('./supabase.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./supabase.js')>()),
  createServiceClient: () => ({
    from: (table: string) => (table === 'notifications' ? { insert: async (rows: Row[]) => post(rows), upsert: (rows: Row[]) => ({ select: async () => post(rows) }) } : new FakeQuery(new Map(), (r) => String(r['id']))),
  }),
}));
const L = await import('./leagues.js');
const T = await import('./teamClaims.js');
const C = await import('./competitions.js');
const I = await import('./invites.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const COORG = id(2);
const CAPTAIN = id(3);
const FAN = id(4);
const ADMIN = id(5);
const CHILD = id(6);
const LIAR = id(7);
const SPORT = id(40);
const NOW = new Date('2026-12-28T08:00:00Z'); // a Monday, 10:00 in Lusaka

function world() {
  const t: Record<string, Map<string, Row>> = {};
  const pair = (a: string, b: string) => (r: Row) => `${String(r[a])}:${String(r[b])}`;
  const keys: Record<string, (r: Row) => string> = {
    competition_entries: pair('competition_id', 'team_id'),
    team_members: pair('team_id', 'user_id'),
    league_admins: pair('league_id', 'user_id'),
    org_staff: pair('org_id', 'user_id'),
    user_follows: (r) => `${String(r['user_id'])}:${String(r['subject_type'])}:${String(r['subject_id'])}`,
    invite_links: (r) => String(r['code']),
    league_invites: (r) => String(r['code']),
    follow_alerts_sent: (r) => String(r['key']),
    platform_admins: (r) => String(r['user_id']),
  };
  const merged: unknown[] = [];
  const client = {
    from: (table: string) => new FakeQuery((t[table] ??= new Map()), keys[table] ?? ((r) => String(r['id']))),
    rpc: async (name: string, args: unknown) => (merged.push([name, args]), { data: null, error: null }),
  } as never;
  t['profiles'] = new Map([ORG, COORG, CAPTAIN, FAN, ADMIN, LIAR].map((u, i) => [u, { id: u, name: ['Org', 'Coorg', 'Mary Phiri', 'Fan', 'Admin', 'Liar'][i], birth_year: 1990, account_kind: 'adult' }]));
  t['profiles'].set(CHILD, { id: CHILD, name: 'Kid', account_kind: 'child', birth_date: '2015-01-01' });
  t['platform_admins'] = new Map([[ADMIN, { user_id: ADMIN }]]);
  const rows = (table: string) => [...(t[table] ??= new Map()).values()];
  return { t, client: withRpc(client), rows, merged };
}
type W = ReturnType<typeof world>;

const eight = ['Matero United', 'Kabwata FC', 'Chilenje Stars', 'Kanyama Boys Club', 'Chelstone', 'Garden City', 'Mtendere', 'Woodlands'];
const input = (over: Row = {}) => ({ name: 'Lusaka Sunday League', sportId: SPORT, season: { label: '2026/27', startsOn: '2026-09-01', endsOn: '2027-05-30' }, legs: 1, divisions: [{ teams: eight.slice(0, 4).map((name) => ({ name })) }], ...over });

async function league(w: W, over: Row = {}) {
  const made = await L.createLeague(w.client, ORG, input(over), { now: NOW });
  const comp = made.competitionIds[0]!;
  const team = (name: string) => String(w.rows('teams').find((x) => x['name'] === name)!['id']);
  const table = async (c = comp) => (await L.divisionTable(w.client, await C.loadCompetitionV2(w.client, c))).map((r) => [String(w.t['teams']!.get(r.teamId)!['name']), r.played, r.points] as const);
  const games = (c = comp) => w.rows('fixtures').filter((f) => f['competition_id'] === c);
  return { ...made, comp, team, table, games };
}
const claim = (w: W, teamId: string, user = CAPTAIN) => (w.t['team_members'] ??= new Map()).set(`${teamId}:${user}`, { team_id: teamId, user_id: user, role: 'owner' });

beforeEach(() => {
  sent.length = 0;
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => void vi.useRealTimers());

describe('setting up', () => {
  it('makes one season with a competition per division and lists teams that are not here yet', async () => {
    const w = world();
    w.t['teams'] = new Map([[id(200), { id: id(200), name: 'Kabwata FC', sport_id: SPORT }]]);
    claim(w, id(200));
    const l = await L.createLeague(w.client, ORG, input({ divisions: [{ name: 'Premier', teams: [{ name: 'Kabwata', teamId: id(200) }, { name: 'Matero' }] }, { name: 'First', teams: [{ name: 'Chelstone' }] }] }), { now: NOW });
    expect(l.competitionIds).toHaveLength(2);
    expect(w.rows('competitions').map((c) => c['name'])).toEqual(['Lusaka Sunday League 2026/27, Premier', 'Lusaka Sunday League 2026/27, First']);
    expect(w.rows('teams')).toHaveLength(3);
    expect(sent.find((s) => s.type === 'league_listed_team')?.to).toEqual([CAPTAIN]);
    const desk = await L.leagueDesk(w.client, ORG, l.leagueId, null, { now: NOW });
    expect(desk.teams.filter((x) => x.claimed).map((x) => x.name)).toEqual(['Kabwata FC']);
    expect(desk.teams.filter((x) => !x.claimed).every((x) => x.claimUrl?.includes('/i/CHB-'))).toBe(true);
  });

  it('refuses a child, a team in two divisions and a wrong sport, leaving nothing behind', async () => {
    const w = world();
    await expect(L.createLeague(w.client, CHILD, input(), { now: NOW })).rejects.toThrow('adult');
    await expect(L.createLeague(w.client, ORG, input({ divisions: [{ name: 'A', teams: [{ name: 'X1' }] }, { name: 'B', teams: [{ name: 'x1' }] }] }), { now: NOW })).rejects.toThrow('one division');
    w.t['teams'] = new Map([[id(200), { id: id(200), name: 'Netters', sport_id: id(41) }]]);
    await expect(L.createLeague(w.client, ORG, input({ divisions: [{ teams: [{ name: 'Netters', teamId: id(200) }] }] }), { now: NOW })).rejects.toThrow('different sport');
    expect(w.rows('leagues')).toHaveLength(0);
    expect(w.rows('competitions')).toHaveLength(0);
    expect(w.rows('teams')).toHaveLength(1);
  });

  it('suggests teams already on Chabuka before making a second copy', async () => {
    const w = world();
    w.t['teams'] = new Map([[id(200), { id: id(200), name: 'Matero United F.C.', sport_id: SPORT }]]);
    const { matches } = await L.matchTeams(w.client, ORG, { sportId: SPORT, names: ['matero united', 'Garden City'] });
    expect(matches[0]!.teams[0]).toMatchObject({ id: id(200), fit: 'same', claimed: true });
    expect(matches[1]!.teams).toEqual([]);
  });
});

describe('a league that started elsewhere', () => {
  it('gives the same table whether results are pasted or entered as totals', async () => {
    const w = world();
    const a = await league(w);
    const teams = eight.slice(0, 4).map((name) => ({ id: a.team(name), name }));
    const { games, problems } = parseGames('Matero United 2-1 Kabwata FC\nChilenje Stars 0-0 Kanyama Boys Club', teams);
    expect(problems).toEqual([]);
    expect(await L.addGames(w.client, ORG, { competitionId: a.comp, games })).toEqual({ added: 2, updated: 0, skipped: 0 });
    // The same paste again changes nothing.
    expect(await L.addGames(w.client, ORG, { competitionId: a.comp, games })).toEqual({ added: 0, updated: 0, skipped: 2 });
    const pasted = await a.table();
    expect(await L.fillFixtures(w.client, ORG, { competitionId: a.comp })).toEqual({ fixtures: 4 });
    expect(a.games()).toHaveLength(6);
    expect(sent.some((s) => s.type === 'result_posted')).toBe(false);

    const w2 = world();
    const b = await league(w2);
    const row = (name: string, won: number, drawn: number, lost: number, gf: number, ga: number) => ({ teamId: b.team(name), played: 1, won, drawn, lost, goalsFor: gf, goalsAgainst: ga, points: won * 3 + drawn });
    await L.openingTable(w2.client, ORG, { competitionId: b.comp, rows: [row('Matero United', 1, 0, 0, 2, 1), row('Kabwata FC', 0, 0, 1, 1, 2), row('Chilenje Stars', 0, 1, 0, 0, 0), row('Kanyama Boys Club', 0, 1, 0, 0, 0)] });
    expect([...(await b.table())].sort()).toEqual([...pasted].sort());
    // Totals don't say which games are left, so it won't guess.
    await expect(L.fillFixtures(w2.client, ORG, { competitionId: b.comp })).rejects.toThrow('Paste the remaining');
    await expect(L.openingTable(w2.client, ORG, { competitionId: b.comp, rows: [{ ...row('Matero United', 1, 0, 0, 2, 1), played: 3 }] })).rejects.toThrow('add up');
  });
});

describe('teams joining and leaving', () => {
  it('a late team gets its games against everyone, once', async () => {
    const w = world();
    const a = await league(w);
    await L.fillFixtures(w.client, ORG, { competitionId: a.comp });
    expect(a.games()).toHaveLength(6);
    const r = await L.addLeagueTeam(w.client, ORG, { competitionId: a.comp, name: 'Chelstone' }, { now: NOW });
    expect(r.games).toBe(4);
    expect(r.claimUrl).toContain('/i/');
    expect(a.games()).toHaveLength(10);
    await expect(L.addLeagueTeam(w.client, ORG, { competitionId: a.comp, name: 'Chelstone', teamId: r.teamId }, { now: NOW })).rejects.toThrow('already');
  });

  const played = async (w: W) => {
    const a = await league(w);
    const g = (h: string, x: string, hs: number, as: number) => ({ homeTeamId: a.team(h), awayTeamId: a.team(x), homeScore: hs, awayScore: as });
    await L.addGames(w.client, ORG, { competitionId: a.comp, games: [g('Matero United', 'Kabwata FC', 0, 2), g('Chilenje Stars', 'Kabwata FC', 1, 0)] });
    await L.fillFixtures(w.client, ORG, { competitionId: a.comp });
    return a;
  };
  it('cancelling its results takes them out of everyone’s record', async () => {
    const w = world();
    const a = await played(w);
    await L.leaveLeague(w.client, ORG, { competitionId: a.comp, teamId: a.team('Kabwata FC'), mode: 'void' }, { now: NOW });
    const table = await a.table();
    expect(table.map((r) => r[0])).not.toContain('Kabwata FC');
    expect(table.every((r) => r[1] === 0)).toBe(true);
    // It can come back, and gets its missing games again.
    const back = await L.addLeagueTeam(w.client, ORG, { competitionId: a.comp, name: 'Kabwata FC', teamId: a.team('Kabwata FC') }, { now: NOW });
    expect(back.games).toBe(1);
    expect((await a.table()).find((r) => r[0] === 'Kabwata FC')?.slice(1)).toEqual([2, 3]);
  });
  it('walkovers give the games it had left to its opponents', async () => {
    const w = world();
    const a = await played(w);
    await L.leaveLeague(w.client, ORG, { competitionId: a.comp, teamId: a.team('Kabwata FC'), mode: 'walkover' }, { now: NOW });
    const table = await a.table();
    expect(table.find((r) => r[0] === 'Kabwata FC')?.slice(1)).toEqual([3, 3]);
    expect(table.find((r) => r[0] === 'Kanyama Boys Club')?.slice(1)).toEqual([1, 3]);
    expect(a.games().filter((f) => f['result_kind'] === 'walkover')).toHaveLength(1);
    await expect(L.leaveLeague(w.client, ORG, { competitionId: a.comp, teamId: a.team('Kabwata FC'), mode: 'void' }, { now: NOW })).rejects.toThrow('not in this league');
  });
});

describe('results and corrections', () => {
  it('a captain’s score against an unclaimed team waits for the organiser, not for nobody', async () => {
    const w = world();
    const a = await league(w);
    claim(w, a.team('Matero United'));
    await L.fillFixtures(w.client, ORG, { competitionId: a.comp });
    const f = a.games().find((x) => x['home_team_id'] === a.team('Matero United') || x['away_team_id'] === a.team('Matero United'))!;
    const out = await C.reportResult(w.client, CAPTAIN, { fixtureId: String(f['id']), homeScore: 1, awayScore: 0 } as never);
    expect(out.state).toBe('awaiting_confirmation');
    expect(sent.find((s) => s.type === 'result_to_confirm')?.to).toEqual([ORG]);
    expect((await L.leagueDesk(w.client, ORG, a.leagueId, null, { now: NOW })).needs.toConfirm).toHaveLength(1);
    await expect(C.confirmResult(w.client, FAN, String(f['id']))).rejects.toThrow();
    await C.confirmResult(w.client, ORG, String(f['id']));
    expect(w.t['fixtures']!.get(String(f['id']))!['status']).toBe('finished');
  });

  it('points taken with a reason show in the table and to followers, and can be put back', async () => {
    const w = world();
    const a = await league(w);
    const t = a.team('Matero United');
    await L.adjustPoints(w.client, ORG, { competitionId: a.comp, teamId: t, points: -3, reason: 'Fielded an unregistered player' });
    expect((await a.table()).find((r) => r[0] === 'Matero United')?.[2]).toBe(-3);
    const seen = await L.leagueView(w.client, null, a.leagueId, null, { now: NOW });
    expect(seen.divisions[0]!.corrections[0]).toMatchObject({ teamId: t, points: -3, reason: 'Fielded an unregistered player' });
    await expect(L.adjustPoints(w.client, FAN, { competitionId: a.comp, teamId: t, points: 5, reason: 'why not' })).rejects.toThrow('organiser');
    await L.removeAdjustment(w.client, ORG, { adjustmentId: seen.divisions[0]!.corrections[0]!.id });
    expect((await a.table()).find((r) => r[0] === 'Matero United')?.[2]).toBe(0);
  });

  it('an awarded result counts and is marked as one', async () => {
    const w = world();
    const a = await league(w);
    await L.fillFixtures(w.client, ORG, { competitionId: a.comp });
    const f = a.games()[0]!;
    await expect(L.awardResult(w.client, ORG, { fixtureId: f['id'], kind: 'walkover', homeScore: 1, awayScore: 1 })).rejects.toThrow('winner');
    await L.awardResult(w.client, ORG, { fixtureId: f['id'], kind: 'walkover', homeScore: 3, awayScore: 0, note: 'Away team did not arrive' });
    expect(w.t['fixtures']!.get(String(f['id']))).toMatchObject({ status: 'finished', result_kind: 'walkover', result_note: 'Away team did not arrive' });
  });
});

describe('who runs it', () => {
  it('a scorer enters results and nothing else; an organiser does everything', async () => {
    const w = world();
    const a = await league(w);
    await L.fillFixtures(w.client, ORG, { competitionId: a.comp });
    const link = await L.inviteLeagueAdmin(w.client, ORG, { leagueId: a.leagueId, role: 'scorer' }, { now: NOW });
    const code = link.url.split('/').pop()!;
    await L.joinLeagueTeam(w.client, COORG, { code }, { now: NOW });
    await expect(L.joinLeagueTeam(w.client, FAN, { code }, { now: NOW })).rejects.toThrow('already used');
    const f = a.games()[0]!;
    expect((await C.reportResult(w.client, COORG, { fixtureId: String(f['id']), homeScore: 2, awayScore: 0 } as never)).state).toBe('final');
    await expect(L.adjustPoints(w.client, COORG, { competitionId: a.comp, teamId: a.team('Chilenje Stars'), points: -1, reason: 'nope' })).rejects.toThrow('organiser');
    await expect(L.addLeagueTeam(w.client, COORG, { competitionId: a.comp, name: 'Extra' })).rejects.toThrow('organiser');
    expect((await L.leagueDesk(w.client, COORG, a.leagueId, null, { now: NOW })).teams).toEqual([]);
    await expect(L.leagueDesk(w.client, FAN, a.leagueId, null, { now: NOW })).rejects.toThrow();
  });

  it('the last organiser cannot leave; a founder who is replaced loses control', async () => {
    const w = world();
    const a = await league(w);
    await expect(L.removeLeagueAdmin(w.client, ORG, { leagueId: a.leagueId, userId: ORG })).rejects.toThrow('another organiser');
    w.t['league_admins']!.set(`${a.leagueId}:${COORG}`, { league_id: a.leagueId, user_id: COORG, role: 'organiser' });
    await L.removeLeagueAdmin(w.client, COORG, { leagueId: a.leagueId, userId: ORG });
    await expect(L.addLeagueTeam(w.client, ORG, { competitionId: a.comp, name: 'Extra' })).rejects.toThrow('organiser');
    expect(w.rows('teams').every((x) => x['created_by'] === COORG)).toBe(true);
    await L.addLeagueTeam(w.client, COORG, { competitionId: a.comp, name: 'Extra' });
  });

  it('a private league is hidden from outsiders but not from its teams', async () => {
    const w = world();
    const a = await league(w, { visibility: 'private' });
    await expect(L.leagueView(w.client, FAN, a.leagueId)).rejects.toThrow('not public');
    await expect(L.leagueView(w.client, null, a.leagueId)).rejects.toThrow('not public');
    claim(w, a.team('Matero United'));
    expect((await L.leagueView(w.client, CAPTAIN, a.leagueId)).league.name).toBe('Lusaka Sunday League');
  });
});

describe('claiming a team', () => {
  it('a request needs the organiser’s yes, and hands over the team and its typed name', async () => {
    const w = world();
    const a = await league(w);
    const t = a.team('Matero United');
    await T.registerPlayers(w.client, ORG, { competitionId: a.comp, teamId: t, names: ['Mary Phiri', 'John Banda'] }, { now: NOW });
    await expect(T.requestClaim(w.client, CHILD, { teamId: t }, { now: NOW })).rejects.toThrow('adult');
    await T.requestClaim(w.client, CAPTAIN, { teamId: t, message: 'I coach them' }, { now: NOW });
    await T.requestClaim(w.client, LIAR, { teamId: t }, { now: NOW });
    expect(sent.find((s) => s.type === 'team_claim_requested')?.to).toEqual([ORG]);
    const desk = await L.leagueDesk(w.client, ORG, a.leagueId, null, { now: NOW });
    expect(desk.needs.claims).toHaveLength(2);
    const mine = desk.needs.claims.find((c) => c.person === 'Mary Phiri')!;
    await expect(T.decideClaim(w.client, FAN, { requestId: mine.id, approve: true }, { now: NOW })).rejects.toThrow('organiser');
    await expect(T.decideClaim(w.client, LIAR, { requestId: mine.id, approve: true }, { now: NOW })).rejects.toThrow('organiser');
    await T.decideClaim(w.client, ORG, { requestId: mine.id, approve: true }, { now: NOW });
    expect(w.t['team_members']!.get(`${t}:${CAPTAIN}`)).toMatchObject({ role: 'owner' });
    expect(w.rows('team_claim_requests').map((r) => r['status']).sort()).toEqual(['approved', 'declined']);
    expect(w.rows('competition_squads').find((r) => r['player_name'] === 'Mary Phiri')!['user_id']).toBe(CAPTAIN);
    await expect(T.requestClaim(w.client, LIAR, { teamId: t }, { now: NOW })).rejects.toThrow('already has a captain');
  });

  it('the organiser’s link claims at once, and a wrong claim can be undone for 14 days', async () => {
    const w = world();
    const a = await league(w);
    const t = a.team('Matero United');
    const { code } = await I.captainClaimLink(w.client, ORG, t, a.comp);
    await I.claimInvite(w.client, LIAR, { code }, { now: NOW });
    expect(w.t['teams']!.get(t)!['claimed_at']).toBeTruthy();
    expect((await T.teamClaimState(w.client, ORG, t, { now: NOW })).canUndoClaim).toBe(true);
    await expect(T.reverseClaim(w.client, FAN, { teamId: t }, { now: NOW })).rejects.toThrow('organiser');
    const late = new Date(NOW.getTime() + 15 * 86_400_000);
    await expect(T.reverseClaim(w.client, ORG, { teamId: t }, { now: late })).rejects.toThrow('14 days');
    await T.reverseClaim(w.client, ORG, { teamId: t }, { now: NOW });
    expect(w.t['team_members']!.has(`${t}:${LIAR}`)).toBe(false);
    // The league is untouched and the team is waiting for its real captain, with a fresh link.
    expect((await a.table()).map((r) => r[0])).toContain('Matero United');
    expect((await I.captainClaimLink(w.client, ORG, t, a.comp)).code).not.toBe(code);
  });

  it('merging needs the captain of both and a Chabuka admin, and never two teams in one league', async () => {
    const w = world();
    const a = await league(w);
    const b = await league(w, { name: 'Midweek League', divisions: [{ teams: [{ name: 'Matero Utd' }] }] });
    const [keep, drop] = [a.team('Matero United'), a.team('Matero Utd')];
    claim(w, keep);
    await expect(T.requestMerge(w.client, CAPTAIN, { keepTeamId: keep, dropTeamId: drop })).rejects.toThrow('Claim Matero Utd first');
    claim(w, drop);
    claim(w, a.team('Kabwata FC'));
    await expect(T.requestMerge(w.client, CAPTAIN, { keepTeamId: keep, dropTeamId: a.team('Kabwata FC') })).rejects.toThrow('Both teams are in');
    await T.requestMerge(w.client, CAPTAIN, { keepTeamId: keep, dropTeamId: drop });
    expect(sent.find((s) => s.type === 'team_merge_requested')?.to).toEqual([ADMIN]);
    const { merges } = await T.pendingMerges(w.client, ADMIN);
    await expect(T.decideMerge(w.client, ORG, { mergeId: merges[0]!.id, approve: true })).rejects.toThrow();
    await T.decideMerge(w.client, ADMIN, { mergeId: merges[0]!.id, approve: true });
    expect(w.merged).toEqual([['merge_teams', { keep_id: keep, drop_id: drop }]]);
    expect(b.leagueId).not.toBe(a.leagueId);
  });
});

describe('squads', () => {
  it('one league’s lock never touches another league', async () => {
    const w = world();
    const a = await league(w);
    const t = a.team('Matero United');
    claim(w, t);
    const b = await league(w, { name: 'Midweek League', divisions: [{ teams: [{ name: 'Matero United', teamId: t }] }] });
    await L.setSquadRules(w.client, ORG, { competitionId: a.comp, squadLockAt: '2026-12-01T00:00:00Z', maxSquad: 20 });
    await expect(T.registerPlayers(w.client, CAPTAIN, { competitionId: a.comp, teamId: t, playerIds: [CAPTAIN] }, { now: NOW })).rejects.toThrow('locked');
    expect(await T.registerPlayers(w.client, CAPTAIN, { competitionId: b.comp, teamId: t, playerIds: [CAPTAIN] }, { now: NOW })).toEqual({ added: 1 });
    // A transfer window opens it again.
    await L.setSquadRules(w.client, ORG, { competitionId: a.comp, windows: [{ from: '2026-12-20', to: '2027-01-10' }] });
    expect(await T.registerPlayers(w.client, CAPTAIN, { competitionId: a.comp, teamId: t, playerIds: [CAPTAIN] }, { now: NOW })).toEqual({ added: 1 });
    // Changing the team itself is not blocked by either league.
    const { checkSquadChange } = await import('./seasons.js');
    await L.setSquadRules(w.client, ORG, { competitionId: a.comp, windows: [] });
    await expect(checkSquadChange(w.client, t, [FAN], [], { now: NOW })).resolves.toBeUndefined();
  });

  it('names are never typed in for under-18 teams, and outsiders never see a squad', async () => {
    const w = world();
    const a = await league(w, { divisions: [{ teams: [{ name: 'Matero U15' }, { name: 'Kabwata FC' }] }] });
    await expect(T.registerPlayers(w.client, ORG, { competitionId: a.comp, teamId: a.team('Matero U15'), names: ['A Child'] }, { now: NOW })).rejects.toThrow('under-18');
    await T.registerPlayers(w.client, ORG, { competitionId: a.comp, teamId: a.team('Kabwata FC'), names: ['Peter Zulu'] }, { now: NOW });
    await expect(T.getSquad(w.client, FAN, a.comp, a.team('Kabwata FC'))).rejects.toThrow('shown to the team');
    expect(JSON.stringify(await L.leagueView(w.client, null, a.leagueId))).not.toContain('Peter Zulu');
  });

  it('one team per player, when the league says so', async () => {
    const w = world();
    const a = await league(w);
    const [m, k] = [a.team('Matero United'), a.team('Kabwata FC')];
    claim(w, m);
    claim(w, k);
    await L.setSquadRules(w.client, ORG, { competitionId: a.comp, maxTeamsPerPlayer: 1 });
    await T.registerPlayers(w.client, CAPTAIN, { competitionId: a.comp, teamId: m, playerIds: [CAPTAIN] }, { now: NOW });
    await expect(T.registerPlayers(w.client, CAPTAIN, { competitionId: a.comp, teamId: k, playerIds: [CAPTAIN] }, { now: NOW })).rejects.toThrow('already in another team');
    const squad = await T.getSquad(w.client, CAPTAIN, a.comp, m, { now: NOW });
    await T.releasePlayer(w.client, CAPTAIN, { squadId: squad.players[0]!.id }, { now: NOW });
    expect(await T.registerPlayers(w.client, CAPTAIN, { competitionId: a.comp, teamId: k, playerIds: [CAPTAIN] }, { now: NOW })).toEqual({ added: 1 });
    expect((await T.getSquad(w.client, CAPTAIN, a.comp, m, { now: NOW })).left).toHaveLength(1);
  });
});

describe('seasons', () => {
  it('promotes, relegates, carries the rules on and keeps the old season; dates may overlap', async () => {
    const w = world();
    const a = await league(w, { pointsWin: 2, divisions: [{ name: 'Premier', teams: eight.slice(0, 4).map((name) => ({ name })) }, { name: 'First', teams: eight.slice(4).map((name) => ({ name })) }] });
    const g = (c: string, h: string, x: string) => L.addGames(w.client, ORG, { competitionId: c, games: [{ homeTeamId: a.team(h), awayTeamId: a.team(x), homeScore: 5, awayScore: 0 }] });
    await g(a.competitionIds[0]!, 'Matero United', 'Kabwata FC');
    await g(a.competitionIds[1]!, 'Woodlands', 'Chelstone');
    await L.setSquadRules(w.client, ORG, { competitionId: a.competitionIds[0]!, maxSquad: 22, squadLockAt: '2026-12-01T00:00:00Z' });
    const plan = await L.nextSeasonPlan(w.client, ORG, a.leagueId, a.seasonId, 1);
    expect(plan.divisions[0]!.teams.filter((t) => t.change === 'up').map((t) => t.name)).toEqual(['Woodlands']);
    expect(plan.divisions[1]!.teams.filter((t) => t.change === 'down').map((t) => t.name)).toEqual(['Kabwata FC']);
    const next = { leagueId: a.leagueId, fromSeasonId: a.seasonId, label: '2027', startsOn: '2027-01-10', endsOn: '2027-11-30', divisions: plan.divisions.map((d) => ({ name: d.name, rank: d.rank, teamIds: d.teams.map((t) => t.teamId) })) };
    const made = await L.startNextSeason(w.client, ORG, next, { now: NOW });
    await expect(L.startNextSeason(w.client, ORG, next, { now: NOW })).rejects.toThrow('already has a season');
    const prem = w.t['competitions']!.get(made.competitionIds[0]!)!;
    expect(prem).toMatchObject({ name: 'Lusaka Sunday League 2027, Premier', points_win: 2, rules: { maxSquad: 22 } });
    expect(w.rows('teams')).toHaveLength(8);
    expect((await a.table()).find((r) => r[0] === 'Matero United')?.slice(1)).toEqual([1, 2]);
    // Both seasons are open; the one that has begun is shown first.
    const seen = await L.leagueView(w.client, null, a.leagueId, null, { now: NOW });
    expect(seen.seasons.map((s) => s.label)).toEqual(['2027', '2026/27']);
    expect(seen.seasonId).toBe(a.seasonId);
  });

  it('closing names the champion once every game is settled, and history adds up', async () => {
    const w = world();
    const a = await league(w, { divisions: [{ teams: eight.slice(0, 3).map((name) => ({ name })) }] });
    claim(w, a.team('Matero United'));
    await L.addGames(w.client, ORG, { competitionId: a.comp, games: [{ homeTeamId: a.team('Matero United'), awayTeamId: a.team('Kabwata FC'), homeScore: 1, awayScore: 0 }] });
    await L.fillFixtures(w.client, ORG, { competitionId: a.comp });
    await expect(L.closeSeason(w.client, ORG, { seasonId: a.seasonId })).rejects.toThrow('2 games have no result');
    expect(await L.closeSeason(w.client, ORG, { seasonId: a.seasonId, unplayed: 'cancel' })).toEqual({ state: 'finished', champion: 'Matero United' });
    expect(sent.find((s) => s.type === 'competition_won')?.to).toEqual([CAPTAIN]);
    const { rows } = await L.allTimeTable(w.client, null, a.leagueId);
    expect(rows[0]).toMatchObject({ name: 'Matero United', titles: 1, points: 3, seasons: 1 });
  });
});

describe('following', () => {
  it('a league’s followers get the scores they chose, once each, and the Monday round-up once', async () => {
    const w = world();
    const a = await league(w);
    w.t['user_follows']!.clear();
    const follow = (type: string, subject: string, over: Row = {}) => w.t['user_follows']!.set(`${FAN}:${type}:${subject}`, { user_id: FAN, subject_type: type, subject_id: subject, alert_kickoff: false, alert_final: true, alert_weekly: true, ...over });
    follow('league', a.leagueId, { alert_kickoff: true });
    follow('team', a.team('Matero United'));
    const at = (h: number) => new Date(NOW.getTime() + h * 3600_000).toISOString();
    await L.addGames(w.client, ORG, { competitionId: a.comp, games: [{ homeTeamId: a.team('Matero United'), awayTeamId: a.team('Kabwata FC'), homeScore: 2, awayScore: 0, startsAt: at(-24) }, { homeTeamId: a.team('Matero United'), awayTeamId: a.team('Chilenje Stars'), startsAt: at(0.5) }] });
    sent.length = 0;
    expect(await L.runFollowAlerts(w.client, NOW)).toEqual({ kickoffs: 1, roundups: 1, failed: 0 });
    expect(await L.runFollowAlerts(w.client, NOW)).toEqual({ kickoffs: 0, roundups: 0, failed: 0 });
    expect(sent.find((s) => s.type === 'league_weekly')).toMatchObject({ to: [FAN], payload: { summary: '1 result in. Matero United lead with 3 points. 1 game this week.' } });
    const f = a.games().find((x) => x['status'] === 'scheduled')!;
    sent.length = 0;
    await C.reportResult(w.client, ORG, { fixtureId: String(f['id']), homeScore: 1, awayScore: 1 } as never);
    // Following both the team and the league is still one message.
    expect(sent.filter((s) => s.type === 'result_posted').flatMap((s) => s.to)).toEqual([FAN]);
    follow('league', a.leagueId, { alert_final: false });
    follow('team', a.team('Matero United'), { alert_final: false });
    sent.length = 0;
    await C.reportResult(w.client, ORG, { fixtureId: String(f['id']), homeScore: 2, awayScore: 1, replace: true } as never);
    expect(sent.some((s) => s.type === 'result_posted')).toBe(false);
  });
});

describe('finding your team', () => {
  it('says which teams are waiting for a captain and which you are already in', async () => {
    const w = world();
    const l = await league(w);
    claim(w, l.team('Kabwata FC'), CAPTAIN);
    const found = async (q: string, who = CAPTAIN) => (await T.findTeams(w.client, who, q)).teams.map((x) => [x.name, x.unclaimed, x.member]);
    expect(await found('matero')).toEqual([['Matero United', true, false]]);
    expect((await found('kabwata'))[0]?.[2]).toBe(true);
    expect(await found('m')).toEqual([]);
    expect(await found('%%')).toEqual([]);
  });
});

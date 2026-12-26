import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

vi.mock('./actions.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./actions.js')>();
  return { ...real, notifyUsers: async () => undefined };
});
const s = await import('./seasons.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ASSOC = id(1);
const SCHOOL_A = id(2);
const SCHOOL_B = id(3);
const DIRECTOR = id(10);
const SEASON = id(20);
const ZONE_EAST = id(21);
const ZONE_KAB = id(22); // inside East
const ZONE_WEST = id(23);
const COMP = id(30);
const NEXT = id(31);
const TEAM_A = id(40);
const TEAM_B = id(41);
const KIDS = [id(50), id(51), id(52)];
const NOW = new Date('2026-11-27T10:00:00Z');

function world() {
  const names = ['organisations', 'org_staff', 'org_members', 'seasons', 'season_periods', 'season_zones', 'season_members', 'competitions', 'competition_entries', 'teams', 'team_members', 'profiles', 'fixtures'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = {
    org_staff: (x) => `${String(x['org_id'])}:${String(x['user_id'])}`,
    org_members: (x) => `${String(x['org_id'])}:${String(x['player_id'])}`,
    season_members: (x) => `${String(x['season_id'])}:${String(x['org_id'])}`,
    competition_entries: (x) => `${String(x['competition_id'])}:${String(x['team_id'])}`,
    team_members: (x) => `${String(x['team_id'])}:${String(x['user_id'])}`,
  };
  let n = 900;
  const client = {
    from(table: string) {
      const map = t[table];
      if (!map) throw new Error(`unexpected table ${table}`);
      return new FakeQuery(map, keys[table] ?? ((x) => {
        if (!x['id']) x['id'] = id(n++);
        return String(x['id']);
      }));
    },
  };
  t['organisations']!.set(ASSOC, { id: ASSOC, review_status: 'approved', kind: 'association', name: 'Lusaka Schools Sports' });
  t['organisations']!.set(SCHOOL_A, { id: SCHOOL_A, review_status: 'approved', kind: 'school', name: 'Kabulonga Primary' });
  t['organisations']!.set(SCHOOL_B, { id: SCHOOL_B, review_status: 'approved', kind: 'school', name: 'Matero Primary' });
  t['org_staff']!.set(`${ASSOC}:${DIRECTOR}`, { org_id: ASSOC, user_id: DIRECTOR, role: 'director' });
  t['seasons']!.set(SEASON, { id: SEASON, org_id: ASSOC, name: '2027', status: 'open', requires_approval: true, registration_fee: 0, member_kinds: [], transfers: null });
  t['season_zones']!.set(ZONE_EAST, { id: ZONE_EAST, season_id: SEASON, name: 'East', parent_id: null });
  t['season_zones']!.set(ZONE_KAB, { id: ZONE_KAB, season_id: SEASON, name: 'Kabulonga', parent_id: ZONE_EAST });
  t['season_zones']!.set(ZONE_WEST, { id: ZONE_WEST, season_id: SEASON, name: 'West', parent_id: null });
  t['teams']!.set(TEAM_A, { id: TEAM_A, org_id: SCHOOL_A, name: 'Kabulonga U12' });
  t['teams']!.set(TEAM_B, { id: TEAM_B, org_id: SCHOOL_B, name: 'Matero U12' });
  t['profiles']!.set(KIDS[0]!, { id: KIDS[0], name: 'Chipo Banda', birth_date: '2015-03-01', gender: 'female' });
  t['profiles']!.set(KIDS[1]!, { id: KIDS[1], name: 'Mwila Phiri', birth_date: '2013-06-01', gender: 'female' });
  t['profiles']!.set(KIDS[2]!, { id: KIDS[2], name: 'Bupe Zulu', birth_date: '2015-08-01', gender: 'male' });
  const squad = (team: string, ids: string[]) => ids.forEach((k) => t['team_members']!.set(`${team}:${k}`, { team_id: team, user_id: k, role: 'player' }));
  const comp = (rules: Record<string, unknown> | null, over: Record<string, unknown> = {}) =>
    t['competitions']!.set(COMP, { id: COMP, name: 'East U12 Girls', organiser_id: DIRECTOR, season_id: SEASON, zone_id: ZONE_EAST, rules, status: 'registration', ...over });
  return { t, svc: withRpc(client) as never, squad, comp };
}

describe('organiser rules', () => {
  it('with no rules set, nothing is checked', async () => {
    const w = world();
    w.squad(TEAM_A, KIDS);
    w.comp(null, { season_id: null });
    await expect(s.checkCompetitionRules(w.svc, COMP, TEAM_A)).resolves.toBeUndefined();
  });

  it('checks the age bracket by the organiser cut-off and the sex, naming each player', async () => {
    const w = world();
    w.squad(TEAM_A, KIDS);
    w.comp({ bornOnOrAfter: '2014-01-01', sex: 'female' });
    const problems = await s.ruleProblems(w.svc, w.t['competitions']!.get(COMP) as never, TEAM_A, undefined, { now: NOW });
    expect(problems.join(' ')).toMatch(/Mwila Phiri: born before 2014-01-01/);
    expect(problems.join(' ')).toMatch(/Bupe Zulu: this category is for girls/);
    expect(problems.join(' ')).not.toMatch(/Chipo/);
  });

  it('season membership and zone, including zones inside the competition zone', async () => {
    const w = world();
    w.squad(TEAM_A, [KIDS[0]!]);
    w.comp({ seasonMembersOnly: true, sameZone: true });
    await expect(s.checkCompetitionRules(w.svc, COMP, TEAM_A)).rejects.toThrow(/registered and approved/);
    w.t['season_members']!.set(`${SEASON}:${SCHOOL_A}`, { season_id: SEASON, org_id: SCHOOL_A, status: 'approved', zone_id: ZONE_WEST });
    await expect(s.checkCompetitionRules(w.svc, COMP, TEAM_A)).rejects.toThrow(/zone/);
    w.t['season_members']!.set(`${SEASON}:${SCHOOL_A}`, { season_id: SEASON, org_id: SCHOOL_A, status: 'approved', zone_id: ZONE_KAB });
    await expect(s.checkCompetitionRules(w.svc, COMP, TEAM_A)).resolves.toBeUndefined();
  });

  it('limits teams per player only when the organiser sets a limit', async () => {
    const w = world();
    w.squad(TEAM_A, [KIDS[0]!]);
    w.squad(TEAM_B, [KIDS[0]!]);
    w.t['competition_entries']!.set(`${COMP}:${TEAM_B}`, { competition_id: COMP, team_id: TEAM_B, status: 'approved' });
    w.comp(null);
    await expect(s.checkCompetitionRules(w.svc, COMP, TEAM_A)).resolves.toBeUndefined();
    w.comp({ maxTeamsPerPlayer: 1 });
    await expect(s.checkCompetitionRules(w.svc, COMP, TEAM_A)).rejects.toThrow(/Chipo Banda: already in another team/);
  });

  it('applies the season transfer rule only when the association closed transfers', async () => {
    const w = world();
    w.squad(TEAM_A, [KIDS[0]!]);
    w.squad(TEAM_B, [KIDS[0]!]);
    w.t['competitions']!.set(id(32), { id: id(32), season_id: SEASON, name: 'Term 1 league' });
    w.t['competition_entries']!.set(`${id(32)}:${TEAM_B}`, { competition_id: id(32), team_id: TEAM_B, status: 'approved' });
    w.comp({});
    await expect(s.checkCompetitionRules(w.svc, COMP, TEAM_A)).resolves.toBeUndefined();
    w.t['seasons']!.set(SEASON, { ...w.t['seasons']!.get(SEASON)!, transfers: { allowed: false } });
    await expect(s.checkCompetitionRules(w.svc, COMP, TEAM_A)).rejects.toThrow(/transfers are closed/);
    w.t['seasons']!.set(SEASON, { ...w.t['seasons']!.get(SEASON)!, transfers: { allowed: true, until: '2027-03-01' } });
    await expect(s.checkCompetitionRules(w.svc, COMP, TEAM_A)).resolves.toBeUndefined();
  });

  it('a squad lock stops changes; added players must fit the rules', async () => {
    const w = world();
    w.squad(TEAM_A, [KIDS[0]!]);
    w.t['competition_entries']!.set(`${COMP}:${TEAM_A}`, { competition_id: COMP, team_id: TEAM_A, status: 'approved' });
    w.comp({ bornOnOrAfter: '2014-01-01' });
    await expect(s.checkSquadChange(w.svc, TEAM_A, [KIDS[1]!], [], { now: NOW })).rejects.toThrow(/too old/);
    await expect(s.checkSquadChange(w.svc, TEAM_A, [KIDS[2]!], [], { now: NOW })).resolves.toBeUndefined();
    w.comp({ squadLockAt: '2026-11-01T00:00:00+02:00' });
    await expect(s.checkSquadChange(w.svc, TEAM_A, [], [KIDS[0]!], { now: NOW })).rejects.toThrow(/locked/);
  });
});

describe('seasons and progression', () => {
  it("the association creates a season with its own periods and nested zones; a school registers and is approved", async () => {
    const w = world();
    const { seasonId } = await s.createSeason(w.svc, DIRECTOR, {
      orgId: ASSOC,
      name: '2028 schools season',
      periods: [{ name: 'Term 1' }, { name: 'Term 2' }],
      zones: [{ name: 'Lusaka', levelLabel: 'Province' }, { name: 'Lusaka East', parent: 'Lusaka', levelLabel: 'Zone' }],
    });
    const zones = [...w.t['season_zones']!.values()].filter((z) => z['season_id'] === seasonId);
    expect(zones.find((z) => z['name'] === 'Lusaka East')!['parent_id']).toBe(zones.find((z) => z['name'] === 'Lusaka')!['id']);
    w.t['org_staff']!.set(`${SCHOOL_A}:${id(11)}`, { org_id: SCHOOL_A, user_id: id(11), role: 'director' });
    expect(await s.registerForSeason(w.svc, id(11), { seasonId, orgId: SCHOOL_A })).toEqual({ status: 'pending' });
    await expect(s.decideMember(w.svc, id(11), { seasonId, orgId: SCHOOL_A, decision: 'approve' })).rejects.toThrow(/not found/);
    await s.decideMember(w.svc, DIRECTOR, { seasonId, orgId: SCHOOL_A, decision: 'approve' });
    expect(w.t['season_members']!.get(`${seasonId}:${SCHOOL_A}`)).toMatchObject({ status: 'approved' });
  });

  it('the top of a finished zone league goes into the next level', async () => {
    const w = world();
    w.comp(null, { format: 'round_robin', progression: { toCompetitionId: NEXT, mode: 'top_n', topN: 1 } });
    w.t['competitions']!.set(NEXT, { id: NEXT, name: 'Lusaka finals', season_id: SEASON });
    w.t['competition_entries']!.set(`${COMP}:${TEAM_A}`, { competition_id: COMP, team_id: TEAM_A, status: 'approved' });
    w.t['competition_entries']!.set(`${COMP}:${TEAM_B}`, { competition_id: COMP, team_id: TEAM_B, status: 'approved' });
    w.t['fixtures']!.set(id(60), { id: id(60), competition_id: COMP, home_team_id: TEAM_A, away_team_id: TEAM_B, home_score: 1, away_score: 0, status: 'scheduled', stage: 'league', round: 1 });
    await expect(s.progressQualifiers(w.svc, DIRECTOR, { competitionId: COMP })).rejects.toThrow(/Finish every match/);
    w.t['fixtures']!.set(id(60), { ...w.t['fixtures']!.get(id(60))!, status: 'finished' });
    const out = await s.progressQualifiers(w.svc, DIRECTOR, { competitionId: COMP });
    expect(out.teams).toEqual([TEAM_A]);
    expect(w.t['competition_entries']!.get(`${NEXT}:${TEAM_A}`)).toMatchObject({ status: 'approved' });
  });
});

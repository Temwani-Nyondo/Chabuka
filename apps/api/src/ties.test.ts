import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

vi.mock('./actions.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./actions.js')>()), notifyUsers: async () => undefined }));
const ties = await import('./ties.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1), CAP_H = id(2), CAP_A = id(3), P1 = id(4), P2 = id(5), STRANGER = id(9);
const COMP = id(10), FX = id(20), TH = id(21), TA = id(22);

function world() {
  const t: Record<string, Map<string, Row>> = Object.fromEntries(['competitions', 'fixtures', 'fixture_games', 'team_members', 'teams', 'profiles', 'org_staff'].map((n) => [n, new Map<string, Row>()]));
  let n = 800;
  const svc = { from: (name: string) => new FakeQuery((t[name] ??= new Map()), (x) => { if (!x['id']) x['id'] = id(n++); return String(x['id']); }) } as never;
  t['competitions']!.set(COMP, { id: COMP, kind: 'tournament', organiser_id: ORG, org_id: null, ties: null, name: 'Cue League', sport_id: id(40), format: 'round_robin', starts_on: '2026-12-01', max_entries: 8, status: 'live' });
  t['fixtures']!.set(FX, { id: FX, competition_id: COMP, home_team_id: TH, away_team_id: TA, status: 'scheduled', stage: 'league' });
  t['teams']!.set(TH, { id: TH, name: 'Lions' });
  t['teams']!.set(TA, { id: TA, name: 'Eagles' });
  t['team_members']!.set('a', { id: 'a', team_id: TH, user_id: CAP_H, role: 'captain' });
  t['team_members']!.set('b', { id: 'b', team_id: TH, user_id: P1, role: 'player' });
  t['team_members']!.set('c', { id: 'c', team_id: TA, user_id: CAP_A, role: 'captain' });
  t['profiles']!.set(P1, { id: P1, name: 'Chanda' });
  t['profiles']!.set(P2, { id: P2, name: 'Mwila' });
  return { svc: withRpc(svc), t };
}

describe('team ties', () => {
  it('sets a template, makes the games, lets a captain pick players, and records the fixture when every game is done', async () => {
    const w = world();
    await expect(ties.setTieTemplate(w.svc, STRANGER, { competitionId: COMP, games: [{ label: '8-ball', raceTo: 2 }] })).rejects.toThrow(/organiser/);
    await ties.setTieTemplate(w.svc, ORG, { competitionId: COMP, games: [{ label: '8-ball', raceTo: 2 }, { label: 'Doubles', players: 2, raceTo: 1 }] });
    expect(await ties.tieView(w.svc, CAP_H, id(777)).catch((e: Error) => e.message)).toMatch(/not found/);
    const view = await ties.tieView(w.svc, CAP_H, FX);
    expect(view?.games.map((g) => g.label)).toEqual(['8-ball', 'Doubles']);
    expect(view?.canPick).toEqual({ home: true, away: false });

    await expect(ties.setTieLineup(w.svc, CAP_H, { fixtureId: FX, gameNo: 1, side: 'away', players: [P2] })).rejects.toThrow(/captain/);
    await expect(ties.setTieLineup(w.svc, CAP_H, { fixtureId: FX, gameNo: 1, side: 'home', players: [P1, P2] })).rejects.toThrow(/singles/);
    await expect(ties.setTieLineup(w.svc, CAP_H, { fixtureId: FX, gameNo: 1, side: 'home', players: [P2] })).rejects.toThrow(/on that team/);
    await ties.setTieLineup(w.svc, CAP_H, { fixtureId: FX, gameNo: 1, side: 'home', players: [P1] });
    // Picking someone in the team registers them, and the game points at that place in the squad.
    const place = [...w.t['competition_squads']!.values()].find((r) => r['user_id'] === P1)!;
    expect((await ties.tieView(w.svc, ORG, FX))?.games[0]?.home).toEqual([{ id: place['id'], name: 'Chanda' }]);

    await expect(ties.recordTieGame(w.svc, STRANGER, { fixtureId: FX, gameNo: 1, homeScore: 2, awayScore: 0 })).rejects.toThrow(/captain/);
    await expect(ties.recordTieGame(w.svc, CAP_H, { fixtureId: FX, gameNo: 1, homeScore: 1, awayScore: 1 })).rejects.toThrow(/race to 2/);
    expect(await ties.recordTieGame(w.svc, CAP_H, { fixtureId: FX, gameNo: 1, homeScore: 2, awayScore: 0 })).toMatchObject({ state: 'game_saved', home: 1, away: 0 });
    expect(w.t['fixtures']!.get(FX)!['status']).toBe('scheduled');
    expect(await ties.recordTieGame(w.svc, CAP_A, { fixtureId: FX, gameNo: 2, homeScore: 0, awayScore: 1 })).toMatchObject({ state: 'awaiting_confirmation', home: 1, away: 1 });
    // One captain cannot decide the match alone: it waits for the other side.
    expect(w.t['fixtures']!.get(FX)).toMatchObject({ status: 'scheduled', reported_side: 'away', reported_home: 1, reported_away: 1 });
  });

  it('lets a court code enter each game, with no rosters shown, and records the fixture at the end', async () => {
    const w = world();
    await ties.setTieTemplate(w.svc, ORG, { competitionId: COMP, games: [{ label: '8-ball', raceTo: 2 }, { label: '9-ball', raceTo: 2 }] });
    const view = await ties.tieForCourt(w.svc, FX);
    expect(view?.games).toHaveLength(2);
    expect(view?.roster).toEqual({ home: [], away: [] });
    expect(view?.canPick).toEqual({ home: false, away: false });
    expect(await ties.recordTieGameForCourt(w.svc, FX, { gameNo: 1, homeScore: 2, awayScore: 1 })).toMatchObject({ state: 'game_saved', home: 1, away: 0 });
    expect(await ties.recordTieGameForCourt(w.svc, FX, { gameNo: 2, homeScore: 2, awayScore: 0 })).toMatchObject({ state: 'finished', home: 2, away: 0 });
    expect(w.t['fixtures']!.get(FX)).toMatchObject({ status: 'finished', home_score: 2, away_score: 0 });
  });

  it('records the fixture at once when the organiser enters the games', async () => {
    const w = world();
    await ties.setTieTemplate(w.svc, ORG, { competitionId: COMP, games: [{ label: '8-ball', raceTo: 1 }] });
    expect(await ties.recordTieGame(w.svc, ORG, { fixtureId: FX, gameNo: 1, homeScore: 1, awayScore: 0 })).toMatchObject({ state: 'finished' });
    expect(w.t['fixtures']!.get(FX)).toMatchObject({ status: 'finished', home_score: 1, away_score: 0 });
  });

  it('shows nothing when the competition has no template', async () => {
    const w = world();
    expect(await ties.tieView(w.svc, ORG, FX)).toBeNull();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

const notify = vi.fn(async () => undefined);
vi.mock('./actions.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./actions.js')>();
  return { ...real, notifyUsers: (...args: unknown[]) => (notify as unknown as (...a: unknown[]) => Promise<void>)(...args) };
});
const courts = await import('./courts.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const STRANGER = id(2);
const COMP = id(10);
const T = [id(21), id(22), id(23), id(24)];
const MEMBERS: Record<string, string> = { [T[0]!]: id(31), [T[1]!]: id(32), [T[2]!]: id(33), [T[3]!]: id(34) };

function world(kind: 'tournament' | 'pool' = 'tournament') {
  const names = ['competitions', 'competition_courts', 'court_sessions', 'fixtures', 'teams', 'team_members', 'sports', 'org_staff', 'pool_matches', 'pool_entries'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  let n = 900;
  const client = {
    from(table: string) {
      const map = t[table];
      if (!map) throw new Error(`unexpected table ${table}`);
      return new FakeQuery(map, (x) => {
        if (!x['id']) x['id'] = id(n++);
        return String(x['id']);
      });
    },
  };
  t['sports']!.set(id(40), { id: id(40), name: kind === 'pool' ? 'pool' : 'Football' });
  t['competitions']!.set(COMP, { id: COMP, name: 'Cup', kind, sport_id: id(40), organiser_id: ORG, org_id: null });
  T.forEach((tid, i) => {
    t['teams']!.set(tid, { id: tid, name: `Team ${i + 1}` });
    t['team_members']!.set(`m${i}`, { id: `m${i}`, team_id: tid, user_id: MEMBERS[tid], role: 'captain' });
  });
  // Two first-round matches and the final.
  const fx = (no: number, home: string | null, away: string | null, status = 'scheduled') =>
    t['fixtures']!.set(id(100 + no), { id: id(100 + no), competition_id: COMP, stage: 'knockout', round: no === 3 ? 2 : 1, match_no: no, round_label: no === 3 ? 'Final' : 'Semi-final', home_team_id: home, away_team_id: away, status, court_id: null });
  fx(1, T[0]!, T[1]!);
  fx(2, T[2]!, T[3]!);
  fx(3, null, null);
  return { t, svc: withRpc(client) as never };
}

const fixture = (w: ReturnType<typeof world>, no: number) => w.t['fixtures']!.get(id(100 + no))!;

describe('courts and the Day board', () => {
  it('adds numbered courts with their own codes, and only the organiser can', async () => {
    const w = world();
    await expect(courts.addCourts(w.svc, STRANGER, { competitionId: COMP, kind: 'pitch', count: 2 })).rejects.toThrow(/organiser/);
    await courts.addCourts(w.svc, ORG, { competitionId: COMP, kind: 'pitch', count: 3 });
    const list = [...w.t['competition_courts']!.values()];
    expect(list.map((c) => c['label'])).toEqual(['Pitch 1', 'Pitch 2', 'Pitch 3']);
    expect(new Set(list.map((c) => c['code'])).size).toBe(3);
    expect(list.every((c) => /^[A-HJ-NP-Z2-9]{6}$/.test(String(c['code'])))).toBe(true);
    await courts.addCourts(w.svc, ORG, { competitionId: COMP, kind: 'pitch', count: 1 });
    expect([...w.t['competition_courts']!.values()].map((c) => c['label'])).toContain('Pitch 4');
  });

  it('queues ready matches in playing order, suggests one per free court, and leaves out matches still waiting', async () => {
    const w = world();
    await courts.addCourts(w.svc, ORG, { competitionId: COMP, kind: 'pitch', count: 2 });
    const view = await courts.dayBoard(w.svc, ORG, COMP);
    expect(view.queue.map((m) => m.matchNo)).toEqual([1, 2]);
    expect(view.waiting).toBe(1); // the final waits for the semi-finals
    expect(view.courts.map((c) => c.suggestion?.matchNo)).toEqual([1, 2]);
    await expect(courts.dayBoard(w.svc, STRANGER, COMP)).rejects.toThrow(/organiser/);
  });

  it('sends a match to a court, tells both teams, and refuses a busy court or a team already playing', async () => {
    const w = world();
    await courts.addCourts(w.svc, ORG, { competitionId: COMP, kind: 'pitch', count: 2 });
    const [p1, p2] = [...w.t['competition_courts']!.values()];
    expect(await courts.sendToCourt(w.svc, ORG, { competitionId: COMP, matchKind: 'fixture', matchId: id(101), courtId: p1!['id'] })).toMatchObject({ state: 'sent', court: 'Pitch 1' });
    expect(fixture(w, 1)['court_id']).toBe(p1!['id']);
    expect(fixture(w, 1)['called_at']).toBeTruthy();
    expect(notify).toHaveBeenLastCalledWith(expect.arrayContaining([MEMBERS[T[0]!], MEMBERS[T[1]!]]), 'match_called', expect.objectContaining({ court: 'Pitch 1', matchNo: 1 }));

    await expect(courts.sendToCourt(w.svc, ORG, { competitionId: COMP, matchKind: 'fixture', matchId: id(102), courtId: p1!['id'] })).rejects.toThrow(/Pitch 1 is busy with match #1/);
    // The board now shows #1 on Pitch 1 and suggests #2 for Pitch 2.
    const view = await courts.dayBoard(w.svc, ORG, COMP);
    expect(view.courts[0]!.current?.matchNo).toBe(1);
    expect(view.courts[1]!.suggestion?.matchNo).toBe(2);
    expect(view.queue.map((m) => m.matchNo)).toEqual([2]);
    // Nobody can be on two courts: pretend match 2 shares a team with match 1.
    fixture(w, 2)['home_team_id'] = T[0];
    await expect(courts.sendToCourt(w.svc, ORG, { competitionId: COMP, matchKind: 'fixture', matchId: id(102), courtId: p2!['id'] })).rejects.toThrow(/Team 1 is already playing on Pitch 1/);
    await expect(courts.sendToCourt(w.svc, ORG, { competitionId: COMP, matchKind: 'fixture', matchId: id(103), courtId: p2!['id'] })).rejects.toThrow(/Both sides are not known/);
    await expect(courts.sendToCourt(w.svc, STRANGER, { competitionId: COMP, matchKind: 'fixture', matchId: id(102), courtId: p2!['id'] })).rejects.toThrow(/organiser/);
  });

  it('frees the court when the match is played, and the next one is suggested', async () => {
    const w = await (async () => {
      const x = world();
      await courts.addCourts(x.svc, ORG, { competitionId: COMP, kind: 'pitch', count: 1 });
      return x;
    })();
    const court = [...w.t['competition_courts']!.values()][0]!;
    await courts.sendToCourt(w.svc, ORG, { competitionId: COMP, matchKind: 'fixture', matchId: id(101), courtId: court['id'] });
    expect((await courts.dayBoard(w.svc, ORG, COMP)).courts[0]!.suggestion).toBeNull();
    fixture(w, 1)['status'] = 'finished';
    fixture(w, 1)['home_score'] = 2;
    fixture(w, 1)['away_score'] = 0;
    const after = await courts.dayBoard(w.svc, ORG, COMP);
    expect(after.courts[0]!.current).toBeNull();
    expect(after.courts[0]!.suggestion?.matchNo).toBe(2);
    expect(after.played).toBe(1);
    // A played match can't be sent anywhere; an unplayed one can be taken off its court.
    await expect(courts.sendToCourt(w.svc, ORG, { competitionId: COMP, matchKind: 'fixture', matchId: id(101), courtId: court['id'] })).rejects.toThrow(/already played/);
    await courts.sendToCourt(w.svc, ORG, { competitionId: COMP, matchKind: 'fixture', matchId: id(102), courtId: court['id'] });
    expect(await courts.sendToCourt(w.svc, ORG, { competitionId: COMP, matchKind: 'fixture', matchId: id(102), courtId: null })).toEqual({ state: 'cleared' });
    expect(fixture(w, 2)['court_id']).toBeNull();
  });

  it('changes a code (the old one stops) and switches it off', async () => {
    const w = world();
    await courts.addCourts(w.svc, ORG, { competitionId: COMP, kind: 'court', count: 1 });
    const fresh = () => [...w.t['competition_courts']!.values()][0]!;
    const court = fresh();
    const before = court['code'];
    w.t['court_sessions']!.set('s1', { id: 's1', court_id: court['id'], revoked: false });
    await courts.updateCourt(w.svc, ORG, { courtId: court['id'], newCode: true });
    expect(fresh()['code']).not.toBe(before);
    expect(w.t['court_sessions']!.get('s1')!['revoked']).toBe(true);
    await courts.updateCourt(w.svc, ORG, { courtId: court['id'], codeActive: false });
    expect(fresh()['code_active']).toBe(false);
    await expect(courts.updateCourt(w.svc, STRANGER, { courtId: court['id'], label: 'X' })).rejects.toThrow(/organiser/);
  });

  it('runs a pool event the same way, with players and tables', async () => {
    const w = world('pool');
    const E = [id(51), id(52)];
    E.forEach((e, i) => w.t['pool_entries']!.set(e, { id: e, competition_id: COMP, user_id: id(60 + i), player_name: `Player ${i + 1}`, partner_name: null }));
    w.t['pool_matches']!.set(id(70), { id: id(70), competition_id: COMP, stage: 'knockout', round: 1, match_no: 1, round_label: 'Final', entry_a: E[0], entry_b: E[1], status: 'scheduled', frames_a: 0, frames_b: 0, court_id: null });
    await courts.addCourts(w.svc, ORG, { competitionId: COMP, kind: 'table', count: 1 });
    const table = [...w.t['competition_courts']!.values()][0]!;
    expect(table['label']).toBe('Table 1');
    await courts.sendToCourt(w.svc, ORG, { competitionId: COMP, matchKind: 'pool', matchId: id(70), courtId: table['id'] });
    expect(notify).toHaveBeenLastCalledWith(expect.arrayContaining([id(60), id(61)]), 'match_called', expect.objectContaining({ pool: true, court: 'Table 1' }));
    const view = await courts.dayBoard(w.svc, ORG, COMP);
    expect(view.courts[0]!.current).toMatchObject({ a: 'Player 1', b: 'Player 2', kind: 'pool' });
    await expect(courts.sendToCourt(w.svc, ORG, { competitionId: COMP, matchKind: 'fixture', matchId: id(70), courtId: table['id'] })).rejects.toThrow(/not part of this event/);
  });
});

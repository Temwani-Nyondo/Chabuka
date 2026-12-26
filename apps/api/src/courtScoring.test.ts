import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

const notify = vi.fn(async () => undefined);
vi.mock('./actions.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./actions.js')>();
  return { ...real, notifyUsers: (...args: unknown[]) => (notify as unknown as (...a: unknown[]) => Promise<void>)(...args) };
});
const cs = await import('./courtScoring.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const COMP = id(10);
const COURT = id(50);
const MATCH = id(60);

function world() {
  const names = ['competitions', 'competition_courts', 'court_sessions', 'pool_matches', 'pool_entries', 'scoreboards', 'scoreboard_events', 'scoreboard_players', 'sports', 'profiles', 'fixtures', 'teams'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  let n = 900;
  const svc = {
    from(table: string) {
      const map = t[table];
      if (!map) throw new Error(`unexpected table ${table}`);
      return new FakeQuery(map, (x) => {
        if (!x['id']) x['id'] = id(n++);
        return String(x['id']);
      });
    },
  } as never;
  t['competitions']!.set(COMP, { id: COMP, name: 'Open', kind: 'pool', sport_id: id(40), organiser_id: ORG, status: 'live', pool_settings: { play: 'singles', breakRule: 'alternate' } });
  t['competition_courts']!.set(COURT, { id: COURT, competition_id: COMP, label: 'Table 1', kind: 'table', code: 'ABCD23', code_active: true, sort: 1 });
  t['pool_entries']!.set(id(71), { id: id(71), competition_id: COMP, user_id: null, player_name: 'Chanda', partner_name: null, status: 'confirmed' });
  t['pool_entries']!.set(id(72), { id: id(72), competition_id: COMP, user_id: null, player_name: 'Mwila', partner_name: null, status: 'confirmed' });
  t['pool_matches']!.set(MATCH, {
    id: MATCH, competition_id: COMP, stage: 'league', round: 1, slot: 1, entry_a: id(71), entry_b: id(72), game: '8-ball', race_to: 2,
    frames_a: 0, frames_b: 0, status: 'scheduled', match_no: 1, round_label: 'Round 1', court_id: COURT, called_at: '2026-12-20T10:00:00Z',
  });
  return { t, svc: withRpc(svc) };
}

const ev = (type: string, extra: Record<string, unknown> = {}) => ({ clientId: crypto.randomUUID(), type, at: Date.now(), ...extra });

describe('scoring at a court with a code', () => {
  it('swaps a code for a token, builds the board, scores to the end and records the result', async () => {
    const w = world();
    const entered = await cs.enterCourt(w.svc, { code: 'abc-d23' }, { ip: '1.1.1.1' });
    expect(entered.court.label).toBe('Table 1');
    const view = await cs.courtView(w.svc, entered.token);
    expect(view.match).toMatchObject({ a: 'Chanda', b: 'Mwila', raceTo: 2, matchNo: 1 });
    expect(view.board?.board.config).toMatchObject({ kind: 'frames', raceTo: 2 });
    // The token is stored as a hash only.
    expect(JSON.stringify([...w.t['court_sessions']!.values()])).not.toContain(entered.token);

    await cs.courtEvents(w.svc, entered.token, [ev('period_start')]);
    await cs.courtEvents(w.svc, entered.token, [ev('frame', { side: 'home', runout: true })]);
    await expect(cs.courtFinish(w.svc, entered.token)).rejects.toThrow(/not over|not decided/);
    const done = await cs.courtEvents(w.svc, entered.token, [ev('frame', { side: 'home' })]);
    expect(done.status).toBe('ended');
    // Every event carries the court session, not an account.
    const events = [...w.t['scoreboard_events']!.values()];
    expect(events.every((e) => e['court_session_id'] && e['created_by'] === null)).toBe(true);

    await cs.courtFinish(w.svc, entered.token);
    const m = w.t['pool_matches']!.get(MATCH)!;
    expect(m).toMatchObject({ status: 'finished', frames_a: 2, frames_b: 0, winner_side: 'a' });
    // The match left the court, so the token has nothing more to score.
    await expect(cs.courtEvents(w.svc, entered.token, [ev('note', { note: 'x' })])).rejects.toThrow(/Nothing is on this court/);
    expect((await cs.courtView(w.svc, entered.token)).match).toBeNull();
  });

  it('undoes the last frame', async () => {
    const w = world();
    const { token } = await cs.enterCourt(w.svc, { code: 'ABCD23' }, { ip: '2.2.2.2' });
    await cs.courtView(w.svc, token);
    await cs.courtEvents(w.svc, token, [ev('period_start'), ev('frame', { side: 'away' })]);
    const undone = await cs.courtUndo(w.svc, token);
    expect(undone.voidedSeq).toBe(2);
    const view = await cs.courtView(w.svc, token);
    expect(view.board?.board.awayScore).toBe(0);
  });

  it('refuses wrong, switched-off and unknown codes, and counts wrong tries per address', async () => {
    const w = world();
    cs.resetCourtLimits();
    await expect(cs.enterCourt(w.svc, { code: 'ZZZZZZ' }, { ip: '3.3.3.3' })).rejects.toThrow(/not right/);
    w.t['competition_courts']!.get(COURT)!['code_active'] = false;
    await expect(cs.enterCourt(w.svc, { code: 'ABCD23' }, { ip: '3.3.3.3' })).rejects.toThrow(/switched it off/);
    w.t['competition_courts']!.get(COURT)!['code_active'] = true;
    for (let i = 0; i < 9; i++) await cs.enterCourt(w.svc, { code: 'NOPE22' }, { ip: '3.3.3.3' }).catch(() => undefined);
    await expect(cs.enterCourt(w.svc, { code: 'ABCD23' }, { ip: '3.3.3.3' })).rejects.toThrow(/Too many/);
    await expect(cs.courtView(w.svc, 'x'.repeat(30))).rejects.toThrow(/Enter the court code/);
  });

  it('stops working when the organiser revokes the session or switches the code off', async () => {
    const w = world();
    cs.resetCourtLimits();
    const { token } = await cs.enterCourt(w.svc, { code: 'ABCD23' }, { ip: '4.4.4.4' });
    w.t['competition_courts']!.get(COURT)!['code_active'] = false;
    await expect(cs.courtView(w.svc, token)).rejects.toThrow(/switched this court off/);
    w.t['competition_courts']!.get(COURT)!['code_active'] = true;
    for (const s of w.t['court_sessions']!.values()) s['revoked'] = true;
    await expect(cs.courtView(w.svc, token)).rejects.toThrow(/Enter the court code/);
  });
});

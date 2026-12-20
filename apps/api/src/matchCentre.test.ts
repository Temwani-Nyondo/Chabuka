import { describe, expect, it } from 'vitest';
import { FakeQuery } from './testing.js';
import type { Row } from './testing.js';
import { matchCentre } from './matchCentre.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function world() {
  const names = ['competitions', 'fixtures', 'teams', 'sports', 'competition_courts', 'scoreboards', 'pool_matches', 'pool_entries'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const svc = { from: (table: string) => new FakeQuery(t[table]!, (x) => String(x['id'] ?? id(999))) } as never;
  t['sports']!.set(id(40), { id: id(40), name: 'Football' });
  t['competitions']!.set(id(10), { id: id(10), name: 'Cup', sport_id: id(40) });
  t['teams']!.set(id(1), { id: id(1), name: 'Lions', kit_colour: '#aa0000', logo_url: null });
  t['teams']!.set(id(2), { id: id(2), name: 'Eagles', kit_colour: '#0000aa', logo_url: null });
  t['teams']!.set(id(3), { id: id(3), name: 'Sharks', kit_colour: null, logo_url: null });
  t['competition_courts']!.set(id(50), { id: id(50), label: 'Pitch 2' });
  const fx = (n: number, home: string, away: string, hs: number | null, as: number | null, status: string, extra: Row = {}) =>
    t['fixtures']!.set(id(100 + n), { id: id(100 + n), competition_id: id(10), home_team_id: home, away_team_id: away, home_score: hs, away_score: as, status, round_label: 'Final', match_no: n, court_id: null, started_at: `2026-12-0${n}T10:00:00Z`, ...extra });
  fx(1, id(1), id(3), 2, 0, 'finished');
  fx(2, id(2), id(1), 1, 1, 'finished');
  fx(3, id(3), id(2), 0, 3, 'finished');
  fx(4, id(1), id(2), null, null, 'scheduled', { court_id: id(50), started_at: '2026-12-04T10:00:00Z' });
  return svc;
}

describe('match centre', () => {
  it('tells the way here, the form and the head to head', async () => {
    const c = await matchCentre(world(), 'fixture', id(104));
    expect(c).toMatchObject({ competition: 'Cup', sport: 'Football', court: 'Pitch 2', live: true, matchNo: 4, winner: null });
    expect(c.a).toMatchObject({ name: 'Lions', colour: '#aa0000' });
    expect(c.a.form).toEqual(['W', 'D']);
    expect(c.a.path.map((p) => `${p.opponent} ${p.score}`)).toEqual(['Sharks 2-0', 'Eagles 1-1']);
    expect(c.b.form).toEqual(['D', 'W']);
    expect(c.headToHead).toEqual({ a: 0, b: 0, draws: 1 });
  });

  it('refuses an unknown match', async () => {
    await expect(matchCentre(world(), 'fixture', id(777))).rejects.toThrow(/not found/);
    await expect(matchCentre(world(), 'nope', id(1))).rejects.toThrow(/not found/);
  });
});

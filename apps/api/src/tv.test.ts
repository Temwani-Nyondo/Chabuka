import { describe, expect, it } from 'vitest';
import { FakeQuery } from './testing.js';
import type { Row } from './testing.js';
import { tvView } from './tv.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function world(visibility = 'public') {
  const t: Record<string, Map<string, Row>> = Object.fromEntries(['competitions', 'sports', 'competition_courts', 'competition_sponsors', 'fixtures', 'teams', 'scoreboards'].map((n) => [n, new Map<string, Row>()]));
  const svc = { from: (n: string) => new FakeQuery(t[n]!, (x) => String(x['id'] ?? Math.random())) } as never;
  t['sports']!.set(id(40), { id: id(40), name: 'Football' });
  t['competitions']!.set(id(10), { id: id(10), name: 'Cup', kind: 'tournament', sport_id: id(40), status: 'live', stream_url: 'https://youtu.be/abc123XYZ_-', visibility });
  for (const n of [1, 2, 3, 4]) t['teams']!.set(id(n), { id: id(n), name: `Team ${n}` });
  t['competition_courts']!.set(id(50), { id: id(50), competition_id: id(10), label: 'Pitch 1', kind: 'pitch', sort: 1, stream_url: null });
  t['competition_courts']!.set(id(51), { id: id(51), competition_id: id(10), label: 'Pitch 2', kind: 'pitch', sort: 2, stream_url: null });
  const fx = (n: number, h: string | null, a: string | null, status: string, extra: Row = {}) =>
    t['fixtures']!.set(id(100 + n), { id: id(100 + n), competition_id: id(10), home_team_id: h, away_team_id: a, home_score: null, away_score: null, status, match_no: n, round_label: 'R1', court_id: null, ...extra });
  fx(1, id(1), id(2), 'scheduled', { court_id: id(50), started_at: '2026-12-20T10:00:00Z' });
  fx(2, id(3), id(4), 'scheduled');
  fx(3, id(1), id(3), 'finished', { home_score: 2, away_score: 1 });
  fx(4, null, null, 'scheduled');
  t['scoreboards']!.set('b1', { id: 'b1', fixture_id: id(101), share_code: 'CODE1', home_score: 1, away_score: 0, status: 'live' });
  return svc;
}

describe('tv view', () => {
  it('shows what is on each court with the live score, the queue and the latest results', async () => {
    const v = await tvView(world(), id(10));
    expect(v.streamUrl).toContain('youtu.be');
    expect(v.courts[0]?.now).toMatchObject({ matchNo: 1, a: 'Team 1', b: 'Team 2', scoreA: 1, scoreB: 0, live: true, shareCode: 'CODE1' });
    expect(v.courts[1]?.now).toBeNull();
    expect(v.queue.map((m) => m.matchNo)).toEqual([2]); // match 4 waits for its sides
    expect(v.results.map((m) => `${m.scoreA}-${m.scoreB}`)).toEqual(['2-1']);
    expect(v.matches).toHaveLength(4);
  });
  it('hides private events', async () => {
    await expect(tvView(world('private'), id(10))).rejects.toThrow(/not found/);
  });
});

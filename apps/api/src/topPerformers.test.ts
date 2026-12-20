import { describe, expect, it } from 'vitest';
import { FakeQuery } from './testing.js';
import type { Row } from './testing.js';
import { topPerformers } from './matchCentre.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('top performers', () => {
  it('ranks scorers by goals then assists, and never lists under-18s', async () => {
    const t: Record<string, Map<string, Row>> = Object.fromEntries(['fixtures', 'player_stats', 'profiles', 'teams'].map((n) => [n, new Map<string, Row>()]));
    const svc = { from: (n: string) => new FakeQuery(t[n]!, (x) => String(x['id'] ?? Math.random())) } as never;
    t['teams']!.set(id(1), { id: id(1), name: 'Lions', kit_colour: null, logo_url: null });
    t['fixtures']!.set(id(10), { id: id(10), competition_id: id(5), status: 'finished' });
    t['fixtures']!.set(id(11), { id: id(11), competition_id: id(5), status: 'finished' });
    t['fixtures']!.set(id(12), { id: id(12), competition_id: id(6), status: 'finished' });
    const stat = (k: string, user: number, src: number, goals: number, assists: number, mvp = false) =>
      t['player_stats']!.set(k, { id: k, user_id: id(user), source: 'fixture', source_id: id(src), team_id: id(1), goals, assists, mvp });
    stat('a', 20, 10, 2, 0);
    stat('b', 20, 11, 1, 1, true);
    stat('c', 21, 10, 3, 0);
    stat('d', 22, 10, 9, 0); // a child
    stat('e', 23, 12, 7, 0); // another competition
    stat('f', 24, 10, 0, 0); // did nothing worth listing
    t['profiles']!.set(id(20), { id: id(20), name: 'Chanda', birth_year: 1995 });
    t['profiles']!.set(id(21), { id: id(21), name: 'Mwila', birth_year: 1999 });
    t['profiles']!.set(id(22), { id: id(22), name: 'Kid', account_kind: 'child' });
    t['profiles']!.set(id(24), { id: id(24), name: 'Idle', birth_year: 1990 });
    const rows = await topPerformers(svc, id(5));
    expect(rows.map((r) => r.name)).toEqual(['Chanda', 'Mwila']);
    expect(rows[0]).toMatchObject({ goals: 3, assists: 1, mvps: 1, games: 2, teamName: 'Lions' });
  });
});

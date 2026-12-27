import { describe, expect, it } from 'vitest';
import { rosterHidden, withoutHidden } from './roster.js';
import { FakeQuery, withRpc } from './testing.js';

type Row = Record<string, unknown>;
const NOW = new Date('2026-12-27T10:00:00Z');

function world(kind: 'school' | 'club', born: string) {
  const rows: Record<string, Row[]> = {
    organisations: [{ id: 'org', kind }],
    teams: [{ id: 'team', org_id: 'org' }, { id: 'street', org_id: null }],
    team_members: [{ team_id: 'team', user_id: 'pupil' }, { team_id: 'street', user_id: 'pupil' }],
    profiles: [{ id: 'pupil', account_kind: 'adult', birth_date: born }],
    org_staff: [{ org_id: 'org', user_id: 'coach' }],
    guardianships: [{ guardian_id: 'mum', child_id: 'pupil' }],
    platform_admins: [{ user_id: 'admin' }],
  };
  const t = Object.fromEntries(Object.entries(rows).map(([name, list]) => [name, new Map(list.map((r, i) => [String(i), r]))]));
  return withRpc({ from: (name: string) => new FakeQuery(t[name]!, (r: Row) => String(r['id'])) }) as never;
}

describe('who is shown a team’s players', () => {
  it('hides a school’s under-18 side from strangers only', async () => {
    const svc = world('school', '2015-01-01');
    expect(await rosterHidden(svc, 'team', 'stranger', NOW)).toBe(true);
    for (const own of ['pupil', 'coach', 'mum', 'admin']) expect(await rosterHidden(svc, 'team', own, NOW)).toBe(false);
  });

  it('leaves adult school sides, clubs and teams with no organisation as they were', async () => {
    expect(await rosterHidden(world('school', '1990-01-01'), 'team', 'stranger', NOW)).toBe(false);
    expect(await rosterHidden(world('club', '2015-01-01'), 'team', 'stranger', NOW)).toBe(false);
    expect(await rosterHidden(world('school', '2015-01-01'), 'street', 'stranger', NOW)).toBe(false);
  });

  it('drops hidden teams from a search', async () => {
    const found = await withoutHidden(world('school', '2015-01-01'), [{ id: 'team' }, { id: 'street' }], 'stranger');
    expect(found.map((t) => t.id)).toEqual(['street']);
  });
});

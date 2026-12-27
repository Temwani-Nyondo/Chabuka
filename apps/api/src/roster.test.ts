import { describe, expect, it } from 'vitest';
import { childMasks, rosterHidden, withoutHidden } from './roster.js';
import { FakeQuery, withRpc } from './testing.js';

type Row = Record<string, unknown>;
const NOW = new Date('2026-12-27T10:00:00Z');

function world(kind: 'school' | 'club' | 'association', born: string, consent = false) {
  const rows: Record<string, Row[]> = {
    organisations: [{ id: 'org', kind }],
    teams: [{ id: 'team', org_id: 'org' }, { id: 'street', org_id: null }],
    team_members: [{ team_id: 'team', user_id: 'pupil' }, { team_id: 'street', user_id: 'pupil' }],
    profiles: [{ id: 'pupil', name: 'Chanda Mwale', account_kind: 'adult', birth_date: born, consent_public_name: consent, consent_photos: false }],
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

  it('hides a club’s under-18 side the same way', async () => {
    expect(await rosterHidden(world('club', '2015-01-01'), 'team', 'stranger', NOW)).toBe(true);
  });

  it('leaves adult sides, other organisations and teams with no organisation as they were', async () => {
    expect(await rosterHidden(world('school', '1990-01-01'), 'team', 'stranger', NOW)).toBe(false);
    expect(await rosterHidden(world('association', '2015-01-01'), 'team', 'stranger', NOW)).toBe(false);
    expect(await rosterHidden(world('school', '2015-01-01'), 'street', 'stranger', NOW)).toBe(false);
  });

  it('drops hidden teams from a search', async () => {
    const found = await withoutHidden(world('school', '2015-01-01'), [{ id: 'team' }, { id: 'street' }], 'stranger');
    expect(found.map((t) => t.id)).toEqual(['street']);
  });
});

describe('how a child is named', () => {
  it('gives anyone else a first name and initial, and no photo', async () => {
    const svc = world('school', '2015-01-01');
    for (const viewer of [null, 'stranger', 'coach']) expect((await childMasks(svc, ['pupil'], viewer, NOW)).get('pupil')).toEqual({ name: 'Chanda M.', hidePhoto: true });
  });

  it('leaves the child and their guardian the real thing, and adults alone', async () => {
    const svc = world('school', '2015-01-01');
    for (const viewer of ['pupil', 'mum']) expect((await childMasks(svc, ['pupil'], viewer, NOW)).size).toBe(0);
    expect((await childMasks(world('school', '1990-01-01'), ['pupil'], null, NOW)).size).toBe(0);
  });

  it('shows the full name where a guardian allowed it', async () => {
    expect((await childMasks(world('school', '2015-01-01', true), ['pupil'], null, NOW)).get('pupil')!.name).toBeNull();
  });
});

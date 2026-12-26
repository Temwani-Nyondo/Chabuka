import { describe, expect, it } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';
import { myRaceDetails } from './races.js';

const ME = '00000000-0000-4000-8000-000000000010';
const OTHER = '00000000-0000-4000-8000-000000000011';

function world() {
  const t: Record<string, Map<string, Row>> = { profiles: new Map(), race_entries: new Map(), race_entry_private: new Map() };
  const keys: Record<string, (x: Row) => string> = { race_entry_private: (x) => String(x['entry_id']) };
  const client = { from: (table: string) => new FakeQuery(t[table]!, keys[table] ?? ((x) => String(x['id']))) };
  t['profiles']!.set(ME, { id: ME, birth_date: '1990-04-02', birth_year: 1990, gender: 'Female' });
  t['race_entries']!.set('e1', { id: 'e1', user_id: ME, created_at: '2026-10-01T08:00:00Z', club: 'Old club', tshirt: 'M' });
  t['race_entries']!.set('e2', { id: 'e2', user_id: ME, created_at: '2026-11-01T08:00:00Z', club: 'Lusaka Runners', tshirt: 'L' });
  t['race_entries']!.set('e3', { id: 'e3', user_id: OTHER, created_at: '2026-12-01T08:00:00Z', club: 'Not mine', tshirt: 'S' });
  t['race_entry_private']!.set('e2', { entry_id: 'e2', phone: '0977000001', emergency_name: 'Chanda', emergency_phone: '0977000002' });
  t['race_entry_private']!.set('e3', { entry_id: 'e3', phone: '0966999999', emergency_name: 'Stranger', emergency_phone: '0966999998' });
  return { svc: withRpc(client) as never };
}

describe('my race details', () => {
  it('fills an entry from my profile and my own latest entry, never someone else', async () => {
    const r = await myRaceDetails(world().svc, ME);
    // No date of birth comes back: entry forms never ask for it. The birth year only preselects an age group.
    expect(r).toEqual({ birthYear: 1990, gender: 'female', phone: '0977000001', emergencyName: 'Chanda', emergencyPhone: '0977000002', club: 'Lusaka Runners', tshirt: 'L' });
  });
});

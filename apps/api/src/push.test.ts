import { describe, expect, it } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';
import * as push from './push.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = id(1), B = id(2), C = id(3);
const TOKEN_A = 'a'.repeat(30), TOKEN_B = 'b'.repeat(30), TOKEN_DEAD = 'd'.repeat(30);

function world() {
  const t: Record<string, Map<string, Row>> = { device_tokens: new Map(), profiles: new Map() };
  const keys: Record<string, (x: Row) => string> = { device_tokens: (x) => String(x['token']) };
  const svc = {
    from(table: string) {
      const map = t[table];
      if (!map) throw new Error(`unexpected table ${table}`);
      return new FakeQuery(map, keys[table] ?? ((x) => String(x['id'])));
    },
  } as never;
  for (const u of [A, B, C]) t['profiles']!.set(u, { id: u, push_enabled: true });
  return { t, svc: withRpc(svc) };
}

describe('push', () => {
  it('registers a phone for a person, and moves it if someone else signs in on it', async () => {
    const w = world();
    await push.registerDevice(w.svc, A, { token: TOKEN_A });
    expect(w.t['device_tokens']!.get(TOKEN_A)?.['user_id']).toBe(A);
    await push.registerDevice(w.svc, B, { token: TOKEN_A });
    expect(w.t['device_tokens']!.get(TOKEN_A)?.['user_id']).toBe(B);
    await expect(push.registerDevice(w.svc, A, { token: 'short' })).rejects.toThrow();
  });

  it('only removes a token that belongs to the person asking', async () => {
    const w = world();
    await push.registerDevice(w.svc, A, { token: TOKEN_A });
    await push.unregisterDevice(w.svc, B, { token: TOKEN_A });
    expect(w.t['device_tokens']!.has(TOKEN_A)).toBe(true);
    await push.unregisterDevice(w.svc, A, { token: TOKEN_A });
    expect(w.t['device_tokens']!.has(TOKEN_A)).toBe(false);
  });

  it('sends the worthwhile types with their words and link, skips the rest and anyone who turned push off', async () => {
    const w = world();
    await push.registerDevice(w.svc, A, { token: TOKEN_A });
    await push.registerDevice(w.svc, B, { token: TOKEN_B });
    await push.setPushEnabled(w.svc, B, { enabled: false });
    const sent: { token: string; title: string; link: string | null }[] = [];
    const send = async (token: string, m: { title: string; link: string | null }) => (sent.push({ token, title: m.title, link: m.link }), 'ok' as const);
    const n = await push.sendPush(
      w.svc,
      [
        { user_id: A, type: 'match_called', payload: { court: 'Table 3', matchId: id(9), pool: true } },
        { user_id: A, type: 'sponsor_paid', payload: {} },
        { user_id: B, type: 'match_called', payload: { court: 'Table 3', matchId: id(9) } },
        { user_id: C, type: 'match_called', payload: { court: 'Table 3', matchId: id(9) } },
      ],
      { send },
    );
    expect(n).toBe(1);
    expect(sent).toEqual([{ token: TOKEN_A, title: 'Your match is on Table 3 now', link: `/match/pool/${id(9)}?called=1` }]);
  });

  it('forgets a phone that Firebase says is gone, and never throws', async () => {
    const w = world();
    await push.registerDevice(w.svc, A, { token: TOKEN_DEAD });
    const n = await push.sendPush(w.svc, [{ user_id: A, type: 'game_invite', payload: { from: 'Chanda', matchId: id(5) } }], { send: async () => 'dead' });
    expect(n).toBe(0);
    expect(w.t['device_tokens']!.has(TOKEN_DEAD)).toBe(false);
    await push.registerDevice(w.svc, A, { token: TOKEN_A });
    expect(await push.sendPush(w.svc, [{ user_id: A, type: 'game_invite', payload: {} }], { send: async () => { throw new Error('offline'); } })).toBe(0);
  });
});

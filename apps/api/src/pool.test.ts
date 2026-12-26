import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';
import { poolRatingChange, poolStandings, poolWinner } from '@chabuka/shared';

vi.mock('./actions.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./actions.js')>();
  return { ...real, notifyUsers: async () => undefined };
});
const p = await import('./pool.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const KID = id(9);
const PLAYERS = [id(11), id(12), id(13), id(14), id(15)];
const EIGHT = [...PLAYERS, id(16), id(17), id(18)];
const SPORT = id(40);
const NOW = new Date('2026-11-26T10:00:00Z');

function world() {
  const names = ['profiles', 'competitions', 'pool_entries', 'pool_matches', 'pool_ratings', 'sports', 'venues', 'pool_stakes', 'pool_stake_ledger', 'competition_courts'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = { pool_ratings: (x) => String(x['user_id']) };
  let n = 500;
  const client = {
    from(table: string) {
      const map = t[table];
      if (!map) throw new Error(`unexpected table ${table}`);
      return new FakeQuery(map, keys[table] ?? ((x) => {
        if (!x['id']) x['id'] = id(n++);
        return String(x['id']);
      }));
    },
  };
  t['sports']!.set(SPORT, { id: SPORT, name: 'pool' });
  for (const u of [ORG, ...EIGHT]) t['profiles']!.set(u, { id: u, name: `Player ${u.slice(-2)}`, account_kind: 'adult', birth_year: 1990 });
  t['profiles']!.set(KID, { id: KID, name: 'Young One', account_kind: 'child', birth_date: '2012-01-01' });
  return { t, svc: withRpc(client) as never };
}

const settings = (over: Record<string, unknown> = {}) => ({ startsAt: '2026-12-05T18:00:00+02:00', raceTo: 3, fieldLimit: 16, entryFee: 0, ...over });

async function event(over: Record<string, unknown> = {}, players = PLAYERS) {
  const w = world();
  const { competitionId } = await p.createPoolEvent(w.svc, ORG, { name: 'Friday 8-ball', area: 'Avondale', settings: settings(over) });
  for (const u of players) await p.enterPool(w.svc, u, { competitionId, playerName: `Player ${u.slice(-2)}` }, { now: NOW });
  return { ...w, competitionId };
}

const matches = (w: { t: Record<string, Map<string, Row>> }) => [...w.t['pool_matches']!.values()];

describe('scoring rules', () => {
  it('a result needs exactly the race on one side', () => {
    expect(poolWinner(3, 1, 3)).toBe('a');
    expect(poolWinner(2, 3, 3)).toBe('b');
    expect(poolWinner(3, 3, 3)).toBeNull();
    expect(poolWinner(4, 1, 3)).toBeNull();
  });
  it('the favourite gains less for beating an outsider', () => {
    const fav = poolRatingChange({ rating: 1400, played: 20 }, { rating: 1200, played: 20 });
    const upset = poolRatingChange({ rating: 1200, played: 20 }, { rating: 1400, played: 20 });
    expect(fav.winner).toBeLessThan(upset.winner);
    expect(fav.loser).toBe(-fav.winner);
  });
  it('league tables sort by wins, then frame difference', () => {
    const t = poolStandings(['x', 'y', 'z'], [
      { a: 'x', b: 'y', framesA: 3, framesB: 0, winner: 'a' },
      { a: 'y', b: 'z', framesA: 3, framesB: 2, winner: 'a' },
      { a: 'z', b: 'x', framesA: 3, framesB: 2, winner: 'a' },
    ]);
    expect(t.map((r) => r.id)).toEqual(['x', 'z', 'y']);
  });
});

describe('tournaments', () => {
  it('a knockout of five: byes go straight to round 2, every round exists, and the final finishes the event', async () => {
    const w = await event();
    await p.drawPool(w.svc, ORG, { competitionId: w.competitionId });
    const all = matches(w);
    const r1 = all.filter((m) => m['round'] === 1);
    expect(r1).toHaveLength(1); // 5 players in a bracket of 8: one real first-round match, three byes
    expect(all.filter((m) => m['round'] === 3)).toHaveLength(1); // the final already exists
    expect(w.t['competitions']!.get(w.competitionId)).toMatchObject({ status: 'live' });

    // Play every match in order with the organiser's word, side A winning 3-1.
    for (let round = 1; round <= 3; round += 1) {
      for (const m of matches(w).filter((x) => x['round'] === round && x['status'] === 'scheduled')) {
        if (!m['entry_a'] || !m['entry_b']) continue;
        await p.reportFrames(w.svc, ORG, { matchId: m['id'], framesA: 3, framesB: 1 });
      }
    }
    expect(w.t['competitions']!.get(w.competitionId)).toMatchObject({ status: 'finished' });
    expect(w.t['pool_ratings']!.size).toBeGreaterThan(0);
  });

  /** Plays every ready match in match-number order (side A wins 3-1) until nothing is left to play. */
  async function playOut(w: Awaited<ReturnType<typeof event>>) {
    for (let guard = 0; guard < 100; guard += 1) {
      const next = matches(w)
        .filter((x) => x['status'] === 'scheduled' && x['entry_a'] && x['entry_b'])
        .sort((x, y) => Number(x['match_no']) - Number(y['match_no']))[0];
      if (!next) return;
      await p.reportFrames(w.svc, ORG, { matchId: next['id'], framesA: 3, framesB: 1 });
    }
  }

  it('double elimination of eight: nobody is out after one loss, losers are routed, and the grand final ends it', async () => {
    const w = await event({ format: 'double_elimination' }, EIGHT);
    await p.drawPool(w.svc, ORG, { competitionId: w.competitionId });
    const all = matches(w);
    expect(all).toHaveLength(14); // 2n - 2 matches with one grand final
    expect(all.every((m) => typeof m['match_no'] === 'number')).toBe(true);
    expect(all.filter((m) => m['bracket'] === 'losers').length).toBeGreaterThan(0);
    expect(all.find((m) => m['round_label'] === 'Grand final')).toBeTruthy();
    await playOut(w);
    expect(w.t['competitions']!.get(w.competitionId)).toMatchObject({ status: 'finished' });
    const played = new Map<string, number>();
    for (const m of matches(w)) for (const e of [m['entry_a'], m['entry_b']]) played.set(String(e), (played.get(String(e)) ?? 0) + 1);
    expect([...played.values()].every((n) => n >= 2)).toBe(true);
  });

  it('second chance of eight down to four: everyone plays twice, then a straight knockout', async () => {
    const w = await event({ format: 'second_chance', secondChanceUntil: 4 }, EIGHT);
    await p.drawPool(w.svc, ORG, { competitionId: w.competitionId });
    expect(matches(w).some((m) => m['round_label'] === 'Semi-final')).toBe(true);
    await playOut(w);
    expect(w.t['competitions']!.get(w.competitionId)).toMatchObject({ status: 'finished' });
    const played = new Map<string, number>();
    for (const m of matches(w)) for (const e of [m['entry_a'], m['entry_b']]) played.set(String(e), (played.get(String(e)) ?? 0) + 1);
    expect(played.size).toBe(8);
    expect([...played.values()].every((n) => n >= 2)).toBe(true);
  });

  it('the organiser corrects a result: the right players move on, until the next match is played', async () => {
    const w = await event({ format: 'double_elimination', seedingMethod: 'random' }, EIGHT.slice(0, 4));
    await p.drawPool(w.svc, ORG, { competitionId: w.competitionId });
    const first = matches(w).find((m) => m['match_no'] === 1)!;
    await p.reportFrames(w.svc, ORG, { matchId: first['id'], framesA: 3, framesB: 0 });
    const byNo = (n: number) => matches(w).find((m) => m['match_no'] === n)!;
    const wt = first['winner_to'] as { matchNo: number; side: 'a' | 'b' };
    const lt = first['loser_to'] as { matchNo: number; side: 'a' | 'b' };
    expect(byNo(wt.matchNo)[`entry_${wt.side}`]).toBe(first['entry_a']);
    expect(byNo(lt.matchNo)[`entry_${lt.side}`]).toBe(first['entry_b']);
    // Wrong way round: the organiser fixes it and the two players swap places downstream.
    await expect(p.reportFrames(w.svc, ORG, { matchId: first['id'], framesA: 1, framesB: 3 })).rejects.toThrow(/already has a result/);
    await p.reportFrames(w.svc, ORG, { matchId: first['id'], framesA: 1, framesB: 3, replace: true });
    expect(byNo(wt.matchNo)[`entry_${wt.side}`]).toBe(first['entry_b']);
    expect(byNo(lt.matchNo)[`entry_${lt.side}`]).toBe(first['entry_a']);
    // Once a match it fed is played, the result is locked.
    await playOut(w);
    await expect(p.reportFrames(w.svc, ORG, { matchId: first['id'], framesA: 3, framesB: 2, replace: true })).rejects.toThrow(/already played/);
  });

  it('the draw preview shows seeds and the plan; manual seeds are kept in order', async () => {
    const w = await event({}, EIGHT.slice(0, 4));
    const entries = [...w.t['pool_entries']!.values()].map((e) => String(e['id']));
    const order = [entries[3]!, entries[1]!, entries[0]!, entries[2]!];
    await p.setPoolSeeds(w.svc, ORG, { competitionId: w.competitionId, order });
    const preview = await p.previewPoolDraw(w.svc, ORG, { competitionId: w.competitionId });
    expect(preview.seeds.map((s) => s.entryId)).toEqual(order);
    expect(preview.matches).toHaveLength(3);
    await expect(p.previewPoolDraw(w.svc, PLAYERS[0]!, { competitionId: w.competitionId })).rejects.toThrow();
  });

  it("a player's result waits for the opponent; only the opponent confirms or disputes", async () => {
    const w = await event({}, PLAYERS.slice(0, 2));
    await p.drawPool(w.svc, ORG, { competitionId: w.competitionId });
    const m = matches(w)[0]!;
    const entries = [...w.t['pool_entries']!.values()];
    const userOf = (entryId: unknown) => entries.find((e) => e['id'] === entryId)!['user_id'] as string;
    const a = userOf(m['entry_a']);
    const b = userOf(m['entry_b']);
    await expect(p.reportFrames(w.svc, a, { matchId: m['id'], framesA: 3, framesB: 3 })).rejects.toThrow(/race to 3/);
    expect(await p.reportFrames(w.svc, a, { matchId: m['id'], framesA: 3, framesB: 2 })).toEqual({ state: 'awaiting_confirmation' });
    await expect(p.confirmFrames(w.svc, a, { matchId: m['id'] })).rejects.toThrow(/other player/);
    await expect(p.reportFrames(w.svc, PLAYERS[4]!, { matchId: m['id'], framesA: 3, framesB: 0 })).rejects.toThrow(/Only the players/);
    expect(await p.confirmFrames(w.svc, b, { matchId: m['id'] })).toEqual({ state: 'finished' });
    expect(w.t['competitions']!.get(w.competitionId)).toMatchObject({ status: 'finished' }); // two players: that was the final
  });

  it('a league draws everyone against everyone and keeps a table', async () => {
    const w = await event({ format: 'round_robin' }, PLAYERS.slice(0, 4));
    await p.drawPool(w.svc, ORG, { competitionId: w.competitionId });
    expect(matches(w)).toHaveLength(6);
    const view = await p.poolView(w.svc, ORG, w.competitionId, { now: NOW });
    expect(view.league).toHaveLength(4);
  });

  it('respects the organiser: doubles need a partner, 18+ keeps minors out, a full field is full', async () => {
    const w = world();
    const doubles = await p.createPoolEvent(w.svc, ORG, { name: 'Pairs', area: 'Avondale', settings: settings({ play: 'doubles', fieldLimit: 2 }) });
    await expect(p.enterPool(w.svc, PLAYERS[0]!, { competitionId: doubles.competitionId, playerName: 'Solo Player' }, { now: NOW })).rejects.toThrow(/partner/);
    await expect(p.enterPool(w.svc, KID, { competitionId: doubles.competitionId, playerName: 'Young One', partnerName: 'Other Kid' }, { now: NOW })).rejects.toThrow(/18\+/);
    await p.enterPool(w.svc, PLAYERS[0]!, { competitionId: doubles.competitionId, playerName: 'A One', partnerName: 'B Two' }, { now: NOW });
    await p.enterPool(w.svc, PLAYERS[1]!, { competitionId: doubles.competitionId, playerName: 'C Three', partnerName: 'D Four' }, { now: NOW });
    await expect(p.enterPool(w.svc, PLAYERS[2]!, { competitionId: doubles.competitionId, playerName: 'E Five', partnerName: 'F Six' }, { now: NOW })).rejects.toThrow(/full/);
    const juniors = await p.createPoolEvent(w.svc, ORG, { name: 'Juniors', area: 'Avondale', settings: settings({ adultsOnly: false }) });
    await expect(p.enterPool(w.svc, KID, { competitionId: juniors.competitionId, playerName: 'Young One' }, { now: NOW })).resolves.toMatchObject({ state: 'confirmed' });
  });
});

describe('casual challenges', () => {
  it('adults only; the challenged player accepts; the result moves both ratings', async () => {
    const w = world();
    await expect(p.challengePlayer(w.svc, PLAYERS[0]!, { opponentId: KID })).rejects.toThrow(/adults/);
    const { matchId } = await p.challengePlayer(w.svc, PLAYERS[0]!, { opponentId: PLAYERS[1]!, raceTo: 5 });
    await expect(p.respondChallenge(w.svc, PLAYERS[0]!, { matchId, accept: true })).rejects.toThrow(/challenged/);
    await p.respondChallenge(w.svc, PLAYERS[1]!, { matchId, accept: true });
    await p.reportFrames(w.svc, PLAYERS[0]!, { matchId, framesA: 5, framesB: 2 });
    await p.confirmFrames(w.svc, PLAYERS[1]!, { matchId });
    expect(w.t['pool_ratings']!.get(PLAYERS[0]!)!['rating']).toBeGreaterThan(1200);
    expect(w.t['pool_ratings']!.get(PLAYERS[1]!)!['rating']).toBeLessThan(1200);
    const mine = await p.myPool(w.svc, PLAYERS[0]!);
    expect(mine.rating.won).toBe(1);
  });

  it('files a saved quick-scoreboard result for the other player to confirm', async () => {
    const w = world();
    await expect(p.recordCasualResult(w.svc, PLAYERS[0]!, { opponentId: PLAYERS[1]!, raceTo: 5, framesMine: 3, framesTheirs: 2 })).rejects.toThrow(/race to 5/);
    await expect(p.recordCasualResult(w.svc, PLAYERS[0]!, { opponentId: KID, raceTo: 3, framesMine: 3, framesTheirs: 1 })).rejects.toThrow(/adult/);
    const { matchId, state } = await p.recordCasualResult(w.svc, PLAYERS[0]!, { opponentId: PLAYERS[1]!, raceTo: 3, framesMine: 3, framesTheirs: 1 });
    expect(state).toBe('awaiting_confirmation');
    const m = w.t['pool_matches']!.get(matchId)!;
    expect(m['winner_side']).toBe('a');
    expect(m['reported_by']).toBe(PLAYERS[0]);
    await expect(p.confirmFrames(w.svc, PLAYERS[0]!, { matchId })).rejects.toThrow(/other player/);
  });
});

import type { SupabaseClient } from '@supabase/supabase-js';
import type { HistoryLine } from '@chabuka/shared';
import { ActionError } from './actions.js';
import { isEventAdmin, loadCompetitionV2 } from './competitions.js';
import { boardOf, loadGame } from './games.js';
import type { GameRow } from './games.js';

// What happened to a game, in order: who scored it, corrected it, moved it or took its result back, and when. People are
// named by their part in the game, never by name, so nobody under 18 is ever shown here.

type Event = { type: string; actor_id: string | null; data: Record<string, unknown>; created_at: string };

const score = (d: Record<string, unknown>, a = 'home', b = 'away') => `${String(d[a])}–${String(d[b])}`;
const has = (d: Record<string, unknown>, a: string, b: string) => d[a] != null && d[b] != null;

function wording(e: Event): string | null {
  const d = e.data;
  switch (e.type) {
    case 'finish':
      if (d['kind'] === 'walkover') return `Walkover: ${score(d)}`;
      if (d['kind'] === 'awarded') return `Awarded: ${score(d)}`;
      if (d['kind'] === 'abandoned') return `Abandoned at ${score(d)}`;
      if (!has(d, 'home', 'away')) return 'Closed as played, with no score kept';
      if (d['source'] === 'auto') return `Result taken from the scoreboard: ${score(d)}. Nobody confirmed it`;
      return d['source'] === 'scoreboard' ? `Result from the scoreboard: ${score(d)}` : `Result entered: ${score(d)}`;
    case 'correct':
      return has(d, 'oldHome', 'oldAway') ? `Result corrected from ${score(d, 'oldHome', 'oldAway')} to ${score(d)}` : `Result corrected to ${score(d)}`;
    case 'confirm_result':
      return `Result confirmed: ${score(d)}`;
    case 'reopen':
      return has(d, 'oldHome', 'oldAway') ? `Result taken back (it was ${score(d, 'oldHome', 'oldAway')})` : 'Opened again';
    case 'no_result':
      return d['how'] === 'auto' ? 'Closed with no result: nobody entered one' : 'Closed with no result';
    case 'report':
      return `Reported ${score(d)}`;
    case 'agree':
      return 'Both sides agreed the score';
    case 'dispute':
      return has(d, 'theirHome', 'theirAway') ? `Disputed: ${score(d)} against ${score(d, 'theirHome', 'theirAway')}` : 'Result disputed';
    // The games themselves are on the page: this is the running score as each one went in.
    case 'tie_game': {
      const games = Array.isArray(d['games']) ? (d['games'] as number[]) : d['gameNo'] != null ? [Number(d['gameNo'])] : [];
      return games.length > 1 ? `${games.length} games entered: ${score(d)}` : `${score(d)} after game ${games[0] ?? ''}`.trim();
    }
    case 'tie_undo':
      return `Game ${String(d['gameNo'])}: the last score was taken back`;
    case 'tie_decider':
      return 'A deciding game was added';
    case 'lineup':
      return `${d['side'] === 'home' ? 'Home' : 'Away'} line-up ${d['first'] ? 'handed in' : 'changed'}`;
    case 'substitute':
      return `${d['side'] === 'home' ? 'Home' : 'Away'} side swapped a player`;
    case 'move_asked':
      return 'A captain asked for a new date';
    case 'move_declined':
      return d['withdrawn'] ? 'The request for a new date was taken back' : 'The new date was turned down';
    case 'postpone':
      return 'Postponed';
    case 'cancel':
      return 'Cancelled';
    case 'move':
      return 'Moved to a new time';
    default:
      return null;
  }
}

/** Anyone signed in may read a public game's history; a private one only the people in it. */
async function mayRead(svc: SupabaseClient, g: GameRow, kind: 'match' | 'fixture', userId: string): Promise<boolean> {
  if (kind === 'match') {
    if (g['visibility'] !== 'private' || g['organiser_id'] === userId) return true;
    const { data } = await svc.from('match_participants').select('user_id').eq('match_id', g.id).eq('user_id', userId).eq('status', 'joined').maybeSingle();
    return !!data;
  }
  const c = await loadCompetitionV2(svc, String(g['competition_id']));
  if (c.visibility !== 'private' || (await isEventAdmin(svc, c, userId))) return true;
  const { data } = await svc.from('team_members').select('team_id').eq('user_id', userId).in('team_id', [String(g['home_team_id']), String(g['away_team_id'])]);
  return ((data ?? []) as unknown[]).length > 0;
}

export async function gameHistory(svc: SupabaseClient, userId: string, kind: 'match' | 'fixture', id: string): Promise<{ lines: HistoryLine[] }> {
  const table = kind === 'match' ? 'matches' : 'fixtures';
  const g = await loadGame(svc, table, id);
  if (!(await mayRead(svc, g, kind, userId))) throw new ActionError(404, 'Game not found.');
  const [board, { data }] = await Promise.all([
    boardOf(svc, table, id),
    svc.from('lifecycle_events').select('type,actor_id,data,created_at').eq('entity', table).eq('entity_id', id).order('created_at', { ascending: true }).limit(1000),
  ]);
  const { started_at: startedAt = null, official_id: official = null } = (board as unknown as { started_at?: string | null; official_id?: string | null } | null) ?? {};
  const organiser = kind === 'match' ? String(g['organiser_id']) : null;
  const who = (e: Event): string | null => {
    if (!e.actor_id) return e.data['source'] === 'auto' || e.data['how'] === 'auto' ? 'Chabuka' : null;
    if (e.actor_id === userId) return 'You';
    if (e.actor_id === organiser) return 'The host';
    if (e.data['side']) return e.data['side'] === 'home' ? 'The home captain' : 'The away captain';
    if (e.data['source'] === 'scoreboard' && e.actor_id === official) return 'The scorekeeper';
    return kind === 'fixture' ? 'The organiser' : null;
  };
  const lines: HistoryLine[] = [];
  for (const e of (data ?? []) as Event[]) {
    const what = wording(e);
    if (!what) continue;
    lines.push({
      what,
      who: who(e),
      at: e.created_at,
      ...(e.type === 'move' && typeof e.data['newTime'] === 'string' ? { newTime: e.data['newTime'] } : {}),
      ...(typeof e.data['reason'] === 'string' && e.data['reason'] ? { reason: e.data['reason'] } : {}),
    });
  }
  if (startedAt) lines.push({ what: 'Scoreboard started', who: null, at: startedAt });
  return { lines: lines.sort((a, b) => a.at.localeCompare(b.at)) };
}

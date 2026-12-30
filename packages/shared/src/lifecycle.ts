// Every status Chabuka keeps, and the only moves allowed between them. The database holds the same list
// (lifecycle_moves) and refuses anything else, whoever asks; a test keeps the two the same. Buttons read this one.

export const LIFECYCLES = {
  matches: {
    open: ['full', 'game_on', 'finished', 'postponed', 'cancelled', 'no_result'],
    full: ['open', 'game_on', 'finished', 'postponed', 'cancelled', 'no_result'],
    game_on: ['open', 'full', 'finished', 'postponed', 'cancelled', 'no_result'],
    postponed: ['open', 'full', 'finished', 'cancelled'],
    no_result: ['open', 'full', 'finished', 'postponed'],
    finished: ['open', 'full', 'no_result'],
    cancelled: [],
  },
  fixtures: {
    scheduled: ['finished', 'postponed', 'disputed', 'cancelled'],
    postponed: ['scheduled', 'finished', 'disputed', 'cancelled'],
    disputed: ['scheduled', 'finished', 'cancelled'],
    finished: ['scheduled', 'cancelled'],
    // An organiser can put a cancelled fixture back, or award it.
    cancelled: ['scheduled', 'finished'],
  },
  fixture_games: {
    scheduled: ['live', 'finished', 'cancelled'],
    live: ['scheduled', 'finished', 'cancelled'],
    // Back to live when the frame that finished it is taken back.
    finished: ['scheduled', 'live', 'cancelled'],
    cancelled: ['scheduled'],
  },
  pool_matches: {
    proposed: ['scheduled', 'declined', 'cancelled'],
    scheduled: ['awaiting_confirmation', 'finished', 'cancelled'],
    awaiting_confirmation: ['scheduled', 'finished', 'disputed', 'cancelled'],
    disputed: ['scheduled', 'awaiting_confirmation', 'finished', 'cancelled'],
    finished: ['scheduled'],
    declined: [],
    cancelled: [],
  },
  scoreboards: {
    setup: ['live', 'paused', 'break', 'ended'],
    live: ['setup', 'paused', 'break', 'ended'],
    paused: ['setup', 'live', 'break', 'ended'],
    break: ['setup', 'live', 'paused', 'ended'],
    // Only by undoing the last tap, or when its game goes back to being unplayed.
    ended: ['setup', 'live', 'paused', 'break'],
  },
  match_series: { active: ['ended'], ended: [] },
  competitions: {
    registration: ['live', 'finished', 'cancelled'],
    live: ['finished', 'cancelled'],
    // A corrected or withdrawn result can put a finished event back in play.
    finished: ['live'],
    cancelled: [],
  },
  competition_entries: {
    pending: ['approved', 'rejected', 'withdrawn'],
    approved: ['rejected', 'withdrawn'],
    rejected: ['pending', 'approved'],
    withdrawn: ['pending', 'approved'],
  },
  challenges: {
    open: ['reschedule_proposed', 'accepted', 'declined', 'expired'],
    reschedule_proposed: ['open', 'accepted', 'declined', 'expired'],
    accepted: [],
    declined: [],
    expired: [],
  },
  bookings: { requested: ['confirmed', 'declined', 'cancelled'], confirmed: ['cancelled'], declined: [], cancelled: [] },
  tickets: { issued: ['used', 'cancelled'], used: [], cancelled: [] },
  ticket_orders: { valid: ['used', 'refunded', 'cancelled'], used: ['refunded', 'cancelled'], refunded: [], cancelled: [] },
  waitapp_bookings: {
    pending: ['accepted', 'paid', 'declined', 'cancelled'],
    accepted: ['paid', 'declined', 'cancelled'],
    paid: ['cancelled'],
    declined: [],
    cancelled: [],
  },
  race_entries: { pending_payment: ['confirmed', 'cancelled', 'refunded'], confirmed: ['cancelled', 'refunded'], cancelled: ['confirmed', 'refunded'], refunded: [] },
  golf_entries: { pending_payment: ['confirmed', 'cancelled', 'refunded'], confirmed: ['cancelled', 'refunded'], cancelled: ['confirmed', 'refunded'], refunded: [] },
  pool_entries: { pending_payment: ['confirmed', 'cancelled', 'refunded'], confirmed: ['cancelled', 'refunded'], cancelled: ['confirmed', 'refunded'], refunded: [] },
  pool_stakes: {
    offered: ['funding', 'locked', 'held', 'cancelled', 'refunded'],
    held: ['offered', 'cancelled', 'refunded'],
    funding: ['locked', 'held', 'cancelled', 'refunded'],
    locked: ['settled', 'refunded'],
    settled: [],
    refunded: [],
    cancelled: [],
  },
  team_join_requests: { pending: ['accepted', 'declined', 'withdrawn'], accepted: [], declined: [], withdrawn: [] },
  polls: { open: ['closed'], closed: [] },
  seasons: { draft: ['open', 'closed'], open: ['closed'], closed: ['open'] },
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type LifecycleTable = keyof typeof LIFECYCLES;

export function isLifecycleTable(table: string): table is LifecycleTable {
  return Object.prototype.hasOwnProperty.call(LIFECYCLES, table);
}

/** May something in this table go from one status to another? Staying where it is always may. */
export function canMove(table: LifecycleTable, from: string, to: string): boolean {
  if (from === to) return true;
  return ((LIFECYCLES[table] as Record<string, readonly string[]>)[from] ?? []).includes(to);
}

// --- Scoreboards that nobody is tending ------------------------------------------------------------------------------

const HOUR = 3_600_000;
/** No tap for this long and the scoreboard closes to scoring until someone says what happened. */
export const BOARD_QUIET_MS = 3 * HOUR;
/** After this the game can't be carried on with: only its result can be entered. */
export const BOARD_CONTINUE_MS = 12 * HOUR;
/** Cricket is played over days: the board waits overnight. */
export const BOARD_CONTINUE_LONG_MS = 36 * HOUR;
/** A board can be started this long before its game's kick-off. */
export const BOARD_EARLY_MS = 12 * HOUR;
/** Nobody answered: the game is closed after this. */
export const RESULT_WAIT_MS = 7 * 24 * HOUR;

export type BoardCare =
  | 'open' // being scored, or ready to be
  | 'quiet' // nobody has tapped for hours: continue, or say what happened
  | 'stopped' // too old to carry on: only the result is left to enter
  | 'closed'; // the game has a result, or was called off

export function boardCare(
  b: { status: string; lastEventAt: string | null; closedReason: string | null; sport?: string | null },
  now: number = Date.now(),
): BoardCare {
  if (b.closedReason) return 'closed';
  if (!b.lastEventAt || b.status === 'setup') return 'open';
  const idle = now - new Date(b.lastEventAt).getTime();
  if (idle < BOARD_QUIET_MS) return 'open';
  return idle < (b.sport === 'cricket' ? BOARD_CONTINUE_LONG_MS : BOARD_CONTINUE_MS) ? 'quiet' : 'stopped';
}

/** What a game is waiting for, worked out from its time and scoreboard so it can never disagree with them. */
export type GamePhase = 'scheduled' | 'live' | 'needs_result' | 'postponed' | 'finished' | 'no_result' | 'cancelled';

export const GAME_LENGTH_MS = 2 * HOUR;

export function gamePhase(
  g: { status: string; startsAt: string | null; board?: { status: string; lastEventAt: string | null; closedReason: string | null; sport?: string | null } | null },
  now: number = Date.now(),
): GamePhase {
  if (g.status === 'cancelled' || g.status === 'finished' || g.status === 'no_result' || g.status === 'postponed') return g.status;
  if (g.status === 'disputed') return 'needs_result';
  const b = g.board;
  if (b && b.status !== 'setup' && !b.closedReason) return b.status !== 'ended' && boardCare(b, now) === 'open' ? 'live' : 'needs_result';
  if (g.startsAt && new Date(g.startsAt).getTime() + GAME_LENGTH_MS < now) return 'needs_result';
  return 'scheduled';
}

// --- What the screens are told ---------------------------------------------------------------------------------------------

/** Something only this person can move forward, with the screen and the button that does it. */
export interface NeedsItem {
  id: string;
  kind: 'result' | 'challenge' | 'booking' | 'week' | 'confirm' | 'entries' | 'dispute' | 'join' | 'pool';
  /** What a dismissal is stored against. */
  target: string;
  title: string;
  sub: string;
  /** Shown before the sub line, in the reader's own time. */
  when?: string;
  to: string;
  cta: string;
  /** Sport name, for the row's icon, when the item is about one game. */
  sport?: string | null;
  at?: string;
}

/** What has become of the thing an old notification was about. */
export interface NoteNow {
  line: string;
  /** Nothing is left to do about it. */
  done: boolean;
}

/** One step in a game's story. */
export interface HistoryLine {
  what: string;
  who: string | null;
  at: string;
  newTime?: string;
  reason?: string;
}

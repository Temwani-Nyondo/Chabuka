// Yearly fees (plan Part B, phase 6). The fee belongs to the team (or to a school, for all its teams): one "paid until"
// date, whatever leagues it plays in. A team is Active or Listed. Listed means management is locked; its fixtures,
// results and place in the table always carry on. This file is the only place that decides which.

export const FEE_GRACE_DAYS = 14;
export const FEE_TRIAL_DAYS = 30;
export const UNCLAIMED_FREE_MONTHS = 12;
/** When to remind: days before the paid-until date. */
export const FEE_REMINDER_DAYS = [30, 7, 0];

export function addDays(ymd: string, days: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The same day some months on; the end of the month where that day does not exist (29 February). */
export function addMonths(ymd: string, months: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * What a payment made today buys. Renewing early, or within the grace days, adds a year to the old date; after a longer
 * gap the year starts today and nothing is owed for the gap.
 */
export function nextPaidUntil(paidUntil: string | null | undefined, today: string): string {
  return addMonths(paidUntil && today <= addDays(paidUntil, FEE_GRACE_DAYS) ? paidUntil : today, 12);
}

export interface FeeSubject {
  /** House, class and shared-house sides never pay. */
  free?: boolean;
  createdAt: string;
  /** When an organiser added a team that was not on Chabuka. */
  listedAt?: string | null;
  claimedAt?: string | null;
  /** Whether anyone runs it (an owner or captain; a school always counts). */
  claimed: boolean;
  paidUntil?: string | null;
}

export type FeeState = 'off' | 'free' | 'paid' | 'grace' | 'trial' | 'unclaimed' | 'listed';

export interface FeeStanding {
  state: FeeState;
  /** Squads, line-ups, invites and challenges. */
  active: boolean;
  /** Joining a competition it is not already in. */
  canEnter: boolean;
  /** The last day of the present state, where it has one. */
  until: string | null;
}

const day = (iso: string) => iso.slice(0, 10);
const later = (a: string, b: string) => (a > b ? a : b);
const standing = (state: FeeState, active: boolean, canEnter: boolean, until: string | null = null): FeeStanding => ({ state, active, canEnter, until });

/** `startsOn` is the day fees begin (null: not switched on). Teams that were already here then get the same trial. */
export function feeStanding(s: FeeSubject, today: string, startsOn: string | null | undefined): FeeStanding {
  if (!startsOn || today < startsOn) return standing('off', true, true);
  if (s.free) return standing('free', true, true);
  if (s.paidUntil) {
    if (today <= s.paidUntil) return standing('paid', true, true, s.paidUntil);
    const end = addDays(s.paidUntil, FEE_GRACE_DAYS);
    if (today <= end) return standing('grace', true, true, end);
  }
  if (!s.claimed) {
    // Nobody to manage it; organisers may still put it in their competitions for the first year.
    if (s.listedAt) {
      const free = addMonths(later(day(s.listedAt), startsOn), UNCLAIMED_FREE_MONTHS);
      if (today <= free) return standing('unclaimed', false, true, free);
    }
    return standing('listed', false, false);
  }
  if (!s.paidUntil) {
    const existing = day(s.createdAt) < startsOn;
    const from = later(day(s.claimedAt ?? s.createdAt), startsOn);
    const end = addDays(from, FEE_TRIAL_DAYS);
    // A team someone made after fees began pays before its first competition; the others may still enter.
    if (today <= end) return standing('trial', true, existing || !!s.listedAt, end);
  }
  return standing('listed', false, false);
}

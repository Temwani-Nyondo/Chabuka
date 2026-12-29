import { venueYmd } from '@chabuka/shared';
import { ActionError } from './actions.js';

// A new event cannot be set in the past: nobody could turn up to it.

/** A day of grace either side of midnight, for organisers on a clock a few hours from ours. */
const GRACE_MS = 3 * 3_600_000;

export function refusePast(when: unknown, what: string, now = new Date()) {
  if (typeof when !== 'string') return;
  // A bare date is compared by day; a time of day is compared by the day it falls on.
  const day = /^\d{4}-\d{2}-\d{2}$/.test(when) ? when : Number.isNaN(Date.parse(when)) ? null : venueYmd(new Date(when));
  if (day && day < venueYmd(new Date(now.getTime() - GRACE_MS))) throw new ActionError(400, `That date has passed. Pick a date in the future for ${what}.`);
}

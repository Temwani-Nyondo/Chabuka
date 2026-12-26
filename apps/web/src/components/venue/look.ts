import { formatMoney, fromPrice } from '@chabuka/shared';
import type { PublicSpace } from '../../lib/venuePublic';

/** Each sport's own lively colour, for space cards and icons. Slot states keep their own colours everywhere. */
const LIVELY: [RegExp, string][] = [
  [/basket/i, '#d9621c'],
  [/netball/i, '#7c3fc4'],
  [/tennis|padel|squash|badminton/i, '#0b7fa3'],
  [/volley/i, '#c2307a'],
  [/golf/i, '#4d8a1e'],
  [/pool|billiard|snooker/i, '#0f7f70'],
  [/run|athlet|swim|cycl/i, '#2460c4'],
  [/football|soccer|futsal|five|5.?a.?side/i, '#13894a'],
];
export const lively = (name: string | null | undefined): string => LIVELY.find(([re]) => re.test(name ?? ''))?.[1] ?? '#a0522d';

export function spacePriceLabel(s: PublicSpace): string {
  if (s.booking_kind === 'tee') return s.tee?.pricePerPlayer ? `${formatMoney(s.tee.pricePerPlayer, s.currency)} a player` : 'Free';
  if (s.sessions?.length) {
    const p = fromPrice(s);
    return p ? `from ${formatMoney(p, s.currency)}` : 'Free';
  }
  return s.hourly_price ? `${formatMoney(s.hourly_price, s.currency)} an hour` : 'Free';
}

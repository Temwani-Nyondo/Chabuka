import { matchStarts } from '@chabuka/shared';

/** The frames each side of a pool match starts on: what it was played with, or what the two players' starts make it. */
export function startsIn(
  m: { start_a?: number | null; start_b?: number | null; entry_a?: string | null; entry_b?: string | null; race_to: number; result_kind?: string | null },
  startOf: (entryId: string) => number,
): { a: number; b: number } {
  if (m.result_kind === 'walkover') return { a: 0, b: 0 };
  if (m.start_a != null || m.start_b != null) return { a: m.start_a ?? 0, b: m.start_b ?? 0 };
  if (!m.entry_a || !m.entry_b) return { a: 0, b: 0 };
  return matchStarts(startOf(m.entry_a), startOf(m.entry_b), m.race_to);
}

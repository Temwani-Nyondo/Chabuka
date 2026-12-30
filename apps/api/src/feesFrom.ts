/** The day fees begin. Unset: nothing is charged and nothing is locked. */
export function feesFrom(): string | null {
  const raw = process.env.TEAM_FEES_FROM ?? '';
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
}

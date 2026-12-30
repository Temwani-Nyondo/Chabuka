// The plans: what is paid for, what each includes and what needs one. People gather free; teams pay to compete;
// organisations and schools pay to run things that last. The one list, so the site, the API and Gaffer agree.
// Dates and whether a fee is paid are in fees.ts.

export type PlanKind = 'team' | 'organisation' | 'school';

export const SCHOOL_KINDS: readonly string[] = ['school', 'college', 'university'];
export const planKindOf = (orgKind: string): 'organisation' | 'school' => (SCHOOL_KINDS.includes(orgKind) ? 'school' : 'organisation');

/** Teams of its own covered by one organisation or school fee. More are K100 each. */
export const INCLUDED_PLACES = { organisation: 5, school: 25 } as const;

/** A person's event with a table must finish within this many days; anything longer is a league. */
export const PERSON_TABLE_MAX_DAYS = 31;

const TABLE_FORMATS: readonly string[] = ['round_robin', 'double_round_robin', 'groups_knockout'];

/** Why a person (no organisation, no league) cannot run this competition; null when they can. */
export function personCannotRun(c: { kind: string; format: string; startsOn: string; endsOn?: string | null }): string | null {
  if (c.kind === 'league') return 'Leagues are run by an organisation or a school. Set one up, or make this a tournament.';
  if (!TABLE_FORMATS.includes(c.format) || !c.endsOn) return null;
  const days = Math.round((Date.parse(`${c.endsOn.slice(0, 10)}T00:00:00Z`) - Date.parse(`${c.startsOn.slice(0, 10)}T00:00:00Z`)) / 86_400_000) + 1;
  return days > PERSON_TABLE_MAX_DAYS ? `A tournament with a table finishes within ${PERSON_TABLE_MAX_DAYS} days. Longer than that is a league, which an organisation or a school runs.` : null;
}

export interface PlaceTeam { id: string; createdAt: string }

/**
 * Which of an organisation's own teams its fee covers this year: the ones given a place already, then the longest
 * standing ones while there is room.
 */
export function coveredTeams(teams: PlaceTeam[], placed: string[], limit: number): Set<string> {
  const covered = new Set(placed.slice(0, limit));
  // A place used by a team that has gone stays used.
  let free = limit - placed.length;
  for (const t of [...teams].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
    if (free <= 0) break;
    if (covered.has(t.id)) continue;
    covered.add(t.id);
    free -= 1;
  }
  return covered;
}

/** A name that says the side is under 18. U19 and up are adult age groups. */
export const UNDER_18_NAME = /\b(?:u|under)[\s-]?(?:[4-9]|1[0-8])s?\b|\bjunior|\byouth|\bminis?\b|\bkids?\b/i;

/** Anyone younger than this plays only in an approved youth team; from this age a parent may add them to an adult side. */
export const ADULT_TEAM_FROM_AGE = 16;

export const YOUTH_TEAM_NEEDS_APPROVAL = 'Under-18 teams are set up by a school, club or academy that Chabuka has approved. Add your academy under Organisations; one youth team pays only the team fee.';

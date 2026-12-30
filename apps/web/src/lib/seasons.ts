import { API_BASE } from './api';
import { myZone } from './place';

// Seasons (seasons.ts on the API): associations' seasons, zones, the organiser's competition rules, progression.

export interface CompetitionRules {
  bornOnOrAfter?: string;
  bornOnOrBefore?: string;
  sex?: 'male' | 'female' | 'mixed';
  seasonMembersOnly?: boolean;
  sameZone?: boolean;
  orgKinds?: ('school' | 'club' | 'academy' | 'association')[];
  grades?: string[];
  maxTeamsPerPlayer?: number;
  minSquad?: number;
  maxSquad?: number;
  squadLockAt?: string;
}

export interface SeasonView {
  id: string;
  name: string;
  kind: string | null;
  status: string;
  startsOn: string | null;
  endsOn: string | null;
  fee: number;
  feeCurrency: string;
  paymentsOpen: boolean;
  requiresApproval: boolean;
  memberKinds: string[];
  transfers: { allowed: boolean; until?: string } | null;
  runBy: { id: string; name: string; kind: string } | null;
  staffRole: string | null;
  periods: { id: string; name: string; starts_on: string | null; ends_on: string | null }[];
  zones: { id: string; name: string; parent_id: string | null; level_label: string | null }[];
  members: { orgId: string; name: string; kind: string; zoneId: string | null; status: string; feeStatus?: string }[];
  myTeamEntries: { competitionId: string; competition: string; teamId: string; team: string; feeStatus: string }[];
  competitions: {
    id: string;
    name: string;
    status: string;
    periodId: string | null;
    zoneId: string | null;
    level: string | null;
    startsOn: string;
    rules: CompetitionRules | null;
    progression: { toCompetitionId: string; mode: 'top_n' | 'manual'; topN?: number } | null;
    teamEntryFee: number;
    feeCurrency: string;
    paymentsOpen: boolean;
  }[];
  myOrgs: { orgId: string; name: string; kind: string; status: string | null; feeStatus: string }[];
}

async function call<T>(path: string, token: string, init: { method?: string; body?: unknown } = {}, fallback = 'Something went wrong.'): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch {
    throw new Error('Could not reach the Chabuka server.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? fallback);
  return data as T;
}
const post = <T>(path: string, token: string, body: unknown, fallback = 'That did not work.') => call<T>(path, token, { method: 'POST', body }, fallback);

export const fetchSeasons = (token: string) =>
  call<{ seasons: { id: string; name: string; runBy: string; startsOn: string | null; endsOn: string | null; fee: number; memberKinds: string[] }[] }>('/api/seasons', token, {}, 'Could not load seasons.');
export const fetchSeason = (token: string, id: string) => call<SeasonView>(`/api/seasons/${id}`, token, {}, 'Could not load the season.');
export const createSeason = (token: string, body: unknown) => post<{ seasonId: string }>('/api/seasons', token, body, 'Could not create the season.');
export const updateSeason = (token: string, body: unknown) => post('/api/seasons/update', token, body);
export const registerForSeason = (token: string, body: { seasonId: string; orgId: string; zoneId?: string }) => post<{ status: string }>('/api/seasons/register', token, body, 'Could not register.');
export const decideMember = (token: string, body: { seasonId: string; orgId: string; decision?: 'approve' | 'reject'; zoneId?: string | null }) => post('/api/seasons/decide', token, body);
export const withdrawFromSeason = (token: string, seasonId: string, orgId: string) => post('/api/seasons/withdraw', token, { seasonId, orgId });
export const createSeasonCompetition = (token: string, body: unknown) => post<{ competitionId: string }>('/api/seasons/competitions', token, body, 'Could not create the competition.');
export const setCompetitionRules = (token: string, body: unknown) => post('/api/seasons/competitions/rules', token, body, 'Could not save the rules.');
export const eligibility = (token: string, competitionId: string, teamId: string) =>
  post<{ ok: boolean; problems: string[] }>('/api/seasons/competitions/eligibility', token, { competitionId, teamId }, 'Could not check.');
export const progressQualifiers = (token: string, competitionId: string, teamIds?: string[]) =>
  post<{ qualified: number }>('/api/seasons/competitions/progress', token, { competitionId, ...(teamIds ? { teamIds } : {}) }, 'Could not move qualifiers on.');

// Billing: season registration fees and team entry fees, paid on WaitApp.
export const openSeasonPayments = (token: string, seasonId: string) => post('/api/seasons/payments/open', token, { seasonId }, 'Could not open payments.');
export const seasonPayLink = (token: string, seasonId: string, orgId: string) =>
  post<{ state: 'due' | 'paid'; checkoutUrl: string | null }>('/api/seasons/payments/link', token, { seasonId, orgId }, 'Could not get the payment link.');
export const setTeamEntryFee = (token: string, competitionId: string, fee: number) => post('/api/competitions/team-fee', token, { competitionId, fee }, 'Could not save the fee.');
export const openTeamEntryPayments = (token: string, competitionId: string) => post('/api/competitions/team-fee/open', token, { competitionId }, 'Could not open entry payments.');
export const teamPayLink = (token: string, competitionId: string, teamId: string) =>
  post<{ state: 'due' | 'paid'; checkoutUrl: string | null }>('/api/competitions/team-fee/link', token, { competitionId, teamId }, 'Could not get the payment link.');

export const FEE_STATUS: Record<string, string> = { none: '', due: 'Fee due', paid: 'Paid', refunded: 'Refunded' };

/** The organiser's rules in plain words, for listing next to a competition. */
export function describeRules(r: CompetitionRules | null): string[] {
  if (!r) return [];
  const out: string[] = [];
  if (r.bornOnOrAfter && r.bornOnOrBefore) out.push(`Born ${r.bornOnOrAfter} to ${r.bornOnOrBefore}`);
  else if (r.bornOnOrAfter) out.push(`Born on or after ${r.bornOnOrAfter}`);
  else if (r.bornOnOrBefore) out.push(`Born on or before ${r.bornOnOrBefore}`);
  if (r.sex === 'female') out.push('Girls');
  if (r.sex === 'male') out.push('Boys');
  if (r.sex === 'mixed') out.push('Mixed');
  if (r.seasonMembersOnly) out.push('Season members only');
  if (r.sameZone) out.push('This zone only');
  if (r.orgKinds?.length) out.push(r.orgKinds.join(' or '));
  if (r.grades?.length) out.push(`Grades: ${r.grades.join(', ')}`);
  if (r.maxTeamsPerPlayer) out.push(r.maxTeamsPerPlayer === 1 ? 'One team per player' : `Up to ${r.maxTeamsPerPlayer} teams per player`);
  if (r.minSquad || r.maxSquad) out.push(`Squad ${r.minSquad ?? 1}-${r.maxSquad ?? 'any'}`);
  if (r.squadLockAt) out.push(`Squads lock ${new Date(r.squadLockAt).toLocaleDateString('en-GB', { timeZone: myZone() })}`);
  return out;
}

export interface TeamFeeView {
  admin: boolean;
  fee: number;
  currency: string | null;
  onSale: boolean;
  sale: 'pending' | 'live' | 'cancelled';
  paid: number;
  entered: number;
  myTeams: { teamId: string; name: string; feeStatus: string }[];
}
export const fetchTeamFee = (token: string, competitionId: string) => call<TeamFeeView>(`/api/competitions/${competitionId}/team-fee`, token, {}, 'Could not load the entry fee.');

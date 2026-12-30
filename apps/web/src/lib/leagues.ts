import type { CreateLeagueInput, LeagueRole, PointsRule, TableRow, TieRules } from '@chabuka/shared';
import { API_BASE } from './api';
import { supabase } from './supabase';
import { myZone } from './place';

// Leagues that last across seasons (leagues.ts and teamClaims.ts on the API).

export interface LeagueCard { id: string; name: string; logoUrl: string | null; sportId: string; area?: string | null; following?: boolean; role?: LeagueRole }
export interface LeagueTeam { id: string; name: string; logoUrl: string | null; colour: string | null }
export interface LeagueGame {
  id: string;
  competitionId: string;
  round: number | null;
  homeTeamId: string | null;
  awayTeamId: string | null;
  homeScore: number | null;
  awayScore: number | null;
  status: string;
  startsAt: string | null;
  venue: string | null;
  resultKind: string;
  note: string | null;
  /** A new date one captain has asked the other for. */
  move: { side: 'home' | 'away'; startsAt: string } | null;
}
export interface Division {
  id: string;
  name: string | null;
  rank: number;
  status: string;
  table: TableRow[];
  points: PointsRule;
  /** What the match score counts: frames, games, goals. */
  unit: string;
  /** The organiser shows each player's record. */
  showPlayers: boolean;
  corrections: { id: string; teamId: string; points: number; reason: string }[];
  fixtures: LeagueGame[];
}
export interface Season { id: string; label: string; startsOn: string; endsOn: string | null; status: 'open' | 'finished'; champion: string | null }
export interface LeagueView {
  league: { id: string; name: string; area: string | null; description: string | null; logoUrl: string | null; visibility: 'public' | 'private'; sportId: string; sport: string | null; org: { id: string; name: string } | null };
  seasons: Season[];
  seasonId: string | null;
  divisions: Division[];
  teams: LeagueTeam[];
  followers: number;
  timeZone?: string;
  role: LeagueRole | null;
}
export type DeskGame = LeagueGame & { home: string; away: string };
export interface LeagueDesk {
  role: LeagueRole;
  timeZone?: string;
  seasonId: string | null;
  divisions: { id: string; name: string | null; rank: number; status: string; games: number; played: number; totalsEntered: boolean; ties: unknown; tieRules: TieRules; points: PointsRule; walkover: number }[];
  needs: { toConfirm: DeskGame[]; late: DeskGame[]; moving: DeskGame[]; undated: number; claims: { id: string; teamId: string; teamName: string; person: string; message: string | null; at: string }[] };
  next: DeskGame[];
  teams: { teamId: string; name: string; competitionId: string; claimed: boolean; left: boolean; claimUrl: string | null }[];
  people: { userId: string; role: LeagueRole; name: string; you: boolean }[];
}
export type AllTimeRow = TableRow & { name: string; seasons: number; titles: number };
export interface TeamMatch { name: string; teams: { id: string; name: string; area: string | null; claimed: boolean; fit: 'same' | 'similar' }[] }
export interface ClaimState {
  claimed: boolean;
  requested: boolean;
  runsCompetition: boolean;
  canUndoClaim: boolean;
  competitions: { id: string; name: string; status: string; leagueId: string | null }[];
}

async function call<T>(path: string, token: string | null, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error('Could not reach the Chabuka server.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? 'Something went wrong. Try again.');
  return data as T;
}

const season = (id?: string | null) => (id ? `?season=${encodeURIComponent(id)}` : '');

export const fetchLeague = (token: string | null, id: string, seasonId?: string | null) => call<LeagueView>(`/api/public/leagues/${id}${season(seasonId)}`, token);
export const fetchAllTime = (token: string | null, id: string) => call<{ rows: AllTimeRow[] }>(`/api/public/leagues/${id}/all-time`, token);
export const fetchMyLeagues = (token: string) => call<{ leagues: LeagueCard[] }>('/api/leagues/mine', token);
export const browseLeagues = (token: string, search: string) => call<{ leagues: LeagueCard[] }>(`/api/leagues/browse?search=${encodeURIComponent(search)}`, token);
export const fetchDesk = (token: string, id: string, seasonId?: string | null) => call<LeagueDesk>(`/api/leagues/${id}/desk${season(seasonId)}`, token);
export const fetchNextSeason = (token: string, id: string, from: string, move: number) =>
  call<{ from: { id: string; label: string }; divisions: { name: string | null; rank: number; teams: { teamId: string; name: string; change: 'up' | 'down' | null }[] }[] }>(`/api/leagues/${id}/next-season?from=${from}&move=${move}`, token);
export const fetchInvite = (token: string, code: string) => call<{ leagueId: string; name: string; role: LeagueRole }>(`/api/leagues/invite/${encodeURIComponent(code)}`, token);
export const fetchClaimState = (token: string, teamId: string) => call<ClaimState>(`/api/teams/${teamId}/claim`, token);

export const createLeague = (token: string, body: CreateLeagueInput) => call<{ leagueId: string }>('/api/leagues/create', token, body);
export const matchTeams = (token: string, sportId: string, names: string[]) => call<{ matches: TeamMatch[] }>('/api/leagues/match-teams', token, { sportId, names });
/** Every other league write: /api/leagues/<name>. */
export const leagueAction = <T = unknown>(token: string, name: string, body: unknown) => call<T>(`/api/leagues/${name}`, token, body);
export interface CuescoreLeague {
  id: number;
  name: string;
  /** Who runs it there. */
  owner: string;
  games: { home: string; away: string; homeScore: number | null; awayScore: number | null; startsAt: string | null; round: number | null }[];
}
export const readCuescore = (token: string, link: string) => leagueAction<CuescoreLeague>(token, 'cuescore', { link });
export const claimTeam = (token: string, teamId: string, message?: string) => call('/api/teams/claim', token, { teamId, message: message || undefined });
export const decideClaim = (token: string, requestId: string, approve: boolean) => call('/api/teams/claim/decide', token, { requestId, approve });

export async function loadSports(): Promise<{ id: string; name: string }[]> {
  if (!supabase) return [];
  const { data } = await supabase.from('sports').select('id,name').order('name');
  return (data ?? []) as { id: string; name: string }[];
}

export const gameTime = (iso: string | null, zone?: string) =>
  iso ? new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: zone ?? myZone() }) : 'Date to be set';

export const whatsappShare = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;

export interface Squad {
  players: { id: string; name: string; userId: string | null }[];
  left: { id: string; name: string }[];
  choices: { id: string; name: string }[];
  claimed: boolean;
  canEdit: boolean;
  canTypeNames: boolean;
  /** A typed name can be given to someone in the team, with every game played under it. */
  canLink: boolean;
  members: { id: string; name: string }[];
  youth: boolean;
  open: boolean;
  lockAt: string | null;
  min: number | null;
  max: number | null;
}
export const fetchSquad = (token: string, competitionId: string, teamId: string) => call<Squad>(`/api/competitions/${competitionId}/squads/${teamId}`, token);
export const registerSquad = (token: string, competitionId: string, teamId: string, playerIds: string[], names: string[]) => call('/api/squads/register', token, { competitionId, teamId, playerIds, names });
export const releaseFromSquad = (token: string, squadId: string) => call('/api/squads/release', token, { squadId });

export const linkSquadPlayer = (token: string, squadId: string, userId: string) => call('/api/squads/link', token, { squadId, userId });

export const reverseClaim = (token: string, teamId: string) => call('/api/teams/claim/reverse', token, { teamId });
export const mergeTeams = (token: string, keepTeamId: string, dropTeamId: string) => call('/api/teams/merge', token, { keepTeamId, dropTeamId });
export const fetchMerges = (token: string) => call<{ merges: { id: string; keepName: string; dropName: string; askedBy: string }[] }>('/api/team-merges', token);
export const decideMerge = (token: string, mergeId: string, approve: boolean) => call('/api/teams/merge/decide', token, { mergeId, approve });

export interface FoundTeam { id: string; name: string; area: string | null; logoUrl: string | null; sportId: string; unclaimed: boolean; joinPolicy: 'invite' | 'request' | 'open'; member: boolean }
export const findTeams = (token: string, search: string) => call<{ teams: FoundTeam[] }>(`/api/teams-find?search=${encodeURIComponent(search)}`, token);
export const setFollowAlerts = (token: string, leagueId: string, patch: { kickoff?: boolean; final?: boolean; weekly?: boolean }) => call('/api/follows/alerts', token, { subjectType: 'league', subjectId: leagueId, ...patch });
export const fetchFollowedLeagues = (token: string) => call<{ leagues: { id: string; name: string; logo_url: string | null }[] }>('/api/me/follows', token);

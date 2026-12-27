import type { ActivityType, Between, PointsRules, PointsRow } from '@chabuka/shared';
import { API_BASE } from './api';

// School activities, points and shared houses (activities.ts on the API).

export interface ActivityBoardView {
  id: string;
  name: string;
  type: ActivityType;
  between: Between;
  status: string;
  date: string | null;
  host: { id: string; name: string };
  rules: PointsRules;
  units: { id: string; name: string; colour: string | null; headCount: number | null }[];
  table: (PointsRow & { name: string; colour: string | null })[];
  events: {
    id: string;
    name: string;
    relay: boolean;
    bornFrom: number | null;
    bornTo: number | null;
    sex: string | null;
    startsAt?: string | null;
    place?: string | null;
    places: { place: number; unitId: string; name: string; bib: string | null; points: number }[];
  }[];
  games: { id: string; home: string; away: string; homeScore: number; awayScore: number; startsAt: string | null }[];
}
export interface ActivityView extends ActivityBoardView {
  isPublic: boolean;
  setId: string | null;
  canManage: boolean;
  canRecord: boolean;
  sets: { id: string; name: string }[];
  earlier: { id: string; name: string }[];
  shared: { id: string; name: string; teamId: string | null; members: { groupId: string; orgId: string; orgName: string; groupName: string; confirmed: boolean; mine: boolean }[] }[];
  free: { groupId: string; orgId: string; orgName: string; name: string }[];
}
export interface OrgActivity { id: string; name: string; type: ActivityType; between: Between; status: string; date: string | null; hosted: boolean; toConfirm: number }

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

export const fetchActivity = (token: string, id: string) => call<ActivityView>(`/api/activities/${id}`, token);
export const fetchPublicActivity = (id: string) => call<ActivityBoardView>(`/api/public/activities/${id}`, null);
export const fetchOrgActivities = (token: string, orgId: string) => call<{ activities: OrgActivity[] }>(`/api/orgs/${orgId}/activities`, token);
export const createActivity = (token: string, body: unknown) => call<{ seasonId: string }>('/api/activities', token, body);
/** Every other activity write: /api/activities/<name>. */
export const activityAction = (token: string, name: string, body: unknown) => call(`/api/activities/${name}`, token, body);

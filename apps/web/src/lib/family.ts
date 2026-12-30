import { API_BASE } from './api';

// Family: a parent or guardian managing their children (guardians.ts on the API), and the child pass (no sign-in).

export interface ChildPass {
  id: string;
  kind: 'device' | 'calendar';
  label: string | null;
  canSetAvailability: boolean;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface Child {
  id: string;
  name: string;
  birthDate: string | null;
  age: number | null;
  sex: string | null;
  photoUrl: string | null;
  relationship: string | null;
  isPrimary: boolean;
  ownLogin: boolean;
  canHaveOwnLogin: boolean;
  consents: { publicName: boolean; photos: boolean; publicResults: boolean; liveStream?: boolean };
  guardians: number;
  /** Filled for the main guardian only. */
  otherGuardians?: { id: string; name: string }[];
  teams: { id: string; name: string; role: string }[];
  passes: ChildPass[];
}

export interface DashboardItem {
  kind: 'game' | 'fixture';
  id: string;
  title: string;
  startsAt: string | null;
  place: string | null;
  status: string;
  score: string | null;
}

export interface ChildDashboard {
  firstName: string;
  upcoming: DashboardItem[];
  recent: DashboardItem[];
  teams: { id: string; name: string }[];
  polls: { id: string; team: string; question: string; closesAt: string | null; answer: string | null }[];
  news: { id: string; text: string; at: string }[];
  canSetAvailability?: boolean;
  /** A guardian's view only: coming games that take "can they play?". */
  asks?: { type: 'fixture' | 'match'; id: string; title: string; startsAt: string | null; team: string; answer: 'in' | 'maybe' | 'out' | null }[];
}

async function call<T>(path: string, token: string | null, init: { method?: string; body?: unknown } = {}, fallback = 'Something went wrong.'): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch {
    throw new Error('Could not reach the Chabuka server.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) {
    const err = new Error(data?.error ?? fallback) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const fetchFamily = (token: string) => call<{ allowed: boolean; children: Child[] }>('/api/family', token, {}, 'Could not load your family.');
export const addChild = (token: string, body: { name: string; birthDate: string; sex: 'male' | 'female'; relationship?: string }) =>
  call<{ childId: string; name: string; age: number }>('/api/family/children', token, { method: 'POST', body }, 'Could not add the child.');
export const updateChild = (token: string, body: Record<string, unknown> & { childId: string }) =>
  call<{ updated: boolean }>('/api/family/children/update', token, { method: 'POST', body }, 'Could not save.');
export const removeChild = (token: string, childId: string) =>
  call<{ state: 'deleted' | 'unlinked' }>('/api/family/children/remove', token, { method: 'POST', body: { childId } }, 'Could not remove.');
export const removeGuardian = (token: string, childId: string, guardianId: string) =>
  call<{ removed: boolean }>('/api/family/guardians/remove', token, { method: 'POST', body: { childId, guardianId } }, 'Could not remove them.');
export const inviteGuardian = (token: string, childId: string) =>
  call<{ code: string; url: string; expiresAt: string }>('/api/family/children/invite', token, { method: 'POST', body: { childId } }, 'Could not make the link.');
/** The child's first name comes back only when signed in (pass the token). */
export const guardianInvitePreview = (code: string, token: string | null = null) =>
  call<{ state: 'open' | 'used' | 'expired' | 'not_found'; childFirstName?: string; invitedBy?: string }>(`/api/family/join/${encodeURIComponent(code)}`, token);
export const claimGuardianInvite = (token: string, code: string) =>
  call<{ childId: string }>('/api/family/claim', token, { method: 'POST', body: { code } }, 'Could not link you.');
export const enableOwnLogin = (token: string, childId: string, email: string) =>
  call<{ email: string; next: string }>('/api/family/children/own-login', token, { method: 'POST', body: { childId, email } }, 'Could not set up their login.');
export const createPass = (token: string, body: { childId: string; kind: 'device' | 'calendar'; label?: string; pin?: string; canSetAvailability?: boolean }) =>
  call<{ id: string; url: string; webcal?: string }>('/api/family/passes', token, { method: 'POST', body }, 'Could not make the pass.');
export const revokePass = (token: string, passId: string) =>
  call<{ revoked: boolean }>('/api/family/passes/revoke', token, { method: 'POST', body: { passId } }, 'Could not switch it off.');
export const childDashboard = (token: string, childId: string) =>
  call<ChildDashboard>(`/api/family/children/${childId}/dashboard`, token, {}, 'Could not load their week.');
export const actForChild = (token: string, childId: string, action: string, body: unknown) =>
  call<unknown>(`/api/family/children/${childId}/actions/${action}`, token, { method: 'POST', body }, 'That did not work.');

// The child pass: the secret in the link (and the PIN, if set) is the key. Nothing else is sent.
export const passView = (passToken: string, pin?: string) =>
  call<ChildDashboard>(`/api/pass/${encodeURIComponent(passToken)}/view`, null, { method: 'POST', body: pin ? { pin } : {} }, 'Could not open the pass.');
export const passAnswer = (passToken: string, pollId: string, response: 'in' | 'out' | 'maybe', pin?: string) =>
  call<{ answer: string }>(`/api/pass/${encodeURIComponent(passToken)}/answer`, null, { method: 'POST', body: { pollId, response, ...(pin ? { pin } : {}) } }, 'Could not save.');

/** An invite link or a bare code, as pasted: the code part. */
export function inviteCodeFrom(text: string): string {
  const t = text.trim();
  const m = /\/(?:i|invite)\/([A-Za-z0-9-]+)/.exec(t);
  return (m?.[1] ?? t).slice(0, 40);
}

export const answerForChild = (token: string, childId: string, subjectType: 'fixture' | 'match', subjectId: string, status: 'in' | 'maybe' | 'out') =>
  call<unknown>('/api/family/children/availability', token, { method: 'POST', body: { childId, subjectType, subjectId, status } }, 'Could not save the answer.');

/** An under-18 tried to sign up: removes a sign-up made just now, so nothing is kept. */
export const forgetUnderAge = (token: string) =>
  call<{ removed: boolean }>('/api/account/under-age', token, { method: 'POST' }).catch(() => ({ removed: false }));

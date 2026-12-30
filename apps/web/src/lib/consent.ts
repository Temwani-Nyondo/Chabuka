import { call } from './orgs';

// Parent consent (consent.ts on the API): the parent's page, and the school's board.

export interface ConsentChoices {
  publicName: boolean;
  photos: boolean;
  publicResults: boolean;
  liveStream: boolean;
}

export const CHOICE_LABEL: [keyof ConsentChoices, string][] = [
  ['publicName', 'Show their full name publicly'],
  ['photos', 'Photos of them'],
  ['publicResults', 'Their results in public'],
  ['liveStream', 'Appearing in a live stream'],
];

export interface ParentLinkPreview {
  state: 'open' | 'closed';
  orgName: string;
  label: string;
  version: string;
}

export interface ConsentBoard {
  agreed: boolean;
  links: { code: string; label: string }[];
  waiting: { id: string; child: string; birthDate: string | null; sex: string | null; parent: string; group: string }[];
  progress: { name: string; pupils: number | null; confirmed: number; waiting: number }[];
}

const post = <T>(path: string, token: string, body: unknown, fallback: string) => call<T>(path, token, { method: 'POST', body }, fallback);

export const parentLinkPreview = (code: string) => call<ParentLinkPreview>(`/api/parent-links/${encodeURIComponent(code)}`, null, {}, 'Could not open the link.');
export const giveConsent = (
  token: string,
  body: { code: string; childId?: string; child?: { name: string; birthDate: string; sex: 'male' | 'female' }; parentBirthDate?: string; isGuardian: boolean; takePart: boolean } & ConsentChoices,
) => post<{ state: 'waiting' | 'confirmed' }>('/api/parent-links/consent', token, body, 'Could not save your consent.');
export const fetchConsentBoard = (token: string, orgId: string) => call<ConsentBoard>(`/api/orgs/${orgId}/consents`, token, {}, 'Could not load.');
export const acceptAgreement = (token: string, orgId: string) => post('/api/orgs/agreement', token, { orgId }, 'Could not save.');
export const createParentLink = (token: string, orgId: string, label: string, groupId?: string) => post<{ code: string }>('/api/orgs/parent-links', token, { orgId, label, ...(groupId ? { groupId } : {}) }, 'Could not make the link.');
export const revokeParentLink = (token: string, code: string) => post('/api/orgs/parent-links/revoke', token, { code }, 'Could not close the link.');
export const decideConsent = (token: string, id: string, confirm: boolean) => post('/api/orgs/consents/decide', token, { id, confirm }, 'Could not answer.');

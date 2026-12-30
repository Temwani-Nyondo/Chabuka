import type { FeeState } from '@chabuka/shared';
import { API_BASE } from './api';

export interface FeeLine { state: FeeState; active: boolean; canEnter: boolean; until: string | null; name: string; price?: { amount: number; currency: string } | null }
export interface FeeStatus { on: boolean; teams: (FeeLine & { teamId: string; schoolId: string | null; outlasts?: { name: string; endsOn: string } })[]; school: (FeeLine & { orgId: string }) | null; receipts?: { reference: string; names: string; amount: number; currency: string; paidAt: string; coversTo: string | null }[] }

async function call<T>(path: string, token: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error('Could not reach the Chabuka server.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? 'Something went wrong. Try again.');
  return data;
}

export const fetchFees = (token: string, teamIds: string[], orgId?: string) =>
  call<FeeStatus>(`/api/fees?teamIds=${teamIds.join(',')}${orgId ? `&orgId=${orgId}` : ''}`, token);

export const fetchFeeQuote = (token: string, kind: 'team' | 'organisation' | 'school') =>
  call<{ on: boolean; trialDays?: number; price?: { amount: number; currency: string } | null }>(`/api/fees/quote?kind=${kind}`, token);

/** Off to WaitApp, which shows the price and takes the payment. */
export async function payFee(token: string, what: { teamIds?: string[]; orgId?: string }): Promise<void> {
  const { url } = await call<{ url: string }>('/api/fees/pay-link', token, what);
  window.location.assign(url);
}

export interface FeeReport { on: boolean; leagues: { id: string; name: string; teams: number; paid: number; free: number; unclaimed: number; due: number }[] }
export const fetchFeeReport = (token: string) => call<FeeReport>('/api/admin/fees', token);

type Price = { amount: number; currency: string } | null;
export interface PlanPrices { on: boolean; trialDays: number; prices: { team: Price; organisation: Price; school: Price } }
export const fetchPlanPrices = (token: string) => call<PlanPrices>('/api/plans', token);

export interface OrgPlaces { on: boolean; limit: number; used: number; teams: { teamId: string; name: string; covered: boolean; locked: boolean }[] }
export const fetchOrgPlaces = (token: string, orgId: string) => call<OrgPlaces>(`/api/orgs/${orgId}/places`, token);
export const setOrgPlace = (token: string, orgId: string, teamId: string, replaceTeamId?: string) => call<{ state: 'placed' }>('/api/orgs/places', token, { orgId, teamId, replaceTeamId });

export interface Concern { id: string; from: string; about: string; page: string | null; status: string; dueAt: string; outcome: string | null; at: string }
export const reportConcern = (token: string, about: string, page?: string) => call<{ state: 'sent' }>('/api/safeguarding/report', token, { about, page });
export const fetchConcerns = (token: string) => call<{ concerns: Concern[] }>('/api/admin/safeguarding', token);
export const closeConcern = (token: string, id: string, outcome: string) => call<{ state: 'closed' }>('/api/admin/safeguarding/close', token, { id, outcome });
export const fetchPolicyStatus = (token: string) => call<{ version: string; needed: boolean }>('/api/policies', token);
export const acceptPolicies = (token: string, version: string) => call<{ needed: boolean }>('/api/policies/accept', token, { version });
export const declareStaffChecked = (token: string, orgId: string, userId: string) => call<{ state: 'confirmed' }>('/api/orgs/staff/checked', token, { orgId, userId });

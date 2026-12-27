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

export const fetchFeeQuote = (token: string, kind: 'team' | 'school') =>
  call<{ on: boolean; trialDays?: number; price?: { amount: number; currency: string } | null }>(`/api/fees/quote?kind=${kind}`, token);

/** Off to WaitApp, which shows the price and takes the payment. */
export async function payFee(token: string, what: { teamIds?: string[]; orgId?: string }): Promise<void> {
  const { url } = await call<{ url: string }>('/api/fees/pay-link', token, what);
  window.location.assign(url);
}

export interface FeeReport { on: boolean; leagues: { id: string; name: string; teams: number; paid: number; free: number; unclaimed: number; due: number }[] }
export const fetchFeeReport = (token: string) => call<FeeReport>('/api/admin/fees', token);

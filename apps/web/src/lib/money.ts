import { API_BASE } from './api';

// Membership fees and fundraisers. Chabuka keeps who has paid; the money itself is taken on WaitApp.

export type MoneyKind = 'team' | 'org' | 'circle';

export interface MoneyMember {
  memberId: string;
  name: string;
  paid: boolean;
  /** Ticked off by hand (cash), not paid on WaitApp. */
  byHand: boolean;
}

export interface MoneyItem {
  id: string;
  kind: 'membership' | 'fundraiser';
  title: string;
  amount: number;
  currency: string | null;
  dueOn: string | null;
  goal: number | null;
  closed: boolean;
  raised: number;
  payments: number;
  giveUrl: string | null;
  mine: MoneyMember[];
  members: MoneyMember[];
}

export interface MoneyPageData {
  canManage: boolean;
  hasAccount: boolean;
  items: MoneyItem[];
}

export interface Due {
  itemId: string;
  kind: MoneyKind;
  ownerId: string;
  ownerName: string;
  title: string;
  amount: number;
  currency: string | null;
  dueOn: string | null;
  memberName: string | null;
}

async function call<T>(path: string, token: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? 'Something went wrong. Try again.');
  return data as T;
}

export const fetchMoney = (token: string, kind: MoneyKind, id: string) => call<MoneyPageData>(`/api/money/${kind}/${encodeURIComponent(id)}`, token);
export const fetchDues = async (token: string) => (await call<{ dues: Due[] }>('/api/money-due', token)).dues;
export const addMoneyItem = (token: string, kind: MoneyKind, id: string, item: { kind: 'membership' | 'fundraiser'; title: string; amount: number; goal?: number; dueOn?: string }) =>
  call<{ id: string; checking: boolean }>(`/api/money/${kind}/${encodeURIComponent(id)}`, token, item);
export const closeMoneyItem = (token: string, itemId: string) => call(`/api/money-items/${itemId}/close`, token, {});
export const markMoneyPaid = (token: string, itemId: string, memberId: string, paid: boolean) => call(`/api/money-items/${itemId}/mark`, token, { memberId, paid });
export const membershipLink = async (token: string, itemId: string, memberId: string) => (await call<{ url: string }>(`/api/money-items/${itemId}/pay`, token, { memberId })).url;

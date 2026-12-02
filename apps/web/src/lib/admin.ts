import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { API_BASE } from './api';

// Platform admin helpers. The server decides who is an admin (platform_admins
// table); the web app only asks, so hiding a link here is convenience, never
// the security boundary.

export interface ReviewVenueRow {
  id: string;
  name: string;
  area: string | null;
  sports: string[];
  facility_types: string[];
  contact: string | null;
  lat: number | null;
  lng: number | null;
  status: 'pending' | 'approved' | 'rejected';
  review_note: string | null;
  owner_name: string | null;
}

async function adminCall<T>(path: string, method: string, token: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error('Could not reach the Chabuka server. Is the API running?');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? 'Something went wrong. Try again.');
  return data as T;
}

export async function fetchVenuesForReview(
  token: string,
  status: 'pending' | 'approved' | 'rejected',
): Promise<ReviewVenueRow[]> {
  return (await adminCall<{ venues: ReviewVenueRow[] }>(`/api/admin/venues?status=${status}`, 'GET', token)).venues;
}

export async function reviewVenueAction(
  token: string,
  venueId: string,
  decision: 'approve' | 'reject',
  note?: string,
): Promise<void> {
  await adminCall(`/api/admin/venues/${venueId}/review`, 'POST', token, { decision, ...(note ? { note } : {}) });
}

export interface ClaimRow {
  id: string;
  venue_id: string;
  venue_name: string;
  user_name: string | null;
  message: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
}

export async function fetchClaims(token: string, status: 'pending' | 'approved' | 'rejected'): Promise<ClaimRow[]> {
  return (await adminCall<{ claims: ClaimRow[] }>(`/api/admin/claims?status=${status}`, 'GET', token)).claims;
}

export async function reviewClaimAction(
  token: string,
  claimId: string,
  decision: 'approve' | 'reject',
  note?: string,
): Promise<void> {
  await adminCall(`/api/admin/claims/${claimId}/review`, 'POST', token, { decision, ...(note ? { note } : {}) });
}

export async function addVenueAction(token: string, input: unknown): Promise<{ venueId: string; ownerId: string | null }> {
  return adminCall('/api/admin/venues', 'POST', token, input);
}

export interface OrgReviewRow { id: string; kind: string; name: string; area: string | null; city: string | null; createdAt: string; status: string; note: string | null; createdBy: string }
export interface AdminRow { userId: string; name: string; level: 'admin' | 'super'; since: string }
export interface AuditRow { id: string; by: string; action: string; target: string | null; detail: Record<string, unknown>; at: string }
export interface CharityRow { id: string; kind: string; name: string; area: string | null; status: string; registrar: string | null; registrationNumber: string | null; documentUrl: string | null; note: string | null }
export const fetchCharityForReview = (token: string, status: string) => adminCall<{ orgs: CharityRow[] }>(`/api/admin/charity?status=${status}`, 'GET', token).then((r) => r.orgs);
export const reviewCharityAction = (token: string, orgId: string, decision: 'verify' | 'reject', note?: string) => adminCall('/api/admin/charity/review', 'POST', token, { orgId, decision, note });
export const fetchAdminMe = (token: string) => adminCall<{ admin: boolean; super: boolean }>('/api/admin/me', 'GET', token);
export const fetchOrgsForReview = (token: string, status: string) => adminCall<{ orgs: OrgReviewRow[] }>(`/api/admin/orgs?status=${status}`, 'GET', token).then((r) => r.orgs);
export const reviewOrgAction = (token: string, orgId: string, decision: 'approve' | 'reject', note?: string) => adminCall('/api/admin/orgs/review', 'POST', token, { orgId, decision, note });
export const fetchAdmins = (token: string) => adminCall<{ admins: AdminRow[] }>('/api/admin/admins', 'GET', token).then((r) => r.admins);
export const setAdminAction = (token: string, email: string, level: 'admin' | 'super') => adminCall('/api/admin/admins', 'POST', token, { email, level });
export const removeAdminAction = (token: string, userId: string) => adminCall('/api/admin/admins/remove', 'POST', token, { userId });
export const fetchAudit = (token: string) => adminCall<{ entries: AuditRow[] }>('/api/admin/audit', 'GET', token).then((r) => r.entries);

export function useIsAdmin(): boolean {
  const { session } = useAuth();
  const token = session?.access_token;
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    if (!token) {
      setAdmin(false);
      return;
    }
    let cancelled = false;
    adminCall<{ admin: boolean }>('/api/admin/me', 'GET', token)
      .then((r) => {
        if (!cancelled) setAdmin(r.admin);
      })
      .catch(() => {
        if (!cancelled) setAdmin(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);
  return admin;
}

import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { requireAdmin } from './venues.js';

// Platform admin tools beyond venue review: school and club approval, and the super-admin's control of who else is an
// admin. Two levels live in platform_admins.level: 'admin' reviews (venues, schools, creators) and 'super' also adds
// and removes admins and reads the audit trail. Every decision here is written to admin_audit.

export type AdminLevel = 'admin' | 'super';

export async function adminLevel(svc: SupabaseClient, userId: string): Promise<AdminLevel | null> {
  const { data, error } = await svc.from('platform_admins').select('level').eq('user_id', userId).maybeSingle();
  if (error) throw new ActionError(500, 'Could not check admin access.');
  if (!data) return null;
  return (data as { level?: string }).level === 'super' ? 'super' : 'admin';
}

export async function requireSuper(svc: SupabaseClient, userId: string): Promise<void> {
  if ((await adminLevel(svc, userId)) !== 'super') throw new ActionError(403, 'Super-admins only.');
}

async function audit(svc: SupabaseClient, actorId: string, action: string, target: string | null, detail: Record<string, unknown> = {}) {
  await svc.from('admin_audit').insert({ actor_id: actorId, action, target, detail });
}

// --- schools and clubs ----------------------------------------------------------------------------------------------
export async function listOrgsForReview(svc: SupabaseClient, adminId: string, status: string) {
  await requireAdmin(svc, adminId);
  const st = z.enum(['pending', 'approved', 'rejected']).catch('pending').parse(status);
  const { data } = await svc
    .from('organisations')
    .select('id,kind,name,area,city,created_by,created_at,review_status,review_note')
    .eq('review_status', st)
    .order('created_at', { ascending: false })
    .limit(200);
  const rows = (data ?? []) as { id: string; kind: string; name: string; area: string | null; city: string | null; created_by: string; created_at: string; review_status: string; review_note: string | null }[];
  const ids = [...new Set(rows.map((r) => r.created_by))];
  const { data: people } = ids.length ? await svc.from('profiles').select('id,name').in('id', ids) : { data: [] };
  const name = new Map(((people ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name]));
  return {
    orgs: rows.map((r) => ({ id: r.id, kind: r.kind, name: r.name, area: r.area, city: r.city, createdAt: r.created_at, status: r.review_status, note: r.review_note, createdBy: name.get(r.created_by) ?? 'Unknown' })),
  };
}

export async function reviewOrg(svc: SupabaseClient, adminId: string, raw: unknown) {
  await requireAdmin(svc, adminId);
  const input = z.object({ orgId: z.string().uuid(), decision: z.enum(['approve', 'reject']), note: z.string().trim().max(300).optional() }).parse(raw);
  if (input.decision === 'reject' && !input.note) throw new ActionError(400, 'Say why, so they can fix it.');
  const { data } = await svc.from('organisations').select('id,name').eq('id', input.orgId).maybeSingle();
  const org = data as { id: string; name: string } | null;
  if (!org) throw new ActionError(404, 'Organisation not found.');
  const approved = input.decision === 'approve';
  await svc
    .from('organisations')
    .update({ review_status: approved ? 'approved' : 'rejected', verified: approved, review_note: input.note ?? null, reviewed_by: adminId, reviewed_at: new Date().toISOString() })
    .eq('id', org.id);
  await audit(svc, adminId, approved ? 'org_approved' : 'org_rejected', org.id, { name: org.name, note: input.note ?? null });
  try {
    const { data: staff } = await svc.from('org_staff').select('user_id').eq('org_id', org.id).eq('role', 'director');
    await notifyUsers(((staff ?? []) as { user_id: string }[]).map((s) => s.user_id), approved ? 'org_approved' : 'org_rejected', { orgId: org.id, title: org.name, note: input.note ?? '' });
  } catch {
    // best effort
  }
  return { status: approved ? 'approved' : 'rejected' };
}

// --- who is an admin (super-admins only) -----------------------------------------------------------------------------
export async function listAdmins(svc: SupabaseClient, superId: string) {
  await requireSuper(svc, superId);
  const { data } = await svc.from('platform_admins').select('user_id,level,created_at').order('created_at');
  const rows = (data ?? []) as { user_id: string; level: string; created_at: string }[];
  const ids = rows.map((r) => r.user_id);
  const { data: people } = ids.length ? await svc.from('profiles').select('id,name').in('id', ids) : { data: [] };
  const name = new Map(((people ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name]));
  return { admins: rows.map((r) => ({ userId: r.user_id, name: name.get(r.user_id) ?? 'Unknown', level: r.level === 'super' ? 'super' : 'admin', since: r.created_at })) };
}

async function superCount(svc: SupabaseClient): Promise<number> {
  const { data } = await svc.from('platform_admins').select('user_id').eq('level', 'super');
  return ((data ?? []) as unknown[]).length;
}

/** Adds an admin by the email they sign in with, or changes the level of one who is already an admin. */
export async function setAdmin(svc: SupabaseClient, superId: string, raw: unknown) {
  await requireSuper(svc, superId);
  const input = z.object({ email: z.string().trim().email(), level: z.enum(['admin', 'super']) }).parse(raw);
  const { data: list } = await svc.auth.admin.listUsers({ page: 1, perPage: 1000 });
  const match = (list?.users ?? []).find((u) => (u.email ?? '').toLowerCase() === input.email.toLowerCase());
  if (!match) throw new ActionError(404, 'Nobody has signed up with that email yet.');
  const existing = await adminLevel(svc, match.id);
  if (existing === 'super' && input.level === 'admin' && (await superCount(svc)) <= 1) {
    throw new ActionError(409, 'There must always be one super-admin. Make someone else super first.');
  }
  if (existing) await svc.from('platform_admins').update({ level: input.level }).eq('user_id', match.id);
  else await svc.from('platform_admins').insert({ user_id: match.id, level: input.level, added_by: superId });
  await audit(svc, superId, existing ? 'admin_level_changed' : 'admin_added', match.id, { email: input.email, level: input.level, was: existing });
  return { userId: match.id, level: input.level };
}

export async function removeAdmin(svc: SupabaseClient, superId: string, raw: unknown) {
  await requireSuper(svc, superId);
  const input = z.object({ userId: z.string().uuid() }).parse(raw);
  const level = await adminLevel(svc, input.userId);
  if (!level) throw new ActionError(404, 'They are not an admin.');
  if (level === 'super' && (await superCount(svc)) <= 1) throw new ActionError(409, 'There must always be one super-admin.');
  await svc.from('platform_admins').delete().eq('user_id', input.userId);
  await audit(svc, superId, 'admin_removed', input.userId, { was: level });
  return { removed: true };
}

export async function auditTrail(svc: SupabaseClient, superId: string) {
  await requireSuper(svc, superId);
  const { data } = await svc.from('admin_audit').select('id,actor_id,action,target,detail,created_at').order('created_at', { ascending: false }).limit(100);
  const rows = (data ?? []) as { id: string; actor_id: string | null; action: string; target: string | null; detail: Record<string, unknown>; created_at: string }[];
  const ids = [...new Set(rows.map((r) => r.actor_id).filter((x): x is string => !!x))];
  const { data: people } = ids.length ? await svc.from('profiles').select('id,name').in('id', ids) : { data: [] };
  const name = new Map(((people ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name]));
  return { entries: rows.map((r) => ({ id: r.id, by: r.actor_id ? name.get(r.actor_id) ?? 'Unknown' : 'System', action: r.action, target: r.target, detail: r.detail, at: r.created_at })) };
}

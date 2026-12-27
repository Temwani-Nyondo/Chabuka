import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { isMinor } from './guardians.js';
import { requireStaff } from './orgs.js';

// Former students: adults only, each one approved by the school. It gives no sight of any roster, pupil or staff
// screen; it only lets the school count them as its own (for example, to let them ask for the grounds).

const uuid = z.string().uuid();
const KINDS = ['school', 'academy', 'college', 'university'];
const rows = <T>(r: { data: unknown }): T[] => (r.data ?? []) as T[];
const save = (error: unknown) => {
  if (error) throw new ActionError(500, 'Could not save. Try again.');
};

interface Alumnus { org_id: string; user_id: string; name_at_school: string; year_left: number; note: string | null; status: string; created_at: string }

async function row(svc: SupabaseClient, orgId: string, userId: string): Promise<Alumnus | null> {
  const { data } = await svc.from('org_alumni').select('*').eq('org_id', orgId).eq('user_id', userId).maybeSingle();
  return (data as Alumnus | null) ?? null;
}

export async function myAlumni(svc: SupabaseClient, userId: string, orgId: string) {
  const mine = await row(svc, orgId, userId);
  return { status: mine?.status ?? null, yearLeft: mine?.year_left ?? null };
}

export async function applyAlumni(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, nameAtSchool: z.string().trim().min(2, 'Add the name the school knew you by.').max(80), yearLeft: z.number().int().min(1950).max(new Date().getFullYear()), note: z.string().trim().max(300).optional() }).parse(raw);
  if (await isMinor(svc, userId)) throw new ActionError(403, 'Former students join as adults.');
  const { data } = await svc.from('organisations').select('name,kind,review_status').eq('id', input.orgId).maybeSingle();
  const org = data as { name: string; kind: string; review_status: string } | null;
  if (!org || !KINDS.includes(org.kind) || org.review_status !== 'approved') throw new ActionError(404, 'Organisation not found.');
  // Asked once: a school's no stays a no until the school itself changes it.
  if (await row(svc, input.orgId, userId)) return { state: 'asked' as const };
  save((await svc.from('org_alumni').insert({ org_id: input.orgId, user_id: userId, name_at_school: input.nameAtSchool, year_left: input.yearLeft, note: input.note || null })).error);
  const staff = rows<{ user_id: string }>(await svc.from('org_staff').select('user_id').eq('org_id', input.orgId).in('role', ['director', 'admin']));
  await notifyUsers(staff.map((s) => s.user_id), 'alumni_requested', { orgId: input.orgId, name: org.name, person: input.nameAtSchool });
  return { state: 'asked' as const };
}

export async function alumniList(svc: SupabaseClient, userId: string, orgId: string) {
  await requireStaff(svc, orgId, userId, ['director', 'admin']);
  const list = rows<Alumnus>(await svc.from('org_alumni').select('*').eq('org_id', orgId).neq('status', 'declined').order('year_left', { ascending: false }));
  return { alumni: list.map((a) => ({ userId: a.user_id, nameAtSchool: a.name_at_school, yearLeft: a.year_left, note: a.note, status: a.status })) };
}

/** Approves or refuses one; refusing an approved former student removes them. */
export async function decideAlumni(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, userId: uuid, approve: z.boolean() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  if (!(await row(svc, input.orgId, input.userId))) throw new ActionError(404, 'That request is gone.');
  save((await svc.from('org_alumni').update({ status: input.approve ? 'approved' : 'declined', decided_by: userId }).eq('org_id', input.orgId).eq('user_id', input.userId)).error);
  const { data } = await svc.from('organisations').select('name').eq('id', input.orgId).maybeSingle();
  await notifyUsers([input.userId], 'alumni_answered', { orgId: input.orgId, name: (data as { name?: string } | null)?.name ?? '', approved: input.approve });
  return { state: input.approve ? ('approved' as const) : ('declined' as const) };
}

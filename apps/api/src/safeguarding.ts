// Protecting children: concerns, checked staff, who looked at pupil lists, what may reach the AI service, and how long
// emergency contacts are kept.
import { dayIn, DEFAULT_ZONE, POLICY_VERSION } from '@chabuka/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { isMinorProfile } from './guardians.js';
import { requireAdmin } from './venues.js';

const uuid = z.string().uuid();
const RESPOND_WITHIN_MS = 24 * 3600_000;

// --- concerns ------------------------------------------------------------------------------------------------------
export async function reportConcern(svc: SupabaseClient, userId: string, raw: unknown, now = new Date()) {
  const input = z.object({ about: z.string().trim().min(10, 'Tell us a little more, so we can act on it.').max(4000), page: z.string().max(300).optional() }).parse(raw);
  const { data, error } = await svc
    .from('safeguarding_reports')
    .insert({ reporter_id: userId, about: input.about, page: input.page ?? null, due_at: new Date(now.getTime() + RESPOND_WITHIN_MS).toISOString() })
    .select('id')
    .single();
  if (error || !data) throw new ActionError(500, 'Could not send your report. Email us instead: the address is on the Safeguarding page.');
  const { data: admins } = await svc.from('platform_admins').select('user_id');
  await notifyUsers(((admins ?? []) as { user_id: string }[]).map((a) => a.user_id), 'safeguarding_concern', { reportId: (data as { id: string }).id });
  return { state: 'sent' as const };
}

export async function listConcerns(svc: SupabaseClient, userId: string) {
  await requireAdmin(svc, userId);
  const { data } = await svc.from('safeguarding_reports').select('*').order('created_at', { ascending: false }).limit(100);
  const rows = (data ?? []) as { id: string; reporter_id: string; about: string; page: string | null; status: string; due_at: string; outcome: string | null; created_at: string }[];
  const { data: people } = rows.length ? await svc.from('profiles').select('id,name').in('id', rows.map((r) => r.reporter_id)) : { data: [] };
  const name = new Map(((people ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name]));
  return { concerns: rows.map((r) => ({ id: r.id, from: name.get(r.reporter_id) ?? 'Someone', about: r.about, page: r.page, status: r.status, dueAt: r.due_at, outcome: r.outcome, at: r.created_at })) };
}

export async function closeConcern(svc: SupabaseClient, userId: string, raw: unknown) {
  await requireAdmin(svc, userId);
  const input = z.object({ id: uuid, outcome: z.string().trim().min(3, 'Say what was done.').max(2000) }).parse(raw);
  const { error } = await svc.from('safeguarding_reports').update({ status: 'closed', outcome: input.outcome, closed_by: userId, closed_at: new Date().toISOString() }).eq('id', input.id);
  if (error) throw new ActionError(500, 'Could not close it. Try again.');
  return { state: 'closed' as const };
}

// --- checked staff ---------------------------------------------------------------------------------------------------
export async function declareStaffChecked(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, userId: uuid }).parse(raw);
  const { data: me } = await svc.from('org_staff').select('role').eq('org_id', input.orgId).eq('user_id', userId).maybeSingle();
  if ((me as { role?: string } | null)?.role !== 'director') throw new ActionError(403, 'Only the director confirms who has been checked.');
  const { data: them } = await svc.from('org_staff').select('role').eq('org_id', input.orgId).eq('user_id', input.userId).maybeSingle();
  if (!them) throw new ActionError(404, 'They are not on the staff.');
  const { data: profile } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
  const { error } = await svc.from('staff_declarations').upsert({ org_id: input.orgId, user_id: input.userId, declared_by: userId, declared_by_name: (profile as { name?: string | null } | null)?.name ?? 'Director', declared_at: new Date().toISOString() }, { onConflict: 'org_id,user_id' });
  if (error) throw new ActionError(500, 'Could not save that. Try again.');
  return { state: 'confirmed' as const };
}

// --- access log ------------------------------------------------------------------------------------------------------
/** Never blocks the screen: a log that fails is reported, not shown to the person. */
export async function logPupilAccess(svc: SupabaseClient, orgId: string, userId: string, now = new Date()): Promise<void> {
  try {
    await svc.from('pupil_access_log').upsert({ org_id: orgId, user_id: userId, day: dayIn(now, DEFAULT_ZONE) }, { onConflict: 'org_id,user_id,day', ignoreDuplicates: true });
  } catch (e) {
    console.error('pupil access log failed', e instanceof Error ? e.message : 'unknown');
  }
}

// --- the AI service --------------------------------------------------------------------------------------------------
const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What goes to Gaffer or a connected assistant never names a child. Looks up everyone the text mentions by id, plus the
 * asker's own children and pupils (who may appear by name alone), and replaces the under-18s' names and birth dates.
 */
export async function hideChildren(svc: SupabaseClient, userId: string, text: string, now = new Date()): Promise<string> {
  const ids = new Set((text.match(UUIDS) ?? []).map((x) => x.toLowerCase()));
  // Their own children and pupils. A failed lookup here still leaves the check by id below.
  try {
    const [{ data: kids }, { data: orgs }] = await Promise.all([
      svc.from('guardianships').select('child_id').eq('guardian_id', userId),
      svc.from('org_staff').select('org_id').eq('user_id', userId),
    ]);
    for (const k of (kids ?? []) as { child_id: string }[]) ids.add(k.child_id);
    const orgIds = ((orgs ?? []) as { org_id: string }[]).map((o) => o.org_id);
    if (orgIds.length) {
      const { data: members } = await svc.from('org_members').select('player_id').in('org_id', orgIds);
      for (const m of (members ?? []) as { player_id: string }[]) ids.add(m.player_id);
    }
  } catch (e) {
    console.error('could not list the children of an asker', e instanceof Error ? e.message : 'unknown');
  }
  const all = [...ids];
  const names = new Set<string>();
  for (let i = 0; i < all.length; i += 200) {
    const { data, error } = await svc.from('profiles').select('name,account_kind,birth_date,birth_year').in('id', all.slice(i, i + 200));
    // Unable to check is treated as unsafe to send.
    if (error) return JSON.stringify({ error: 'That could not be read just now. Try again.' });
    for (const p of (data ?? []) as { name: string | null; account_kind?: string | null; birth_date?: string | null; birth_year?: number | null }[]) {
      if (!isMinorProfile(p, now)) continue;
      const full = (p.name ?? '').trim();
      const first = full.split(/\s+/)[0] ?? '';
      if (full.length >= 2) names.add(full);
      if (first.length >= 3) names.add(first);
    }
  }
  if (!names.size) return text;
  let out = text.replace(/("(?:birth_?[dD]ate|dateOfBirth|date_of_birth)"\s*:\s*)"[^"]*"/g, '$1null');
  // Longest first, so a full name goes before its first name.
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const inJson = JSON.stringify(name).slice(1, -1);
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(inJson)}(?![\\p{L}\\p{N}])`, 'giu'), 'Under-18 player');
  }
  return out;
}

// --- keeping ---------------------------------------------------------------------------------------------------------
export const EMERGENCY_KEPT_DAYS = 30;

/** Race-day phone numbers, emergency contacts and notes are wiped a month after the race. The entry and result stay. */
export async function clearOldEmergencyContacts(svc: SupabaseClient, now = new Date()) {
  const before = dayIn(new Date(now.getTime() - EMERGENCY_KEPT_DAYS * 86_400_000), DEFAULT_ZONE);
  const { data: races } = await svc.from('competitions').select('id').eq('kind', 'race').lt('starts_on', before);
  const raceIds = ((races ?? []) as { id: string }[]).map((r) => r.id);
  let cleared = 0;
  for (let i = 0; i < raceIds.length; i += 100) {
    const { data: entries } = await svc.from('race_entries').select('id').in('competition_id', raceIds.slice(i, i + 100));
    const entryIds = ((entries ?? []) as { id: string }[]).map((e) => e.id);
    for (let j = 0; j < entryIds.length; j += 200) {
      const { data } = await svc.from('race_entry_private').update({ phone: '', emergency_name: '', emergency_phone: '', medical_note: null }).in('entry_id', entryIds.slice(j, j + 200)).neq('emergency_phone', '').select('entry_id');
      cleared += ((data ?? []) as unknown[]).length;
    }
  }
  return { cleared };
}

// --- accepting the policies ------------------------------------------------------------------------------------------
export async function policyStatus(svc: SupabaseClient, userId: string) {
  const { data } = await svc.from('profiles').select('terms_version').eq('id', userId).maybeSingle();
  return { version: POLICY_VERSION, needed: !!data && (data as { terms_version?: string | null }).terms_version !== POLICY_VERSION };
}

export async function acceptPolicies(svc: SupabaseClient, userId: string, raw: unknown) {
  const { version } = z.object({ version: z.literal(POLICY_VERSION) }).parse(raw);
  const { error } = await svc.from('profiles').update({ terms_version: version, terms_accepted_at: new Date().toISOString() }).eq('id', userId);
  if (error) throw new ActionError(500, 'Could not save that. Try again.');
  return { needed: false };
}

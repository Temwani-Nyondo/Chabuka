import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { createCompetitionV2Schema, currencyFor, leagueTable, pointsRuleOf } from '@chabuka/shared';
import type { ScoredFixture } from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import { requireCanRun } from './plans.js';
import { adjustmentsOf, createCompetitionV2, leagueRole } from './competitions.js';
import { requireApproved, requireStaff, staffRole } from './orgs.js';

// Seasons, zones and progression (phase 4). An association (or any organisation) runs a season: its own periods, its
// own zones and levels, the schools and clubs taking part, and competitions inside it. Each competition carries the
// organiser's own rules; the platform enforces only what the organiser switched on. There are no built-in rules.

type Deps = { now?: Date };
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ORG_KINDS = ['school', 'club', 'academy', 'association', 'college', 'university'] as const;

// --- the organiser's rules ----------------------------------------------------------------------------------------
export const competitionRulesSchema = z
  .object({
    /** Age bracket by date of birth, with the organiser's own cut-off dates. */
    bornOnOrAfter: dateStr.optional(),
    bornOnOrBefore: dateStr.optional(),
    sex: z.enum(['male', 'female', 'mixed']).optional(),
    /** Only teams from organisations approved for this competition's season. */
    seasonMembersOnly: z.boolean().optional(),
    /** Only teams from organisations in this competition's zone (or a zone inside it). */
    sameZone: z.boolean().optional(),
    orgKinds: z.array(z.enum(ORG_KINDS)).max(6).optional(),
    /** Grades or classes as the schools write them. */
    grades: z.array(z.string().trim().min(1).max(30)).max(30).optional(),
    /** How many teams in this competition one player may be in. Unset = no limit. */
    maxTeamsPerPlayer: z.number().int().min(1).max(10).optional(),
    minSquad: z.number().int().min(1).max(100).optional(),
    maxSquad: z.number().int().min(1).max(100).optional(),
    /** After this moment squads of entered teams can't change. */
    squadLockAt: z.string().datetime({ offset: true }).optional(),
    /** Transfer windows: squads open again between these dates after the lock. */
    windows: z.array(z.object({ from: dateStr, to: dateStr })).max(6).optional(),
  })
  .strict();
export type CompetitionRules = z.infer<typeof competitionRulesSchema>;

export const progressionSchema = z.object({
  toCompetitionId: z.string().uuid(),
  mode: z.enum(['top_n', 'manual']),
  topN: z.number().int().min(1).max(16).optional(),
});

const transfersSchema = z.object({ allowed: z.boolean(), until: dateStr.optional() }).nullable();

// --- seasons ------------------------------------------------------------------------------------------------------
export const createSeasonSchema = z.object({
  orgId: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
  startsOn: dateStr.optional(),
  endsOn: dateStr.optional(),
  requiresApproval: z.boolean().default(true),
  registrationFee: z.number().min(0).max(1_000_000).default(0),
  memberKinds: z.array(z.enum(ORG_KINDS)).max(6).default([]),
  transfers: transfersSchema.optional(),
  periods: z.array(z.object({ name: z.string().trim().min(1).max(60), startsOn: dateStr.optional(), endsOn: dateStr.optional() })).max(12).default([]),
  zones: z.array(z.object({ name: z.string().trim().min(1).max(80), parent: z.string().trim().max(80).optional(), levelLabel: z.string().trim().max(40).optional() })).max(100).default([]),
});

async function loadSeason(svc: SupabaseClient, id: string) {
  const { data } = await svc.from('seasons').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Season not found.');
  return data as {
    id: string; org_id: string; name: string; starts_on: string | null; ends_on: string | null; status: string; requires_approval: boolean;
    registration_fee: number | string; member_kinds: string[]; transfers: { allowed: boolean; until?: string } | null;
  };
}

async function requireSeasonStaff(svc: SupabaseClient, seasonId: string, userId: string) {
  const s = await loadSeason(svc, seasonId);
  await requireStaff(svc, s.org_id, userId, ['director', 'admin']);
  return s;
}

/** Zones may name a parent zone (by name, from earlier in the list or already in the season). */
async function insertZones(svc: SupabaseClient, seasonId: string, zones: { name: string; parent?: string; levelLabel?: string }[]) {
  const { data: existing } = await svc.from('season_zones').select('id,name').eq('season_id', seasonId);
  const byName = new Map(((existing ?? []) as { id: string; name: string }[]).map((z) => [z.name.toLowerCase(), z.id]));
  for (const [i, z] of zones.entries()) {
    const parentId = z.parent ? byName.get(z.parent.toLowerCase()) ?? null : null;
    if (z.parent && !parentId) throw new ActionError(400, `Zone "${z.name}": add its parent "${z.parent}" first.`);
    const { data, error } = await svc
      .from('season_zones')
      .insert({ season_id: seasonId, name: z.name, parent_id: parentId, level_label: z.levelLabel ?? null, sort: byName.size + i })
      .select('id')
      .single();
    if (error || !data) throw new ActionError(500, 'Could not save the zones.');
    byName.set(z.name.toLowerCase(), (data as { id: string }).id);
  }
}

export async function createSeason(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = createSeasonSchema.parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  await requireApproved(svc, input.orgId);
  await requireCanRun(svc, input.orgId, 'run a season');
  if (input.startsOn && input.endsOn && input.endsOn < input.startsOn) throw new ActionError(400, 'The season ends before it starts.');
  const { data, error } = await svc
    .from('seasons')
    .insert({
      org_id: input.orgId,
      name: input.name,
      starts_on: input.startsOn ?? null,
      ends_on: input.endsOn ?? null,
      requires_approval: input.requiresApproval,
      registration_fee: input.registrationFee,
      member_kinds: input.memberKinds,
      transfers: input.transfers ?? null,
      status: 'open',
      created_by: userId,
    })
    .select('id')
    .single();
  if (error || !data) throw new ActionError(500, 'Could not create the season.');
  const seasonId = (data as { id: string }).id;
  if (input.periods.length) {
    await svc.from('season_periods').insert(input.periods.map((p, i) => ({ season_id: seasonId, name: p.name, starts_on: p.startsOn ?? null, ends_on: p.endsOn ?? null, sort: i })));
  }
  if (input.zones.length) await insertZones(svc, seasonId, input.zones);
  return { seasonId };
}

export async function updateSeason(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z
    .object({
      seasonId: z.string().uuid(),
      name: z.string().trim().min(2).max(120).optional(),
      startsOn: dateStr.nullable().optional(),
      endsOn: dateStr.nullable().optional(),
      status: z.enum(['draft', 'open', 'closed']).optional(),
      requiresApproval: z.boolean().optional(),
      registrationFee: z.number().min(0).max(1_000_000).optional(),
      memberKinds: z.array(z.enum(ORG_KINDS)).max(6).optional(),
      transfers: transfersSchema.optional(),
      addPeriods: z.array(z.object({ name: z.string().trim().min(1).max(60), startsOn: dateStr.optional(), endsOn: dateStr.optional() })).max(12).optional(),
      removePeriodIds: z.array(z.string().uuid()).max(12).optional(),
      addZones: z.array(z.object({ name: z.string().trim().min(1).max(80), parent: z.string().trim().max(80).optional(), levelLabel: z.string().trim().max(40).optional() })).max(100).optional(),
      removeZoneIds: z.array(z.string().uuid()).max(100).optional(),
    })
    .parse(raw);
  await requireSeasonStaff(svc, input.seasonId, userId);
  const patch: Record<string, unknown> = {};
  if (input.name) patch['name'] = input.name;
  if (input.startsOn !== undefined) patch['starts_on'] = input.startsOn;
  if (input.endsOn !== undefined) patch['ends_on'] = input.endsOn;
  if (input.startsOn !== undefined || input.endsOn !== undefined) {
    const { data: was } = await svc.from('seasons').select('starts_on,ends_on').eq('id', input.seasonId).maybeSingle();
    const s = was as { starts_on: string | null; ends_on: string | null } | null;
    const from = input.startsOn !== undefined ? input.startsOn : s?.starts_on;
    const to = input.endsOn !== undefined ? input.endsOn : s?.ends_on;
    if (from && to && to < from) throw new ActionError(400, 'The season ends before it starts.');
  }
  if (input.status) patch['status'] = input.status;
  if (input.requiresApproval !== undefined) patch['requires_approval'] = input.requiresApproval;
  if (input.registrationFee !== undefined) patch['registration_fee'] = input.registrationFee;
  if (input.memberKinds) patch['member_kinds'] = input.memberKinds;
  if (input.transfers !== undefined) patch['transfers'] = input.transfers;
  if (Object.keys(patch).length) {
    const { error } = await svc.from('seasons').update(patch).eq('id', input.seasonId);
    if (error) throw new ActionError(409, (error as { code?: string }).code === 'LC001' ? 'A season that has been published cannot go back to a draft. Close it instead.' : 'Could not save the season.');
  }
  if (input.addPeriods?.length) {
    const { data } = await svc.from('season_periods').select('id').eq('season_id', input.seasonId);
    const base = ((data ?? []) as unknown[]).length;
    await svc.from('season_periods').insert(input.addPeriods.map((p, i) => ({ season_id: input.seasonId, name: p.name, starts_on: p.startsOn ?? null, ends_on: p.endsOn ?? null, sort: base + i })));
  }
  for (const id of input.removePeriodIds ?? []) await svc.from('season_periods').delete().eq('id', id).eq('season_id', input.seasonId);
  if (input.addZones?.length) await insertZones(svc, input.seasonId, input.addZones);
  for (const id of input.removeZoneIds ?? []) await svc.from('season_zones').delete().eq('id', id).eq('season_id', input.seasonId);
  return { updated: true };
}

/** Open seasons anyone can browse (schools looking for leagues to join). */
export async function listSeasons(svc: SupabaseClient) {
  const { data } = await svc.from('seasons').select('id,org_id,name,starts_on,ends_on,registration_fee,member_kinds,status,between_units').eq('status', 'open').order('starts_on', { ascending: false }).limit(50);
  // One school's own house events are its business: they are not something others can register for.
  const rows = ((data ?? []) as { id: string; org_id: string; name: string; starts_on: string | null; ends_on: string | null; registration_fee: number | string; member_kinds: string[]; between_units?: string | null }[]).filter((r) => r.between_units !== 'houses');
  const { data: orgs } = rows.length ? await svc.from('organisations').select('id,name').in('id', [...new Set(rows.map((r) => r.org_id))]) : { data: [] };
  const orgName = new Map(((orgs ?? []) as { id: string; name: string }[]).map((o) => [o.id, o.name]));
  return { seasons: rows.map((r) => ({ id: r.id, name: r.name, runBy: orgName.get(r.org_id) ?? '', startsOn: r.starts_on, endsOn: r.ends_on, fee: Number(r.registration_fee), memberKinds: r.member_kinds })) };
}

export async function seasonView(svc: SupabaseClient, userId: string, seasonId: string) {
  const s = await loadSeason(svc, seasonId);
  const staff = await staffRole(svc, s.org_id, userId);
  if (s.status === 'draft' && !staff) throw new ActionError(404, 'Season not found.');
  const [{ data: periods }, { data: zones }, { data: members }, { data: comps }, { data: runBy }, { data: myStaff }] = await Promise.all([
    svc.from('season_periods').select('id,name,starts_on,ends_on,sort').eq('season_id', seasonId),
    svc.from('season_zones').select('id,name,parent_id,level_label,sort').eq('season_id', seasonId),
    svc.from('season_members').select('org_id,zone_id,status,registered_at,fee_status').eq('season_id', seasonId),
    svc.from('competitions').select('id,name,status,sport_id,period_id,zone_id,level_label,starts_on,rules,progression,team_entry_fee,waitapp_checkout_url,fee_currency').eq('season_id', seasonId),
    svc.from('organisations').select('id,name,kind').eq('id', s.org_id).maybeSingle(),
    svc.from('org_staff').select('org_id,role').eq('user_id', userId).in('role', ['director', 'admin']),
  ]);
  const memberRows = (members ?? []) as { org_id: string; zone_id: string | null; status: string; registered_at: string; fee_status?: string }[];
  // Teams this viewer leads that are entered in this season's competitions (to pay entry fees).
  const compRows = (comps ?? []) as { id: string; name: string; team_entry_fee?: number | string | null }[];
  const { data: myLead } = await svc.from('team_members').select('team_id').eq('user_id', userId).in('role', ['owner', 'captain']);
  const leadIds = ((myLead ?? []) as { team_id: string }[]).map((r) => r.team_id);
  const { data: myEntries } =
    leadIds.length && compRows.length
      ? await svc.from('competition_entries').select('competition_id,team_id,status,fee_status').in('team_id', leadIds).in('competition_id', compRows.map((c) => c.id))
      : { data: [] };
  const entryRows = (myEntries ?? []) as { competition_id: string; team_id: string; status: string; fee_status?: string }[];
  const { data: entryTeams } = entryRows.length ? await svc.from('teams').select('id,name').in('id', entryRows.map((e) => e.team_id)) : { data: [] };
  const teamName = new Map(((entryTeams ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  const myOrgIds = ((myStaff ?? []) as { org_id: string }[]).map((m) => m.org_id).filter((id) => id !== s.org_id);
  const orgIds = [...new Set([...memberRows.map((m) => m.org_id), ...myOrgIds])];
  const { data: orgs } = orgIds.length ? await svc.from('organisations').select('id,name,kind').in('id', orgIds) : { data: [] };
  const org = new Map(((orgs ?? []) as { id: string; name: string; kind: string }[]).map((o) => [o.id, o]));
  const visibleMembers = staff ? memberRows : memberRows.filter((m) => m.status === 'approved' || myOrgIds.includes(m.org_id));
  return {
    id: s.id,
    name: s.name,
    // Set for a school activity (activities.ts), which has its own events and tables.
    kind: (s as { kind?: string | null }).kind ?? null,
    status: s.status,
    startsOn: s.starts_on,
    endsOn: s.ends_on,
    fee: Number(s.registration_fee),
    feeCurrency: (s as { fee_currency?: string | null }).fee_currency ?? currencyFor((s as { country_code?: string | null }).country_code),
    requiresApproval: s.requires_approval,
    memberKinds: s.member_kinds,
    transfers: s.transfers,
    runBy: runBy as { id: string; name: string; kind: string } | null,
    staffRole: staff,
    periods: ((periods ?? []) as { id: string; name: string; starts_on: string | null; ends_on: string | null; sort: number }[]).sort((a, b) => a.sort - b.sort),
    zones: ((zones ?? []) as { id: string; name: string; parent_id: string | null; level_label: string | null; sort: number }[]).sort((a, b) => a.sort - b.sort),
    paymentsOpen: !!(s as { waitapp_checkout_url?: string | null }).waitapp_checkout_url,
    members: visibleMembers.map((m) => ({ orgId: m.org_id, name: org.get(m.org_id)?.name ?? '', kind: org.get(m.org_id)?.kind ?? '', zoneId: m.zone_id, status: m.status, feeStatus: staff || myOrgIds.includes(m.org_id) ? m.fee_status ?? 'none' : undefined })),
    myTeamEntries: entryRows
      .filter((e) => e.status === 'approved' || e.status === 'pending')
      .map((e) => ({ competitionId: e.competition_id, competition: compRows.find((c) => c.id === e.competition_id)?.name ?? '', teamId: e.team_id, team: teamName.get(e.team_id) ?? '', feeStatus: e.fee_status ?? 'none' })),
    competitions: ((comps ?? []) as { id: string; name: string; status: string; period_id: string | null; zone_id: string | null; level_label: string | null; starts_on: string; rules: CompetitionRules | null; progression: unknown; team_entry_fee?: number | string | null; waitapp_checkout_url?: string | null; fee_currency?: string | null }[]).map((c) => ({
      teamEntryFee: Number(c.team_entry_fee ?? 0),
      feeCurrency: c.fee_currency ?? currencyFor((s as { country_code?: string | null }).country_code),
      paymentsOpen: !!c.waitapp_checkout_url,
      id: c.id,
      name: c.name,
      status: c.status,
      periodId: c.period_id,
      zoneId: c.zone_id,
      level: c.level_label,
      startsOn: c.starts_on,
      rules: c.rules,
      progression: c.progression,
    })),
    // Organisations this viewer runs that could take part, and where each stands.
    myOrgs: myOrgIds.map((id) => {
      const m = memberRows.find((x) => x.org_id === id);
      return { orgId: id, name: org.get(id)?.name ?? '', kind: org.get(id)?.kind ?? '', status: m?.status ?? null, feeStatus: m?.fee_status ?? 'none' };
    }),
  };
}

// --- taking part --------------------------------------------------------------------------------------------------
export async function registerForSeason(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ seasonId: z.string().uuid(), orgId: z.string().uuid(), zoneId: z.string().uuid().optional() }).parse(raw);
  const s = await loadSeason(svc, input.seasonId);
  if (s.status !== 'open') throw new ActionError(409, 'This season is not taking registrations.');
  await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  await requireApproved(svc, input.orgId);
  const { data: o } = await svc.from('organisations').select('kind,name').eq('id', input.orgId).maybeSingle();
  const org = o as { kind: string; name: string } | null;
  if (!org) throw new ActionError(404, 'Organisation not found.');
  if (s.member_kinds.length && !s.member_kinds.includes(org.kind)) throw new ActionError(403, `This season is for: ${s.member_kinds.join(', ')}.`);
  if (input.zoneId) {
    const { data: zn } = await svc.from('season_zones').select('id').eq('id', input.zoneId).eq('season_id', s.id).maybeSingle();
    if (!zn) throw new ActionError(400, 'Pick a zone from this season.');
  }
  const now = (deps.now ?? new Date()).toISOString();
  const status = s.requires_approval ? 'pending' : 'approved';
  const { data: existing } = await svc.from('season_members').select('status').eq('season_id', s.id).eq('org_id', input.orgId).maybeSingle();
  const cur = (existing as { status?: string } | null)?.status;
  if (cur === 'approved' || cur === 'pending') return { status: cur };
  await svc.from('season_members').upsert(
    {
      season_id: s.id,
      org_id: input.orgId,
      zone_id: input.zoneId ?? null,
      status,
      registered_by: userId,
      registered_at: now,
      decided_at: status === 'approved' ? now : null,
      // A season with a fee: owed from registration (paid on WaitApp, see billing.ts).
      ...(Number(s.registration_fee) > 0 ? { fee_status: 'due' } : {}),
    },
    { onConflict: 'season_id,org_id' },
  );
  const { data: staff } = await svc.from('org_staff').select('user_id').eq('org_id', s.org_id).in('role', ['director', 'admin']);
  await notifyUsers(((staff ?? []) as { user_id: string }[]).map((x) => x.user_id), 'season_registration', { seasonId: s.id, season: s.name, org: org.name, status });
  return { status };
}

export async function decideMember(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ seasonId: z.string().uuid(), orgId: z.string().uuid(), decision: z.enum(['approve', 'reject']).optional(), zoneId: z.string().uuid().nullable().optional() }).parse(raw);
  const s = await requireSeasonStaff(svc, input.seasonId, userId);
  const patch: Record<string, unknown> = {};
  if (input.decision) {
    patch['status'] = input.decision === 'approve' ? 'approved' : 'rejected';
    patch['decided_at'] = (deps.now ?? new Date()).toISOString();
  }
  if (input.zoneId !== undefined) patch['zone_id'] = input.zoneId;
  const { error } = await svc.from('season_members').update(patch).eq('season_id', s.id).eq('org_id', input.orgId);
  if (error) throw new ActionError(500, 'Could not save.');
  if (input.decision) {
    const { data: staff } = await svc.from('org_staff').select('user_id').eq('org_id', input.orgId).in('role', ['director', 'admin']);
    await notifyUsers(((staff ?? []) as { user_id: string }[]).map((x) => x.user_id), 'season_decision', { seasonId: s.id, season: s.name, decision: input.decision });
  }
  return { updated: true };
}

export async function withdrawFromSeason(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: z.string().uuid(), orgId: z.string().uuid() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  await svc.from('season_members').update({ status: 'withdrawn' }).eq('season_id', input.seasonId).eq('org_id', input.orgId).neq('status', 'withdrawn');
  // Entries not yet drawn come out with the school, and whoever runs the season is told.
  const { data: open } = await svc.from('competitions').select('id').eq('season_id', input.seasonId).eq('status', 'registration');
  const comps = ((open ?? []) as { id: string }[]).map((c) => c.id);
  const { data: own } = await svc.from('teams').select('id').eq('org_id', input.orgId);
  const teams = ((own ?? []) as { id: string }[]).map((t) => t.id);
  if (comps.length && teams.length) await svc.from('competition_entries').update({ status: 'withdrawn' }).in('competition_id', comps).in('team_id', teams).in('status', ['pending', 'approved']);
  const s = await loadSeason(svc, input.seasonId);
  const { data: o } = await svc.from('organisations').select('name').eq('id', input.orgId).maybeSingle();
  const { data: staff } = await svc.from('org_staff').select('user_id').eq('org_id', s.org_id).in('role', ['director', 'admin']);
  await notifyUsers(((staff ?? []) as { user_id: string }[]).map((x) => x.user_id), 'season_registration', { seasonId: s.id, season: s.name, org: (o as { name?: string } | null)?.name ?? 'A school', status: 'withdrawn' });
  return { status: 'withdrawn' };
}

// --- competitions in a season -------------------------------------------------------------------------------------
export async function createSeasonCompetition(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z
    .object({
      seasonId: z.string().uuid(),
      periodId: z.string().uuid().optional(),
      zoneId: z.string().uuid().optional(),
      levelLabel: z.string().trim().max(40).optional(),
      rules: competitionRulesSchema.optional(),
      competition: z.unknown(),
    })
    .parse(raw);
  const s = await requireSeasonStaff(svc, input.seasonId, userId);
  for (const [table, id] of [['season_periods', input.periodId], ['season_zones', input.zoneId]] as const) {
    if (!id) continue;
    const { data } = await svc.from(table).select('id').eq('id', id).eq('season_id', s.id).maybeSingle();
    if (!data) throw new ActionError(400, 'Pick a period and zone from this season.');
  }
  const parsed = createCompetitionV2Schema.safeParse(input.competition);
  if (!parsed.success) throw new ActionError(400, parsed.error.issues[0]?.message ?? 'Check the competition.');
  const { competitionId } = await createCompetitionV2(svc, userId, { ...parsed.data, category: 'school' });
  await svc
    .from('competitions')
    .update({ season_id: s.id, period_id: input.periodId ?? null, zone_id: input.zoneId ?? null, level_label: input.levelLabel ?? null, rules: input.rules ?? null, visibility: 'private' })
    .eq('id', competitionId);
  return { competitionId };
}

export async function setCompetitionRules(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z
    .object({ competitionId: z.string().uuid(), rules: competitionRulesSchema.nullable().optional(), progression: progressionSchema.nullable().optional(), levelLabel: z.string().trim().max(40).nullable().optional() })
    .parse(raw);
  const { data } = await svc.from('competitions').select('organiser_id,season_id,league_id').eq('id', input.competitionId).maybeSingle();
  const c = data as { organiser_id: string; season_id: string | null; league_id?: string | null } | null;
  if (!c) throw new ActionError(404, 'Competition not found.');
  if (c.organiser_id !== userId && (await leagueRole(svc, c.league_id, userId)) !== 'organiser') {
    if (!c.season_id) throw new ActionError(403, 'Only the organiser can set the rules.');
    await requireSeasonStaff(svc, c.season_id, userId);
  }
  if (input.progression) {
    const { data: target } = await svc.from('competitions').select('id,season_id,sport_id').eq('id', input.progression.toCompetitionId).maybeSingle();
    if (!target) throw new ActionError(400, 'The next-level competition was not found.');
  }
  const patch: Record<string, unknown> = {};
  if (input.rules !== undefined) patch['rules'] = input.rules;
  if (input.progression !== undefined) patch['progression'] = input.progression;
  if (input.levelLabel !== undefined) patch['level_label'] = input.levelLabel;
  await svc.from('competitions').update(patch).eq('id', input.competitionId);
  return { updated: true };
}

// --- checking the rules -------------------------------------------------------------------------------------------
export type CompRow = { id: string; season_id: string | null; zone_id: string | null; rules: CompetitionRules | null; status?: string; league_id?: string | null };

async function zoneAndDescendants(svc: SupabaseClient, zoneId: string): Promise<Set<string>> {
  const { data: z0 } = await svc.from('season_zones').select('season_id').eq('id', zoneId).maybeSingle();
  const seasonId = (z0 as { season_id?: string } | null)?.season_id;
  const out = new Set([zoneId]);
  if (!seasonId) return out;
  const { data } = await svc.from('season_zones').select('id,parent_id').eq('season_id', seasonId);
  const rows = (data ?? []) as { id: string; parent_id: string | null }[];
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) if (r.parent_id && out.has(r.parent_id) && !out.has(r.id)) {
      out.add(r.id);
      grew = true;
    }
  }
  return out;
}

/**
 * Why each player (or the team) can't enter this competition under the organiser's rules. Empty = fine. Only the rules
 * the organiser set are checked; with no rules there is nothing to check.
 */
export async function ruleProblems(svc: SupabaseClient, c: CompRow, teamId: string, playerIds?: string[], deps: Deps = {}): Promise<string[]> {
  const rules = c.rules ?? {};
  const now = deps.now ?? new Date();
  const problems: string[] = [];
  const { data: t } = await svc.from('teams').select('org_id').eq('id', teamId).maybeSingle();
  const orgId = (t as { org_id?: string | null } | null)?.org_id ?? null;
  const { data: squadRows } = await svc.from('team_members').select('user_id').eq('team_id', teamId).eq('role', 'player');
  const squad = playerIds ?? ((squadRows ?? []) as { user_id: string }[]).map((r) => r.user_id);

  if (rules.orgKinds?.length) {
    const { data: o } = orgId ? await svc.from('organisations').select('kind').eq('id', orgId).maybeSingle() : { data: null };
    const kind = (o as { kind?: string } | null)?.kind;
    if (!kind || !rules.orgKinds.includes(kind as (typeof ORG_KINDS)[number])) problems.push(`Only teams from a ${rules.orgKinds.join(' or ')} can enter.`);
  }
  // A school that withdrew from the season is out of its competitions, whatever the rules say.
  if (c.season_id && orgId) {
    const { data: m } = await svc.from('season_members').select('status').eq('season_id', c.season_id).eq('org_id', orgId).maybeSingle();
    if ((m as { status?: string } | null)?.status === 'withdrawn') problems.push('Your school or club has withdrawn from this season.');
  }
  if ((rules.seasonMembersOnly || rules.sameZone) && c.season_id) {
    const { data: m } = orgId ? await svc.from('season_members').select('status,zone_id').eq('season_id', c.season_id).eq('org_id', orgId).maybeSingle() : { data: null };
    const member = m as { status: string; zone_id: string | null } | null;
    if (!member || member.status !== 'approved') problems.push('Your school or club must be registered and approved for this season.');
    else if (rules.sameZone && c.zone_id) {
      const allowed = await zoneAndDescendants(svc, c.zone_id);
      if (!member.zone_id || !allowed.has(member.zone_id)) problems.push("Your school or club isn't in this competition's zone.");
    }
  }
  if (rules.minSquad && squad.length < rules.minSquad) problems.push(`Squads need at least ${rules.minSquad} players.`);
  if (rules.maxSquad && squad.length > rules.maxSquad) problems.push(`Squads can have at most ${rules.maxSquad} players.`);

  const needPeople = rules.bornOnOrAfter || rules.bornOnOrBefore || (rules.sex && rules.sex !== 'mixed');
  const { data: people } = needPeople && squad.length ? await svc.from('profiles').select('id,name,birth_date,gender').in('id', squad) : { data: [] };
  for (const p of (people ?? []) as { id: string; name: string | null; birth_date: string | null; gender: string | null }[]) {
    const who = p.name ?? 'A player';
    if (rules.bornOnOrAfter || rules.bornOnOrBefore) {
      if (!p.birth_date) problems.push(`${who}: no date of birth on record.`);
      else if (rules.bornOnOrAfter && p.birth_date < rules.bornOnOrAfter) problems.push(`${who}: born before ${rules.bornOnOrAfter} (too old for this category).`);
      else if (rules.bornOnOrBefore && p.birth_date > rules.bornOnOrBefore) problems.push(`${who}: born after ${rules.bornOnOrBefore} (too young for this category).`);
    }
    if (rules.sex && rules.sex !== 'mixed' && p.gender !== rules.sex) problems.push(`${who}: this category is for ${rules.sex === 'female' ? 'girls/women' : 'boys/men'}.`);
  }
  if (rules.grades?.length && orgId && squad.length) {
    const { data: g } = await svc.from('org_members').select('player_id,grade').eq('org_id', orgId).in('player_id', squad);
    const gradeOf = new Map(((g ?? []) as { player_id: string; grade: string | null }[]).map((r) => [r.player_id, r.grade]));
    const allowed = new Set(rules.grades.map((x) => x.toLowerCase()));
    const { data: names } = await svc.from('profiles').select('id,name').in('id', squad);
    for (const n of (names ?? []) as { id: string; name: string | null }[]) {
      const grade = gradeOf.get(n.id);
      if (!grade || !allowed.has(grade.toLowerCase())) problems.push(`${n.name ?? 'A player'}: grade ${grade ?? 'not set'} is not in this competition.`);
    }
  }
  if (rules.maxTeamsPerPlayer && squad.length) {
    const { data: entries } = await svc.from('competition_entries').select('team_id,status').eq('competition_id', c.id);
    const otherTeams = ((entries ?? []) as { team_id: string; status: string }[]).filter((e) => e.team_id !== teamId && (e.status === 'approved' || e.status === 'pending')).map((e) => e.team_id);
    if (otherTeams.length) {
      // In a league the registered squads count; elsewhere, everyone in the team does.
      const { data: mem } = c.league_id
        ? await svc.from('competition_squads').select('user_id,team_id').eq('competition_id', c.id).in('team_id', otherTeams).in('user_id', squad).is('released_at', null)
        : await svc.from('team_members').select('user_id,team_id').in('team_id', otherTeams).in('user_id', squad).eq('role', 'player');
      const count = new Map<string, number>();
      for (const r of (mem ?? []) as { user_id: string }[]) count.set(r.user_id, (count.get(r.user_id) ?? 0) + 1);
      const over = [...count.entries()].filter(([, n]) => n + 1 > rules.maxTeamsPerPlayer!).map(([id]) => id);
      if (over.length) {
        const { data: names } = await svc.from('profiles').select('id,name').in('id', over);
        for (const n of (names ?? []) as { name: string | null }[]) problems.push(`${n.name ?? 'A player'}: already in ${rules.maxTeamsPerPlayer === 1 ? 'another team' : `${rules.maxTeamsPerPlayer} teams`} in this competition.`);
      }
    }
  }
  // Season-wide transfer rule (only if the season has one): a player who played for another organisation's team in this
  // season's competitions can't move, or only until the date the association set.
  if (c.season_id && orgId && squad.length) {
    const { data: s } = await svc.from('seasons').select('transfers').eq('id', c.season_id).maybeSingle();
    const tr = (s as { transfers?: { allowed: boolean; until?: string } | null } | null)?.transfers;
    const closed = tr && (!tr.allowed || (tr.until && now.toISOString().slice(0, 10) > tr.until));
    if (closed) {
      const { data: comps } = await svc.from('competitions').select('id').eq('season_id', c.season_id);
      const compIds = ((comps ?? []) as { id: string }[]).map((x) => x.id);
      const { data: ents } = compIds.length ? await svc.from('competition_entries').select('team_id').in('competition_id', compIds) : { data: [] };
      const teamIds = [...new Set(((ents ?? []) as { team_id: string }[]).map((e) => e.team_id))].filter((id) => id !== teamId);
      const { data: teams } = teamIds.length ? await svc.from('teams').select('id,org_id').in('id', teamIds) : { data: [] };
      const foreign = ((teams ?? []) as { id: string; org_id: string | null }[]).filter((x) => x.org_id && x.org_id !== orgId).map((x) => x.id);
      const { data: mem } = foreign.length ? await svc.from('team_members').select('user_id').in('team_id', foreign).in('user_id', squad).eq('role', 'player') : { data: [] };
      const moved = [...new Set(((mem ?? []) as { user_id: string }[]).map((r) => r.user_id))];
      if (moved.length) {
        const { data: names } = await svc.from('profiles').select('id,name').in('id', moved);
        for (const n of (names ?? []) as { name: string | null }[]) problems.push(`${n.name ?? 'A player'}: played for another school or club this season, and transfers are closed.`);
      }
    }
  }
  return problems;
}

/** Called when a team enters a competition: refuses with every reason, so the coach can fix them in one go. */
export async function checkCompetitionRules(svc: SupabaseClient, competitionId: string, teamId: string) {
  const { data } = await svc.from('competitions').select('id,season_id,zone_id,rules').eq('id', competitionId).maybeSingle();
  const c = data as CompRow | null;
  if (!c || (!c.rules && !c.season_id)) return;
  const problems = await ruleProblems(svc, c, teamId);
  if (problems.length) throw new ActionError(409, `This team can't enter yet: ${problems.slice(0, 6).join(' ')}${problems.length > 6 ? ` And ${problems.length - 6} more.` : ''}`);
}

/** A coach's preview before entering: every problem, per the organiser's rules. */
export async function eligibilityReport(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ competitionId: z.string().uuid(), teamId: z.string().uuid() }).parse(raw);
  const { data: member } = await svc.from('team_members').select('role').eq('team_id', input.teamId).eq('user_id', userId).maybeSingle();
  if (!member) throw new ActionError(403, 'Only the team can check this.');
  const { data } = await svc.from('competitions').select('id,season_id,zone_id,rules').eq('id', input.competitionId).maybeSingle();
  if (!data) throw new ActionError(404, 'Competition not found.');
  const problems = await ruleProblems(svc, data as CompRow, input.teamId);
  return { ok: problems.length === 0, problems };
}

/**
 * Squad changes for a team already entered in competitions: refused after an organiser's squad lock, and a player
 * added must meet each competition's rules.
 */
export async function checkSquadChange(svc: SupabaseClient, teamId: string, addIds: string[], removeIds: string[], deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const { data: ents } = await svc.from('competition_entries').select('competition_id,status').eq('team_id', teamId);
  const compIds = ((ents ?? []) as { competition_id: string; status: string }[]).filter((e) => e.status === 'approved' || e.status === 'pending').map((e) => e.competition_id);
  if (!compIds.length) return;
  const { data: comps } = await svc.from('competitions').select('id,name,season_id,zone_id,rules,status,league_id').in('id', compIds);
  for (const c of (comps ?? []) as (CompRow & { name: string })[]) {
    if (c.status === 'finished' || c.status === 'cancelled') continue;
    // A league keeps its own registered squad (leagues.ts), so its lock never stops the team changing elsewhere.
    if (c.league_id) continue;
    if (c.rules?.squadLockAt && (addIds.length || removeIds.length) && now.toISOString() > c.rules.squadLockAt) {
      throw new ActionError(409, `Squads for ${c.name} are locked.`);
    }
    if (addIds.length && c.rules) {
      const problems = await ruleProblems(svc, { ...c, rules: { ...c.rules, minSquad: undefined, maxSquad: undefined } }, teamId, addIds, deps);
      if (problems.length) throw new ActionError(409, `${c.name}: ${problems.slice(0, 4).join(' ')}`);
    }
  }
}

// --- progression --------------------------------------------------------------------------------------------------
/**
 * Moves qualifiers to the next level, as the competition's progression says: the top N of the table (a league or
 * group stage) or the finalists of a knockout, or teams the organiser picks. Qualifiers are entered straight in.
 */
export async function progressQualifiers(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ competitionId: z.string().uuid(), teamIds: z.array(z.string().uuid()).max(16).optional() }).parse(raw);
  const { data } = await svc.from('competitions').select('id,name,organiser_id,season_id,league_id,format,progression,points_win,points_draw,points_loss,points_extra,tiebreak_order').eq('id', input.competitionId).maybeSingle();
  const c = data as { id: string; name: string; organiser_id: string; season_id: string | null; league_id?: string | null; format: string; progression: z.infer<typeof progressionSchema> | null; points_win?: number | null; points_draw?: number | null; points_loss?: number | null; tiebreak_order?: string[] | null } | null;
  if (!c) throw new ActionError(404, 'Competition not found.');
  if (c.organiser_id !== userId && (await leagueRole(svc, c.league_id, userId)) !== 'organiser') {
    if (!c.season_id) throw new ActionError(403, 'Only the organiser can move qualifiers on.');
    await requireSeasonStaff(svc, c.season_id, userId);
  }
  if (!c.progression) throw new ActionError(409, 'Set where qualifiers go first.');
  const { data: fx } = await svc.from('fixtures').select('home_team_id,away_team_id,home_score,away_score,status,stage,round,winner_team_id').eq('competition_id', c.id);
  const fixtures = (fx ?? []) as (ScoredFixture & { stage: string; round: number | null; winner_team_id: string | null })[];
  let teams: string[];
  if (c.progression.mode === 'manual' || input.teamIds?.length) {
    teams = input.teamIds ?? [];
    if (!teams.length) throw new ActionError(400, 'Pick the teams that go through.');
  } else {
    const n = c.progression.topN ?? 1;
    const knockout = fixtures.filter((f) => f.stage === 'knockout');
    if (knockout.length) {
      const lastRound = Math.max(...knockout.map((f) => f.round ?? 0));
      const final = knockout.find((f) => (f.round ?? 0) === lastRound);
      if (!final || final.status !== 'finished') throw new ActionError(409, 'Finish the final first.');
      const winner = final.winner_team_id ?? ((final.home_score ?? 0) > (final.away_score ?? 0) ? final.home_team_id : final.away_team_id);
      const runnerUp = winner === final.home_team_id ? final.away_team_id : final.home_team_id;
      teams = [winner, runnerUp].filter((x): x is string => !!x).slice(0, n);
    } else {
      const league = fixtures.filter((f) => f.stage !== 'knockout');
      if (!league.length || league.some((f) => f.status !== 'finished' && f.status !== 'cancelled')) throw new ActionError(409, 'Finish every match first.');
      const { data: ents } = await svc.from('competition_entries').select('team_id,status').eq('competition_id', c.id);
      const ids = ((ents ?? []) as { team_id: string; status: string }[]).filter((e) => e.status === 'approved').map((e) => e.team_id);
      teams = leagueTable(ids, league, pointsRuleOf(c), c.tiebreak_order ?? null, await adjustmentsOf(svc, c.id)).slice(0, n).map((r) => r.teamId);
    }
  }
  const target = c.progression.toCompetitionId;
  const { data: already } = await svc.from('competition_entries').select('team_id').eq('competition_id', target);
  const have = new Set(((already ?? []) as { team_id: string }[]).map((e) => e.team_id));
  const now = new Date().toISOString();
  const added = teams.filter((t) => !have.has(t));
  if (added.length) {
    await svc.from('competition_entries').insert(added.map((t) => ({ competition_id: target, team_id: t, status: 'approved', created_at: now, decided_at: now })));
  }
  const { data: leaders } = added.length ? await svc.from('team_members').select('user_id').in('team_id', added).in('role', ['owner', 'captain']) : { data: [] };
  const { data: tgt } = await svc.from('competitions').select('name').eq('id', target).maybeSingle();
  await notifyUsers(((leaders ?? []) as { user_id: string }[]).map((l) => l.user_id), 'qualified', { competitionId: target, name: (tgt as { name?: string } | null)?.name ?? '', from: c.name });
  return { qualified: added.length, teams: added };
}

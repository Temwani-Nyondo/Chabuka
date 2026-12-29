import { addDaysYmd, instantIn, zoneOr } from '@chabuka/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { packLine, packPoints, raceSettingsSchema, venueTime } from '@chabuka/shared';
import { notifyUsers } from './actions.js';

// Race reminders (race kit, phase 5), run by an hourly scheduled job (every window below is at least an hour long). Confirmed runners with a Chabuka account get, once each:
// - the evening before race-pack collection (from 18:00 Lusaka time until collection opens),
// - the evening before the race (gates, their start time, the late-start rule),
// - in the hour before the gates open.
// Times are Lusaka time (UTC+2), the same as everywhere else in Chabuka.

type Kind = 'pack_eve' | 'race_eve' | 'gates_soon';
const at = (ymd: string, hm: string, zone: string) => instantIn(ymd, hm, zone);
const dayBefore = (ymd: string) => addDaysYmd(ymd, -1);

/** Which reminders are due right now for this race, with the window each is due in. */
export function dueReminders(
  race: { starts_on: string; settings: ReturnType<typeof raceSettingsSchema.parse>; time_zone?: string | null },
  firstStart: Date | null,
  now: Date,
): Kind[] {
  const s = race.settings;
  const zone = zoneOr(race.time_zone);
  const out: Kind[] = [];
  const pack = packPoints(s)[0];
  if (pack) {
    const from = at(dayBefore(pack.date), '18:00', zone);
    const until = at(pack.date, pack.from, zone);
    if (now >= from && now < until) out.push('pack_eve');
  }
  const gates = s.gatesOpenAt ? at(race.starts_on, s.gatesOpenAt, zone) : null;
  const raceStart = gates ?? firstStart;
  if (raceStart) {
    if (now >= at(dayBefore(race.starts_on), '18:00', zone) && now < new Date(raceStart.getTime() - 3 * 3600_000)) out.push('race_eve');
  }
  if (gates && now >= new Date(gates.getTime() - 3600_000) && now < gates) out.push('gates_soon');
  return out;
}

export async function runRaceReminders(svc: SupabaseClient, deps: { now?: Date } = {}) {
  const now = deps.now ?? new Date();
  const soon = new Date(now.getTime() + 8 * 86_400_000).toISOString().slice(0, 10);
  const today = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const { data: races } = await svc.from('competitions').select('id,name,status,starts_on,race_settings,kind,time_zone').eq('kind', 'race').gte('starts_on', today).lte('starts_on', soon);
  let sent = 0;
  for (const r of (races ?? []) as { id: string; name: string; status: string; starts_on: string; race_settings: unknown; time_zone?: string | null }[]) {
    if (r.status === 'cancelled' || r.status === 'finished') continue;
    const settings = raceSettingsSchema.parse(r.race_settings ?? {});
    const { data: dists } = await svc.from('race_distances').select('id,name,starts_at').eq('competition_id', r.id);
    const distances = (dists ?? []) as { id: string; name: string; starts_at: string }[];
    const first = distances.length ? new Date(Math.min(...distances.map((d) => new Date(d.starts_at).getTime()))) : null;
    const due = dueReminders({ starts_on: r.starts_on, settings, time_zone: r.time_zone }, first, now);
    if (!due.length) continue;
    const { data: entries } = await svc.from('race_entries').select('id,user_id,distance_id,status,runner_name').eq('competition_id', r.id).eq('status', 'confirmed');
    const list = ((entries ?? []) as { id: string; user_id: string | null; distance_id: string; runner_name: string }[]).filter((e) => e.user_id);
    if (!list.length) continue;
    const { data: done } = await svc.from('race_reminders_sent').select('entry_id,kind').in('entry_id', list.map((e) => e.id));
    const already = new Set(((done ?? []) as { entry_id: string; kind: string }[]).map((d) => `${d.entry_id}:${d.kind}`));
    for (const kind of due) {
      for (const e of list) {
        if (already.has(`${e.id}:${kind}`)) continue;
        // Claim it first, so two runs at once never send twice.
        const { error } = await svc.from('race_reminders_sent').insert({ entry_id: e.id, kind, sent_at: now.toISOString() });
        if (error) continue;
        const d = distances.find((x) => x.id === e.distance_id);
        const body =
          kind === 'pack_eve'
            ? `Race-pack collection: ${packLine(settings, zoneOr(r.time_zone)) ?? ''}`
            : kind === 'race_eve'
              ? [settings.gatesOpenAt ? `Gates open at ${settings.gatesOpenAt}.` : null, d ? `${e.runner_name}, the ${d.name} starts at ${venueTime(d.starts_at, zoneOr(r.time_zone))}.` : null, settings.lateStartMinutes ? `No joining after ${settings.lateStartMinutes} minutes.` : null].filter(Boolean).join(' ')
              : `Gates open soon, at ${settings.gatesOpenAt}.${d ? ` The ${d.name} starts at ${venueTime(d.starts_at, zoneOr(r.time_zone))}.` : ''}`;
        await notifyUsers([e.user_id], 'race_reminder', { competitionId: r.id, title: r.name, kind, body });
        sent++;
      }
    }
  }
  return { sent };
}

import type { SupabaseClient } from '@supabase/supabase-js';
import { GoogleAuth } from 'google-auth-library';
import { describeNote, setNoteTimeZone, zoneOr } from '@chabuka/shared';
import { z } from 'zod';
import { ActionError } from './actions.js';

// Push notifications to the Chabuka app. Phones register a device token (register); when a notification is written,
// notifyUsers hands the same rows to sendPush, which sends the ones worth interrupting someone for through Firebase
// Cloud Messaging. Everything here is best effort: a push that fails never fails the action that caused it.

const registerSchema = z.object({
  token: z.string().min(20).max(4096),
  platform: z.enum(['android', 'ios']).default('android'),
  appVersion: z.string().max(40).nullable().optional(),
});
const tokenSchema = z.object({ token: z.string().min(20).max(4096) });
const enabledSchema = z.object({ enabled: z.boolean() });

/** The notification types worth a buzz on a phone. The rest stay in the bell list. */
export const PUSH_TYPES = new Set([
  'match_called',
  'lineup_in',
  'move_asked',
  'next_opponent',
  'pool_result_to_confirm',
  'pool_result_disputed',
  'pool_challenge',
  'game_invite',
  'game_cancelled',
  'game_postponed',
  'game_result',
  'game_result_corrected',
  'game_needs_result',
  'late_taps',
  'entry_refund_due',
  'fee_paid_twice',
  'sale_cancelled',
  'entry_payment_late',
  'player_left',
  'lineup_published',
  'team_join_request',
  'circle_team_invite',
  'safeguarding_concern',
  'pupil_waiting',
  'pupil_answered',
  'org_team_asked',
  'org_team_joined',
  'org_team_left',
  'team_join_answered',
  'org_join_request',
  'org_join_approved',
  'booking_answered',
  'booking_moved',
  'booking_cancelled_by_venue',
  'team_booking',
  'team_challenged',
  'booking_game_unvenued',
  'booking_cancelled_by_player',
  'challenge_accepted',
  'challenge_time_proposed',
  'booking_requested',
  'space_booking_requested',
  'scoreboard_appointed',
  'timekeeper_appointed',
  'season_decision',
  'invite_joined',
  'entry_received',
  'race_reminder',
  // Followers chose these; captains and organisers need them.
  'follow_kickoff',
  'result_posted',
  'league_weekly',
  'result_to_confirm',
  'team_claim_requested',
  'team_claim_answered',
]);

export async function registerDevice(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = registerSchema.parse(raw);
  const { error } = await svc
    .from('device_tokens')
    .upsert({ token: input.token, user_id: userId, platform: input.platform, app_version: input.appVersion ?? null, last_seen: new Date().toISOString() }, { onConflict: 'token' });
  if (error) throw new ActionError(500, 'Could not register this phone.');
  return { state: 'registered' };
}

export async function unregisterDevice(svc: SupabaseClient, userId: string, raw: unknown) {
  const { token } = tokenSchema.parse(raw);
  await svc.from('device_tokens').delete().eq('token', token).eq('user_id', userId);
  return { state: 'removed' };
}

export async function setPushEnabled(svc: SupabaseClient, userId: string, raw: unknown) {
  const { enabled } = enabledSchema.parse(raw);
  const { error } = await svc.from('profiles').update({ push_enabled: enabled }).eq('id', userId);
  if (error) throw new ActionError(500, 'Could not save that.');
  return { enabled };
}

export async function pushState(svc: SupabaseClient, userId: string) {
  const [{ data: p }, { data: t }] = await Promise.all([
    svc.from('profiles').select('push_enabled').eq('id', userId).maybeSingle(),
    svc.from('device_tokens').select('token').eq('user_id', userId),
  ]);
  return { enabled: (p as { push_enabled?: boolean } | null)?.push_enabled !== false, devices: ((t ?? []) as unknown[]).length };
}

export interface PushRow {
  user_id: string;
  type: string;
  payload: Record<string, unknown>;
}
export interface PushDeps {
  /** Sends one message; returns 'ok', 'dead' (the token is gone, remove it) or 'failed'. Tests replace this. */
  send?: (token: string, message: { title: string; body: string; link: string | null; type: string }) => Promise<'ok' | 'dead' | 'failed'>;
}

let auth: GoogleAuth | null = null;
async function fcmSend(token: string, m: { title: string; body: string; link: string | null; type: string }): Promise<'ok' | 'dead' | 'failed'> {
  auth ??= new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/firebase.messaging'] });
  const projectId = process.env['FCM_PROJECT_ID'] || (await auth.getProjectId());
  const client = await auth.getClient();
  const access = (await client.getAccessToken()).token;
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      message: {
        token,
        notification: { title: m.title.slice(0, 120), body: m.body.slice(0, 240) },
        data: { type: m.type, ...(m.link ? { link: m.link } : {}) },
        android: { priority: 'HIGH', notification: { channel_id: 'default' } },
      },
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (res.ok) return 'ok';
  if (res.status === 404 || res.status === 400) {
    const body = (await res.text().catch(() => '')) as string;
    if (/UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT/.test(body)) return 'dead';
  }
  return 'failed';
}

/** Send a push for each row that deserves one. Never throws. Returns how many were sent. */
export async function sendPush(svc: SupabaseClient, rows: PushRow[], deps: PushDeps = {}): Promise<number> {
  try {
    const wanted = rows.filter((r) => PUSH_TYPES.has(r.type));
    if (wanted.length === 0) return 0;
    const ids = [...new Set(wanted.map((r) => r.user_id))];
    const [{ data: tokens }, { data: prefs }] = await Promise.all([
      svc.from('device_tokens').select('token,user_id').in('user_id', ids),
      svc.from('profiles').select('id,push_enabled,time_zone').in('id', ids),
    ]);
    const off = new Set(((prefs ?? []) as { id: string; push_enabled: boolean | null }[]).filter((p) => p.push_enabled === false).map((p) => p.id));
    const byUser = new Map<string, string[]>();
    for (const t of (tokens ?? []) as { token: string; user_id: string }[]) {
      if (off.has(t.user_id)) continue;
      byUser.set(t.user_id, [...(byUser.get(t.user_id) ?? []), t.token]);
    }
    const send = deps.send ?? fcmSend;
    const zones = new Map(((prefs ?? []) as { id: string; time_zone?: string | null }[]).map((p) => [p.id, zoneOr(p.time_zone)]));
    let sent = 0;
    const dead: string[] = [];
    for (const r of wanted) {
      const devices = byUser.get(r.user_id);
      if (!devices?.length) continue;
      // Times in a note read on the reader's own clock.
      setNoteTimeZone(zones.get(r.user_id) ?? zoneOr(null));
      const d = describeNote({ id: '', type: r.type, payload: r.payload, created_at: new Date().toISOString(), read_at: null });
      for (const token of devices) {
        const out = await send(token, { title: d.title, body: d.body, link: d.href, type: r.type }).catch(() => 'failed' as const);
        if (out === 'ok') sent += 1;
        else if (out === 'dead') dead.push(token);
      }
    }
    if (dead.length > 0) await svc.from('device_tokens').delete().in('token', dead);
    return sent;
  } catch (err) {
    console.error('push failed', err instanceof Error ? err.message : 'unknown');
    return 0;
  }
}

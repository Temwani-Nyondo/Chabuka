import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

// Reminders a person can clear or snooze ("Add the result" for a past game, and the other "Needs you" cards). Kept on
// the server so every device agrees. Clearing a reminder never changes the game: the result can still be added later.

const KINDS = ['result', 'confirm', 'dispute', 'entries', 'challenge'] as const;

export async function dismissPrompt(svc: SupabaseClient, userId: string, raw: unknown, deps: { now?: Date } = {}) {
  const input = z.object({ kind: z.enum(KINDS), targetId: z.string().min(1).max(80), days: z.number().int().min(1).max(90).optional() }).parse(raw);
  const now = deps.now ?? new Date();
  const until = input.days ? new Date(now.getTime() + input.days * 86_400_000).toISOString() : null;
  await svc.from('prompt_dismissals').upsert({ user_id: userId, kind: input.kind, target_id: input.targetId, until, created_at: now.toISOString() }, { onConflict: 'user_id,kind,target_id' });
  return { state: until ? 'snoozed' : 'cleared', until };
}

/** Clears every reminder of the given kinds that is showing now. */
export async function clearPrompts(svc: SupabaseClient, userId: string, raw: unknown, deps: { now?: Date } = {}) {
  const input = z.object({ items: z.array(z.object({ kind: z.enum(KINDS), targetId: z.string().min(1).max(80) })).min(1).max(100) }).parse(raw);
  const now = (deps.now ?? new Date()).toISOString();
  await svc.from('prompt_dismissals').upsert(
    input.items.map((i) => ({ user_id: userId, kind: i.kind, target_id: i.targetId, until: null, created_at: now })),
    { onConflict: 'user_id,kind,target_id' },
  );
  return { cleared: input.items.length };
}

/** Which reminders are hidden right now: cleared for good, or snoozed until a time still ahead. */
export async function hiddenPrompts(svc: SupabaseClient, userId: string, deps: { now?: Date } = {}): Promise<Set<string>> {
  const now = (deps.now ?? new Date()).getTime();
  const { data } = await svc.from('prompt_dismissals').select('kind,target_id,until').eq('user_id', userId);
  return new Set(
    ((data ?? []) as { kind: string; target_id: string; until: string | null }[])
      .filter((r) => !r.until || new Date(r.until).getTime() > now)
      .map((r) => `${r.kind}:${r.target_id}`),
  );
}

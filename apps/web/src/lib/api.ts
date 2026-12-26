import type {
  ActionName,
  ActionResult,
  CreateInviteLinkInput,
  CreateMatchInput,
  InvitePreview,
  HistoryLine,
  NeedsItem,
  NoteNow,
  OnboardingProgress,
  CreateTeamInput,
  PostChallengeInput,
  RemoveMemberInput,
  SetAvailabilityInput,
  SetGameTypesInput,
  SetPositionInput,
  SetRoleInput,
  UpdateTeamInput,
  UpdateMatchInput,
} from '@chabuka/shared';
import { saveFile } from './saveFile';

// One action layer: every write goes through POST /api/actions/:name with
// the signed-in user's token, so the API runs it as that user under RLS.
export const API_BASE =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ??
  // Unset in a production build means "same site" (Firebase Hosting sends /api to the API service). Only local
  // development falls back to the local API: a production build once shipped pointing at localhost because the
  // variable had been left unset.
  (import.meta.env.DEV ? 'http://localhost:3001' : '');

/** Where Gaffer's streamed replies go: the API service itself (VITE_GAFFER_STREAM_URL), so they arrive word by word. */
const GAFFER_STREAM_BASE = (import.meta.env.VITE_GAFFER_STREAM_URL as string | undefined)?.replace(/\/$/, '') || API_BASE;

export async function runAction<T = ActionResult>(
  name: ActionName,
  body: unknown,
  accessToken: string,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/actions/${name}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the Chabuka server. Is the API running?');
  }
  const data = (await res.json().catch(() => null)) as
    | (T & { error?: string })
    | { error?: string }
    | null;
  if (!res.ok) {
    throw new Error(data?.error ?? 'Something went wrong. Try again.');
  }
  return data as T;
}

export interface GafferTurn {
  reply: string;
  actionsTaken: { name: string; ok: boolean; detail?: string }[];
  provider: string;
  // Onboarding mode only: what the card holds after this turn.
  progress?: OnboardingProgress;
}

export interface AgentTokenRow {
  id: string;
  label: string;
  created_at: string;
  revoked_at: string | null;
}

async function agentTokenFetch<T>(path: string, method: string, accessToken: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error('Could not reach the Chabuka server. Is the API running?');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) {
    throw new Error(data?.error ?? 'Something went wrong. Try again.');
  }
  return data as T;
}

export async function transcribeVoiceNote(audioDataUrl: string, accessToken: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/helper/transcribe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ audio: audioDataUrl }),
    });
  } catch {
    throw new Error('Could not reach the Chabuka server. Is the API running?');
  }
  const data = (await res.json().catch(() => null)) as { text?: string; error?: string } | null;
  if (!res.ok) throw new Error(data?.error ?? 'Transcription failed. Try again.');
  return data?.text ?? '';
}

export function mintAgentToken(label: string, accessToken: string): Promise<{ token: string; note: string }> {
  return agentTokenFetch('/api/agent-tokens', 'POST', accessToken, { label });
}

export function fetchAgentTokens(accessToken: string): Promise<AgentTokenRow[]> {
  return agentTokenFetch('/api/agent-tokens', 'GET', accessToken);
}

export function revokeAgentToken(tokenId: string, accessToken: string): Promise<unknown> {
  return agentTokenFetch(`/api/agent-tokens/${tokenId}`, 'DELETE', accessToken);
}

export async function downloadMatchIcs(matchId: string, accessToken: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/calendar/${matchId}.ics`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
  } catch {
    throw new Error('Could not reach the Chabuka server. Is the API running?');
  }
  if (!res.ok) throw new Error('Could not build the calendar file. Try again.');
  const blob = await res.blob();
  await saveFile(`chabuka-${matchId}.ics`, blob, 'text/calendar');
}

// Gaffer chats through the internal helper endpoint (path kept);
// only the external name is Gaffer.
const GAFFER_TIMEOUT_MS = 120_000;

export async function askGaffer(
  message: string,
  history: { role: 'user' | 'assistant'; content: string }[],
  accessToken: string,
  images: string[] = [],
  signal?: AbortSignal,
  opts?: { mode?: 'general' | 'onboarding' },
): Promise<GafferTurn> {
  // The caller's cancel signal and a hard timeout both stop the request.
  const timeout = AbortSignal.timeout(GAFFER_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/helper`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ message, history, images, ...(opts?.mode ? { mode: opts.mode } : {}) }),
      signal: combined,
    });
  } catch (err) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (timeout.aborted) throw new Error('Gaffer took too long. Try again.');
    throw new Error('Could not reach the Chabuka server. Is the API running?');
  }
  const data = (await res.json().catch(() => null)) as (GafferTurn & { error?: string }) | null;
  if (!res.ok) {
    throw new Error(data?.error ?? 'Something went wrong. Try again.');
  }
  return data as GafferTurn;
}

// Same turn as askGaffer, but the reply arrives as it is written: onDelta gets each
// piece of text, onRetract says the text so far became actions and should be
// removed. Resolves with the whole turn. An older server without the stream route
// (404) is answered through askGaffer, with the reply delivered in one piece.
export async function askGafferStream(
  message: string,
  history: { role: 'user' | 'assistant'; content: string }[],
  accessToken: string,
  images: string[],
  signal: AbortSignal | undefined,
  opts: {
    mode?: 'general' | 'onboarding';
    onDelta: (text: string) => void;
    onRetract: () => void;
    // The line Gaffer wrote before a lookup ("Let me check your week."), to show while it works.
    onStatus?: (text: string) => void;
  },
): Promise<GafferTurn> {
  const timeout = AbortSignal.timeout(GAFFER_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const page = /^\/(orgs|leagues|venues|teams|competitions|seasons)\/[0-9a-f-]{36}(\/manage)?$/i.test(window.location.pathname) ? window.location.pathname : null;
  const send = (base: string) =>
    fetch(`${base}/api/helper/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ message, history, images, ...(opts.mode ? { mode: opts.mode } : {}), ...(page ? { page } : {}) }),
      signal: combined,
    });
  let res: Response;
  try {
    // Straight to the API service when it is configured: Firebase Hosting (our own domain) holds a streamed reply
    // back until it is complete, so through it the words all arrive at the end. If the direct route fails
    // (network, blocked), the same request goes through our domain instead.
    res = await send(GAFFER_STREAM_BASE).catch((err) => {
      if (GAFFER_STREAM_BASE === API_BASE || signal?.aborted || timeout.aborted) throw err;
      return send(API_BASE);
    });
  } catch {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (timeout.aborted) throw new Error('Gaffer took too long. Try again.');
    throw new Error('Could not reach the Chabuka server. Is the API running?');
  }
  if (res.status === 404 || !res.body) {
    const turn = await askGaffer(message, history, accessToken, images, signal, opts.mode ? { mode: opts.mode } : undefined);
    opts.onDelta(turn.reply);
    return turn;
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? 'Something went wrong. Try again.');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let turn: GafferTurn | null = null;
  const handle = (block: string) => {
    let event = 'message';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (!data) return;
    let payload: unknown;
    try {
      payload = JSON.parse(data);
    } catch {
      return;
    }
    const body = (payload ?? {}) as { text?: string; error?: string } & Partial<GafferTurn>;
    if (event === 'delta' && typeof body.text === 'string') opts.onDelta(body.text);
    else if (event === 'retract') opts.onRetract();
    else if (event === 'status' && typeof body.text === 'string') opts.onStatus?.(body.text);
    else if (event === 'done') turn = body as GafferTurn;
    else if (event === 'error') throw new Error(body.error ?? 'Something went wrong. Try again.');
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut = buffer.indexOf('\n\n');
      while (cut !== -1) {
        handle(buffer.slice(0, cut));
        buffer = buffer.slice(cut + 2);
        cut = buffer.indexOf('\n\n');
      }
    }
  } catch (err) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (timeout.aborted) throw new Error('Gaffer took too long. Try again.');
    throw err instanceof Error ? err : new Error('Gaffer was cut off. Try again.');
  }
  if (!turn) throw new Error('Gaffer was cut off. Try again.');
  return turn;
}

export function createMatchAction(
  input: CreateMatchInput,
  accessToken: string,
): Promise<ActionResult & { matchId: string }> {
  return runAction<ActionResult & { matchId: string }>('create_match', input, accessToken);
}

export function joinMatchAction(matchId: string, accessToken: string): Promise<ActionResult> {
  return runAction<ActionResult>('join_match', { matchId }, accessToken);
}

export function withdrawMatchAction(matchId: string, accessToken: string): Promise<ActionResult> {
  return runAction<ActionResult>('withdraw_match', { matchId }, accessToken);
}

// Organiser: edit, move, cancel or close out a game.
export function updateMatchAction(input: UpdateMatchInput, accessToken: string): Promise<unknown> {
  return runAction('update_match', input, accessToken);
}

// Organiser: final score; closes the game out once it has kicked off.
export function reportScoreAction(
  input: { matchId: string; homeScore: number; awayScore: number; replace?: boolean; endBoard?: boolean },
  accessToken: string,
): Promise<unknown> {
  return runAction('report_score', input, accessToken);
}

export function createTeamAction(input: CreateTeamInput, accessToken: string): Promise<unknown> {
  return runAction('create_team', input, accessToken);
}

export function updateTeamAction(input: UpdateTeamInput, accessToken: string): Promise<unknown> {
  return runAction('update_team', input, accessToken);
}

export function deleteTeamAction(teamId: string, accessToken: string): Promise<unknown> {
  return runAction('delete_team', { teamId }, accessToken);
}

export function removeMemberAction(
  input: RemoveMemberInput,
  accessToken: string,
): Promise<unknown> {
  return runAction('remove_member', input, accessToken);
}

export function setRoleAction(input: SetRoleInput, accessToken: string): Promise<unknown> {
  return runAction('set_role', input, accessToken);
}

export function setPositionAction(input: SetPositionInput, accessToken: string): Promise<unknown> {
  return runAction('set_position', input, accessToken);
}

export function createInviteLinkAction(
  input: CreateInviteLinkInput,
  accessToken: string,
): Promise<{ invite: { code: string; team_id: string | null; expires_at: string | null } }> {
  return runAction('create_invite_link', input, accessToken);
}

export interface ClaimInviteResult {
  state: string;
  teamId: string | null;
  matchId?: string | null;
  circleId?: string | null;
  /** 'joined', 'already_joined', 'already_organiser' when a game link added (or found) them. */
  joined?: string | null;
  /** Why a game link couldn't add them (full, started, paid game...). */
  joinError?: string | null;
  /** A club link: the club they joined. */
  orgId?: string | null;
  /** A competition link ("enter your team") or a captain hand-over link: the competition. */
  competitionId?: string | null;
}

/** Where to go after claiming a link: the game, circle, team, club or competition it was for. */
export function afterClaimPath(out: ClaimInviteResult): { path: string; notice?: string } {
  const notice = out.joinError ?? undefined;
  if (out.circleId) return { path: `/circles/${out.circleId}`, notice };
  if (out.matchId) return { path: `/games/${out.matchId}`, notice };
  if (out.joined === 'captain' && out.teamId) return { path: `/teams/${out.teamId}`, notice: 'You are the captain now. Invite your players with the WhatsApp button.' };
  if (out.competitionId) return { path: `/competitions/${out.competitionId}/register`, notice };
  if (out.teamId) return { path: `/teams/${out.teamId}`, notice };
  if (out.orgId) return { path: `/o/${out.orgId}`, notice };
  return { path: '/today', notice };
}

export interface GroupLinkResult {
  code: string;
  url: string;
  text: string;
  uses: number;
}

/** One reusable link per person for a team, a club (optionally into one of its teams) or a competition. */
export function groupInviteLinkAction(input: { teamId?: string; orgId?: string; orgTeamId?: string; competitionId?: string }, accessToken: string): Promise<GroupLinkResult> {
  return runAction('group_invite_link', input, accessToken);
}

export function revokeTeamLinksAction(teamId: string, accessToken: string): Promise<unknown> {
  return runAction('revoke_team_links', { teamId }, accessToken);
}

export function addEntryTeamAction(input: { competitionId: string; name: string; area?: string }, accessToken: string): Promise<{ teamId: string; url: string; code: string }> {
  return runAction('add_entry_team', input, accessToken);
}

export function captainLinksAction(competitionId: string, accessToken: string): Promise<{ teams: { teamId: string; name: string; url: string; code: string }[] }> {
  return runAction('captain_links', { competitionId }, accessToken);
}

export function claimInviteLinkAction(code: string, accessToken: string): Promise<ClaimInviteResult> {
  return runAction('claim_invite_link', { code }, accessToken);
}

export interface ShareLinkResult {
  code: string;
  url: string;
  /** Ready-to-send message with the link in it. */
  text: string;
  matchId: string | null;
  uses: number;
}

/** A reusable link to one game, or (no matchId) the player's own "join Chabuka" link. Same link every time. */
export function shareLinkAction(matchId: string | null, accessToken: string): Promise<ShareLinkResult> {
  return runAction('share_link', matchId ? { matchId } : {}, accessToken);
}

export function inviteToMatchAction(
  input: { matchId: string; circleId?: string; teamId?: string },
  accessToken: string,
): Promise<{ state: string; audience: string; recipients: number; url: string }> {
  return runAction('invite_to_match', input, accessToken);
}

/** What a share link shows before sign-in. Public: no token. */
export async function fetchInvitePreview(code: string): Promise<InvitePreview> {
  const res = await fetch(`${API_BASE}/api/public/invite/${encodeURIComponent(code)}`);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? 'Could not open this invite.');
  }
  return (await res.json()) as InvitePreview;
}

export function revokeInviteLinkAction(code: string, accessToken: string): Promise<unknown> {
  return runAction('revoke_invite_link', { code }, accessToken);
}

export function setAvailabilityAction(input: SetAvailabilityInput, accessToken: string): Promise<unknown> {
  return runAction('set_availability', input, accessToken);
}

export function setGameTypesAction(input: SetGameTypesInput, accessToken: string): Promise<unknown> {
  return runAction('set_game_types', input, accessToken);
}

export function postChallengeAction(input: PostChallengeInput, accessToken: string): Promise<unknown> {
  return runAction('post_challenge', input, accessToken);
}

export function acceptChallengeAction(
  body: { challengeId: string; opponentTeamId: string; startsAt?: string },
  accessToken: string,
): Promise<unknown> {
  return runAction('accept_challenge', body, accessToken);
}

export function declineChallengeAction(challengeId: string, accessToken: string): Promise<unknown> {
  return runAction('decline_challenge', { challengeId }, accessToken);
}

export function createVenueAction(input: unknown, accessToken: string): Promise<unknown> {
  return runAction('create_venue', input, accessToken);
}

export function createVenueSlotAction(input: unknown, accessToken: string): Promise<unknown> {
  return runAction('create_venue_slot', input, accessToken);
}

export function updateVenueAction(input: unknown, accessToken: string): Promise<unknown> {
  return runAction('update_venue', input, accessToken);
}

export function updateVenueSlotAction(input: unknown, accessToken: string): Promise<unknown> {
  return runAction('update_venue_slot', input, accessToken);
}

export function deleteVenueSlotAction(slotId: string, accessToken: string): Promise<unknown> {
  return runAction('delete_venue_slot', { slotId }, accessToken);
}

export function claimVenueAction(venueId: string, message: string, accessToken: string): Promise<unknown> {
  return runAction('claim_venue', { venueId, message }, accessToken);
}

export function requestBookingAction(input: unknown, accessToken: string): Promise<unknown> {
  return runAction('request_booking', input, accessToken);
}

export function respondBookingAction(
  body: { bookingId: string; decision: 'confirm' | 'decline' },
  accessToken: string,
): Promise<unknown> {
  return runAction('respond_booking', body, accessToken);
}

export function cancelBookingAction(bookingId: string, accessToken: string): Promise<unknown> {
  return runAction('cancel_booking', { bookingId }, accessToken);
}

export function checkInTicketAction(ticketId: string, accessToken: string): Promise<unknown> {
  return runAction('check_in_ticket', { ticketId }, accessToken);
}

export function createCompetitionAction(input: unknown, accessToken: string): Promise<unknown> {
  return runAction('create_competition', input, accessToken);
}

export function registerEntryAction(
  body: { competitionId: string; teamId: string },
  accessToken: string,
): Promise<unknown> {
  return runAction('register_entry', body, accessToken);
}

export function closeRegistrationAction(competitionId: string, accessToken: string): Promise<unknown> {
  return runAction('close_registration', { competitionId }, accessToken);
}

export function postResultAction(
  body: { fixtureId: string; homeScore: number; awayScore: number },
  accessToken: string,
): Promise<unknown> {
  return runAction('post_result', body, accessToken);
}

export function postAnnouncementAction(
  body: { competitionId: string; text: string },
  accessToken: string,
): Promise<unknown> {
  return runAction('post_announcement', body, accessToken);
}

export function followCompetitionAction(competitionId: string, accessToken: string): Promise<unknown> {
  return runAction('follow_competition', { competitionId }, accessToken);
}

export function createCircleAction(input: unknown, accessToken: string): Promise<unknown> {
  return runAction('create_circle', input, accessToken);
}

export function joinCircleAction(circleId: string, accessToken: string, ageConfirmed?: boolean): Promise<unknown> {
  return runAction('join_circle', { circleId, ...(ageConfirmed ? { ageConfirmed: true } : {}) }, accessToken);
}

export function leaveCircleAction(circleId: string, accessToken: string): Promise<unknown> {
  return runAction('leave_circle', { circleId }, accessToken);
}

export function updateCircleAction(input: unknown, accessToken: string): Promise<unknown> {
  return runAction('update_circle', input, accessToken);
}

export function proposeTimeAction(
  body: { challengeId: string; opponentTeamId: string; proposedStartsAt: string },
  accessToken: string,
): Promise<unknown> {
  return runAction('propose_time', body, accessToken);
}

/** Everything waiting on this person, most urgent first, worked out by the server from what is true now. */
export async function fetchNeedsYou(token: string): Promise<NeedsItem[]> {
  return (await agentTokenFetch<{ items: NeedsItem[] }>('/api/my/needs-you', 'GET', token)).items;
}

/** What has become of the things these notifications were about. */
export async function fetchNotesNow(token: string, ids: string[]): Promise<Record<string, NoteNow>> {
  if (!ids.length) return {};
  return (await agentTokenFetch<{ now: Record<string, NoteNow> }>('/api/notifications/now', 'POST', token, { ids: ids.slice(0, 100) })).now;
}

export async function fetchGameHistory(token: string, kind: 'match' | 'fixture', id: string): Promise<HistoryLine[]> {
  return (await agentTokenFetch<{ lines: HistoryLine[] }>(`/api/games/${kind}/${id}/history`, 'GET', token)).lines;
}

import './instrument.js';
import { timingSafeEqual } from 'node:crypto';
import * as Sentry from '@sentry/node';
import express from 'express';
import { z } from 'zod';
import { actionNameSchema } from '@chabuka/shared';
import { ActionError, runAction, toHttpError } from './actions.js';
import { runHelperTurn } from './helper.js';
import * as push from './push.js';
import * as courts from './courts.js';
import * as courtScoring from './courtScoring.js';
import { matchCentre, topPerformers } from './matchCentre.js';
import { tvChannels, tvView } from './tv.js';
import * as ties from './ties.js';
import * as leagues from './leagues.js';
import * as teamClaims from './teamClaims.js';
import * as orgGroups from './orgGroups.js';
import * as vb from './venueBooking.js';
import * as handshake from './venueHandshake.js';
import * as golf from './golf.js';
import * as golfDays from './golfDays.js';
import * as guardians from './guardians.js';
import * as orgs from './orgs.js';
import * as orgTeams from './orgTeams.js';
import * as adminTools from './adminTools.js';
import * as publicEvents from './publicEvents.js';
import * as spectators from './spectators.js';
import * as donations from './donations.js';
import * as sponsorship from './sponsorship.js';
import * as impact from './impact.js';
import * as eventVenue from './eventVenue.js';
import * as circleTools from './circles.js';
import * as invites from './invites.js';
import * as prompts from './prompts.js';
import * as pool from './pool.js';
import * as leagueImport from './leagueImport.js';
import * as poolNight from './poolNight.js';
import * as poolRankings from './poolRankings.js';
import * as seasons from './seasons.js';
import * as activities from './activities.js';
import * as schoolLife from './schoolLife.js';
import * as grounds from './grounds.js';
import * as alumni from './alumni.js';
import * as billing from './billing.js';
import * as stakes from './stakes.js';
import * as races from './races.js';
import { getBroadcastSetup } from './broadcast.js';
import { listScoreLinks, openScoreLink, scoreWrite } from './scoreLinks.js';
import { refusePast } from './pastDates.js';
import * as social from './social.js';
import * as records from './records.js';
import { transcribeVoice } from './model.js';
import { handleMcpRequest } from './mcp.js';
import { createAgentToken, listAgentTokens, revokeAgentToken } from './tokens.js';
import { createServiceClient, createUserClient } from './supabase.js';
import { gameHistory } from './gameHistory.js';
import { needsYou, notesNow } from './needsYou.js';
import {
  adminAddVenue,
  listClaims,
  listVenuesForReview,
  requireAdmin,
  reviewClaim,
  reviewVenue,
} from './venues.js';
import { adminAddVenueSchema, reviewClaimSchema, reviewVenueSchema } from '@chabuka/shared';
import {
  activityRules,
  waitappCalendar,
  claimTickets,
  completeLink,
  createTicketing,
  getLinkSummary,
  handleWebhook,
  refreshTicketing,
  removeLink,
  ticketingInputSchema,
  verifyWebhookSignature,
} from './waitapp.js';
import { completeOrganiserConnect, entityAccount, isOrganiserState, organiserStartSchema, removeEntityAccount, startOrganiserConnect } from './sellers.js';
import { buildIcs, formatEventLocation, googleCalendarUrl, matchSchema } from '@chabuka/shared';
import { loadServerEnv } from './env.js';
import { readLanding } from './landing.js';
import { readSportFeed } from './sportFeed.js';
import { bookSpace, bookSpaceSchema, getVenueAvailability, getVenueSpaces, listMySpaceBookings, setVenueCalendarLink } from './spaces.js';
import {
  addPlayerSchema,
  addScoreboardEvents,
  addScoreboardPlayer,
  appointOfficial,
  appointTimekeeper,
  createScoreboard,
  createScoreboardSchema,
  continueScoreboard,
  finishScoreboard,
  getControlScoreboard,
  getPublicScoreboard,
  lineupSchema,
  scoreboardForTarget,
  setLineup,
  setPlayerSide,
  undoLastEvent,
} from './scoreboard.js';
import {
  getAvailability,
  getLineups,
  getRuleBook,
  getTeamAdmin,
  remindAvailability,
  requestJoinTeam,
  respondAvailability,
  respondJoinRequest,
  saveLineup,
  saveRuleBook,
  setShirtNumber,
  transferOwnership,
  updateTeamSettings,
} from './teamAdmin.js';
import { cronAllowed, entriesForOrganiser, getSeries, isEventAdmin, topUpAllSeries } from './competitions.js';
import {
  availabilityResponseSchema,
  joinTeamSchema,
  respondJoinRequestSchema,
  saveLineupSchema,
  saveRuleBookSchema,
  setShirtNumberSchema,
  teamSettingsSchema,
  transferOwnershipSchema,
} from '@chabuka/shared';

// Load the repo-root .env when present (local dev); deployed hosts set real
// environment variables and this is a no-op there.
loadServerEnv();

const app = express();
const port = Number(process.env.PORT ?? 3001);

// The web app runs on a different origin in dev, so the action API answers
// CORS for the app origins only.
const appUrl = process.env.APP_URL;
const localhostOrigin = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
app.use((req, res, next) => {
  const origin = req.header('origin');
  if (origin && (origin === appUrl || localhostOrigin.test(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-court-token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

// Per-IP rate limit on /api (in-memory, one Render instance). Behind
// Cloudflare the real client IP is CF-Connecting-IP; Cloudflare's own WAF
// rules are the main defence, this is the backstop.
app.set('trust proxy', 1);
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 120;
const hits = new Map<string, { count: number; resetAt: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
}, RATE_WINDOW_MS).unref();
app.use('/api', (req, res, next) => {
  if (req.method === 'OPTIONS') {
    next();
    return;
  }
  const key = req.header('cf-connecting-ip') ?? req.ip ?? 'unknown';
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || entry.resetAt <= now) {
    hits.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    next();
    return;
  }
  entry.count += 1;
  if (entry.count > RATE_MAX) {
    res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
    res.status(429).json({ error: 'Too many requests. Slow down and try again shortly.' });
    return;
  }
  next();
});

// Model routes cost real money per call, so they get a much tighter
// per-user limit than the general per-IP one above.
const MODEL_RATE_MAX = 20;
const userHits = new Map<string, { count: number; resetAt: number }>();
function modelRateLimited(userId: string, res: express.Response): boolean {
  const now = Date.now();
  const entry = userHits.get(userId);
  if (!entry || entry.resetAt <= now) {
    userHits.set(userId, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return false;
  }
  entry.count += 1;
  if (entry.count <= MODEL_RATE_MAX) return false;
  res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
  res.status(429).json({ error: 'Slow down: too many Gaffer requests this minute. Try again shortly.' });
  return true;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of userHits) if (v.resetAt <= now) userHits.delete(k);
}, RATE_WINDOW_MS).unref();

// Voice notes arrive as base64 (~4/3 wire size), so this route is
// registered BEFORE the default-limit parser and parses its own body.
app.post('/api/helper/transcribe', express.json({ limit: '15mb' }), async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  if (modelRateLimited(userId, res)) return;
  try {
    const audio = typeof req.body?.audio === 'string' ? req.body.audio : '';
    const match = /^data:(audio\/[^;,]+(?:;[^;,=]+=[^;,]+)*);base64,([\s\S]+)$/.exec(audio);
    const payload = (match?.[2] ?? '').replace(/\s/g, '');
    if (!match || payload.length === 0 || payload.length > 12_000_000) {
      res.status(400).json({ error: 'Send a base64 audio data URL (max ~9 MB).' });
      return;
    }
    const mimeType = (match[1] ?? 'audio/webm').split(';')[0] ?? 'audio/webm';
    const audioBytes = Buffer.from(payload, 'base64');
    // Meta's transcribe endpoint only takes RIFF/WAVE (mono 16-bit PCM).
    // Gaffer page converts recordings to WAV before sending; anything
    // else is rejected here instead of failing obscurely upstream.
    const isWav =
      audioBytes.length > 12 &&
      audioBytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      audioBytes.subarray(8, 12).toString('ascii') === 'WAVE';
    if (!isWav) {
      res.status(400).json({ error: 'Voice note must be WAV audio. Record it again in the app and retry.' });
      return;
    }
    const text = await transcribeVoice({ audio: audioBytes, mimeType });
    res.json({ text });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Transcription failed.';
    if (message.includes('META_TRANSCRIBE_MODEL_ID')) {
      res.status(503).json({ error: 'Voice notes are not set up yet. The server is missing its transcription key.' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Transcription failed. Try again.' });
  }
});

// WaitApp -> Chabuka ticket notifications. The signature covers the exact raw
// bytes, so this route reads the body raw instead of through express.json.
app.post('/api/webhooks/waitapp', express.raw({ type: '*/*', limit: '100kb' }), async (req, res) => {
  try {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const result = await handleWebhook(createServiceClient(), raw, {
      timestamp: req.header('x-waitapp-timestamp') ?? '',
      signature: req.header('x-waitapp-signature') ?? '',
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    const { status, message } = toHttpError(err);
    if (status >= 500) console.error('waitapp webhook failed:', err);
    res.status(status).json({ error: message });
  }
});

// WaitApp -> Chabuka: a race or golf day entry made on WaitApp (waitappEntries.ts). Signed exactly like the webhook
// above, so only WaitApp's server can make guest entries.
app.post('/api/partner/waitapp/entries', express.raw({ type: '*/*', limit: '50kb' }), async (req, res) => {
  try {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    if (!verifyWebhookSignature(raw, req.header('x-waitapp-timestamp') ?? '', req.header('x-waitapp-signature') ?? '')) {
      res.status(401).json({ error: 'Bad signature.' });
      return;
    }
    const { guestEntry } = await import('./waitappEntries.js');
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      res.status(400).json({ error: 'Bad request.' });
      return;
    }
    res.json(await guestEntry(createServiceClient(), body));
  } catch (err) {
    sendError(res, err, 'waitapp entry');
  }
});

// Gaffer takes up to 3 attached photos (data URLs), well past the 100 KB
// default, so it parses its own larger body before the default parser runs.
app.use('/api/helper', express.json({ limit: '16mb' }));
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'chabuka-api' });
});

// One action layer: the web app, Gaffer and the MCP tools all land
// here. Writes run as the signed-in user so RLS enforces permissions.
app.post('/api/actions/:name', async (req, res) => {
  const parsedName = actionNameSchema.safeParse(req.params['name']);
  if (!parsedName.success) {
    res.status(404).json({ error: 'Unknown action.' });
    return;
  }
  const auth = req.header('authorization') ?? '';
  const token = /^Bearer\s+(.+)$/.exec(auth)?.[1];
  if (!token) {
    res.status(401).json({ error: 'Missing sign-in token.' });
    return;
  }
  try {
    const db = createUserClient(token);
    const { data, error } = await db.auth.getUser(token);
    if (error || !data.user) {
      res.status(401).json({ error: 'Invalid or expired sign-in.' });
      return;
    }
    const result = await runAction(db, data.user.id, parsedName.data, req.body ?? {});
    res.json(result);
  } catch (err) {
    const { status, message } = toHttpError(err);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: message });
  }
});

const helperBodySchema = z.object({
  message: z.string().min(1).max(2000),
  history: z
    // 'system' is deliberately not accepted: clients cannot write the rules.
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) }))
    .max(10)
    .optional(),
  // Optional attached photos as data URLs (jpeg/png/webp, max 3).
  images: z.array(z.string().max(5_000_000)).max(3).optional(),
  // 'onboarding' runs the first-time setup agent instead of the general Gaffer.
  mode: z.enum(['general', 'onboarding']).optional(),
  // The school, league, venue, team or competition page they have open, so "add a fixture" means that one.
  page: z.string().regex(/^\/(orgs|leagues|venues|teams|competitions|seasons)\/[0-9a-f-]{36}(\/manage)?$/i).optional(),
});

// "Ask Gaffer" in the web nav lands here. Same auth shape as the
// action layer; the model acts as the signed-in user via runAction.
// Public, read-only: the sport feed WaitApp's Discover shows (sportFeed.ts). Trimmed, no identities, cached briefly.
// What a share link shows before sign-in (invites.ts): the game or team, and the inviter's first name and photo.
app.get('/api/public/invite/:code', async (req, res) => {
  try {
    const { invitePreview } = await import('./invites.js');
    res.set('Cache-Control', 'no-store');
    res.json(await invitePreview(createServiceClient(), String(req.params['code'] ?? '')));
  } catch (err) {
    sendError(res, err, 'invite preview');
  }
});

// The entry form for a race or golf day, for WaitApp to show (waitappEntries.ts). Public: the event page shows it all.
app.get('/api/public/entry-form/:competitionId', async (req, res) => {
  try {
    const { entryForm } = await import('./waitappEntries.js');
    res.set('Cache-Control', 'no-store');
    res.json(await entryForm(createServiceClient(), String(req.params['competitionId'] ?? '')));
  } catch (err) {
    sendError(res, err, 'entry form');
  }
});

app.get('/api/public/sport-feed', async (req, res) => {
  const num = (v: unknown) => (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const sport = typeof req.query['sport'] === 'string' ? req.query['sport'].slice(0, 40) : undefined;
  try {
    const feed = await readSportFeed(createServiceClient(), {
      sport,
      lat: num(req.query['lat']),
      lng: num(req.query['lng']),
      days: num(req.query['days']) ?? 14,
    });
    res.set('Cache-Control', 'public, max-age=120');
    res.json(feed);
  } catch (err) {
    console.error('sport feed read failed:', err);
    res.status(500).json({ error: 'Could not load the sport feed.' });
  }
});

// Booking without signing up (guestBookings.ts). The email link is what proves who the guest is.
const guestRoute = (path: string, label: string, run: (m: typeof import('./guestBookings.js'), req: express.Request) => Promise<unknown>, method: 'get' | 'post' = 'post') =>
  app[method](path, async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(await import('./guestBookings.js'), req));
    } catch (err) {
      sendError(res, err, label);
    }
  });
guestRoute('/api/public/guest-bookings', 'guest booking', (m, req) => m.startGuestBooking(createServiceClient(), req.body, req.header('cf-connecting-ip') ?? req.ip ?? null));
guestRoute('/api/public/guest-bookings/:token', 'guest booking view', (m, req) => m.guestView(createServiceClient(), String(req.params['token'])), 'get');
guestRoute('/api/public/guest-bookings/:token/cancel', 'guest booking cancel', (m, req) => m.cancelGuestBooking(createServiceClient(), String(req.params['token'])));

// WaitApp's coming sport events, shown beside Chabuka's games. Public on WaitApp already.
// WaitApp -> Chabuka: what a connected business shows here. Server to server only: it names connected WaitApp accounts.
app.get('/api/public/waitapp-page/:restaurantId', async (req, res) => {
  try {
    const { partnerSecret } = await import('./waitapp.js');
    const sent = Buffer.from(String(req.header('x-partner-secret') ?? ''));
    const secret = Buffer.from(partnerSecret());
    if (sent.length !== secret.length || !timingSafeEqual(sent, secret)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const { businessPage } = await import('./waitappPages.js');
    res.json({ page: await businessPage(createServiceClient(), String(req.params['restaurantId']).slice(0, 128)) });
  } catch (err) {
    sendError(res, err, 'waitapp page');
  }
});

// The WaitApp side of a circle or a club: coming dates there and the one follower number.
app.get('/api/public/waitapp-side/:kind/:id', async (req, res) => {
  const parsed = z.object({ kind: z.enum(['org', 'circle']), id: z.string().uuid() }).safeParse(req.params);
  if (!parsed.success) {
    res.status(404).json({ error: 'Not found.' });
    return;
  }
  try {
    const { waitappSide } = await import('./waitappPages.js');
    res.json({ side: await waitappSide(createServiceClient(), parsed.data.kind, parsed.data.id) });
  } catch (err) {
    sendError(res, err, 'waitapp side');
  }
});

app.get('/api/public/waitapp-calendar', async (_req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ events: await waitappCalendar() });
  } catch (err) {
    console.error('waitapp calendar failed:', err);
    res.json({ events: [] });
  }
});

// Public, read-only: upcoming open games and approved venues for the landing page.
app.get('/api/public/landing', async (_req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=60');
    res.json(await readLanding(createServiceClient()));
  } catch (err) {
    console.error('landing read failed:', err);
    res.status(500).json({ error: 'Could not load games right now.' });
  }
});

// The name a person gave when they signed up lives in their login account, not in their profile.
function signupNameOf(user: { user_metadata?: Record<string, unknown> | null }): string | undefined {
  const m = user.user_metadata ?? {};
  for (const k of ['name', 'full_name', 'display_name']) {
    const v = m[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
}

app.post('/api/helper', async (req, res) => {
  const auth = req.header('authorization') ?? '';
  const token = /^Bearer\s+(.+)$/.exec(auth)?.[1];
  if (!token) {
    res.status(401).json({ error: 'Missing sign-in token.' });
    return;
  }
  const parsed = helperBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the input and try again.' });
    return;
  }
  try {
    const db = createUserClient(token);
    const { data, error } = await db.auth.getUser(token);
    if (error || !data.user) {
      res.status(401).json({ error: 'Invalid or expired sign-in.' });
      return;
    }
    if (modelRateLimited(data.user.id, res)) return;
    const turn = await runHelperTurn({
      db,
      userId: data.user.id,
      message: parsed.data.message,
      history: parsed.data.history,
      images: parsed.data.images,
      mode: parsed.data.mode,
      page: parsed.data.page,
      signupName: signupNameOf(data.user),
    });
    res.json(turn);
  } catch (err) {
    const { status, message } = toHttpError(err);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: message });
  }
});

// Same turn as /api/helper, delivered as server-sent events so the reply can be
// shown and spoken while it is still being written. Events: `delta` {text},
// `retract` (take back the text of this round: it turned into actions), `status`
// {text} (the line Gaffer wrote before a lookup, to show while it works), `done`
// {the whole turn}, `error` {error}. Validation and sign-in failures happen before
// the stream opens and are ordinary JSON errors.
app.post('/api/helper/stream', async (req, res) => {
  const auth = req.header('authorization') ?? '';
  const token = /^Bearer\s+(.+)$/.exec(auth)?.[1];
  if (!token) {
    res.status(401).json({ error: 'Missing sign-in token.' });
    return;
  }
  const parsed = helperBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the input and try again.' });
    return;
  }
  let opened = false;
  let gone = false;
  res.on('close', () => {
    gone = true;
  });
  const send = (event: string, data: unknown) => {
    if (gone) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const open = () => {
    if (opened) return;
    opened = true;
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
  };
  try {
    const db = createUserClient(token);
    const { data, error } = await db.auth.getUser(token);
    if (error || !data.user) {
      res.status(401).json({ error: 'Invalid or expired sign-in.' });
      return;
    }
    if (modelRateLimited(data.user.id, res)) return;
    open();
    const turn = await runHelperTurn({
      db,
      userId: data.user.id,
      message: parsed.data.message,
      history: parsed.data.history,
      images: parsed.data.images,
      mode: parsed.data.mode,
      page: parsed.data.page,
      signupName: signupNameOf(data.user),
      onDelta: (text) => send('delta', { text }),
      onRetract: () => send('retract', {}),
      onStatus: (text) => send('status', { text }),
    });
    send('done', turn);
    res.end();
  } catch (err) {
    const { status, message } = toHttpError(err);
    if (status >= 500) console.error(err);
    if (!opened) {
      res.status(status).json({ error: message });
      return;
    }
    send('error', { error: message });
    res.end();
  }
});

// Agent access tokens (brief section 10): the profile page mints these (JWT
// auth here), MCP requests present them as Bearer. Raw shown once at mint.
async function authedUserId(req: express.Request, res: express.Response): Promise<string | null> {
  const auth = req.header('authorization') ?? '';
  const token = /^Bearer\s+(.+)$/.exec(auth)?.[1];
  if (!token) {
    res.status(401).json({ error: 'Missing sign-in token.' });
    return null;
  }
  const db = createUserClient(token);
  const { data, error } = await db.auth.getUser(token);
  // The sign-in service failing to answer says nothing about the token.
  if (error && ((error as { status?: number }).status ?? 0) >= 500) {
    res.status(503).json({ error: 'Sign-in is slow to answer. Try again in a moment.' });
    return null;
  }
  if (error || !data.user) {
    res.status(401).json({ error: 'Invalid or expired sign-in.' });
    return null;
  }
  return data.user.id;
}

app.post('/api/agent-tokens', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    const db = createUserClient((/^Bearer\s+(.+)$/.exec(req.header('authorization') ?? '')?.[1] ?? ''));
    const label = typeof req.body?.label === 'string' && req.body.label.trim() ? req.body.label.trim().slice(0, 60) : 'Agent';
    const { token } = await createAgentToken(db, userId, label);
    res.json({ token, note: 'Copy it now. It will not be shown again.' });
  } catch (err) {
    const { status, message } = toHttpError(err);
    if (status >= 500) console.error('agent-token mint failed:', err);
    res.status(status).json({ error: message });
  }
});

app.get('/api/agent-tokens', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    const db = createUserClient((/^Bearer\s+(.+)$/.exec(req.header('authorization') ?? '')?.[1] ?? ''));
    res.json(await listAgentTokens(db, userId));
  } catch (err) {
    const { status, message } = toHttpError(err);
    if (status >= 500) console.error('agent-token list failed:', err);
    res.status(status).json({ error: message });
  }
});

app.delete('/api/agent-tokens/:id', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    const db = createUserClient((/^Bearer\s+(.+)$/.exec(req.header('authorization') ?? '')?.[1] ?? ''));
    await revokeAgentToken(db, userId, req.params['id'] ?? '');
    res.json({ revoked: true });
  } catch (err) {
    const { status, message } = toHttpError(err);
    if (status >= 500) console.error('agent-token revoke failed:', err);
    res.status(status).json({ error: message });
  }
});

// --- Venue approval (platform admins only) -----------------------------------
app.get('/api/admin/me', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    const level = await adminTools.adminLevel(createServiceClient(), userId);
    res.json({ admin: !!level, super: level === 'super' });
  } catch (err) {
    const { status, message } = toHttpError(err);
    res.status(status).json({ error: message });
  }
});

app.get('/api/admin/venues', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const status = z.enum(['pending', 'approved', 'rejected']).catch('pending').parse(req.query['status']);
  try {
    const service = createServiceClient();
    await requireAdmin(service, userId);
    res.json({ venues: await listVenuesForReview(service, status) });
  } catch (err) {
    const { status: code, message } = toHttpError(err);
    if (code >= 500) console.error('admin venues failed:', err);
    res.status(code).json({ error: message });
  }
});

app.post('/api/admin/venues/:id/review', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const parsed = reviewVenueSchema.safeParse(req.body ?? {});
  const venueId = z.string().uuid().safeParse(req.params['id']);
  if (!parsed.success || !venueId.success) {
    res.status(400).json({ error: 'Choose approve or reject for a valid venue.' });
    return;
  }
  try {
    const service = createServiceClient();
    await requireAdmin(service, userId);
    res.json(await reviewVenue(service, userId, venueId.data, parsed.data));
  } catch (err) {
    const { status, message } = toHttpError(err);
    if (status >= 500) console.error('venue review failed:', err);
    res.status(status).json({ error: message });
  }
});

// --- Venue claims and admin listings (platform admins only) -----------------
app.get('/api/admin/claims', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const status = z.enum(['pending', 'approved', 'rejected']).catch('pending').parse(req.query['status']);
  try {
    const service = createServiceClient();
    await requireAdmin(service, userId);
    res.json({ claims: await listClaims(service, status) });
  } catch (err) {
    sendError(res, err, 'admin claims');
  }
});

app.post('/api/admin/claims/:id/review', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const parsed = reviewClaimSchema.safeParse(req.body ?? {});
  const claimId = z.string().uuid().safeParse(req.params['id']);
  if (!parsed.success || !claimId.success) {
    res.status(400).json({ error: 'Choose approve or reject for a valid claim.' });
    return;
  }
  try {
    const service = createServiceClient();
    await requireAdmin(service, userId);
    res.json(await reviewClaim(service, userId, claimId.data, parsed.data));
  } catch (err) {
    sendError(res, err, 'admin claim review');
  }
});

app.post('/api/admin/venues', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const parsed = adminAddVenueSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the venue details.' });
    return;
  }
  try {
    const service = createServiceClient();
    await requireAdmin(service, userId);
    res.json(await adminAddVenue(service, userId, parsed.data));
  } catch (err) {
    sendError(res, err, 'admin add venue');
  }
});

// --- Venue pages (venuePublic.ts): anyone with the link sees hours and slots, never who booked -------------------------
app.get('/api/public/venues/:id', async (req, res) => {
  const id = z.string().uuid().safeParse(req.params['id']);
  if (!id.success) return void res.status(404).json({ error: 'Venue not found.' });
  try {
    const { publicVenue } = await import('./venuePublic.js');
    res.set('Cache-Control', 'no-store');
    res.json(await publicVenue(createServiceClient(), id.data));
  } catch (err) {
    sendError(res, err, 'venue page');
  }
});

app.get('/api/public/venues/:id/calendar', async (req, res) => {
  const id = z.string().uuid().safeParse(req.params['id']);
  if (!id.success) return void res.status(404).json({ error: 'Venue not found.' });
  // A token is optional: with one, the viewer's own bookings are marked.
  let viewer: string | null = null;
  if (req.headers.authorization) {
    viewer = await authedUserId(req, res);
    if (!viewer) return;
  }
  try {
    const { publicCalendar } = await import('./venuePublic.js');
    res.set('Cache-Control', 'no-store');
    res.json(await publicCalendar(createServiceClient(), id.data, String(req.query['spaceId'] ?? ''), String(req.query['from'] ?? ''), Number(req.query['days'] ?? 31) || 31, viewer));
  } catch (err) {
    sendError(res, err, 'venue calendar');
  }
});

// --- Scoreboard (live officiating) -------------------------------------------
// Public read by share code; everything else needs a signed-in user and is
// checked against the game's organiser, team captains and appointed official.
// --- Public event pages (publicEvents.ts): anyone with the link, no sign-in ------------------------------------------
app.get('/api/public/events/:id', async (req, res) => {
  try {
    // Not cached, so every visitor is counted (once a day) for the impact report.
    res.set('Cache-Control', 'no-cache');
    const svc = createServiceClient();
    const id = uuidOr404(String(req.params['id'] ?? ''));
    const body = await publicEvents.getPublicEvent(svc, id);
    void impact.recordView(svc, id, { ip: req.header('cf-connecting-ip') ?? req.ip ?? '', agent: req.header('user-agent') ?? '' }).catch(() => undefined);
    res.json(body);
  } catch (err) {
    sendError(res, err, 'public event');
  }
});
// The page itself, with this event's link-preview tags (WhatsApp and others don't run JavaScript). Hosting sends /e/** here.
app.get(['/e/:id', '/e/:id/:page'], async (req, res) => {
  try {
    const id = String(req.params['id'] ?? '');
    const html = await publicEvents.eventPageHtml(createServiceClient(), /^[0-9a-f-]{36}$/i.test(id) ? id : '00000000-0000-0000-0000-000000000000');
    res.set('Cache-Control', 'public, max-age=60');
    res.type('html').send(html);
  } catch (err) {
    console.error('event page failed:', err);
    res.redirect(302, '/');
  }
});

// A league's page: open to anyone for a public league. Someone signed in also sees their own role in it.
const viewerId = async (req: express.Request): Promise<string | null> => {
  const token = /^Bearer\s+(.+)$/.exec(req.header('authorization') ?? '')?.[1];
  if (!token) return null;
  const { data } = await createUserClient(token).auth.getUser(token);
  return data.user?.id ?? null;
};
app.get('/api/public/leagues/:id', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-cache');
    const season = req.query['season'];
    res.json(await leagues.leagueView(createServiceClient(), await viewerId(req), uuidOr404(String(req.params['id'] ?? '')), typeof season === 'string' ? uuidOr404(season) : null));
  } catch (err) {
    sendError(res, err, 'league');
  }
});
app.get('/api/public/leagues/:id/all-time', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-cache');
    res.json(await leagues.allTimeTable(createServiceClient(), await viewerId(req), uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'league history');
  }
});
app.get('/api/public/pool-ranking/:id', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await poolRankings.rankingView(createServiceClient(), await viewerId(req), uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'pool ranking');
  }
});
app.get('/api/public/pool/:id', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-cache');
    res.json(await pool.poolView(createServiceClient(), await viewerId(req), uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'pool tournament');
  }
});
app.get('/p/:id', async (req, res) => {
  try {
    const id = String(req.params['id'] ?? '');
    const html = await publicEvents.poolPageHtml(createServiceClient(), /^[0-9a-f-]{36}$/i.test(id) ? id : '00000000-0000-0000-0000-000000000000');
    res.set('Cache-Control', 'public, max-age=60');
    res.type('html').send(html);
  } catch (err) {
    console.error('pool page failed:', err);
    res.redirect(302, '/');
  }
});
app.get('/api/public/competitions/:id/players', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-cache');
    res.json(await ties.tiePlayers(createServiceClient(), await viewerId(req), uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'player table');
  }
});
app.get('/l/:id', async (req, res) => {
  try {
    const id = String(req.params['id'] ?? '');
    const html = await publicEvents.leaguePageHtml(createServiceClient(), /^[0-9a-f-]{36}$/i.test(id) ? id : '00000000-0000-0000-0000-000000000000');
    res.set('Cache-Control', 'public, max-age=60');
    res.type('html').send(html);
  } catch (err) {
    console.error('league page failed:', err);
    res.redirect(302, '/');
  }
});

// --- Spectator tickets for tournaments (spectators.ts) ---------------------------------------------------------------
app.post('/api/competitions/spectators/open', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await spectators.openSpectatorTickets(createServiceClient(), userId, req.body ?? {}));
  } catch (err) {
    sendError(res, err, 'open spectator tickets');
  }
});
app.get('/api/competitions/:id/spectators', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    const svc = createServiceClient();
    const id = uuidOr404(String(req.params['id'] ?? ''));
    const { data } = await svc.from('competitions').select('organiser_id,org_id,league_id').eq('id', id).maybeSingle();
    if (!data || !(await isEventAdmin(svc, data as { organiser_id: string; org_id: string | null }, userId))) throw new ActionError(403, 'Only the organiser can see sales.');
    res.set('Cache-Control', 'no-store');
    res.json(await spectators.spectatorSummary(svc, id));
  } catch (err) {
    sendError(res, err, 'spectator summary');
  }
});

// --- Donations for a cause (donations.ts) ----------------------------------------------------------------------------
app.post('/api/competitions/donations/open', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await donations.openDonations(createServiceClient(), userId, req.body ?? {}));
  } catch (err) {
    sendError(res, err, 'open donations');
  }
});
app.get('/api/competitions/:id/team-fee', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await billing.teamFeeView(createServiceClient(), userId, uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'team entry fee');
  }
});

app.get('/api/competitions/:id/fundraising', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    const svc = createServiceClient();
    const id = uuidOr404(String(req.params['id'] ?? ''));
    const { data } = await svc.from('competitions').select('organiser_id,org_id,league_id').eq('id', id).maybeSingle();
    if (!data) throw new ActionError(404, 'Competition not found.');
    const admin = await isEventAdmin(svc, data as { organiser_id: string; org_id: string | null }, userId);
    const summary = await donations.fundraisingSummary(svc, id);
    // Captains get their team's own giving link; the organiser sees everything.
    const { data: mine } = await svc.from('team_members').select('team_id,role').eq('user_id', userId);
    const leadTeams = ((mine ?? []) as { team_id: string; role: string }[]).filter((m) => m.role === 'owner' || m.role === 'captain').map((m) => m.team_id);
    const { data: entered } = leadTeams.length ? await svc.from('competition_entries').select('team_id').eq('competition_id', id).in('team_id', leadTeams) : { data: [] };
    const teamLinks = summary?.checkoutUrl ? ((entered ?? []) as { team_id: string }[]).map((e) => ({ teamId: e.team_id, link: donations.teamGiveLink(summary.checkoutUrl!, e.team_id) })) : [];
    res.set('Cache-Control', 'no-store');
    res.json({ admin, summary, teamLinks });
  } catch (err) {
    sendError(res, err, 'fundraising');
  }
});

// --- Sponsorship (sponsorship.ts) -------------------------------------------------------------------------------------
const sponsorPosts: [string, (svc: ReturnType<typeof createServiceClient>, u: string, body: unknown) => Promise<unknown>][] = [
  ['/api/competitions/sponsors/package', sponsorship.savePackage],
  ['/api/competitions/sponsors/package/remove', sponsorship.removePackage],
  ['/api/competitions/sponsors/open', sponsorship.openSponsorSales],
  ['/api/competitions/sponsors/order', sponsorship.decideOrder],
];
for (const [path, run] of sponsorPosts) {
  app.post(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(createServiceClient(), userId, req.body ?? {}));
    } catch (err) {
      sendError(res, err, path);
    }
  });
}
app.get('/api/competitions/:id/sponsorship', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await sponsorship.sponsorshipView(createServiceClient(), userId, uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'sponsorship');
  }
});
// A company asks to sponsor from the public event page: no sign-in.
app.post('/api/public/sponsor', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await sponsorship.requestSponsorship(createServiceClient(), req.body ?? {}));
  } catch (err) {
    sendError(res, err, 'sponsor request');
  }
});

// --- Impact reports, impact numbers and match write-ups (impact.ts) ------------------------------------------------
app.get('/api/public/events/:id/impact', async (req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=60');
    res.json(await impact.eventImpact(createServiceClient(), uuidOr404(String(req.params['id'] ?? '')), null));
  } catch (err) {
    sendError(res, err, 'event impact');
  }
});
app.get('/api/competitions/:id/impact', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await impact.eventImpact(createServiceClient(), uuidOr404(String(req.params['id'] ?? '')), userId));
  } catch (err) {
    sendError(res, err, 'event impact');
  }
});
app.get('/api/public/orgs/:id/impact', async (req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=120');
    res.json(await impact.orgImpact(createServiceClient(), uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'organisation impact');
  }
});
app.post('/api/competitions/impact-metrics', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.json(await impact.setImpactMetrics(createServiceClient(), userId, req.body ?? {}));
  } catch (err) {
    sendError(res, err, 'impact numbers');
  }
});
app.post('/api/competitions/report-draft', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  if (modelRateLimited(userId, res)) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await impact.draftMatchReport(createServiceClient(), userId, req.body ?? {}));
  } catch (err) {
    sendError(res, err, 'match report draft');
  }
});

// --- Booking the venue for a whole event (eventVenue.ts) -------------------------------------------------------------
app.post('/api/competitions/venue/book', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await eventVenue.bookEventVenue(createServiceClient(), userId, req.body ?? {}));
  } catch (err) {
    sendError(res, err, 'event venue booking');
  }
});
app.get('/api/competitions/:id/venue-bookings', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await eventVenue.eventVenueBookings(createServiceClient(), userId, uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'event venue bookings');
  }
});

// --- Circles: invites, management, teams, games (circles.ts, invites.ts) and clearable reminders (prompts.ts) --------
const circlePosts: [string, (svc: ReturnType<typeof createServiceClient>, u: string, body: unknown) => Promise<unknown>][] = [
  ['/api/circles/opened', circleTools.recordCircleOpen],
  ['/api/circles/invite-link', invites.circleInviteLink],
  ['/api/circles/invite-link/revoke', invites.revokeCircleLinks],
  ['/api/circles/invite-people', circleTools.inviteToCircle],
  ['/api/circles/archive', circleTools.archiveCircle],
  ['/api/circles/unarchive', circleTools.unarchiveCircle],
  ['/api/circles/delete', circleTools.deleteCircle],
  ['/api/circles/restore-member', circleTools.restoreCircleMember],
  ['/api/circles/requests/decide', circleTools.decideJoinRequest],
  ['/api/circles/invite/decline', circleTools.declineCircleInvite],
  ['/api/circles/ban', social.banCircleMember],
  ['/api/circles/join-as-team', circleTools.joinCircleAsTeam],
  ['/api/circles/make-team', circleTools.makeTeamFromCircle],
  ['/api/circles/remove-team', circleTools.removeCircleTeam],
  ['/api/circles/publish-game', circleTools.publishGameToCircle],
  ['/api/prompts/dismiss', prompts.dismissPrompt],
  ['/api/prompts/clear', prompts.clearPrompts],
];
for (const [path, run] of circlePosts) {
  app.post(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(createServiceClient(), userId, req.body ?? {}));
    } catch (err) {
      sendError(res, err, path);
    }
  });
}
socialGet('/api/circles/:id/removed', 'removed circle members', (u, p) => circleTools.removedMembers(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/circles/:id/requests', 'circle join requests', (u, p) => circleTools.listJoinRequests(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/circles/:id/invitable', 'people to invite', (u, p) => circleTools.peopleToInvite(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/my/circles-for-sharing', 'circles for sharing', (u) => circleTools.myCirclesForSharing(createServiceClient(), u));

app.get('/api/public/orgs/:id/spaces', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await grounds.openSpaces(createServiceClient(), uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'open spaces');
  }
});
app.get('/api/public/orgs/:id', async (req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=60');
    res.json(await publicEvents.getPublicOrg(createServiceClient(), uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'public organisation');
  }
});
app.get('/match/:kind/:id', async (req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=30');
    res.type('html').send(await publicEvents.matchPageHtml(createServiceClient(), String(req.params['kind'] ?? ''), String(req.params['id'] ?? '')));
  } catch (err) {
    console.error('match page failed:', err);
    res.redirect(302, '/');
  }
});
app.get('/i/:code', async (req, res) => {
  try {
    const code = String(req.params['code'] ?? '').slice(0, 40);
    res.set('Cache-Control', 'public, max-age=60');
    res.type('html').send(await publicEvents.invitePageHtml(createServiceClient(), code));
  } catch (err) {
    console.error('invite page failed:', err);
    res.redirect(302, '/');
  }
});
app.get('/o/:id', async (req, res) => {
  try {
    const id = String(req.params['id'] ?? '');
    const html = await publicEvents.orgPageHtml(createServiceClient(), /^[0-9a-f-]{36}$/i.test(id) ? id : '00000000-0000-0000-0000-000000000000');
    res.set('Cache-Control', 'public, max-age=60');
    res.type('html').send(html);
  } catch (err) {
    console.error('organisation page failed:', err);
    res.redirect(302, '/');
  }
});

// Scoring at a court with a code and no account. The token only ever reaches the one board on its own court.
const courtToken = (req: express.Request) => req.header('x-court-token') ?? undefined;
app.post('/api/court/enter', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const who = { ip: req.header('cf-connecting-ip') ?? req.ip ?? 'unknown' };
    res.json(await courtScoring.enterCourt(createServiceClient(), (req.body ?? {}) as Record<string, unknown>, who));
  } catch (err) {
    sendError(res, err, 'court enter');
  }
});
app.get('/api/court/view', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await courtScoring.courtView(createServiceClient(), courtToken(req)));
  } catch (err) {
    sendError(res, err, 'court view');
  }
});
app.post('/api/court/events', async (req, res) => {
  try {
    const events = Array.isArray(req.body?.events) ? (req.body.events as unknown[]).slice(0, 50) : [];
    res.json(await courtScoring.courtEvents(createServiceClient(), courtToken(req), events));
  } catch (err) {
    sendError(res, err, 'court events');
  }
});
app.post('/api/court/undo', async (req, res) => {
  try {
    res.json(await courtScoring.courtUndo(createServiceClient(), courtToken(req)));
  } catch (err) {
    sendError(res, err, 'court undo');
  }
});
app.post('/api/court/finish', async (req, res) => {
  try {
    res.json(await courtScoring.courtFinish(createServiceClient(), courtToken(req), z.enum(['home', 'away']).optional().catch(undefined).parse(req.body?.winnerSide)));
  } catch (err) {
    sendError(res, err, 'court finish');
  }
});

app.post('/api/court/tie-game', async (req, res) => {
  try {
    res.json(await courtScoring.courtTieGame(createServiceClient(), courtToken(req), req.body));
  } catch (err) {
    sendError(res, err, 'court tie game');
  }
});

for (const [path, run] of [['frame', courtScoring.courtTieFrame], ['undo', courtScoring.courtTieUndo], ['decider', courtScoring.courtTieDecider]] as const) {
  app.post(`/api/court/tie-${path}`, async (req, res) => {
    try {
      res.json(await run(createServiceClient(), courtToken(req), req.body ?? {}));
    } catch (err) {
      sendError(res, err, `court tie ${path}`);
    }
  });
}

app.get('/api/public/activities/:id', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await activities.publicActivity(createServiceClient(), uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'activity page');
  }
});

// Scorekeeper links: no sign-in; the link and the phone that first opened it are the credentials.
for (const [path, run] of [['/api/public/score/open', openScoreLink], ['/api/public/score/write', scoreWrite]] as const) {
  app.post(path, async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(createServiceClient(), req.body));
    } catch (err) {
      sendError(res, err, 'score link');
    }
  });
}

app.get('/api/public/tv', async (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await tvChannels(createServiceClient()));
  } catch (err) {
    sendError(res, err, 'tv channels');
  }
});

app.get('/api/public/tv/:id', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await tvView(createServiceClient(), uuidOr404(String(req.params['id'] ?? ''))));
  } catch (err) {
    sendError(res, err, 'tv view');
  }
});
app.get('/api/public/match/:kind/:id', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const id = String(req.params['id'] ?? '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    res.json(await matchCentre(createServiceClient(), String(req.params['kind'] ?? ''), id));
  } catch (err) {
    sendError(res, err, 'match centre');
  }
});

app.get('/api/public/scoreboard/:code', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await getPublicScoreboard(createServiceClient(), String(req.params['code'] ?? '')));
  } catch (err) {
    sendError(res, err, 'public scoreboard');
  }
});

app.get('/api/scoreboards/by-target', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const target = z
    .object({ fixtureId: z.string().uuid().optional(), matchId: z.string().uuid().optional() })
    .safeParse({ fixtureId: req.query['fixtureId'], matchId: req.query['matchId'] });
  if (!target.success) {
    res.status(400).json({ error: 'Pick a fixture or a game.' });
    return;
  }
  try {
    res.json(await scoreboardForTarget(createServiceClient(), userId, target.data));
  } catch (err) {
    sendError(res, err, 'scoreboard by target');
  }
});

app.post('/api/scoreboards', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const parsed = createScoreboardSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the scoreboard details.' });
    return;
  }
  try {
    res.json(await createScoreboard(createServiceClient(), userId, parsed.data));
  } catch (err) {
    sendError(res, err, 'scoreboard create');
  }
});

const boardId = z.string().uuid();

app.get('/api/scoreboards/:id', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = boardId.safeParse(req.params['id']);
  if (!id.success) {
    res.status(404).json({ error: 'Scoreboard not found.' });
    return;
  }
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await getControlScoreboard(createServiceClient(), userId, id.data));
  } catch (err) {
    sendError(res, err, 'scoreboard control');
  }
});

app.post('/api/scoreboards/:id/appoint', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = boardId.safeParse(req.params['id']);
  const body = z.object({ officialId: z.string().uuid() }).safeParse(req.body ?? {});
  if (!id.success || !body.success) {
    res.status(400).json({ error: 'Pick who will run the scoreboard.' });
    return;
  }
  try {
    await appointOfficial(createServiceClient(), userId, id.data, body.data.officialId);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, 'scoreboard appoint');
  }
});

app.post('/api/scoreboards/:id/lineup', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = boardId.safeParse(req.params['id']);
  const body = lineupSchema.safeParse(req.body ?? {});
  if (!id.success || !body.success) {
    res.status(400).json({ error: 'Check the line-up.' });
    return;
  }
  try {
    await setLineup(createServiceClient(), userId, id.data, body.data.starters);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, 'scoreboard lineup');
  }
});

app.post('/api/scoreboards/:id/players/:playerId/side', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = boardId.safeParse(req.params['id']);
  const playerId = z.string().uuid().safeParse(req.params['playerId']);
  const body = z.object({ side: z.enum(['home', 'away']) }).safeParse(req.body ?? {});
  if (!id.success || !playerId.success || !body.success) {
    res.status(400).json({ error: 'Pick a side.' });
    return;
  }
  try {
    await setPlayerSide(createServiceClient(), userId, id.data, playerId.data, body.data.side);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, 'scoreboard move player');
  }
});

app.post('/api/scoreboards/:id/players', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = boardId.safeParse(req.params['id']);
  const body = addPlayerSchema.safeParse(req.body ?? {});
  if (!id.success || !body.success) {
    res.status(400).json({ error: body.success ? 'Scoreboard not found.' : (body.error.issues[0]?.message ?? 'Check the player.') });
    return;
  }
  try {
    res.json(await addScoreboardPlayer(createServiceClient(), userId, id.data, body.data));
  } catch (err) {
    sendError(res, err, 'scoreboard add player');
  }
});

app.post('/api/scoreboards/:id/events', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = boardId.safeParse(req.params['id']);
  const body = z.object({ events: z.array(z.unknown()).min(1).max(50) }).safeParse(req.body ?? {});
  if (!id.success || !body.success) {
    res.status(400).json({ error: 'Send between 1 and 50 events.' });
    return;
  }
  try {
    res.json(await addScoreboardEvents(createServiceClient(), userId, id.data, body.data.events));
  } catch (err) {
    sendError(res, err, 'scoreboard events');
  }
});

app.post('/api/scoreboards/:id/undo', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = boardId.safeParse(req.params['id']);
  if (!id.success) {
    res.status(404).json({ error: 'Scoreboard not found.' });
    return;
  }
  try {
    res.json(await undoLastEvent(createServiceClient(), userId, id.data));
  } catch (err) {
    sendError(res, err, 'scoreboard undo');
  }
});

app.post('/api/scoreboards/:id/continue', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = boardId.safeParse(req.params['id']);
  if (!id.success) {
    res.status(404).json({ error: 'Scoreboard not found.' });
    return;
  }
  try {
    res.json(await continueScoreboard(createServiceClient(), userId, id.data));
  } catch (err) {
    sendError(res, err, 'scoreboard continue');
  }
});

app.post('/api/scoreboards/:id/finish', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = boardId.safeParse(req.params['id']);
  const body = z.object({ mvpPlayerId: z.string().uuid().optional(), winnerSide: z.enum(['home', 'away']).optional() }).safeParse(req.body ?? {});
  if (!id.success || !body.success) {
    res.status(400).json({ error: 'Check the result.' });
    return;
  }
  try {
    res.json(await finishScoreboard(createServiceClient(), userId, id.data, body.data));
  } catch (err) {
    sendError(res, err, 'scoreboard finish');
  }
});

// --- Linked venues: a WaitApp bookable venue's spaces, calendar and bookings -----------
// Owner links or unlinks; any signed-in player reads spaces and availability and books. WaitApp holds the calendar
// and the money, so every call here goes to WaitApp with the owner's own link token.
app.post('/api/venues/:id/waitapp-calendar', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = z.string().uuid().safeParse(req.params['id']);
  const body = z.object({ link: z.boolean() }).safeParse(req.body ?? {});
  if (!id.success || !body.success) {
    res.status(400).json({ error: 'Check the request.' });
    return;
  }
  try {
    const svc = createServiceClient();
    // Unlinking: first refresh Chabuka's own spaces and hours from WaitApp (needs the link), so the venue keeps working here.
    let pulled: unknown = null;
    if (!body.data.link) {
      const before = await vb.loadVenueRow(svc, id.data);
      if (before.owner_id === userId && vb.isLinked(before)) pulled = await vb.pullVenueFromWaitApp(svc, before).catch(() => null);
    }
    // Linking now goes through the venue handshake (/api/venues/:id/waitapp/start); this route only unlinks.
    const result = await setVenueCalendarLink(svc, userId, id.data, body.data.link);
    res.json({ ...result, pulled });
  } catch (err) {
    sendError(res, err, 'venue calendar link');
  }
});

// --- Venue handshake: "Take paid bookings online" (venueHandshake.ts) ----------------------
app.get('/api/venues/:id/waitapp', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = z.string().uuid().safeParse(req.params['id']);
  if (!id.success) {
    res.status(404).json({ error: 'Venue not found.' });
    return;
  }
  try {
    const svc = createServiceClient();
    await vb.requireVenueManager(svc, id.data, userId);
    res.set('Cache-Control', 'no-store');
    res.json(await handshake.venueLinkInfo(svc, id.data));
  } catch (err) {
    sendError(res, err, 'venue waitapp info');
  }
});

app.post('/api/venues/:id/waitapp/start', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = z.string().uuid().safeParse(req.params['id']);
  if (!id.success) {
    res.status(404).json({ error: 'Venue not found.' });
    return;
  }
  try {
    res.json(await handshake.startVenueConnect(createServiceClient(), userId, id.data));
  } catch (err) {
    sendError(res, err, 'venue waitapp start');
  }
});

app.post('/api/venues/waitapp/complete', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const body = z.object({ code: z.string().min(8).max(200), state: z.string().min(8).max(400) }).safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ error: 'Check the request.' });
    return;
  }
  try {
    res.json(await handshake.completeVenueConnect(createServiceClient(), userId, body.data.code, body.data.state));
  } catch (err) {
    sendError(res, err, 'venue waitapp complete');
  }
});

// --- Venue booking (Phase 4): same answers for Chabuka-only and WaitApp-linked venues ---------
function venueGet<T>(path: string, label: string, run: (userId: string, venueId: string, q: Record<string, string>) => Promise<T>): void {
  app.get(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    const id = z.string().uuid().safeParse(req.params['id']);
    if (!id.success) {
      res.status(404).json({ error: 'Venue not found.' });
      return;
    }
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(userId, id.data, req.query as Record<string, string>));
    } catch (err) {
      sendError(res, err, label);
    }
  });
}
venueGet('/api/venues/:id/booking/spaces', 'venue booking spaces', (_u, id) => vb.listSpaces(createServiceClient(), id));
venueGet('/api/venues/:id/booking/availability', 'venue booking availability', (_u, id, q) =>
  vb.getAvailability(createServiceClient(), id, String(q['spaceId'] ?? ''), String(q['date'] ?? '')),
);
venueGet('/api/venues/:id/booking/calendar', 'venue calendar', (u, id, q) =>
  vb.getCalendar(createServiceClient(), u, id, String(q['from'] ?? ''), Number(q['days'] ?? 7) || 7),
);
venueGet('/api/venues/:id/booking/requests', 'venue requests', async (u, id) => ({ requests: await vb.getRequests(createServiceClient(), u, id) }));
venueGet('/api/venues/:id/booking/today', 'venue today', (u, id) => vb.getToday(createServiceClient(), u, id));
venueGet('/api/venues/:id/booking/stats', 'venue stats', (u, id) => vb.getStats(createServiceClient(), u, id));
venueGet('/api/venues/:id/booking/staff', 'venue staff', (u, id) => vb.listStaff(createServiceClient(), u, id));
// --- Race events: public view, organiser entries, finish line, results, my races ------------------
function raceGet<T>(path: string, label: string, run: (userId: string, id: string, q: Record<string, string>) => Promise<T>): void {
  app.get(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    const id = z.string().uuid().safeParse(req.params['id']);
    if (!id.success) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(userId, id.data, req.query as Record<string, string>));
    } catch (err) {
      sendError(res, err, label);
    }
  });
}
socialGet('/api/my/race-details', 'my race details', (u) => races.myRaceDetails(createServiceClient(), u));
raceGet('/api/races/:id', 'race view', (u, id) => races.getRaceView(createServiceClient(), u, id));
raceGet('/api/races/:id/entries', 'race entries', (u, id) => races.getRaceEntries(createServiceClient(), u, id));
raceGet('/api/races/:id/results', 'race results', (u, id) => races.getRaceResults(createServiceClient(), u, id));
raceGet('/api/score-links/:id', 'score links', (u, id) => listScoreLinks(createServiceClient(), u, id));
raceGet('/api/broadcast/:id', 'broadcast setup', (u, id) => getBroadcastSetup(createServiceClient(), u, id));
raceGet('/api/race-distances/:id/line', 'finish line', (u, id) => races.getLineState(createServiceClient(), u, id));
// --- Phase 5: circles as channels, creators, following, player profiles ------------------------
function socialGet<T>(path: string, label: string, run: (userId: string, params: Record<string, string>, q: Record<string, string>) => Promise<T>): void {
  app.get(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(userId, req.params as Record<string, string>, req.query as Record<string, string>));
    } catch (err) {
      sendError(res, err, label);
    }
  });
}
const uuidOr404 = (v: string | undefined) => {
  const r = z.string().uuid().safeParse(v);
  if (!r.success) throw new ActionError(404, 'Not found.');
  return r.data;
};
socialGet('/api/circles', 'circles', (u) => social.listCircles(createServiceClient(), u));
socialGet('/api/circles/:id', 'circle', (u, p) => social.getCircle(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/circles/:id/posts', 'circle posts', (u, p, q) =>
  social.getCirclePosts(createServiceClient(), u, uuidOr404(p['id']), typeof q['before'] === 'string' && !Number.isNaN(Date.parse(q['before'])) ? q['before'] : undefined),
);
socialGet('/api/creators/:handle', 'creator', (u, p) => social.getCreator(createServiceClient(), u, String(p['handle'] ?? '').slice(0, 30)));
socialGet('/api/creator-posts/:id', 'creator post', (u, p) => social.getCreatorPost(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/me/creator', 'my creator status', async (u) => ({ creator: await social.myCreatorStatus(createServiceClient(), u) }));
socialGet('/api/following', 'following feed', (u) => social.getFollowingFeed(createServiceClient(), u));
socialGet('/api/me/follows', 'my follows', (u) => social.getMyFollows(createServiceClient(), u));
socialGet('/api/players/:id', 'player', (u, p) => social.getPlayer(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/admin/creators', 'creator applications', (u, _p, q) =>
  social.listCreatorApplications(createServiceClient(), u, ['pending', 'approved', 'rejected', 'suspended'].includes(String(q['status'])) ? String(q['status']) : 'pending'),
);
socialGet('/api/follow-state/:type/:id', 'follow state', async (u, p) => {
  const type = z.enum(['creator', 'team', 'competition', 'venue', 'league']).parse(p['type']);
  const id = uuidOr404(p['id']);
  const svc = createServiceClient();
  const { data: mine } = await svc.from('user_follows').select('*').eq('user_id', u).eq('subject_type', type).eq('subject_id', id).maybeSingle();
  const { data: all } = await svc.from('user_follows').select('user_id').eq('subject_type', type).eq('subject_id', id);
  const a = mine as { alert_kickoff?: boolean; alert_final?: boolean; alert_weekly?: boolean } | null;
  const alerts = a ? { kickoff: a.alert_kickoff ?? false, final: a.alert_final ?? true, weekly: a.alert_weekly ?? true } : null;
  return { following: !!mine, followers: ((all ?? []) as unknown[]).length, alerts };
});

// --- Phase 6: records, ratings (bands only), matchmaking, My week ---------------------------
socialGet('/api/records/me', 'my record', (u) => records.recordFor(createServiceClient(), u));
socialGet('/api/teams/:id/record', 'team record', (_u, p) => records.getTeamRecord(createServiceClient(), uuidOr404(p['id'])));
socialGet('/api/teams/:id/opponents', 'opponent suggestions', (u, p) => records.suggestOpponents(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/versus/:home/:away', 'versus', (_u, p) => records.versus(createServiceClient(), uuidOr404(p['home']), uuidOr404(p['away'])));
socialGet('/api/games/for-you', 'games for you', (u) => records.gamesForYou(createServiceClient(), u));
socialGet('/api/games/:id/free-nearby', 'free nearby', (u, p) => records.freeNearby(createServiceClient(), u, uuidOr404(p['id'])));
// Before the game exists (the create form): a count only, and only from FREE_PREVIEW_MIN up.
socialGet('/api/free-nearby', 'free nearby preview', (u, _p, q) => {
  const num = (v: string | undefined) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const uuid = (v: string | undefined) => (v && z.string().uuid().safeParse(v).success ? v : undefined);
  return records.freeNearbyPreview(createServiceClient(), u, {
    sportId: uuid(q['sportId']),
    startsAt: q['startsAt'],
    lat: num(q['lat']),
    lng: num(q['lng']),
    venueId: uuid(q['venueId']) ?? null,
  });
});
socialGet('/api/me/week', 'my week', (u) => records.myWeek(createServiceClient(), u));
// --- Golf (golf.ts): course cards ------------------------------------------------------------
socialGet('/api/golf/courses', 'golf courses', (u) => golf.pickableCourses(createServiceClient(), u).then((courses) => ({ courses })));
socialGet('/api/golf/courses/:id', 'golf course', (_u, p) => golf.getCourse(createServiceClient(), uuidOr404(p['id'])));
socialGet('/api/venues/:id/golf-courses', 'venue golf courses', (_u, p) => golf.venueCourses(createServiceClient(), uuidOr404(p['id'])).then((courses) => ({ courses })));
app.post('/api/golf/courses', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.json({ course: await golf.saveCourse(createServiceClient(), userId, req.body ?? {}) });
  } catch (err) {
    sendError(res, err, 'golf course save');
  }
});
app.delete('/api/golf/courses/:id', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.json(await golf.deleteCourse(createServiceClient(), userId, uuidOr404(req.params['id'])));
  } catch (err) {
    sendError(res, err, 'golf course delete');
  }
});

socialGet('/api/me/golf', 'my golf', (u) => golf.myGolf(createServiceClient(), u));
app.post('/api/golf/rounds', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.json(await golf.logRound(createServiceClient(), userId, req.body ?? {}));
  } catch (err) {
    sendError(res, err, 'golf round');
  }
});
app.delete('/api/golf/rounds/:id', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.json(await golf.deleteRound(createServiceClient(), userId, uuidOr404(req.params['id'])));
  } catch (err) {
    sendError(res, err, 'golf round delete');
  }
});

// --- Golf days (golfDays.ts): entries, flights, live scoring ----------------------------------------
socialGet('/api/golf-days/:id', 'golf day', (u, p) => golfDays.getGolfDayView(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/golf-days/:id/entries', 'golf day entries', (u, p) => golfDays.getGolfEntries(createServiceClient(), u, uuidOr404(p['id'])).then((entries) => ({ entries })));
const golfPosts: [string, (svc: ReturnType<typeof createServiceClient>, u: string, body: unknown) => Promise<unknown>][] = [
  ['/api/golf-days', (svc, u, body) => {
    refusePast((body as { settings?: { firstTeeAt?: unknown } } | null)?.settings?.firstTeeAt, 'a golf day');
    return golfDays.createGolfDay(svc, u, body);
  }],
  ['/api/golf-days/settings', golfDays.updateGolfDaySettings],
  ['/api/golf-days/open-entries', golfDays.openGolfEntries],
  ['/api/golf-days/enter', golfDays.enterGolfDay],
  ['/api/golf-days/cancel-entry', golfDays.cancelGolfEntry],
  ['/api/golf-days/flights', golfDays.buildFlights],
  ['/api/golf-days/claim-scorer', golfDays.claimScorer],
  ['/api/golf-days/scores', golfDays.saveGolfScores],
  ['/api/golf-days/side-result', golfDays.setSideResult],
  ['/api/golf-days/publish', golfDays.publishGolfResults],
];
for (const [path, run] of golfPosts) {
  app.post(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.json(await run(createServiceClient(), userId, req.body ?? {}));
    } catch (err) {
      sendError(res, err, path);
    }
  });
}

// --- Family (guardians.ts): parents and guardians managing children ---------------------------------------------
socialGet('/api/family', 'family', (u) => guardians.listChildren(createServiceClient(), u));
socialGet('/api/family/children/:id/dashboard', 'child dashboard', (u, p) => guardians.childDashboardFor(createServiceClient(), u, uuidOr404(p['id'])));
const familyPosts: [string, (svc: ReturnType<typeof createServiceClient>, u: string, body: unknown) => Promise<unknown>][] = [
  ['/api/family/children', guardians.addChild],
  ['/api/family/children/update', guardians.updateChild],
  ['/api/family/children/remove', guardians.removeChild],
  ['/api/family/guardians/remove', guardians.removeGuardian],
  ['/api/family/children/availability', guardians.answerForChild],
  ['/api/family/children/invite', guardians.inviteGuardian],
  ['/api/family/claim', guardians.claimGuardianInvite],
  ['/api/family/children/own-login', guardians.enableChildLogin],
  ['/api/family/passes', guardians.createPass],
  ['/api/family/passes/revoke', guardians.revokePass],
];
for (const [path, run] of familyPosts) {
  app.post(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(createServiceClient(), userId, req.body ?? {}));
    } catch (err) {
      sendError(res, err, path);
    }
  });
}
// A guardian doing something for a child (joining a team with its invite link, entering a race...): the action runs
// as the child, through the normal action code.
app.post('/api/family/children/:id/actions/:name', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    const childId = uuidOr404(req.params['id'] ?? '');
    res.json(await guardians.actForChild(createServiceClient(), userId, childId, String(req.params['name']), req.body ?? {}, runAction));
  } catch (err) {
    sendError(res, err, 'act for child');
  }
});
/**
 * A child's first name is shown on parent and family links only to someone signed in: a link opened signed out (a
 * forwarded message, a preview bot) shows the school or the sender, not the child.
 */
async function signedInViewer(req: express.Request): Promise<boolean> {
  const token = /^Bearer\s+(.+)$/.exec(req.header('authorization') ?? '')?.[1];
  if (!token) return false;
  try {
    const { data, error } = await createUserClient(token).auth.getUser(token);
    return !error && !!data.user;
  } catch {
    return false;
  }
}
function withoutChildName<T extends Record<string, unknown>>(preview: T, signedIn: boolean): T {
  if (signedIn) return preview;
  const { childFirstName: _hidden, ...rest } = preview;
  return rest as T;
}

app.get('/api/family/join/:code', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const preview = await guardians.guardianInvitePreview(createServiceClient(), String(req.params['code']).slice(0, 40));
    res.json(withoutChildName(preview as Record<string, unknown>, await signedInViewer(req)));
  } catch (err) {
    sendError(res, err, 'guardian invite preview');
  }
});
// Child passes: no sign-in, the secret in the link is the key (and a PIN when the guardian set one).
app.post('/api/pass/:token/view', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const pin = typeof req.body?.pin === 'string' ? req.body.pin : undefined;
    res.json(await guardians.passView(createServiceClient(), String(req.params['token']), pin));
  } catch (err) {
    sendError(res, err, 'child pass');
  }
});
app.post('/api/pass/:token/answer', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await guardians.passAnswerPoll(createServiceClient(), String(req.params['token']), req.body ?? {}));
  } catch (err) {
    sendError(res, err, 'child pass answer');
  }
});
app.get('/api/pass/:token/calendar.ics', async (req, res) => {
  try {
    const ics = await guardians.passCalendar(createServiceClient(), String(req.params['token']));
    res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=900' });
    res.send(ics);
  } catch (err) {
    sendError(res, err, 'child calendar');
  }
});

// --- Organisations (orgs.ts): schools, clubs, academies -----------------------------------------------------------
socialGet('/api/orgs-find', 'find organisations', (u, _p, q) => orgGroups.findOrgs(createServiceClient(), u, String(q['search'] ?? '')));
socialGet('/api/orgs/:id/home', 'organisation home', (u, p) => orgGroups.orgHome(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/orgs/:id/groups', 'organisation groups', (u, p) => orgGroups.groupsView(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/orgs/:id/activities', 'organisation activities', (u, p) => activities.orgActivities(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/activities/:id', 'activity', (u, p) => activities.activityView(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/orgs/mine', 'my organisations', (u) => orgs.myOrgs(createServiceClient(), u));
socialGet('/api/orgs/:id/calendar', 'calendar', (u, p) => schoolLife.orgCalendar(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/orgs/:id/timetable', 'P.E. timetable', (u, p) => schoolLife.timetable(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/orgs/:id/duties', 'duty rota', (u, p) => schoolLife.duties(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/orgs/:id/awards', 'awards', (u, p) => schoolLife.awards(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/orgs/:id/grounds', 'grounds', (u, p) => grounds.groundsView(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/orgs/:id/my-space-requests', 'my space requests', (u, p) => grounds.mySpaceRequests(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/teams/:id/pitches', 'team pitches', (u, p) => grounds.teamPitches(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/orgs/:id/former-students', 'former students', (u, p) => alumni.alumniList(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/orgs/:id/former-students/me', 'your former-student status', (u, p) => alumni.myAlumni(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/activities/:id/run-sheet', 'run sheet', (u, p) => schoolLife.runSheet(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/my-entries', 'your sports day entries', (u) => schoolLife.myEntries(createServiceClient(), u));
socialGet('/api/orgs/:id/standing', 'your place in this organisation', (u, p) => orgs.myOrgStanding(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/orgs/:id', 'organisation', (u, p) => orgs.orgView(createServiceClient(), u, uuidOr404(p['id'])));
const orgPosts: [string, (svc: ReturnType<typeof createServiceClient>, u: string, body: unknown) => Promise<unknown>][] = [
  ['/api/orgs', orgs.createOrg],
  ['/api/orgs/update', orgs.updateOrg],
  ['/api/activities', activities.createActivity],
  ['/api/activities/update', activities.updateActivity],
  ['/api/activities/events', activities.addEvent],
  ['/api/activities/events/remove', activities.removeEvent],
  ['/api/activities/events/places', activities.recordPlaces],
  ['/api/activities/shared', activities.addShared],
  ['/api/activities/shared/match', activities.matchShared],
  ['/api/activities/shared/confirm', activities.confirmShared],
  ['/api/activities/shared/remove', activities.removeShared],
  ['/api/activities/shared/copy', activities.copyShared],
  ['/api/activities/shared/team', activities.createSharedTeam],
  ['/api/orgs/sports', orgGroups.setOrgSports],
  ['/api/orgs/timetable', schoolLife.addLesson],
  ['/api/orgs/timetable/remove', schoolLife.removeLesson],
  ['/api/orgs/duties', schoolLife.addDuty],
  ['/api/orgs/duties/remove', schoolLife.removeDuty],
  ['/api/orgs/awards', schoolLife.giveAward],
  ['/api/orgs/awards/remove', schoolLife.removeAward],
  ['/api/orgs/patron', schoolLife.setPatron],
  ['/api/orgs/teams/captain', orgs.setClubCaptain],
  ['/api/activities/events/time', schoolLife.setEventTime],
  ['/api/activities/entries', schoolLife.setEntries],
  ['/api/orgs/level', grounds.setLevel],
  ['/api/orgs/place', grounds.setPlace],
  ['/api/orgs/spaces', grounds.saveSpace],
  ['/api/orgs/spaces/remove', grounds.removeSpace],
  ['/api/spaces/request', grounds.requestSpace],
  ['/api/spaces/decide', grounds.decideSpaceRequest],
  ['/api/spaces/book', grounds.bookOwn],
  ['/api/spaces/cancel', grounds.cancelOwn],
  ['/api/orgs/former-students', alumni.applyAlumni],
  ['/api/orgs/former-students/decide', alumni.decideAlumni],
  ['/api/orgs/my-title', orgGroups.setMyTitle],
  ['/api/orgs/group-sets', orgGroups.createGroupSet],
  ['/api/orgs/group-sets/remove', orgGroups.removeGroupSet],
  ['/api/orgs/groups', orgGroups.saveGroup],
  ['/api/orgs/groups/remove', orgGroups.removeGroup],
  ['/api/orgs/groups/assign', orgGroups.assignPupils],
  ['/api/orgs/groups/move-up', orgGroups.moveUp],
  ['/api/venue-join/create', vb.createManagerInvite],
  ['/api/venue-join/claim', vb.claimManagerInvite],
  ['/api/orgs/staff/ask', orgGroups.askToHelpRun],
  ['/api/orgs/staff/ask/decide', orgGroups.decideStaffRequest],
  ['/api/orgs/staff/invite', orgs.inviteStaff],
  ['/api/orgs/staff/claim', orgs.claimStaffInvite],
  ['/api/orgs/staff/remove', orgs.removeStaff],
  ['/api/orgs/staff/sports', orgs.setSportLead],
  ['/api/orgs/roster/import', orgs.importRoster],
  ['/api/orgs/roster/update', orgs.updateMember],
  ['/api/orgs/roster/renew-claim', orgs.renewClaim],
  ['/api/orgs/roster/claim', orgs.claimRoster],
  ['/api/orgs/teams', orgs.createOrgTeam],
  ['/api/orgs/circles', orgs.createOrgCircle],
  ['/api/orgs/teams/ask', orgTeams.askOrgTeam],
  ['/api/orgs/teams/ask/drop', orgTeams.dropOrgTeamRequest],
  ['/api/orgs/teams/requests', orgTeams.orgTeamRequests],
  ['/api/orgs/teams/leave', orgTeams.leaveOrganisation],
  ['/api/orgs/join-request', orgs.requestToJoinOrg],
  ['/api/orgs/join-request/decide', orgs.decideOrgJoin],
  ['/api/orgs/teams/squad', orgs.setSquad],
  ['/api/orgs/teams/coach', orgs.addTeamCoach],
  ['/api/orgs/transfer-director', orgs.transferDirector],
  ['/api/orgs/charity', orgs.submitCharityProof],
  ['/api/admin/charity/review', adminTools.reviewCharity],
  ['/api/admin/partners', adminTools.savePartner],
  ['/api/admin/orgs/review', adminTools.reviewOrg],
  ['/api/admin/admins', adminTools.setAdmin],
  ['/api/admin/admins/remove', adminTools.removeAdmin],
];
for (const [path, run] of orgPosts) {
  app.post(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(createServiceClient(), userId, req.body ?? {}));
    } catch (err) {
      sendError(res, err, path);
    }
  });
}
socialGet('/api/admin/orgs', 'organisations to review', (u, _p, q) => adminTools.listOrgsForReview(createServiceClient(), u, q['status'] ?? 'pending'));
socialGet('/api/admin/partners', 'partner pipeline', (u) => adminTools.listPartners(createServiceClient(), u));
socialGet('/api/admin/charity', 'charity reviews', (u, _p, q) => adminTools.listCharityForReview(createServiceClient(), u, q['status'] ?? 'submitted'));
socialGet('/api/admin/admins', 'admins', (u) => adminTools.listAdmins(createServiceClient(), u));
socialGet('/api/admin/audit', 'admin audit', (u) => adminTools.auditTrail(createServiceClient(), u));
app.get('/api/orgs/join/:code', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await orgs.staffInvitePreview(createServiceClient(), String(req.params['code']).slice(0, 40)));
  } catch (err) {
    sendError(res, err, 'staff invite preview');
  }
});
app.get('/api/venue-join/:code', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await vb.managerInvitePreview(createServiceClient(), String(req.params['code']).slice(0, 40)));
  } catch (err) {
    sendError(res, err, 'venue manager link preview');
  }
});
// The school's consent link opens signed out: it names the school and the class, nothing about any child.
app.get('/api/parent-links/:code', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const { parentLinkPreview } = await import('./consent.js');
    res.json(await parentLinkPreview(createServiceClient(), String(req.params['code']).slice(0, 40)));
  } catch (err) {
    sendError(res, err, 'parent link preview');
  }
});
app.get('/api/orgs/roster-claim/:code', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const preview = await orgs.rosterClaimPreview(createServiceClient(), String(req.params['code']).slice(0, 40));
    res.json(withoutChildName(preview as Record<string, unknown>, await signedInViewer(req)));
  } catch (err) {
    sendError(res, err, 'roster claim preview');
  }
});

// --- Courts, tables and pitches (courts.ts): the Day board and "send to court" ---------------------------------------
socialGet('/api/courts/:id/day', 'day board', (u, p) => courts.dayBoard(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/competitions/:id/performers', 'performers', (_u, p) => topPerformers(createServiceClient(), uuidOr404(p['id'])));
socialGet('/api/ties/:fixtureId', 'ties', (u, p) => ties.tieView(createServiceClient(), u, uuidOr404(p['fixtureId'])));
socialGet('/api/courts/:id', 'courts', (_u, p) => courts.courtLabels(createServiceClient(), uuidOr404(p['id'])));
// Leagues, claiming a team, squads.
socialGet('/api/leagues/mine', 'my leagues', (u) => leagues.myLeagues(createServiceClient(), u));
socialGet('/api/leagues/browse', 'leagues', (u, _p, q) => leagues.browseLeagues(createServiceClient(), u, q));
socialGet('/api/leagues/invite/:code', 'league invite', (_u, p) => leagues.leagueInvitePreview(createServiceClient(), String(p['code'] ?? '')));
socialGet('/api/leagues/:id/desk', 'league desk', (u, p, q) => leagues.leagueDesk(createServiceClient(), u, uuidOr404(p['id']), q['season'] ?? null));
socialGet('/api/leagues/:id/next-season', 'next season', (u, p, q) => leagues.nextSeasonPlan(createServiceClient(), u, uuidOr404(p['id']), uuidOr404(q['from']), Number(q['move'] ?? 1)));
socialGet('/api/teams/:id/claim', 'team claim', (u, p) => teamClaims.teamClaimState(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/teams-find', 'find teams', (u, _p, q) => teamClaims.findTeams(createServiceClient(), u, String(q['search'] ?? '')));
// The yearly fee: where each of these stands, for the people who can pay it.
socialGet('/api/fees/quote', 'yearly fee price', (u, _p, q) => import('./fees.js').then((f) => f.feeQuote(createServiceClient(), u, q['kind'] === 'school' || q['kind'] === 'organisation' ? q['kind'] : 'team')));
socialGet('/api/orgs/:id/consents', 'parent consents', (u, p) => import('./consent.js').then((m) => m.consentBoard(createServiceClient(), u, { orgId: uuidOr404(p['id']) })));
socialGet('/api/policies', 'the terms', (u) => import('./safeguarding.js').then((m) => m.policyStatus(createServiceClient(), u)));
socialGet('/api/admin/safeguarding', 'safeguarding reports', (u) => import('./safeguarding.js').then((m) => m.listConcerns(createServiceClient(), u)));
socialGet('/api/plans', 'plan prices', (u) => import('./fees.js').then((f) => f.planPrices(createServiceClient(), u)));
socialGet('/api/orgs/:id/places', 'team places', (u, p) => import('./plans.js').then((m) => m.orgPlaces(createServiceClient(), u, { orgId: uuidOr404(p['id']) })));
socialGet('/api/fees', 'yearly fee', (u, _p, q) => import('./fees.js').then((f) => f.feeStatus(createServiceClient(), u, { teamIds: String(q['teamIds'] ?? '').split(',').filter(Boolean), orgId: q['orgId'] || undefined })));
socialGet('/api/admin/fees', 'fee report', (u) => import('./fees.js').then((f) => f.feeReport(createServiceClient(), u)));
socialGet('/api/team-merges', 'team merges', (u) => teamClaims.pendingMerges(createServiceClient(), u));
socialGet('/api/competitions/:id/squads/:teamId', 'squad', (u, p) => teamClaims.getSquad(createServiceClient(), u, uuidOr404(p['id']), uuidOr404(p['teamId'])));

const courtPosts: [string, (svc: ReturnType<typeof createServiceClient>, u: string, body: unknown) => Promise<unknown>][] = [
  ['/api/courts/add', courts.addCourts],
  ['/api/courts/update', courts.updateCourt],
  ['/api/courts/remove', courts.removeCourt],
  ['/api/courts/send', courts.sendToCourt],
  ['/api/courts/stream', courts.setStream],
  ['/api/ties/template', ties.setTieTemplate],
  ['/api/ties/lineup', ties.setTieLineup],
  ['/api/ties/record', ties.recordTieGame],
  ['/api/ties/submit-lineup', ties.submitLineup],
  ['/api/ties/substitute', ties.substitute],
  ['/api/ties/sheet', ties.recordTieSheet],
  ['/api/ties/frame', ties.recordTieFrame],
  ['/api/ties/undo', ties.undoTie],
  ['/api/ties/decider', ties.addDecider],
  ['/api/fixtures/ask-move', ties.proposeMove],
  ['/api/fixtures/answer-move', ties.answerMove],
  ['/api/leagues/create', leagues.createLeague],
  ['/api/leagues/update', leagues.updateLeague],
  ['/api/leagues/match-teams', leagues.matchTeams],
  ['/api/leagues/add-team', leagues.addLeagueTeam],
  ['/api/leagues/leave', leagues.leaveLeague],
  ['/api/leagues/fill-fixtures', leagues.fillFixtures],
  ['/api/leagues/add-games', leagues.addGames],
  ['/api/leagues/bring-season', leagueImport.bringSeason],
  ['/api/leagues/cuescore', (_svc, _u, body) => leagueImport.readCuescore(body)],
  ['/api/leagues/opening-table', leagues.openingTable],
  ['/api/leagues/adjust-points', leagues.adjustPoints],
  ['/api/leagues/remove-adjustment', leagues.removeAdjustment],
  ['/api/leagues/award-result', leagues.awardResult],
  ['/api/leagues/squad-rules', leagues.setSquadRules],
  ['/api/leagues/points', leagues.setPoints],
  ['/api/leagues/next-season', leagues.startNextSeason],
  ['/api/leagues/close-season', leagues.closeSeason],
  ['/api/leagues/invite', leagues.inviteLeagueAdmin],
  ['/api/leagues/join', leagues.joinLeagueTeam],
  ['/api/leagues/remove-person', leagues.removeLeagueAdmin],
  ['/api/teams/claim', teamClaims.requestClaim],
  ['/api/teams/claim/decide', teamClaims.decideClaim],
  ['/api/teams/claim/reverse', teamClaims.reverseClaim],
  ['/api/teams/merge', teamClaims.requestMerge],
  ['/api/teams/merge/decide', teamClaims.decideMerge],
  ['/api/orgs/agreement', (svc, u, body) => import('./consent.js').then((m) => m.acceptAgreement(svc, u, body))],
  ['/api/orgs/parent-links', (svc, u, body) => import('./consent.js').then((m) => m.createParentLink(svc, u, body))],
  ['/api/orgs/parent-links/revoke', (svc, u, body) => import('./consent.js').then((m) => m.revokeParentLink(svc, u, body))],
  ['/api/orgs/consents/decide', (svc, u, body) => import('./consent.js').then((m) => m.decideConsent(svc, u, body))],
  ['/api/parent-links/consent', (svc, u, body) => import('./consent.js').then((m) => m.giveConsent(svc, u, body))],
  ['/api/policies/accept', (svc, u, body) => import('./safeguarding.js').then((m) => m.acceptPolicies(svc, u, body))],
  ['/api/safeguarding/report', (svc, u, body) => import('./safeguarding.js').then((m) => m.reportConcern(svc, u, body))],
  ['/api/admin/safeguarding/close', (svc, u, body) => import('./safeguarding.js').then((m) => m.closeConcern(svc, u, body))],
  ['/api/orgs/staff/checked', (svc, u, body) => import('./safeguarding.js').then((m) => m.declareStaffChecked(svc, u, body))],
  ['/api/orgs/places', (svc, u, body) => import('./plans.js').then((m) => m.setOrgPlace(svc, u, body))],
  ['/api/fees/pay-link', (svc, u, body) => import('./fees.js').then((f) => f.feePayLink(svc, u, body))],
  ['/api/squads/register', teamClaims.registerPlayers],
  ['/api/squads/release', teamClaims.releasePlayer],
  ['/api/squads/link', teamClaims.linkSquadPlayer],
  ['/api/follows/alerts', social.setFollowAlerts],
];
for (const [path, run] of courtPosts) {
  app.post(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(createServiceClient(), userId, req.body ?? {}));
    } catch (err) {
      sendError(res, err, path);
    }
  });
}

// --- Pool and billiards (pool.ts): tournaments, casual challenges, ratings ----------------------------------------
socialGet('/api/pool/me', 'my pool', (u) => pool.myPool(createServiceClient(), u));
socialGet('/api/pool/opponents', 'pool opponents', (u) => pool.poolOpponents(createServiceClient(), u));
socialGet('/api/pool/rankings', 'pool rankings', (u, _p, q) => {
  const one = (k: string) => (typeof q[k] === 'string' && q[k] ? { [k]: q[k].slice(0, 80) } : {});
  return poolRankings.poolLeaderboard(createServiceClient(), u, { ...one('game'), ...one('country'), ...one('town'), ...(q['club'] ? { club: uuidOr404(q['club']) } : {}) });
});
socialGet('/api/pool/my-rankings', 'pool rankings', (u) => poolRankings.myRankings(createServiceClient(), u));
socialGet('/api/pool/players/:id', 'pool record', (u, p) => poolRankings.playerPool(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/pool/clubs/:id', 'club players', (u, p) => poolRankings.clubPool(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/pool/events/:id', 'pool tournament', (u, p) => pool.poolView(createServiceClient(), u, uuidOr404(p['id'])));
socialGet('/api/pool/events/:id/late', 'late places', (u, p) => poolNight.lateView(createServiceClient(), u, uuidOr404(p['id'])));
/** A new date has to be ahead of us. */
const ahead = (run: (svc: ReturnType<typeof createServiceClient>, u: string, body: unknown) => Promise<unknown>) => (svc: ReturnType<typeof createServiceClient>, u: string, body: unknown) => {
  refusePast((body as { startsAt?: unknown } | null)?.startsAt, 'it');
  return run(svc, u, body);
};
const poolPosts: [string, (svc: ReturnType<typeof createServiceClient>, u: string, body: unknown) => Promise<unknown>][] = [
  ['/api/pool/events', (svc, u, body) => {
    refusePast((body as { settings?: { startsAt?: unknown } } | null)?.settings?.startsAt, 'a pool tournament');
    return pool.createPoolEvent(svc, u, body);
  }],
  ['/api/pool/events/cancel', pool.cancelPool],
  ['/api/pool/events/settings', pool.updatePoolSettings],
  ['/api/pool/events/open-entries', pool.openPoolEntries],
  ['/api/pool/events/enter', pool.enterPool],
  ['/api/pool/events/cancel-entry', pool.cancelPoolEntry],
  ['/api/pool/events/draw', pool.drawPool],
  ['/api/pool/events/draw-preview', pool.previewPoolDraw],
  ['/api/pool/events/seeds', pool.setPoolSeeds],
  ['/api/pool/events/start-knockout', pool.startPoolKnockout],
  ['/api/pool/events/players', poolNight.addPlayers],
  ['/api/pool/events/starts', poolNight.setStarts],
  ['/api/pool/events/late-player', poolNight.addLate],
  ['/api/pool/events/move', ahead(poolNight.movePool)],
  ['/api/pool/events/again', ahead(poolNight.runAgain)],
  ['/api/pool/rankings/save', poolRankings.saveRanking],
  ['/api/pool/rankings/remove', poolRankings.removeRanking],
  ['/api/pool/entries/cash', poolNight.markCash],
  ['/api/pool/entries/mine', poolNight.askForName],
  ['/api/pool/entries/mine/answer', poolNight.answerName],
  ['/api/pool/matches/award', pool.awardMatch],
  ['/api/pool/matches/move', poolNight.moveMatch],
  ['/api/pool/matches/report', pool.reportFrames],
  ['/api/pool/matches/confirm', pool.confirmFrames],
  ['/api/pool/matches/withdraw', pool.withdrawFrames],
  ['/api/pool/matches/dispute', pool.disputeFrames],
  ['/api/pool/challenges', pool.challengePlayer],
  ['/api/pool/challenges/record', pool.recordCasualResult],
  ['/api/pool/challenges/respond', pool.respondChallenge],
  ['/api/pool/challenges/cancel', pool.cancelChallenge],
  // Money games: built but switched off (stakes.ts refuses until enabled with a connected payment provider).
  ['/api/pool/stakes/offer', stakes.offerStake],
  ['/api/pool/stakes/pay-in', stakes.payIn],
];
for (const [path, run] of poolPosts) {
  app.post(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(createServiceClient(), userId, req.body ?? {}));
    } catch (err) {
      sendError(res, err, path);
    }
  });
}

// --- Phone app: device tokens and the push switch (push.ts) --------------------------------------------------------
socialGet('/api/devices/state', 'push state', (u) => push.pushState(createServiceClient(), u));
const devicePosts: [string, (svc: ReturnType<typeof createServiceClient>, u: string, body: unknown) => Promise<unknown>][] = [
  ['/api/devices/register', push.registerDevice],
  ['/api/devices/unregister', push.unregisterDevice],
  ['/api/devices/push', push.setPushEnabled],
];
for (const [path, run] of devicePosts) {
  app.post(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(createServiceClient(), userId, req.body ?? {}));
    } catch (err) {
      sendError(res, err, path);
    }
  });
}

// --- Seasons (seasons.ts): associations, zones, organiser rules, progression ---------------------------------------
socialGet('/api/seasons', 'seasons', () => seasons.listSeasons(createServiceClient()));
socialGet('/api/seasons/:id', 'season', (u, p) => seasons.seasonView(createServiceClient(), u, uuidOr404(p['id'])));
const seasonPosts: [string, (svc: ReturnType<typeof createServiceClient>, u: string, body: unknown) => Promise<unknown>][] = [
  ['/api/seasons', seasons.createSeason],
  ['/api/seasons/update', seasons.updateSeason],
  ['/api/seasons/register', seasons.registerForSeason],
  ['/api/seasons/decide', seasons.decideMember],
  ['/api/seasons/withdraw', seasons.withdrawFromSeason],
  ['/api/seasons/competitions', seasons.createSeasonCompetition],
  ['/api/seasons/competitions/rules', seasons.setCompetitionRules],
  ['/api/seasons/competitions/eligibility', seasons.eligibilityReport],
  ['/api/seasons/competitions/progress', seasons.progressQualifiers],
  // Billing (billing.ts): season registration fees and team entry fees, paid on WaitApp.
  ['/api/seasons/payments/open', billing.openSeasonPayments],
  ['/api/seasons/payments/link', billing.seasonPayLink],
  ['/api/competitions/team-fee', billing.setTeamEntryFee],
  ['/api/competitions/team-fee/open', billing.openTeamEntryPayments],
  ['/api/competitions/team-fee/link', billing.teamPayLink],
];
for (const [path, run] of seasonPosts) {
  app.post(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await run(createServiceClient(), userId, req.body ?? {}));
    } catch (err) {
      sendError(res, err, path);
    }
  });
}

// Hourly (Cloud Scheduler job chabuka-race-reminders, CRON_SECRET header): race reminders that are due (race-pack eve, race eve, gates soon).
app.post('/api/internal/races/reminders', async (req, res) => {
  if (!cronAllowed(req.get('x-cron-secret'))) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  try {
    const { runRaceReminders } = await import('./raceReminders.js');
    const svc = createServiceClient();
    const races = await runRaceReminders(svc).catch((err: unknown) => {
      console.error('race reminders failed', err instanceof Error ? err.message : 'unknown');
      return { failed: true };
    });
    // The same hourly run sends league followers their kick-off alerts and the Monday round-up.
    const follows = await leagues.runFollowAlerts(svc).catch(() => null);
    // And it closes, asks about and finishes off games nobody has tended.
    const { tendGames } = await import('./untended.js');
    const { runFeeReminders } = await import('./fees.js');
    const fees = await runFeeReminders(svc).catch(() => null);
    const { clearOldEmergencyContacts } = await import('./safeguarding.js');
    await clearOldEmergencyContacts(svc).catch(() => null);
    res.json({ ...races, follows, fees, games: await tendGames(svc) });
  } catch (err) {
    sendError(res, err, 'race reminders');
  }
});

// Daily (Cloud Scheduler, with the CRON_SECRET header): keep every weekly series four games ahead.
app.post('/api/internal/series/top-up', async (req, res) => {
  if (!cronAllowed(req.get('x-cron-secret'))) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  try {
    res.json(await topUpAllSeries(createServiceClient()));
  } catch (err) {
    sendError(res, err, 'series top-up');
  }
});

app.post('/api/internal/records/backfill', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.json(await records.backfillRecords(createServiceClient(), userId));
  } catch (err) {
    sendError(res, err, 'records backfill');
  }
});

app.get('/api/my/races', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json({ races: await races.myRaces(createServiceClient(), userId) });
  } catch (err) {
    sendError(res, err, 'my races');
  }
});

phase2Get('/api/my/needs-you', 'needs you', (userId) => needsYou(createServiceClient(), userId));
phase2Post('/api/notifications/now', z.object({ ids: z.array(z.string().uuid()).max(100) }), 'notifications now', (userId, body) => notesNow(createServiceClient(), userId, body.ids));
phase2Get('/api/games/:kind/:id/history', 'game history', (userId, p) => gameHistory(createServiceClient(), userId, z.enum(['match', 'fixture']).parse(p['kind']), uuidParam.parse(p['id'])));

app.get('/api/my/venues', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json({ venues: await vb.myVenues(createServiceClient(), userId) });
  } catch (err) {
    sendError(res, err, 'my venues');
  }
});
app.get('/api/my/bookings', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json({ bookings: await vb.myBookings(createServiceClient(), userId) });
  } catch (err) {
    sendError(res, err, 'my bookings');
  }
});

app.get('/api/venues/:id/spaces', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = z.string().uuid().safeParse(req.params['id']);
  if (!id.success) {
    res.status(404).json({ error: 'Venue not found.' });
    return;
  }
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await getVenueSpaces(createServiceClient(), id.data));
  } catch (err) {
    sendError(res, err, 'venue spaces');
  }
});

app.get('/api/venues/:id/spaces/:typeId/availability', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = z.string().uuid().safeParse(req.params['id']);
  const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(req.query['date']);
  if (!id.success || !date.success) {
    res.status(400).json({ error: 'Choose a space and a date.' });
    return;
  }
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await getVenueAvailability(createServiceClient(), id.data, String(req.params['typeId'] ?? ''), date.data));
  } catch (err) {
    sendError(res, err, 'venue availability');
  }
});

app.post('/api/venues/:id/book-space', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const parsed = bookSpaceSchema.safeParse({ ...(req.body ?? {}), venueId: req.params['id'] });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check your booking details.' });
    return;
  }
  try {
    res.json({ booking: await bookSpace(createServiceClient(), userId, parsed.data) });
  } catch (err) {
    sendError(res, err, 'book space');
  }
});

app.get('/api/my/space-bookings', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.set('Cache-Control', 'no-store');
    res.json({ bookings: await listMySpaceBookings(createServiceClient(), userId) });
  } catch (err) {
    sendError(res, err, 'my space bookings');
  }
});

// --- Ticketed games (WaitApp ticket engine) ---------------------------------
// All writes go through the service role inside waitapp.ts, after the caller
// is identified and checked as the game's organiser.

// --- Phase 2: availability, lineups, team admin, rule books, timekeeper --------
// Same shape as the scoreboard routes: authenticate, validate, then the module
// checks permissions and works on the service client.

const subjectType = z.enum(['fixture', 'match']);
const uuidParam = z.string().uuid();

function phase2Get<T>(path: string, label: string, run: (userId: string, params: Record<string, string>) => Promise<T>): void {
  app.get(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.json(await run(userId, req.params as Record<string, string>));
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(404).json({ error: 'Not found.' });
        return;
      }
      sendError(res, err, label);
    }
  });
}

function phase2Post<S extends z.ZodTypeAny, T>(path: string, schema: S, label: string, run: (userId: string, body: z.infer<S>, params: Record<string, string>) => Promise<T>): void {
  app.post(path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the details and try again.' });
      return;
    }
    try {
      res.json((await run(userId, parsed.data, req.params as Record<string, string>)) ?? { ok: true });
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(404).json({ error: 'Not found.' });
        return;
      }
      sendError(res, err, label);
    }
  });
}

phase2Get('/api/availability/:type/:id', 'availability read', (userId, p) =>
  getAvailability(createServiceClient(), userId, subjectType.parse(p['type']), uuidParam.parse(p['id'])),
);
phase2Post('/api/availability', availabilityResponseSchema, 'availability answer', (userId, body) => respondAvailability(createServiceClient(), userId, body));
phase2Post('/api/availability/:type/:id/remind', z.object({}), 'availability remind', (userId, _b, p) =>
  remindAvailability(createServiceClient(), userId, subjectType.parse(p['type']), uuidParam.parse(p['id'])),
);
phase2Get('/api/lineups/:type/:id', 'lineups read', (userId, p) =>
  getLineups(createServiceClient(), userId, subjectType.parse(p['type']), uuidParam.parse(p['id'])),
);
phase2Post('/api/lineups', saveLineupSchema, 'lineup save', (userId, body) => saveLineup(createServiceClient(), userId, body));
phase2Get('/api/teams/:id/admin', 'team admin read', (userId, p) => getTeamAdmin(createServiceClient(), userId, uuidParam.parse(p['id'])));
phase2Post('/api/teams/join', joinTeamSchema, 'team join', (userId, body) => requestJoinTeam(createServiceClient(), userId, body));
phase2Post('/api/teams/requests/respond', respondJoinRequestSchema, 'team join answer', (userId, body) => respondJoinRequest(createServiceClient(), userId, body));
phase2Post('/api/teams/shirt', setShirtNumberSchema, 'shirt number', async (userId, body) => {
  await setShirtNumber(createServiceClient(), userId, body);
  return { ok: true };
});
phase2Post('/api/teams/transfer', transferOwnershipSchema, 'team transfer', async (userId, body) => {
  await transferOwnership(createServiceClient(), userId, body);
  return { ok: true };
});
phase2Post('/api/teams/settings', teamSettingsSchema, 'team settings', async (userId, body) => {
  await updateTeamSettings(createServiceClient(), userId, body);
  return { ok: true };
});
phase2Get('/api/rulebooks/:type/:id', 'rule book read', (userId, p) =>
  getRuleBook(createServiceClient(), userId, { type: z.enum(['match', 'fixture', 'competition', 'team']).parse(p['type']), id: uuidParam.parse(p['id']) }),
);
phase2Post('/api/rulebooks', saveRuleBookSchema, 'rule book save', (userId, body) => saveRuleBook(createServiceClient(), userId, body));
phase2Get('/api/competitions/:id/entries', 'competition entries', (userId, p) => entriesForOrganiser(createServiceClient(), userId, uuidParam.parse(p['id'])));
phase2Get('/api/series/:id', 'series read', (userId, p) => getSeries(createServiceClient(), userId, uuidParam.parse(p['id'])));
phase2Post('/api/scoreboards/:id/timekeeper', z.object({ timekeeperId: z.string().uuid().nullable() }), 'scoreboard timekeeper', async (userId, body, p) => {
  await appointTimekeeper(createServiceClient(), userId, uuidParam.parse(p['id']), body.timekeeperId);
  return { ok: true };
});

function sendError(res: express.Response, err: unknown, label: string): void {
  const { status, message } = toHttpError(err);
  if (status >= 500) console.error(`${label} failed:`, err);
  res.status(status).json({ error: message });
}

app.get('/api/waitapp/link', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.json({ link: await getLinkSummary(createServiceClient(), userId) });
  } catch (err) {
    sendError(res, err, 'waitapp link read');
  }
});

app.post('/api/waitapp/connect-url', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    // Sets up or connects the person's own organiser account, named as the one who is paid.
    const svc = createServiceClient();
    const { data } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
    const name = ((data as { name?: string | null } | null)?.name ?? '').trim();
    res.json(await startOrganiserConnect(svc, userId, { kind: 'person', payeeName: name.length >= 2 ? name.slice(0, 80) : 'Account holder' }));
  } catch (err) {
    sendError(res, err, 'waitapp connect-url');
  }
});

app.post('/api/account/under-age', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.json(await guardians.forgetUnderAgeSignUp(createServiceClient(), userId));
  } catch (err) {
    sendError(res, err, 'under-age sign-up');
  }
});

app.post('/api/waitapp/link', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const parsed = z.object({ code: z.string().min(10).max(200), state: z.string().min(10).max(400) }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Missing link details.' });
    return;
  }
  try {
    const { code, state } = parsed.data;
    const svc = createServiceClient();
    res.json({ link: await (isOrganiserState(state) ? completeOrganiserConnect(svc, userId, code, state) : completeLink(svc, userId, code, state)) });
  } catch (err) {
    sendError(res, err, 'waitapp link');
  }
});

app.delete('/api/waitapp/link', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    await removeLink(createServiceClient(), userId);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, 'waitapp unlink');
  }
});

const entityParams = z.object({ kind: z.enum(['team', 'org', 'circle']), id: z.string().uuid() });

app.post('/api/waitapp/organiser', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const parsed = organiserStartSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Name the adult who is paid.' });
    return;
  }
  try {
    res.json(await startOrganiserConnect(createServiceClient(), userId, parsed.data));
  } catch (err) {
    sendError(res, err, 'waitapp organiser start');
  }
});

app.get('/api/waitapp/organiser/:kind/:id', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const parsed = entityParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(404).json({ error: 'Not found.' });
    return;
  }
  try {
    res.json({ account: await entityAccount(createServiceClient(), userId, parsed.data.kind, parsed.data.id) });
  } catch (err) {
    sendError(res, err, 'waitapp organiser read');
  }
});

app.delete('/api/waitapp/organiser/:kind/:id', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const parsed = entityParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(404).json({ error: 'Not found.' });
    return;
  }
  try {
    await removeEntityAccount(createServiceClient(), userId, parsed.data.kind, parsed.data.id);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, 'waitapp organiser unlink');
  }
});

// Connecting your own two accounts, and a circle choosing what WaitApp may show.
function personRoute(method: 'get' | 'post' | 'put' | 'delete', path: string, label: string, run: (m: typeof import('./waitappPages.js'), userId: string, req: express.Request) => Promise<unknown>) {
  app[method](path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.json(await run(await import('./waitappPages.js'), userId, req));
    } catch (err) {
      sendError(res, err, label);
    }
  });
}
const circleId = (req: express.Request) => z.string().uuid().parse(req.params['id']);
personRoute('get', '/api/waitapp/person', 'waitapp person read', async (m, u) => ({ account: await m.personAccount(createServiceClient(), u) }));
personRoute('post', '/api/waitapp/person/start', 'waitapp person start', (m, u) => m.startPersonConnect(createServiceClient(), u));
personRoute('post', '/api/waitapp/person', 'waitapp person connect', async (m, u, req) => ({ account: await m.completePersonConnect(createServiceClient(), u, req.body) }));
personRoute('delete', '/api/waitapp/person', 'waitapp person disconnect', async (m, u) => (await m.removePersonConnect(createServiceClient(), u), { ok: true }));
personRoute('get', '/api/circles/:id/waitapp-sharing', 'circle sharing read', (m, u, req) => m.circleSharing(createServiceClient(), circleId(req), u));
personRoute('put', '/api/circles/:id/waitapp-sharing', 'circle sharing', (m, u, req) => m.setCircleSharing(createServiceClient(), circleId(req), u, req.body));

// The money page of a team, club or circle: membership fees, who has paid, fundraisers (money.ts).
function moneyRoute(method: 'get' | 'post', path: string, label: string, run: (m: typeof import('./money.js'), userId: string, req: express.Request) => Promise<unknown>) {
  app[method](path, async (req, res) => {
    const userId = await authedUserId(req, res);
    if (!userId) return;
    try {
      res.json(await run(await import('./money.js'), userId, req));
    } catch (err) {
      sendError(res, err, label);
    }
  });
}
const itemId = (req: express.Request) => z.string().uuid().parse(req.params['id']);
moneyRoute('get', '/api/money-due', 'money due', (m, u) => m.myDues(createServiceClient(), u));
moneyRoute('get', '/api/money/:kind/:id', 'money read', (m, u, req) => {
  const p = entityParams.parse(req.params);
  return m.moneyPage(createServiceClient(), u, p.kind, p.id);
});
moneyRoute('post', '/api/money/:kind/:id', 'money create', (m, u, req) => {
  const p = entityParams.parse(req.params);
  return m.createMoneyItem(createServiceClient(), u, p.kind, p.id, req.body);
});
moneyRoute('post', '/api/money-items/:id/close', 'money close', (m, u, req) => m.closeMoneyItem(createServiceClient(), u, itemId(req)));
moneyRoute('post', '/api/money-items/:id/mark', 'money mark', (m, u, req) => m.markPaid(createServiceClient(), u, itemId(req), req.body));
moneyRoute('post', '/api/money-items/:id/pay', 'money pay', (m, u, req) => m.membershipPayLink(createServiceClient(), u, itemId(req), req.body));

// Whether the person runs this team for its school or club (director, or the sport's lead).
app.get('/api/teams/:id/runs', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const id = z.string().uuid().safeParse(req.params['id']);
  if (!id.success) {
    res.status(404).json({ error: 'Not found.' });
    return;
  }
  try {
    const { runsTeamForOrg } = await import('./sportLeads.js');
    res.json({ runs: await runsTeamForOrg(createServiceClient(), id.data, userId) });
  } catch (err) {
    sendError(res, err, 'team runs');
  }
});

app.get('/api/waitapp/activity-rules', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.json(await activityRules());
  } catch (err) {
    sendError(res, err, 'waitapp activity rules');
  }
});

app.post('/api/waitapp/ticketing', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const parsed = ticketingInputSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the ticket details.' });
    return;
  }
  try {
    res.json({ ticketing: await createTicketing(createServiceClient(), userId, parsed.data) });
  } catch (err) {
    sendError(res, err, 'waitapp ticketing');
  }
});

app.post('/api/waitapp/ticketing/refresh', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  const parsed = z.object({ matchId: z.string().uuid() }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Missing game.' });
    return;
  }
  try {
    res.json({ ticketing: await refreshTicketing(createServiceClient(), userId, parsed.data.matchId) });
  } catch (err) {
    sendError(res, err, 'waitapp refresh');
  }
});

// Called once after sign-in: attaches tickets bought before the account existed.
app.post('/api/waitapp/claim', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    res.json(await claimTickets(createServiceClient(), userId));
  } catch (err) {
    sendError(res, err, 'waitapp claim');
  }
});

app.get('/api/calendar/:matchId.ics', async (req, res) => {
  const userId = await authedUserId(req, res);
  if (!userId) return;
  try {
    const db = createUserClient((/^Bearer\s+(.+)$/.exec(req.header('authorization') ?? '')?.[1] ?? ''));
    const { data, error } = await db.from('matches').select('*').eq('id', req.params['matchId'] ?? '').maybeSingle();
    if (error) throw error;
    if (!data) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const match = matchSchema.parse(data);
    const location = formatEventLocation({
      name: match.venue_name,
      area: match.area,
      lat: match.lat ?? null,
      lng: match.lng ?? null,
    });
    const ics = buildIcs({
      id: match.id,
      title: match.title,
      startsAt: match.starts_at,
      location,
      description: `Chabuka match. Add to Google Calendar: ${googleCalendarUrl({ title: match.title, startsAt: match.starts_at, location })}`,
    });
    res.setHeader('content-type', 'text/calendar; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="chabuka-${match.id}.ics"`);
    res.send(ics);
  } catch (err) {
    const { status, message } = toHttpError(err);
    res.status(status).json({ error: message });
  }
});

app.post('/mcp', async (req, res) => {
  try {
    await handleMcpRequest(req, res as never);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.status(500).json({ error: 'MCP request failed.' });
  }
});

// Anything a route let through. A badly formed request is not our failure.
app.use((err: { status?: number }, _req: express.Request, _res: express.Response, next: express.NextFunction) => {
  if ((err.status ?? 500) >= 500) Sentry.captureException(err);
  next(err);
});

app.listen(port, () => {
  console.log(`chabuka api listening on ${port}`);
});

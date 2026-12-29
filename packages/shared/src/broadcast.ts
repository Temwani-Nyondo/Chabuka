// What an organiser can change about their event on Chabuka TV, and the links that let someone without an account
// keep score.
import { z } from 'zod';
import { streamUrlField } from './streams.js';

const uuid = z.string().uuid();
const link = z.url().max(2000).refine((u) => /^https?:\/\//i.test(u), 'Use a web address that starts with https://');

/** Screens an organiser may switch off. The clock, what is on now and full time always show. */
export const BROADCAST_SCREENS = ['map', 'splits', 'champion', 'course', 'results', 'h2h', 'draw', 'table', 'next', 'side'] as const;
export type BroadcastScreen = (typeof BROADCAST_SCREENS)[number];

export const broadcastSlideSchema = z.object({
  id: z.string().min(1).max(64),
  url: link,
  caption: z.string().trim().max(120).nullable().default(null),
  seconds: z.number().int().min(6).max(60).default(12),
});
export type BroadcastSlide = z.infer<typeof broadcastSlideSchema>;

export const broadcastSchema = z.object({
  /** The title sponsor under the event name. */
  presentedBy: z.boolean().default(true),
  /** Sponsor logos taking turns in the corner. */
  sponsorBadge: z.boolean().default(true),
  /** A full screen of all the sponsors, now and then. */
  sponsorScreen: z.boolean().default(true),
  /** A line that leads the strip along the bottom. */
  message: z.string().trim().max(160).nullable().default(null),
  slides: z.array(broadcastSlideSchema).max(12).default([]),
  hidden: z.array(z.enum(BROADCAST_SCREENS)).max(BROADCAST_SCREENS.length).default([]),
  /** School activity days only: they are not competitions, so their sponsors are kept here. */
  sponsors: z.array(z.object({ id: z.string().min(1).max(64), name: z.string().trim().min(1).max(120), logo_url: link.nullable().default(null), tier: z.enum(['title', 'gold', 'partner', 'supporter']).default('partner') })).max(30).default([]),
  /** School activity days only: list it in the public channel guide. Off, it is seen by whoever has the link. */
  listed: z.boolean().default(false),
});
export type Broadcast = z.infer<typeof broadcastSchema>;

const splitPoints = z.object({ distanceId: uuid, km: z.array(z.number().positive().max(1000)).max(20) });

export const saveBroadcastSchema = z.object({
  competitionId: uuid,
  broadcast: broadcastSchema,
  /** Races and golf days: show times or scores before they are official. */
  tvLive: z.boolean().optional(),
  /** School activity days: whether anyone with the link may watch at all. */
  isPublic: z.boolean().optional(),
  streamUrl: streamUrlField,
  splitPoints: z.array(splitPoints).max(30).default([]),
});

export const splitMarkSchema = z.object({
  distanceId: uuid,
  km: z.number().positive().max(1000),
  bib: z.number().int().min(1).max(999_999),
  clientId: z.string().min(6).max(64),
  deviceAt: z.iso.datetime({ offset: true }),
});
export const voidSplitSchema = z.object({ markId: uuid });

// --- scorekeeper links ---------------------------------------------------------------------------

const personName = z.string().trim().min(2, 'Give a name.').max(80);
const phone = z.string().trim().regex(/^\+?[0-9 ]{7,20}$/, 'Give a phone number.');

export const createScoreLinkSchema = z.object({ eventId: uuid, forName: personName, forPhone: phone.nullable().default(null) });
export const revokeScoreLinkSchema = z.object({ linkId: uuid });

const credentials = { token: z.string().min(20).max(100), device: z.string().min(16).max(100) };
export const scoreOpenSchema = z.object({ ...credentials, name: personName.optional(), phone: phone.optional() });
export const scoreWriteSchema = z.object({ ...credentials, action: z.enum(['finish', 'resolve', 'void_finish', 'split', 'void_split', 'golf', 'match', 'places']), input: z.record(z.string(), z.unknown()) });

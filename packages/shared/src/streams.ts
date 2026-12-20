import { z } from 'zod';

// Broadcast links. Chabuka never stores video: an organiser pastes a link to a stream that lives on YouTube, Twitch,
// Facebook, TikTok or elsewhere. Only a short list of hosts can be shown inside the page, and only as an https player
// that loads on a tap. Anything else (TikTok lives cannot be embedded) opens as a plain "Watch live" link.

export type StreamProvider = 'youtube' | 'twitch' | 'facebook' | 'tiktok' | 'other';

export interface StreamLink {
  provider: StreamProvider;
  /** The link as the organiser gave it, cleaned. */
  watchUrl: string;
  /** A player address for an iframe, or null when this one can only be opened. */
  embedUrl: string | null;
  label: string;
}

const LABELS: Record<StreamProvider, string> = { youtube: 'YouTube', twitch: 'Twitch', facebook: 'Facebook', tiktok: 'TikTok', other: 'Watch live' };

const host = (u: URL) => u.hostname.replace(/^(www|m)\./, '').toLowerCase();

/** Reads a pasted link. Returns null when it is not a usable https link. `parent` is this site's host, which Twitch needs. */
export function parseStreamUrl(raw: string | null | undefined, parent = 'chabuka.waitapp.online'): StreamLink | null {
  const text = (raw ?? '').trim();
  if (!text || text.length > 300) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  u.protocol = 'https:';
  u.hash = '';
  const h = host(u);
  const done = (provider: StreamProvider, embedUrl: string | null): StreamLink => ({ provider, watchUrl: u.toString(), embedUrl, label: LABELS[provider] });

  if (h === 'youtube.com' || h === 'youtube-nocookie.com' || h === 'youtu.be') {
    let id: string | null = null;
    if (h === 'youtu.be') id = u.pathname.slice(1).split('/')[0] ?? null;
    else if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = /^\/(?:live|embed|shorts)\/([\w-]{6,20})/.exec(u.pathname);
      id = m?.[1] ?? null;
    }
    if (id && /^[\w-]{6,20}$/.test(id)) return done('youtube', `https://www.youtube-nocookie.com/embed/${id}?rel=0`);
    return done('youtube', null);
  }
  if (h === 'twitch.tv' || h === 'player.twitch.tv') {
    const channel = h === 'player.twitch.tv' ? u.searchParams.get('channel') : u.pathname.split('/').filter(Boolean)[0];
    if (channel && /^\w{3,25}$/.test(channel)) return done('twitch', `https://player.twitch.tv/?channel=${channel}&parent=${encodeURIComponent(parent)}&muted=false`);
    return done('twitch', null);
  }
  if (h === 'facebook.com' || h === 'fb.watch') {
    return done('facebook', `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(u.toString())}&show_text=false`);
  }
  if (h === 'tiktok.com' || h === 'vm.tiktok.com') return done('tiktok', null);
  return done('other', null);
}

/** For forms: empty clears the link; anything else must read as a link. */
export const streamUrlField = z
  .string()
  .trim()
  .max(300)
  .nullable()
  .optional()
  .transform((v, ctx) => {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const link = parseStreamUrl(v);
    if (!link) {
      ctx.addIssue({ code: 'custom', message: 'Paste the link to your live stream, for example from YouTube.' });
      return z.NEVER;
    }
    return link.watchUrl;
  });

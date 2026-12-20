import { useState } from 'react';
import { ExternalLink, Play } from 'lucide-react';
import { parseStreamUrl } from '@chabuka/shared';

// A live stream, by link only: Chabuka holds no video. YouTube, Twitch and Facebook open in a player once tapped, so
// nothing from them loads until someone chooses to watch. TikTok and other links open on their own site.
export default function StreamEmbed({ url, dark = false }: { url: string | null | undefined; dark?: boolean }) {
  const [open, setOpen] = useState(false);
  const link = parseStreamUrl(url, window.location.hostname);
  if (!link) return null;
  if (!link.embedUrl) {
    return (
      <a className={dark ? 'btn' : 'btn btn-ghost'} href={link.watchUrl} target="_blank" rel="noopener noreferrer">
        <ExternalLink size={16} aria-hidden="true" /> {link.provider === 'other' ? 'Watch live' : `Watch live on ${link.label}`}
      </a>
    );
  }
  if (!open) {
    return (
      <button type="button" className={dark ? 'btn' : 'btn btn-primary'} onClick={() => setOpen(true)}>
        <Play size={16} aria-hidden="true" /> Watch live on {link.label}
      </button>
    );
  }
  return (
    <div className="grid gap-2">
      <div className="relative w-full overflow-hidden rounded-xl bg-black" style={{ aspectRatio: '16 / 9' }}>
        <iframe
          src={link.embedUrl}
          title={`Live stream on ${link.label}`}
          className="absolute inset-0 h-full w-full border-0"
          allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
        />
      </div>
      <a className="text-[12px] text-muted" href={link.watchUrl} target="_blank" rel="noopener noreferrer">Open on {link.label}</a>
    </div>
  );
}

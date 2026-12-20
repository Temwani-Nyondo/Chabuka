import { useEffect, useState } from 'react';
import { Copy, MessageCircle } from 'lucide-react';
import { Button, ErrorNote, buttonClass } from './ui';

// A reusable invite link, shared the way people here share: WhatsApp first, then copy. The link is fetched when this
// shows (the server returns the same live link every time), so the WhatsApp tap opens straight away.

export interface ShareableLink {
  url: string;
  text: string;
}

export default function LinkShare({
  load,
  deps,
  whatsappLabel = 'Invite on WhatsApp',
  block,
  hint,
}: {
  /** Fetches (or reuses) the link. */
  load: () => Promise<ShareableLink>;
  /** When to fetch again (the team, club or competition id). */
  deps: string;
  whatsappLabel?: string;
  block?: boolean;
  hint?: string;
}) {
  const [link, setLink] = useState<ShareableLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    setLink(null);
    setError(null);
    load()
      .then((l) => {
        if (live) setLink(l);
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : 'Could not make the link.');
      });
    return () => {
      live = false;
    };
    // `load` is a new function each render; `deps` says when the link would differ.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deps]);

  if (error) return <ErrorNote>{error}</ErrorNote>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <a
          className={`${buttonClass('primary', 'md', block)} no-underline ${link ? '' : 'pointer-events-none opacity-60'}`}
          href={link ? `https://wa.me/?text=${encodeURIComponent(link.text)}` : undefined}
          target="_blank"
          rel="noreferrer"
          aria-disabled={!link}
        >
          <MessageCircle size={16} aria-hidden="true" /> {whatsappLabel}
        </a>
        <Button
          icon={<Copy size={15} />}
          disabled={!link}
          onClick={() =>
            link &&
            void navigator.clipboard?.writeText(link.url).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            })
          }
        >
          {copied ? 'Copied' : 'Copy link'}
        </Button>
      </div>
      {hint ? <p className="m-0 text-[13px] text-muted">{hint}</p> : null}
    </div>
  );
}

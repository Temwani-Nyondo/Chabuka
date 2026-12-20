import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Printer, Tv } from 'lucide-react';
import { Card } from '../ui';
import StreamEmbed from '../StreamEmbed';
import { fetchTv, saveStreamLink } from '../../lib/tv';

// Screens for the day: the venue TV link, the print pack, and the event's broadcast link. Chabuka holds no video: the
// link points at a stream on YouTube, Twitch, Facebook or TikTok and the page only embeds it.
export default function EventScreens({ token, competitionId }: { token: string; competitionId: string }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    fetchTv(competitionId)
      .then((v) => {
        setSaved(v.streamUrl);
        setText(v.streamUrl ?? '');
      })
      .catch(() => undefined);
  }, [competitionId]);
  const tvUrl = `${window.location.origin}/tv/${competitionId}`;
  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await saveStreamLink(token, competitionId, text);
      setSaved(r.streamUrl);
      setText(r.streamUrl ?? '');
      setNote(r.streamUrl ? 'Saved.' : 'Link removed.');
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Could not save the link.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="grid gap-3 p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            void navigator.clipboard?.writeText(tvUrl);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
        >
          <Tv size={16} aria-hidden="true" /> {copied ? 'TV link copied' : 'Copy the venue TV link'}
        </button>
        <a className="btn btn-ghost" href={tvUrl} target="_blank" rel="noopener noreferrer">Open the TV screen</a>
        <Link className="btn btn-ghost" to={`/print/${competitionId}`}>
          <Printer size={16} aria-hidden="true" /> Print the schedule and score sheets
        </Link>
      </div>
      <label className="field">
        Live stream link (YouTube, Twitch, Facebook or TikTok)
        <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="https://www.youtube.com/live/..." inputMode="url" autoCapitalize="none" />
      </label>
      <p className="m-0 text-[12px] text-muted">Chabuka stores the link only, never the video. People tap to watch it inside the event page, or on the TV screen.</p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" disabled={busy || text === (saved ?? '')} onClick={() => void save()}>Save link</button>
        {note ? <span className="text-[13px] text-muted" role="status">{note}</span> : null}
      </div>
      {saved ? <StreamEmbed url={saved} /> : null}
    </Card>
  );
}

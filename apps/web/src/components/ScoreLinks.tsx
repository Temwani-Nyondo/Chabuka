import { useCallback, useEffect, useState } from 'react';
import { runAction } from '../lib/api';
import { fetchScoreLinks } from '../lib/broadcast';
import type { ScoreLink } from '../lib/broadcast';
import { Field, fieldCls } from './CompetitionForms';
import { Button, Card, ErrorNote } from './ui';

// One link for one named person to keep score without an account, and the record of who got it and what they did.

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export default function ScoreLinks({ eventId, token }: { eventId: string; token: string }) {
  const [links, setLinks] = useState<ScoreLink[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [made, setMade] = useState<{ name: string; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!token) return;
    fetchScoreLinks(token, eventId)
      .then(setLinks)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the links.'));
  }, [token, eventId]);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  const create = () =>
    run(async () => {
      const r = await runAction<{ token: string }>('create_score_link', { eventId, forName: name.trim(), forPhone: phone.trim() || null }, token);
      setMade({ name: name.trim(), url: `${window.location.origin}/scorekeeper#${r.token}` });
      setName('');
      setPhone('');
    });

  return (
    <section className="flex flex-col gap-3">
      <h2 className="m-0 text-[16px] font-bold">Scorekeepers</h2>
      <p className="m-0 text-[13px] text-muted">Make a link for each person. No account needed: they give their name and phone number, and the link then works on that phone only. They can enter scores, never publish them.</p>
      {made ? (
        <Card className="flex flex-col gap-2 p-3.5">
          <strong className="text-[14px]">Send this to {made.name} now. It is not shown again.</strong>
          <input className={fieldCls} readOnly value={made.url} aria-label="Scorekeeper link" onFocus={(e) => e.target.select()} />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => void navigator.clipboard?.writeText(made.url)}>
              Copy link
            </Button>
            <a className="btn" href={`https://wa.me/?text=${encodeURIComponent(`Your Chabuka scorekeeper link: ${made.url}`)}`} target="_blank" rel="noopener noreferrer">
              Send on WhatsApp
            </a>
          </div>
        </Card>
      ) : null}
      <Card className="flex flex-col gap-3 p-3.5">
        <Field label="Who is it for?">
          <input className={fieldCls} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Their phone number (optional)">
          <input className={fieldCls} maxLength={20} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Button className="self-start" disabled={busy || name.trim().length < 2} onClick={() => void create()}>
          Make a link
        </Button>
        <ErrorNote>{error}</ErrorNote>
      </Card>
      {links.map((l) => (
        <Card key={l.id} className="flex flex-col gap-1.5 p-3.5 text-[13px]">
          <div className="flex items-center gap-2">
            <strong className="min-w-0 flex-1 truncate text-[14px]">
              {l.forName}
              {l.forPhone ? `, ${l.forPhone}` : ''}
            </strong>
            {l.revoked ? (
              <span className="text-muted">Switched off</span>
            ) : new Date(l.expiresAt).getTime() < Date.now() ? (
              <span className="text-muted">Run out</span>
            ) : (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(async () => { await runAction('revoke_score_link', { linkId: l.id }, token); })}>
                Switch off
              </Button>
            )}
          </div>
          <span className="text-muted">
            Made by {l.sentBy}, {when(l.createdAt)}
          </span>
          <span>{l.openedAt ? `Opened by ${l.openedBy}, ${l.openedPhone}, ${when(l.openedAt)}` : 'Not opened yet'}</span>
          {l.entries.length ? (
            <details>
              <summary className="cursor-pointer font-bold">What they entered ({l.entries.length})</summary>
              {l.entries.map((e, i) => (
                <div key={i} className="text-muted">
                  {when(e.at)}: {e.what}
                </div>
              ))}
            </details>
          ) : null}
        </Card>
      ))}
    </section>
  );
}

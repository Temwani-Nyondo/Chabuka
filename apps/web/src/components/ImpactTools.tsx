import { useEffect, useState } from 'react';
import { Copy, ExternalLink, Plus, Sparkles, Trash2 } from 'lucide-react';
import { API_BASE, runAction } from '../lib/api';
import { Button, ErrorNote, Section } from './ui';
import { fieldCls } from './CompetitionForms';

// Organiser: impact numbers for the report, the report / poster / website widget, and Gaffer-drafted match write-ups.

type Fixture = { id: string; status: string; home_team_id: string | null; away_team_id: string | null; home_score?: number | null; away_score?: number | null };

async function call<T>(path: string, token: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? 'That did not work.');
  return data;
}

export default function ImpactTools({
  token, competitionId, isPublic, fixtures, teamName, onPosted,
}: { token: string; competitionId: string; isPublic: boolean; fixtures: Fixture[]; teamName: (id: string | null) => string; onPosted: () => void }) {
  const [metrics, setMetrics] = useState<{ label: string; value: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pick, setPick] = useState('');
  const [draft, setDraft] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    call<{ numbers: { metrics: { label: string; value: number }[] } }>(`/api/competitions/${competitionId}/impact`, token)
      .then((r) => setMetrics(r.numbers.metrics.map((m) => ({ label: m.label, value: String(m.value) }))))
      .catch(() => setMetrics([]));
  }, [competitionId, token]);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(done);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const origin = window.location.origin;
  const embed = `<iframe src="${origin}/e/${competitionId}/embed" style="width:100%;max-width:420px;height:420px;border:0" title="Fixtures and results"></iframe>`;
  const finished = fixtures.filter((f) => f.status === 'finished' && f.home_score != null);

  return (
    <div className="flex flex-col gap-4">
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {notice ? <p className="m-0 text-[14px]">{notice}</p> : null}

      <Section title="Impact numbers">
        <p className="mb-2 text-[14px] text-muted">What the day achieved, in your own words: people reached, tests done, girls enrolled. They lead your impact report.</p>
        {metrics.map((m, i) => (
          <div key={i} className="mb-2 flex items-center gap-2">
            <input className={fieldCls} placeholder="What you counted" maxLength={60} value={m.label} onChange={(e) => setMetrics((l) => l.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
            <input className={`${fieldCls} w-28`} inputMode="numeric" placeholder="How many" value={m.value} onChange={(e) => setMetrics((l) => l.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
            <button type="button" aria-label="Remove" className="cursor-pointer border-0 bg-transparent p-2 text-muted" onClick={() => setMetrics((l) => l.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
          </div>
        ))}
        <div className="flex gap-2">
          {metrics.length < 8 ? <Button size="sm" icon={<Plus size={15} />} onClick={() => setMetrics((l) => [...l, { label: '', value: '' }])}>Add a number</Button> : null}
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() =>
              void run(
                () => call('/api/competitions/impact-metrics', token, {
                  competitionId,
                  metrics: metrics.filter((m) => m.label.trim()).map((m) => ({ label: m.label.trim(), value: Number(m.value) || 0 })),
                }),
                'Saved.',
              )
            }
          >
            Save
          </Button>
        </div>
      </Section>

      <Section title="Share and print">
        {isPublic ? (
          <div className="flex flex-col gap-2 text-[14px]">
            <a href={`/e/${competitionId}/report`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold underline">Impact report, to send funders and sponsors <ExternalLink size={14} /></a>
            <a href={`/e/${competitionId}/poster`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold underline">Poster with a QR code <ExternalLink size={14} /></a>
            <p className="m-0 mt-2 text-muted">Fixtures and table on your own website: paste this into the page.</p>
            <code className="block overflow-x-auto rounded-lg bg-surface-2 p-2 text-[12px]">{embed}</code>
            <Button size="sm" className="self-start" icon={<Copy size={14} />} onClick={() => void navigator.clipboard?.writeText(embed).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2000); })}>
              {copied ? 'Copied' : 'Copy the code'}
            </Button>
          </div>
        ) : (
          <p className="text-[14px] text-muted">Make the event public to share its report, poster and website widget.</p>
        )}
      </Section>

      <Section title="Match report">
        {finished.length === 0 ? (
          <p className="text-[14px] text-muted">Once a result is in, Gaffer can draft a short write-up for you to post.</p>
        ) : (
          <div className="flex flex-col gap-2">
            <select className={fieldCls} aria-label="Match" value={pick} onChange={(e) => { setPick(e.target.value); setDraft(''); }}>
              <option value="">Pick a match</option>
              {finished.map((f) => (
                <option key={f.id} value={f.id}>{teamName(f.home_team_id)} {f.home_score} - {f.away_score} {teamName(f.away_team_id)}</option>
              ))}
            </select>
            <Button
              size="sm"
              className="self-start"
              icon={<Sparkles size={15} />}
              disabled={busy || !pick}
              onClick={() => void run(async () => setDraft((await call<{ draft: string }>('/api/competitions/report-draft', token, { fixtureId: pick })).draft), 'Gaffer wrote a draft. Check it before posting.')}
            >
              Draft with Gaffer
            </Button>
            {draft ? (
              <>
                <textarea className={`${fieldCls} h-36 py-2`} maxLength={1500} value={draft} onChange={(e) => setDraft(e.target.value)} />
                <Button
                  size="sm"
                  variant="primary"
                  className="self-start"
                  disabled={busy || !draft.trim()}
                  onClick={() => void run(() => runAction('post_announcement', { competitionId, text: draft.trim(), type: 'report' }, token), 'Posted. It shows under Updates and on the public page.').then((ok) => { if (ok) { setDraft(''); setPick(''); onPosted(); } })}
                >
                  Post the report
                </Button>
              </>
            ) : null}
          </div>
        )}
      </Section>
    </div>
  );
}

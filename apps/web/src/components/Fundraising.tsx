import { useCallback, useEffect, useState } from 'react';
import ServiceFeeNote from './ServiceFeeNote';
import { Copy, HandHeart } from 'lucide-react';
import { API_BASE } from '../lib/api';
import { Button, ButtonLink, Card, ErrorNote, Meter } from './ui';
import { fieldCls } from './CompetitionForms';

// Fundraising for a cause event: the organiser opens donations (verified charities only) and sets a goal; everyone sees
// the total; each captain gets their team's own giving link, so gifts made from it count for the team.

export interface FundraisingSummary {
  open: boolean; checkoutUrl: string; currency: string | null; goal: number | null; min: number | null; suggested: number[];
  raised: number; gifts: number; teams: { teamId: string; name: string; amount: number }[];
}
interface FundraisingResponse { admin: boolean; summary: FundraisingSummary | null; teamLinks: { teamId: string; link: string }[] }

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

export const money = (n: number, currency: string | null) => `${currency ?? ''} ${n.toLocaleString('en-GB', { maximumFractionDigits: 2 })}`.trim();

/** The total, the goal and the leaderboard: shared by the app and the public page. */
export function FundraisingProgress({ f, teamName }: { f: FundraisingSummary; teamName?: (id: string) => string }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-[22px] font-extrabold">
        {money(f.raised, f.currency)}
        {f.goal ? <span className="text-[14px] font-semibold text-muted"> raised of {money(f.goal, f.currency)}</span> : <span className="text-[14px] font-semibold text-muted"> raised</span>}
      </p>
      {f.goal ? <Meter value={Math.min(f.raised, f.goal)} max={f.goal} /> : null}
      <p className="m-0 text-[13px] text-muted">{f.gifts} {f.gifts === 1 ? 'gift' : 'gifts'}</p>
      {f.teams.length ? (
        <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-[14px]">
          {f.teams.map((t) => (
            <li key={t.teamId}>
              <span className="font-semibold">{teamName?.(t.teamId) ?? t.name}</span> <span className="text-muted">{money(t.amount, f.currency)}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

export default function Fundraising({ token, competitionId, manage }: { token: string; competitionId: string; manage: boolean }) {
  const [data, setData] = useState<FundraisingResponse | null>(null);
  const [goal, setGoal] = useState('');
  const [min, setMin] = useState('20');
  const [suggested, setSuggested] = useState('50, 100, 250');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await call<FundraisingResponse>(`/api/competitions/${competitionId}/fundraising`, token);
      setData(r);
      if (r.summary) {
        setGoal(r.summary.goal ? String(r.summary.goal) : '');
        if (r.summary.min) setMin(String(r.summary.min));
        if (r.summary.suggested.length) setSuggested(r.summary.suggested.join(', '));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load fundraising.');
    }
  }, [competitionId, token]);
  useEffect(() => {
    void load();
  }, [load]);

  const open = async () => {
    const amounts = suggested.split(/[,\s]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0).slice(0, 4);
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ status: string | null }>('/api/competitions/donations/open', token, {
        competitionId,
        goal: goal.trim() ? Number(goal) : null,
        min: Number(min) || 20,
        suggested: amounts,
      });
      setNotice(r.status === 'draft' ? 'Saved on WaitApp as a draft: your WaitApp account needs to be active to take gifts.' : r.status === 'pending_review' ? 'Sent to WaitApp. Donations open once WaitApp has reviewed the event.' : 'Donations are open.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open donations.');
    } finally {
      setBusy(false);
    }
  };

  const copy = (text: string, key: string) =>
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(key);
      window.setTimeout(() => setCopied(null), 2000);
    });

  if (!data) return error ? <ErrorNote>{error}</ErrorNote> : null;
  const f = data.summary;
  if (!manage && !f) return null;

  return (
    <Card className="flex flex-col gap-3 p-4">
      <p className="m-0 flex items-center gap-2 text-[13px] font-bold uppercase tracking-wide text-muted"><HandHeart size={14} /> Fundraising</p>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {notice ? <p className="m-0 text-[14px]">{notice}</p> : null}
      {f ? <FundraisingProgress f={f} /> : null}
      {f && !manage && f.checkoutUrl ? <ButtonLink href={f.checkoutUrl} variant="primary">Donate</ButtonLink> : null}

      {data.teamLinks.map((t) => (
        <div key={t.teamId} className="flex flex-col gap-1">
          <p className="m-0 text-[14px]">Your team&apos;s giving link. Gifts made from it count for your team.</p>
          <Button size="sm" icon={<Copy size={14} />} onClick={() => copy(t.link, t.teamId)}>{copied === t.teamId ? 'Copied' : 'Copy the link'}</Button>
        </div>
      ))}

      {manage && data.admin ? (
        <div className="flex flex-col gap-2 border-t border-line pt-3">
          <p className="m-0 text-[14px] text-muted">
            For events hosted by a charity Chabuka has verified. Givers choose the amount on WaitApp, and WaitApp pays your organisation.
          </p>
          <label className="text-[13px] font-semibold" htmlFor="fr-goal">Goal{f?.currency ? ` (${f.currency})` : ''}, optional</label>
          <input id="fr-goal" className={fieldCls} inputMode="decimal" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="50000" />
          <label className="text-[13px] font-semibold" htmlFor="fr-min">Smallest gift</label>
          <input id="fr-min" className={fieldCls} inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} />
          <ServiceFeeNote />
          <label className="text-[13px] font-semibold" htmlFor="fr-sug">Suggested amounts (up to four)</label>
          <input id="fr-sug" className={fieldCls} value={suggested} onChange={(e) => setSuggested(e.target.value)} />
          <Button variant="primary" className="self-start" disabled={busy} onClick={() => void open()}>{f ? 'Update' : 'Open donations'}</Button>
        </div>
      ) : null}
    </Card>
  );
}

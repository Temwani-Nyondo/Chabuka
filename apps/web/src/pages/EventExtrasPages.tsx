import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { SPONSOR_TIER_LABELS } from '@chabuka/shared';
import type { SponsorTier } from '@chabuka/shared';
import { API_BASE } from '../lib/api';
import { Button, StatTile, Wordmark, PageSkeleton, RowsSkeleton } from '../components/ui';
import { money } from '../components/Fundraising';

// Pages an organiser prints or shares around a public event: the impact report (for funders, donors and sponsors), a
// poster with a QR code, and a small fixtures-and-table widget for the organisation's own website.

interface Impact {
  event: { id: string; name: string; status: string; startsOn: string | null; endsOn: string | null; area: string | null; hostName: string | null; hostLogoUrl: string | null; causeName: string | null; causeDescription: string | null; bannerUrl: string | null };
  numbers: {
    teams: number; matchesPlayed: number; goals: number; champion: string | null;
    spectators: { sold: number; atTheGate: number } | null;
    raised: { amount: number; currency: string | null; gifts: number; goal: number | null } | null;
    sponsors: { name: string; tier: string; logoUrl: string | null }[];
    pageVisitors: number;
    metrics: { label: string; value: number }[];
  };
}

const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

function useJson<T>(path: string | null): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!path) return;
    fetch(`${API_BASE}${path}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
        if (!res.ok || !body) throw new Error(body?.error ?? 'Could not load it.');
        setData(body);
      })
      .catch((e: Error) => setError(e.message));
  }, [path]);
  return { data, error };
}

export function ImpactReportPage() {
  const { id } = useParams();
  const { data, error } = useJson<Impact>(id ? `/api/public/events/${encodeURIComponent(id)}/impact` : null);
  useEffect(() => {
    if (data) document.title = `${data.event.name}: impact report | Chabuka`;
  }, [data]);
  if (error) return <div className="mx-auto max-w-2xl px-4 py-10"><Wordmark /><p className="mt-4">{error}</p></div>;
  if (!data) return <PageSkeleton />;
  const { event, numbers: n } = data;
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5 bg-bg px-6 py-8 print:max-w-none print:px-0">
      <header className="flex items-center justify-between">
        <Wordmark size={24} />
        <Button className="print:hidden" onClick={() => window.print()}>Print or save as PDF</Button>
      </header>
      <div className="flex items-center gap-3">
        {event.hostLogoUrl ? <img src={event.hostLogoUrl} alt="" className="h-14 w-14 rounded-xl object-cover" /> : null}
        <div>
          <p className="m-0 text-[13px] font-bold uppercase tracking-wide text-muted">Impact report</p>
          <h1 className="m-0 text-[26px] font-extrabold leading-tight">{event.name}</h1>
          <p className="m-0 text-[14px] text-muted">
            {[event.hostName ? `Hosted by ${event.hostName}` : null, event.startsOn ? day(event.startsOn) : null, event.area].filter(Boolean).join(' · ')}
          </p>
        </div>
      </div>
      {event.causeName ? (
        <div className="rounded-2xl border border-line p-4">
          <p className="m-0 text-[13px] font-bold uppercase tracking-wide text-muted">Playing for</p>
          <p className="m-0 text-[18px] font-bold">{event.causeName}</p>
          {event.causeDescription ? <p className="m-0 mt-1 whitespace-pre-line text-[14px]">{event.causeDescription}</p> : null}
        </div>
      ) : null}

      {n.metrics.length ? (
        <section>
          <h2 className="text-[16px] font-bold">What the day achieved</h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {n.metrics.map((m) => <StatTile key={m.label} value={m.value.toLocaleString('en-GB')} label={m.label} />)}
          </div>
        </section>
      ) : null}

      <section>
        <h2 className="text-[16px] font-bold">The event</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <StatTile value={n.teams} label="Teams" />
          <StatTile value={n.matchesPlayed} label="Matches played" />
          <StatTile value={n.goals} label="Goals" />
          {n.spectators ? <StatTile value={n.spectators.atTheGate || n.spectators.sold} label={n.spectators.atTheGate ? 'Spectators at the gate' : 'Tickets sold'} /> : null}
          <StatTile value={n.pageVisitors} label="People followed online" />
        </div>
        {n.champion ? <p className="mt-3 text-[15px]"><strong>Winners:</strong> {n.champion}</p> : null}
      </section>

      {n.raised ? (
        <section>
          <h2 className="text-[16px] font-bold">Raised for the cause</h2>
          <p className="m-0 text-[24px] font-extrabold">{money(n.raised.amount, n.raised.currency)}</p>
          <p className="m-0 text-[14px] text-muted">
            {n.raised.gifts} {n.raised.gifts === 1 ? 'gift' : 'gifts'}{n.raised.goal ? ` toward a goal of ${money(n.raised.goal, n.raised.currency)}` : ''}
          </p>
        </section>
      ) : null}

      {n.sponsors.length ? (
        <section>
          <h2 className="text-[16px] font-bold">With thanks to</h2>
          <ul className="m-0 flex list-none flex-wrap items-center gap-4 p-0">
            {n.sponsors.map((s) => (
              <li key={s.name} className="flex flex-col items-center gap-1 text-[13px]">
                {s.logoUrl ? <img src={s.logoUrl} alt={s.name} className="h-10 object-contain" /> : <strong>{s.name}</strong>}
                <span className="text-muted">{SPONSOR_TIER_LABELS[s.tier as SponsorTier] ?? s.tier}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="pt-4 text-[12px] text-muted">
        Figures from Chabuka: teams and results as recorded by the organisers, tickets and gifts as paid through WaitApp, online
        followers counted once a day each. Impact numbers above are the organisers&apos; own. See the event at{' '}
        <Link to={`/e/${event.id}`}>{window.location.origin}/e/{event.id}</Link>.
      </p>
    </div>
  );
}

interface PublicEventLite {
  event: { id: string; name: string; status: string; startsOn: string | null; area: string | null; location: string | null; venue: string | null; bannerUrl: string | null; sport: string | null };
  host: { name: string | null; logoUrl: string | null };
  cause: { name: string | null } | null;
  distances?: { name: string; km: number }[];
  tickets: { tiers: { name: string; price: number }[]; currency: string | null } | null;
  teams: { id: string; name: string }[];
  fixtures: { id: string; homeTeamId: string | null; awayTeamId: string | null; homeScore: number | null; awayScore: number | null; status: string; startsAt: string | null }[];
  tables: { label: string | null; rows: { teamId: string; played: number; points: number; goalDifference: number }[] }[];
}

export function PosterPage() {
  const { id } = useParams();
  const { data, error } = useJson<PublicEventLite>(id ? `/api/public/events/${encodeURIComponent(id)}` : null);
  const [qr, setQr] = useState<string | null>(null);
  const url = `${window.location.origin}/e/${id ?? ''}`;
  useEffect(() => {
    void QRCode.toDataURL(url, { margin: 1, width: 480 }).then(setQr);
  }, [url]);
  if (error) return <div className="mx-auto max-w-2xl px-4 py-10"><p>{error}</p></div>;
  if (!data) return <PageSkeleton />;
  const { event, host, cause, tickets } = data;
  const where = event.venue ?? event.location ?? event.area;
  return (
    <div className="mx-auto flex min-h-screen max-w-[210mm] flex-col items-center gap-5 bg-white px-8 py-10 text-center text-black">
      <Button className="print:hidden" onClick={() => window.print()}>Print the poster</Button>
      {host.logoUrl ? <img src={host.logoUrl} alt="" className="h-20 object-contain" /> : null}
      {host.name ? <p className="m-0 text-[16px] font-semibold uppercase tracking-wide">{host.name} presents</p> : null}
      <h1 className="m-0 text-[44px] font-extrabold leading-tight">{event.name}</h1>
      {cause?.name ? <p className="m-0 text-[22px]">Playing for <strong>{cause.name}</strong></p> : null}
      <p className="m-0 text-[20px]">{[event.startsOn ? day(event.startsOn) : null, where].filter(Boolean).join(' · ')}</p>
      {tickets?.tiers.length ? (
        <p className="m-0 text-[18px]">{tickets.tiers.map((t) => `${t.name}: ${t.price > 0 ? money(t.price, tickets.currency) : 'Free'}`).join('  ·  ')}</p>
      ) : null}
      {qr ? <img src={qr} alt="QR code for the event page" className="mt-4 h-64 w-64" /> : null}
      <p className="m-0 text-[16px]">{data.distances?.length ? 'Scan for distances, start times and entry' : 'Scan for fixtures, live scores and tickets'}</p>
      <p className="m-0 text-[14px]">{url.replace(/^https?:\/\//, '')}</p>
      <p className="mt-auto text-[12px]">Chabuka</p>
    </div>
  );
}

/** A small widget for an organisation's own website: <iframe src=".../e/<id>/embed">. */
export function EmbedPage() {
  const { id } = useParams();
  const { data, error } = useJson<PublicEventLite>(id ? `/api/public/events/${encodeURIComponent(id)}` : null);
  if (error) return <p className="p-3 text-[13px]">{error}</p>;
  if (!data) return <div className="p-3"><RowsSkeleton /></div>;
  const name = new Map(data.teams.map((t) => [t.id, t.name]));
  const recent = [...data.fixtures].sort((a, b) => (b.startsAt ?? '').localeCompare(a.startsAt ?? '')).slice(0, 8);
  return (
    <div className="flex flex-col gap-2 p-3 text-[13px]">
      <a href={`/e/${data.event.id}`} target="_blank" rel="noreferrer" className="font-bold text-ink">{data.event.name}</a>
      {data.tables[0]?.rows.length ? (
        <table className="w-full">
          <thead className="text-muted"><tr><th className="text-left">Team</th><th>P</th><th>GD</th><th>Pts</th></tr></thead>
          <tbody>
            {data.tables[0].rows.slice(0, 8).map((r) => (
              <tr key={r.teamId} className="border-t border-line text-center"><td className="py-1 text-left">{name.get(r.teamId) ?? 'Team'}</td><td>{r.played}</td><td>{r.goalDifference}</td><td className="font-bold">{r.points}</td></tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {recent.map((f) => (
          <li key={f.id} className="flex justify-between gap-2">
            <span className="truncate">{name.get(f.homeTeamId ?? '') ?? 'TBC'}</span>
            <strong>{f.status === 'finished' ? `${f.homeScore} - ${f.awayScore}` : 'vs'}</strong>
            <span className="truncate text-right">{name.get(f.awayTeamId ?? '') ?? 'TBC'}</span>
          </li>
        ))}
      </ul>
      {data.distances?.length ? (
        <>
          {data.event.startsOn ? <span className="text-muted">{day(data.event.startsOn)}</span> : null}
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {data.distances.map((d) => <li key={d.name} className="flex justify-between gap-2"><span>{d.name}</span><span className="text-muted">{d.km} km</span></li>)}
          </ul>
        </>
      ) : null}
      <a href={`/e/${data.event.id}`} target="_blank" rel="noreferrer" className="text-[12px] text-muted">{data.distances?.length ? 'Course and entry on Chabuka' : 'Full fixtures and results on Chabuka'}</a>
    </div>
  );
}

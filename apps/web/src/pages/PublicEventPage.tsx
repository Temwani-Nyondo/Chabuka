import { useCallback, useEffect, useMemo, useState } from 'react';
import { directionsTo } from '../lib/directions';
import { Link, useParams } from 'react-router-dom';
import { CalendarDays, Heart, MapPin, Share2, Ticket, Trophy } from 'lucide-react';
import { SPONSOR_TIER_LABELS, SPONSOR_TIERS, formatLabel, standingsProfile } from '@chabuka/shared';
import type { SponsorTier, StandingsColumn, StandingsProfile } from '@chabuka/shared';
import { API_BASE } from '../lib/api';
import { Badge, ButtonLink, Button, Card, Crest, EmptyState, Section, Segmented, Wordmark, PageSkeleton } from '../components/ui';
import { FundraisingProgress } from '../components/Fundraising';
import { SponsorThisEvent } from '../components/Sponsorship';
import { sportLabel } from '../components/GameCard';
import type { FundraisingSummary } from '../components/Fundraising';
import { myZone } from '../lib/place';

// Public event page (/e/:id): anyone with the link follows a tournament or league without signing in. The organiser
// shares this page. Team names only, never players or contacts.

type Fx = {
  id: string; stage: string; round: number | null; group: string | null; slot: number | null;
  homeTeamId: string | null; awayTeamId: string | null; homeScore: number | null; awayScore: number | null;
  winnerTeamId: string | null; status: string; startsAt: string | null; venue: string | null;
};
type Row = { teamId: string; played: number; won: number; drawn: number; lost: number; goalsFor: number; goalsAgainst: number; goalDifference: number; points: number };
interface PublicEvent {
  event: {
    id: string; name: string; kind: string; format: string; category: string; status: string; sport: string | null;
    startsOn: string | null; endsOn: string | null; area: string | null; location: string | null; lat?: number | null; lng?: number | null; venue: string | null;
    description: string | null; bannerUrl: string | null; entryFeeNote: string | null; maxEntries: number | null; registrationClosesAt: string | null;
  };
  host: { name: string | null; logoUrl: string | null; website: string | null; orgId?: string | null };
  cause: { name: string | null; description: string | null; url: string | null; fundraisingNote: string | null } | null;
  tickets: { checkoutUrl: string; currency: string | null; tiers: { name: string; price: number }[] } | null;
  fundraising: FundraisingSummary | null;
  sponsorship: { currency: string | null; packages: { id: string; tier: string; name: string; price: number; benefits: string | null; left: number }[] } | null;
  sponsors: { name: string; logoUrl: string | null; url: string | null; tier: string }[];
  updates: { type: string; text: string; at: string }[];
  teams: { id: string; name: string; logoUrl: string | null; colour: string | null }[];
  fixtures: Fx[];
  tables: { label: string | null; rows: Row[] }[];
  knockout: { name: string; fixtures: Fx[] }[] | null;
  /** A race only. */
  distances?: { name: string; km: number; startsAt: string | null; price: number; currency: string }[];
}

const STATUS: Record<string, { label: string; tone: 'brand' | 'live' | 'muted' | 'neutral' }> = {
  registration: { label: 'Entries open', tone: 'brand' },
  live: { label: 'Live', tone: 'live' },
  finished: { label: 'Finished', tone: 'muted' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
};

const day = (iso: string) => new Date(iso.length <= 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: iso.length <= 10 ? 'UTC' : myZone() });
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: myZone() });

const PUBLIC_HEAD: Record<StandingsColumn, (p: StandingsProfile) => string> = {
  played: () => 'P', won: () => 'W', drawn: () => 'D', lost: () => 'L', for: (p) => p.heads.for, against: (p) => p.heads.against, diff: (p) => p.heads.diff, points: () => 'Pts',
};
const publicCell = (c: StandingsColumn, r: Row) =>
  c === 'played' ? r.played : c === 'won' ? r.won : c === 'drawn' ? r.drawn : c === 'lost' ? r.lost : c === 'for' ? r.goalsFor : c === 'against' ? r.goalsAgainst : c === 'diff' ? (r.goalDifference > 0 ? `+${r.goalDifference}` : r.goalDifference) : r.points;

export default function PublicEventPage() {
  const { id } = useParams();
  const [data, setData] = useState<PublicEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'fixtures' | 'table' | 'bracket' | 'news'>('fixtures');
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const res = await fetch(`${API_BASE}/api/public/events/${encodeURIComponent(id)}`);
      const body = (await res.json().catch(() => null)) as (PublicEvent & { error?: string }) | null;
      if (!res.ok || !body) throw new Error(body?.error ?? 'Could not load this event.');
      setData(body);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load this event.');
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // While it is being played, keep the scores fresh.
  useEffect(() => {
    if (data?.event.status !== 'live') return;
    const t = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(t);
  }, [data?.event.status, load]);

  useEffect(() => {
    if (data) document.title = `${data.event.name} | Chabuka`;
  }, [data]);

  const team = useMemo(() => new Map((data?.teams ?? []).map((t) => [t.id, t])), [data]);
  const name = (tid: string | null) => (tid ? team.get(tid)?.name ?? 'TBC' : 'TBC');

  if (error && !data) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 py-10">
        <Wordmark />
        <EmptyState title="Event not available" body={error} action={<ButtonLink to="/">Go to Chabuka</ButtonLink>} />
      </div>
    );
  }
  if (!data) return <PageSkeleton />;

  const { event, host, cause, tickets, fundraising, sponsorship, sponsors, updates, fixtures, tables, knockout } = data;
  const profile = standingsProfile(event.sport);
  const status = STATUS[event.status] ?? STATUS['registration']!;
  const url = `${window.location.origin}/e/${event.id}`;
  const race = event.kind === 'race';
  const inApp = race ? `/races/${event.id}` : `/competitions/${event.id}`;
  const lead = race ? 'Distances and entry' : 'Fixtures and live results';
  const share = async () => {
    const text = `${event.name}${cause?.name ? `, ${race ? 'running' : 'playing'} for ${cause.name}` : ''}. ${lead}:`;
    try {
      if (navigator.share) {
        await navigator.share({ title: event.name, text, url });
        return;
      }
    } catch {
      return;
    }
    await navigator.clipboard?.writeText(`${text} ${url}`);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  const whatsapp = `https://wa.me/?text=${encodeURIComponent(`${event.name}: ${lead.toLowerCase()} ${url}`)}`;

  const byDay = new Map<string, Fx[]>();
  for (const f of [...fixtures].sort((a, b) => (a.startsAt ?? '9').localeCompare(b.startsAt ?? '9') || (a.round ?? 0) - (b.round ?? 0))) {
    const key = f.startsAt ? day(f.startsAt) : f.round ? `Round ${f.round}` : 'To be scheduled';
    byDay.set(key, [...(byDay.get(key) ?? []), f]);
  }
  const tabs = [
    { value: 'fixtures' as const, label: 'Fixtures' },
    ...(tables.length ? [{ value: 'table' as const, label: 'Table' }] : []),
    ...(knockout ? [{ value: 'bracket' as const, label: 'Knockout' }] : []),
    ...(updates.length ? [{ value: 'news' as const, label: 'Updates' }] : []),
  ];
  const tiers = SPONSOR_TIERS.map((t) => ({ tier: t, list: sponsors.filter((x) => x.tier === t) })).filter((g) => g.list.length);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 pb-20 pt-4">
      <header className="flex items-center justify-between">
        <Link to="/" aria-label="Chabuka home"><Wordmark size={24} /></Link>
        <ButtonLink to={inApp} size="sm" variant="ghost">Open in the app</ButtonLink>
      </header>

      {event.bannerUrl ? <img src={event.bannerUrl} alt="" className="aspect-[2/1] w-full rounded-2xl object-cover" /> : null}

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={status.tone}>{status.label}</Badge>
          {event.sport ? <Badge>{sportLabel(event.sport)}</Badge> : null}
          {race ? null : <Badge tone="muted">{formatLabel(event.format)}</Badge>}
        </div>
        <h1 className="text-[26px] font-extrabold leading-tight">{event.name}</h1>
        {host.name ? (
          <p className="flex items-center gap-2 text-[14px] text-muted">
            {host.logoUrl ? <img src={host.logoUrl} alt="" className="h-6 w-6 rounded-full object-cover" /> : null}
            Hosted by{' '}
            {host.orgId ? (
              <Link to={`/o/${host.orgId}`} className="font-semibold text-ink underline">{host.name}</Link>
            ) : host.website ? (
              <a href={host.website} target="_blank" rel="noreferrer" className="font-semibold text-ink underline">{host.name}</a>
            ) : (
              <strong className="text-ink">{host.name}</strong>
            )}
          </p>
        ) : null}
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-[14px] text-muted">
          {event.startsOn ? <span className="inline-flex items-center gap-1"><CalendarDays size={15} />{day(event.startsOn)}{event.endsOn && event.endsOn !== event.startsOn ? ` to ${day(event.endsOn)}` : ''}</span> : null}
          {event.venue || event.location || event.area ? <span className="inline-flex items-center gap-1"><MapPin size={15} />{[event.venue ?? event.location, event.area].filter(Boolean).join(', ')}</span> : null}
          {directionsTo(event.lat, event.lng) ? <a className="font-semibold text-brand-text" href={directionsTo(event.lat, event.lng)!} target="_blank" rel="noreferrer">Directions</a> : null}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button variant="primary" icon={<Share2 size={16} />} onClick={() => void share()}>{copied ? 'Link copied' : 'Share'}</Button>
        <ButtonLink href={whatsapp} variant="secondary">WhatsApp</ButtonLink>
        {event.status === 'registration' && !race ? <ButtonLink to={`/competitions/${event.id}/register`} variant="secondary" icon={<Trophy size={16} />}>Enter a team</ButtonLink> : null}
      </div>

      {cause ? (
        <Card className="flex flex-col gap-2 p-4">
          <p className="flex items-center gap-2 text-[13px] font-bold uppercase tracking-wide text-muted"><Heart size={14} /> Playing for</p>
          {cause.name ? <p className="text-[18px] font-bold">{cause.name}</p> : null}
          {cause.description ? <p className="whitespace-pre-line text-[14px]">{cause.description}</p> : null}
          {cause.fundraisingNote ? <p className="text-[14px] text-muted">{cause.fundraisingNote}</p> : null}
          {cause.url ? <a href={cause.url} target="_blank" rel="noreferrer" className="text-[14px] font-semibold underline">Learn more about the cause</a> : null}
        </Card>
      ) : null}

      {fundraising ? (
        <Card className="flex flex-col gap-3 p-4">
          <FundraisingProgress f={fundraising} teamName={(tid) => name(tid)} />
          {fundraising.open ? <ButtonLink href={fundraising.checkoutUrl} variant="primary">Donate</ButtonLink> : null}
          <p className="m-0 text-[12px] text-muted">Given through WaitApp, straight to the organisers. The cause has been checked by Chabuka.</p>
        </Card>
      ) : null}

      {tickets ? (
        <Card className="flex flex-col gap-2 p-4">
          <p className="flex items-center gap-2 text-[13px] font-bold uppercase tracking-wide text-muted"><Ticket size={14} /> Tickets</p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
            {tickets.tiers.map((t) => (
              <li key={t.name} className="flex justify-between">
                <span>{t.name}</span>
                <strong>{t.price > 0 ? `${tickets.currency ?? ''} ${t.price.toLocaleString('en-GB')}`.trim() : 'Free'}</strong>
              </li>
            ))}
          </ul>
          <ButtonLink href={tickets.checkoutUrl} variant="primary">Get tickets</ButtonLink>
          <p className="text-[12px] text-muted">Sold and checked at the gate by WaitApp.</p>
        </Card>
      ) : null}

      {event.description ? <p className="whitespace-pre-line text-[14px]">{event.description}</p> : null}
      {event.entryFeeNote && event.status === 'registration' ? <p className="text-[13px] text-muted">Entry: {event.entryFeeNote}</p> : null}

      {tabs.length > 1 && !race ? <Segmented label="Event sections" options={tabs} value={tab} onChange={setTab} /> : null}

      {race ? (
        <Section title="Distances">
          <div className="flex flex-col divide-y divide-line">
            {(data.distances ?? []).map((d) => (
              <div key={d.name} className="flex items-center justify-between gap-3 py-2.5 text-[14px]">
                <span>
                  <strong className="block">{d.name}</strong>
                  <span className="text-muted">{[`${d.km} km`, d.startsAt ? `${day(d.startsAt)}, ${time(d.startsAt)}` : null].filter(Boolean).join(' · ')}</span>
                </span>
                <strong>{d.price > 0 ? `${d.currency} ${d.price.toLocaleString('en-GB')}` : 'Free'}</strong>
              </div>
            ))}
          </div>
          {event.status === 'registration' ? (
            <ButtonLink to={`/races/${event.id}/enter`} variant="primary" icon={<Trophy size={16} />}>
              Enter the race
            </ButtonLink>
          ) : null}
        </Section>
      ) : null}

      {tab === 'fixtures' && !race ? (
        fixtures.length === 0 ? (
          <EmptyState title="No fixtures yet" body={event.status === 'registration' ? 'Fixtures appear here once entries close and the draw is made.' : 'Check back soon.'} />
        ) : (
          [...byDay.entries()].map(([label, list]) => (
            <Section key={label} title={label}>
              <div className="flex flex-col divide-y divide-line">
                {list.map((f) => (
                  <FixtureRow key={f.id} f={f} name={name} team={team} />
                ))}
              </div>
            </Section>
          ))
        )
      ) : null}

      {tab === 'table'
        ? tables.map((t) => (
            <Section key={t.label ?? 'table'} title={t.label ? `Group ${t.label}` : 'Table'}>
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead className="text-muted">
                    <tr><th className="py-1 text-left">#</th><th className="text-left">Team</th>{profile.columns.map((c) => <th key={c}>{PUBLIC_HEAD[c](profile)}</th>)}</tr>
                  </thead>
                  <tbody>
                    {t.rows.map((r, i) => (
                      <tr key={r.teamId} className="border-t border-line text-center">
                        <td className="py-2 text-left">{i + 1}</td>
                        <td className="text-left font-semibold">{name(r.teamId)}</td>
                        {profile.columns.map((c) => <td key={c} className={c === 'points' ? 'font-bold' : undefined}>{publicCell(c, r)}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          ))
        : null}

      {tab === 'bracket' && knockout
        ? knockout.map((r) => (
            <Section key={r.name} title={r.name}>
              <div className="flex flex-col divide-y divide-line">
                {r.fixtures.map((f) => <FixtureRow key={f.id} f={f} name={name} team={team} />)}
              </div>
            </Section>
          ))
        : null}

      {tab === 'news' || race
        ? updates.map((u, i) => (
            <Card key={i} className="p-4">
              <p className="text-[12px] text-muted">{day(u.at)}</p>
              <p className="whitespace-pre-line text-[14px]">{u.text}</p>
            </Card>
          ))
        : null}

      {tiers.length ? (
        <Section title="Sponsors and partners">
          <div className="flex flex-col gap-3">
            {tiers.map((g) => (
              <div key={g.tier}>
                <p className="mb-2 text-[12px] font-bold uppercase tracking-wide text-muted">{SPONSOR_TIER_LABELS[g.tier as SponsorTier]}</p>
                <div className="flex flex-wrap gap-3">
                  {g.list.map((sp) => {
                    const inner = sp.logoUrl ? <img src={sp.logoUrl} alt={sp.name} className={g.tier === 'title' ? 'h-14 object-contain' : 'h-10 object-contain'} /> : <span className="font-semibold">{sp.name}</span>;
                    return sp.url ? <a key={sp.name} href={sp.url} target="_blank" rel="noreferrer">{inner}</a> : <span key={sp.name}>{inner}</span>;
                  })}
                </div>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      {sponsorship ? <SponsorThisEvent competitionId={event.id} offer={sponsorship} /> : null}

      <p className="pt-4 text-center text-[12px] text-muted">
        Run on <Link to="/" className="font-semibold underline">Chabuka</Link>. Organising an event for a cause? <Link to="/login" className="underline">Start one free</Link>.
      </p>
    </div>
  );
}

function FixtureRow({ f, name, team }: { f: Fx; name: (id: string | null) => string; team: Map<string, { id: string; name: string; logoUrl: string | null }> }) {
  const done = f.status === 'finished';
  const side = (tid: string | null, score: number | null, alignRight: boolean) => {
    const t = tid ? team.get(tid) : undefined;
    const won = done && f.winnerTeamId && f.winnerTeamId === tid;
    return (
      <div className={`flex min-w-0 flex-1 items-center gap-2 ${alignRight ? 'flex-row-reverse text-right' : ''}`}>
        {t ? <Crest name={t.name} id={t.id} src={t.logoUrl} size={26} /> : null}
        <span className={`truncate text-[14px] ${won ? 'font-bold' : ''}`}>{name(tid)}</span>
        {done && score != null ? <span className="sr-only">{score}</span> : null}
      </div>
    );
  };
  return (
    <div className="flex items-center gap-2 py-2">
      {side(f.homeTeamId, f.homeScore, false)}
      <div className="w-[76px] shrink-0 text-center">
        {done ? <span className="text-[16px] font-extrabold">{f.homeScore} - {f.awayScore}</span> : <span className="text-[13px] text-muted">{f.startsAt ? time(f.startsAt) : 'vs'}</span>}
        {f.venue ? <p className="truncate text-[11px] text-muted">{f.venue}</p> : null}
      </div>
      {side(f.awayTeamId, f.awayScore, true)}
    </div>
  );
}

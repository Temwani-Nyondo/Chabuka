import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { stashPendingNext } from '../lib/pendingInvite';
import { BadgeCheck, CalendarDays, Globe, Heart, MapPin, Share2 } from 'lucide-react';
import { API_BASE } from '../lib/api';
import { useAuth } from '../auth/AuthContext';
import { FormerStudentCard, OpenGrounds } from '../components/school/PublicSchool';
import { ORG_KIND_LABEL, askToJoinOrg, fetchOrgStanding } from '../lib/orgs';
import type { OrgKind } from '../lib/orgs';
import { Badge, Button, ButtonLink, Card, EmptyState, Section, StatTile, Wordmark, PageSkeleton } from '../components/ui';

// Public organisation page (/o/:id): an approved organisation's events and totals, for anyone with the link.

interface EventCard { id: string; name: string; status: string; startsOn: string | null; endsOn: string | null; area: string | null; category: string | null; causeName: string | null; bannerUrl: string | null }
interface PublicOrg {
  org: { id: string; kind: OrgKind; name: string; area: string | null; city: string | null; about: string | null; website: string | null; logoUrl: string | null; charityVerified: boolean };
  upcoming: EventCard[];
  past: EventCard[];
  totals: { events: number; teams: number; matchesPlayed: number };
  circles?: { id: string; name: string; sport: string }[];
  takesMembers?: boolean;
}

const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export default function PublicOrgPage() {
  const { id } = useParams();
  const [data, setData] = useState<PublicOrg | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [standing, setStanding] = useState<{ member: boolean; requested: boolean; staff: string | null } | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  // Came back from signing in to join: send the request without a second tap.
  useEffect(() => {
    if (params.get('join') !== '1' || !token || !id || !standing) return;
    setParams({}, { replace: true });
    if (standing.member || standing.requested || standing.staff) return;
    void askToJoinOrg(token, id)
      .then((r) => setStanding({ member: r.state === 'member', requested: r.state === 'requested', staff: null }))
      .catch((e: unknown) => setJoinError(e instanceof Error ? e.message : 'Could not send your request.'));
  }, [params, token, id, standing, setParams]);
  useEffect(() => {
    if (!id || !token) return;
    fetchOrgStanding(token, id).then(setStanding).catch(() => setStanding(null));
  }, [id, token]);
  const [impact, setImpact] = useState<{ spectators: number; pageVisitors: number; raised: { currency: string | null; amount: number }[]; metrics: { label: string; value: number }[] } | null>(null);

  useEffect(() => {
    if (!id) return;
    fetch(`${API_BASE}/api/public/orgs/${encodeURIComponent(id)}/impact`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => setImpact(b))
      .catch(() => setImpact(null));
  }, [id]);

  useEffect(() => {
    if (!id) return;
    fetch(`${API_BASE}/api/public/orgs/${encodeURIComponent(id)}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as (PublicOrg & { error?: string }) | null;
        if (!res.ok || !body) throw new Error(body?.error ?? 'Could not load this organisation.');
        setData(body);
        document.title = `${body.org.name} | Chabuka`;
      })
      .catch((e: Error) => setError(e.message));
  }, [id]);

  if (error && !data) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 py-10">
        <Wordmark />
        <EmptyState title="Not available" body={error} action={<ButtonLink to="/">Go to Chabuka</ButtonLink>} />
      </div>
    );
  }
  if (!data) return <PageSkeleton />;

  const { org, upcoming, past, totals } = data;
  const share = async () => {
    const url = `${window.location.origin}/o/${org.id}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: org.name, url });
        return;
      }
    } catch {
      return;
    }
    await navigator.clipboard?.writeText(url);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 pb-20 pt-4">
      <header className="flex items-center justify-between">
        <Link to="/" aria-label="Chabuka home"><Wordmark size={24} /></Link>
      </header>

      <div className="flex items-start gap-3">
        {org.logoUrl ? <img src={org.logoUrl} alt="" className="h-16 w-16 rounded-2xl object-cover" /> : null}
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-[24px] font-extrabold leading-tight">{org.name}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <Badge>{ORG_KIND_LABEL[org.kind] ?? org.kind}</Badge>
            {org.charityVerified ? <Badge tone="brand"><BadgeCheck size={13} /> Registered charity, checked by Chabuka</Badge> : null}
          </div>
          <p className="flex flex-wrap gap-x-4 text-[14px] text-muted">
            {org.area || org.city ? <span className="inline-flex items-center gap-1"><MapPin size={14} />{[org.area, org.city].filter(Boolean).join(', ')}</span> : null}
            {org.website ? <a href={org.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline"><Globe size={14} />Website</a> : null}
          </p>
        </div>
      </div>

      {org.about ? <p className="whitespace-pre-line text-[14px]">{org.about}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {data.takesMembers ? (
          !token ? (
            <Button
              variant="primary"
              onClick={() => {
                // Back here after sign-up or sign-in (even from a confirmation email), and the request goes in.
                const back = `/o/${org.id}?join=1`;
                stashPendingNext(back);
                navigate('/login', { state: { from: back } });
              }}
            >
              Join
            </Button>
          ) : standing?.staff ? (
            <ButtonLink to={`/orgs/${org.id}`} variant="primary">Manage</ButtonLink>
          ) : standing?.member ? (
            <Badge tone="brand">You are a member</Badge>
          ) : standing?.requested ? (
            <Badge>Request sent</Badge>
          ) : (
            <Button
              variant="primary"
              onClick={() =>
                void askToJoinOrg(token, org.id)
                  .then((r) => setStanding({ member: r.state === 'member', requested: r.state === 'requested', staff: null }))
                  .catch((e: unknown) => setJoinError(e instanceof Error ? e.message : 'Could not send your request.'))
              }
            >
              Ask to join
            </Button>
          )
        ) : null}
        <Button variant="secondary" icon={<Share2 size={16} />} onClick={() => void share()}>{copied ? 'Link copied' : 'Share'}</Button>
      </div>
      {joinError ? <p className="m-0 text-[13px] text-danger">{joinError}</p> : null}
      {['school', 'academy', 'college', 'university'].includes(org.kind) && !standing?.staff ? <FormerStudentCard token={token} orgId={org.id} orgName={org.name} /> : null}
      <OpenGrounds token={token} orgId={org.id} />
      {data.circles?.length ? (
        <Section title="Circles">
          <ul className="flex flex-col gap-1">
            {data.circles.map((c) => (
              <li key={c.id} className="text-[14px]">
                <Link to={`/circles/${c.id}`} className="font-semibold">{c.name}</Link> <span className="text-muted">· {c.sport}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <div className="grid grid-cols-3 gap-2">
        <StatTile value={totals.events} label="Events" />
        <StatTile value={totals.teams} label="Teams taken part" />
        <StatTile value={totals.matchesPlayed} label="Matches played" />
      </div>
      {impact && (impact.metrics.length || impact.raised.length || impact.spectators) ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {impact.metrics.map((m) => <StatTile key={m.label} value={m.value.toLocaleString('en-GB')} label={m.label} />)}
          {impact.raised.map((r) => <StatTile key={r.currency ?? '-'} value={`${r.currency ?? ''} ${r.amount.toLocaleString('en-GB')}`.trim()} label="Raised for causes" />)}
          {impact.spectators ? <StatTile value={impact.spectators} label="Spectators" /> : null}
        </div>
      ) : null}

      <Section title="Coming up">
        {upcoming.length === 0 ? <p className="text-[14px] text-muted">Nothing announced yet.</p> : upcoming.map((e) => <EventRow key={e.id} e={e} />)}
      </Section>
      {past.length ? <Section title="Past events">{past.map((e) => <EventRow key={e.id} e={e} />)}</Section> : null}

      <p className="pt-4 text-center text-[12px] text-muted">
        On <Link to="/" className="font-semibold underline">Chabuka</Link>. Running events for a cause? <Link to="/login" className="underline">Start one free</Link>.
      </p>
    </div>
  );
}

function EventRow({ e }: { e: EventCard }) {
  return (
    <Link to={`/e/${e.id}`} className="block no-underline">
      <Card className="mb-2 flex items-center gap-3 p-3 text-ink hover:bg-surface-2">
        {e.bannerUrl ? <img src={e.bannerUrl} alt="" className="h-14 w-20 shrink-0 rounded-lg object-cover" /> : null}
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold">{e.name}</p>
          <p className="flex flex-wrap gap-x-3 text-[13px] text-muted">
            {e.startsOn ? <span className="inline-flex items-center gap-1"><CalendarDays size={13} />{day(e.startsOn)}</span> : null}
            {e.area ? <span>{e.area}</span> : null}
          </p>
          {e.causeName ? <p className="inline-flex items-center gap-1 text-[13px]"><Heart size={13} />Playing for {e.causeName}</p> : null}
        </div>
        {e.status === 'live' ? <Badge tone="live">Live</Badge> : e.status === 'registration' ? <Badge tone="brand">Entries open</Badge> : null}
      </Card>
    </Link>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Trophy } from 'lucide-react';
import { lineLabel, placeLabel } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import * as api from '../lib/pool';
import type { PoolRankingView } from '../lib/pool';
import { rankingText } from '../lib/poolShare';
import RankingForm from '../components/pool/RankingForm';
import { ShareButton, useRun, when } from '../components/pool/bits';
import { Button, Card, EmptyState, ErrorNote, ListRow, PageHeader, PageSkeleton, Section } from '../components/ui';

// A ranking over several pool tournaments. Anyone with the link can read it.

export default function PoolRankingPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { loading, session } = useAuth();
  const token = session?.access_token ?? null;
  const [v, setV] = useState<PoolRankingView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useRun();
  const load = useCallback(() => {
    if (!loading) api.fetchPoolRanking(token, id).then(setV).catch((e: Error) => setFailed(e.message));
  }, [loading, token, id]);
  useEffect(load, [load]);
  const close = useCallback(() => setEditing(false), []);
  if (!v) return <div className="mx-auto max-w-2xl px-4 pt-4">{failed ? <ErrorNote>{failed}</ErrorNote> : <PageSkeleton />}</div>;
  const nameOf = new Map(v.events.map((e) => [e.id, e.name]));
  const over = v.events.filter((e) => e.status === 'finished').length;
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 pb-24 pt-4">
      <PageHeader
        title={v.name}
        sub={`${over} of ${v.events.length} ${v.events.length === 1 ? 'tournament' : 'tournaments'} played${v.best ? ` · best ${v.best} count` : ''}`}
        back={token ? '/pool' : '/'}
        actions={v.rows.length ? <ShareButton text={rankingText(v)} /> : undefined}
      />
      <ErrorNote>{error}</ErrorNote>
      {v.organiser && token ? (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setEditing(true)}>Change it</Button>
          <Button variant="danger" disabled={busy} onClick={() => { if (window.confirm(`Remove ${v.name}? The tournaments and their results stay.`)) void run(() => api.removePoolRanking(token, v.id)).then((ok) => ok && navigate('/pool')); }}>Remove</Button>
        </div>
      ) : null}
      {v.rows.length ? (
        <ol className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {v.rows.map((r) => (
            <li key={r.key} className={r.mine ? 'bg-brand-soft' : ''}>
              <button type="button" aria-expanded={open === r.key} onClick={() => setOpen((o) => (o === r.key ? null : r.key))} className="flex min-h-12 w-full cursor-pointer items-center gap-3 border-0 bg-transparent px-1 py-2 text-left text-[15px] text-inherit">
                <span className="tnum w-7 text-right font-semibold text-muted">{r.rank}</span>
                <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{r.name}</span><span className="block text-[13px] text-muted">{r.events} played{r.wins ? ` · ${r.wins} won` : ''}</span></span>
                <span className="tnum font-extrabold">{r.total}</span>
              </button>
              {open === r.key ? (
                <ul className="m-0 flex list-none flex-col gap-1 pb-3 pl-11 pr-1 text-[14px]">
                  {r.results.map((x) => (
                    <li key={x.eventId} className={`flex justify-between gap-3 ${x.counts ? '' : 'text-muted'}`}>
                      <Link to={`/pool/${x.eventId}`} className="min-w-0 truncate text-inherit">{nameOf.get(x.eventId)}</Link>
                      <span className="tnum shrink-0">{placeLabel(x.place)} · {x.counts ? x.points : `${x.points}, not counted`}</span>
                    </li>
                  ))}
                  {r.userId && token ? <li><Link to={`/players/${r.userId}`} className="font-semibold">See their record</Link></li> : null}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      ) : (
        <EmptyState icon={<Trophy size={22} />} title="Nothing to rank yet" body="It fills in when the first tournament finishes." />
      )}
      <Section title="Tournaments">
        {v.events.length ? <Card>{v.events.map((e) => <ListRow key={e.id} to={`/pool/${e.id}`} title={e.name} sub={`${when(e.startsAt)}${e.status === 'finished' ? '' : ' · not finished'}`} />)}</Card> : <p className="m-0 text-[14px] text-muted">None added yet.</p>}
      </Section>
      <Section title="Points">
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
          {v.points.map((p, i) => <li key={p.place} className="flex justify-between"><span>{lineLabel(p.place, v.points[i + 1]?.place ?? null)}</span><span className="tnum font-semibold">{p.points}</span></li>)}
        </ul>
        <p className="m-0 text-[13px] text-muted">Players with the same name count as one person.</p>
      </Section>
      {v.organiser && token ? <RankingForm open={editing} onClose={close} token={token} ranking={v} onSaved={() => { setEditing(false); load(); }} /> : null}
    </div>
  );
}

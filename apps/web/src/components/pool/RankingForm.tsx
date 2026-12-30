import { useEffect, useState } from 'react';
import { DEFAULT_RANKING_POINTS, RANKING_LINES, lineLabel } from '@chabuka/shared';
import type { RankingPoints } from '@chabuka/shared';
import * as api from '../../lib/pool';
import type { MyPool, PoolRankingView } from '../../lib/pool';
import { Button, ErrorNote, Sheet } from '../ui';
import { Check, Field, Num, fieldCls } from '../tie/parts';
import { useRun, when } from './bits';

type Props = { open: boolean; onClose: () => void; token: string; ranking?: PoolRankingView; onSaved: (id: string) => void };

/** Make a ranking or change one: its name, what each place is worth, how many results count, and which tournaments. */
export default function RankingForm({ open, onClose, ...rest }: Props) {
  return (
    <Sheet open={open} onClose={onClose} title={rest.ranking ? 'Change the ranking' : 'New ranking'}>
      <Form {...rest} />
    </Sheet>
  );
}

function Form({ token, ranking, onSaved }: Omit<Props, 'open' | 'onClose'>) {
  const [name, setName] = useState(ranking?.name ?? '');
  const [points, setPoints] = useState<RankingPoints>(ranking?.points ?? DEFAULT_RANKING_POINTS);
  const [best, setBest] = useState<number | null>(ranking?.best ?? null);
  const [events, setEvents] = useState<string[]>(ranking?.events.map((e) => e.id) ?? []);
  const [mine, setMine] = useState<MyPool['tournaments']>([]);
  const { busy, error, run } = useRun();
  useEffect(() => {
    api.fetchMyPool(token).then((m) => setMine(m.tournaments.filter((t) => t.runs))).catch(() => setMine([]));
  }, [token]);
  // Its own tournaments stay on the list, however old they are.
  const offered = [...(ranking?.events ?? []).filter((e) => !mine.some((m) => m.id === e.id)), ...mine];
  const lines = [...new Set([...RANKING_LINES, ...points.map((p) => p.place)])].sort((a, b) => a - b);
  // A line left empty is worth the same as the one above it, so it is not kept.
  const setLine = (place: number, n: number | null) => setPoints((p) => [...p.filter((x) => x.place !== place), ...(n === null ? [] : [{ place, points: n }])].sort((a, b) => a.place - b.place));
  return (
    <div className="flex flex-col gap-4">
      <Field label="Name"><input className={fieldCls} value={name} maxLength={80} placeholder="Friday night league 2027" onChange={(e) => setName(e.target.value)} /></Field>
      <div className="flex flex-col gap-2">
        <strong className="text-[14px]">Points for each finish</strong>
        <div className="grid grid-cols-2 gap-3">
          {lines.map((place, i) => (
            <Num key={place} label={lineLabel(place, lines[i + 1] ?? null)} min={0} max={999} value={points.find((p) => p.place === place)?.points ?? null} onChange={(n) => setLine(place, n)} />
          ))}
        </div>
        <p className="m-0 text-[13px] text-muted">An empty box is worth the same as the one before it. Someone who never came gets nothing.</p>
      </div>
      <Num label="Count only each player’s best results" hint="How many. Leave it empty to count them all." min={1} max={100} value={best} onChange={setBest} />
      <div className="flex flex-col gap-2">
        <strong className="text-[14px]">Tournaments that count</strong>
        {offered.length ? (
          offered.map((t) => <Check key={t.id} label={t.name} hint={when(t.startsAt)} on={events.includes(t.id)} onChange={(on) => setEvents((x) => (on ? [...x, t.id] : x.filter((y) => y !== t.id)))} />)
        ) : (
          <p className="m-0 text-[14px] text-muted">You have not run a tournament yet. You can add them later.</p>
        )}
        <p className="m-0 text-[13px] text-muted">Run one of these again and the new one counts too.</p>
      </div>
      <ErrorNote>{error}</ErrorNote>
      <Button
        variant="primary"
        disabled={busy || name.trim().length < 3 || !points.some((p) => p.place === 1)}
        onClick={() => void run(async () => onSaved((await api.savePoolRanking(token, { ...(ranking ? { id: ranking.id } : {}), name: name.trim(), points, best, events })).rankingId))}
      >
        {busy ? 'Saving…' : 'Save'}
      </Button>
    </div>
  );
}

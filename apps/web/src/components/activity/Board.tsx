import { UNIT_LABELS } from '@chabuka/shared';
import type { ActivityBoardView } from '../../lib/activities';
import { Card, ListRow, Section } from '../ui';

// What everyone sees of an activity: its table, who came where, and the match scores. Houses, schools and bib numbers
// only; no pupil is named.

export const ordinal = (n: number) => `${n}${['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? 'th'}`;
export const eventDetail = (e: { bornFrom: number | null; bornTo: number | null; sex: string | null; relay: boolean }) =>
  [e.sex === 'female' ? 'Girls' : e.sex === 'male' ? 'Boys' : e.sex === 'mixed' ? 'Mixed' : null, e.bornFrom || e.bornTo ? `born ${[...new Set([e.bornFrom, e.bornTo].filter(Boolean))].join(' to ')}` : null, e.relay ? 'relay' : null]
    .filter(Boolean)
    .join(', ');

export function Table({ view }: { view: ActivityBoardView }) {
  if (!view.table.length) return <p className="m-0 text-[14px] text-muted">No {UNIT_LABELS[view.between].toLowerCase()} is taking part yet.</p>;
  const perHead = view.rules.perHead;
  return (
    <Card className="overflow-x-auto">
      <table className="w-full border-collapse text-[14px]">
        <thead>
          <tr className="text-left text-[12px] text-muted">
            <th className="px-3 py-2">#</th>
            <th className="py-2">{UNIT_LABELS[view.between]}</th>
            {perHead ? <th className="px-2 py-2 text-right">Per pupil</th> : null}
            <th className="px-2 py-2 text-right">1sts</th>
            <th className="px-3 py-2 text-right">Points</th>
          </tr>
        </thead>
        <tbody>
          {view.table.map((r) => (
            <tr key={r.unitId} className="border-t border-line">
              <td className="tnum px-3 py-2.5">{r.place}</td>
              <td className="py-2.5 font-semibold">
                <span className="mr-2 inline-block h-2.5 w-2.5 rounded-full border border-line" style={{ background: r.colour ?? 'transparent' }} />
                {r.name}
              </td>
              {perHead ? <td className="tnum px-2 py-2.5 text-right font-bold">{r.perHead ?? 'no size'}</td> : null}
              <td className="tnum px-2 py-2.5 text-right text-muted">{r.firsts}</td>
              <td className="tnum px-3 py-2.5 text-right font-bold">{r.points}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

export default function Board({ view }: { view: ActivityBoardView }) {
  const done = view.events.filter((e) => e.places.length);
  const timed = view.events.filter((e) => e.startsAt && !e.places.length).sort((a, b) => a.startsAt!.localeCompare(b.startsAt!));
  return (
    <div className="flex flex-col gap-4">
      <Table view={view} />
      {timed.length ? (
        <Section title="Programme">
          <Card>
            {timed.map((e) => (
              <ListRow key={e.id} title={e.name} sub={[eventDetail(e), e.place].filter(Boolean).join(' · ') || undefined} trailing={<strong className="tnum">{e.startsAt}</strong>} />
            ))}
          </Card>
        </Section>
      ) : null}
      {done.length ? (
        <Section title="Results">
          {done.map((e) => (
            <Card key={e.id}>
              <ListRow title={e.name} sub={eventDetail(e) || undefined} />
              {e.places.map((p, i) => (
                <ListRow key={`${p.unitId}-${i}`} title={`${ordinal(p.place)}  ${p.name}`} sub={p.bib ? `Bib or lane ${p.bib}` : undefined} trailing={<span className="tnum text-[14px] text-muted">{p.points}</span>} />
              ))}
            </Card>
          ))}
        </Section>
      ) : null}
      {view.games.length ? (
        <Section title="Matches">
          <Card>
            {view.games.map((g) => (
              <ListRow key={g.id} title={`${g.home} v ${g.away}`} trailing={<strong className="tnum">{g.homeScore}–{g.awayScore}</strong>} />
            ))}
          </Card>
        </Section>
      ) : null}
    </div>
  );
}

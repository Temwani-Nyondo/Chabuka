import { useEffect, useState } from 'react';
import { Button, Card, Section } from '../ui';
import { fetchPlayers } from '../../lib/ties';
import type { PlayerRow } from '../../lib/ties';

/** Every player's record in a competition, from the games in its matches. Shows nothing until there is something to show. */
export default function PlayerTable({ token, competitionId, unit = 'frames' }: { token: string | null; competitionId: string; unit?: string }) {
  const [rows, setRows] = useState<PlayerRow[]>([]);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let stop = false;
    setRows([]);
    fetchPlayers(token, competitionId).then((r) => !stop && setRows(r.players)).catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [token, competitionId]);
  if (!rows.length) return null;
  const runouts = rows.some((r) => r.runouts > 0);
  const th = 'px-1.5 py-2 text-right font-bold last:pr-3';
  const td = 'tnum px-1.5 py-2 text-right last:pr-3';
  return (
    <Section title="Players">
      <Card className="overflow-x-auto p-0">
        <table className="w-full border-collapse text-[14px]">
          <thead>
            <tr className="text-[12px] text-muted">
              <th scope="col" className="px-3 py-2 text-left font-bold">#</th>
              <th scope="col" className="py-2 text-left font-bold">Player</th>
              <th scope="col" className={th}>P</th>
              <th scope="col" className={th}>W</th>
              <th scope="col" className={th}>L</th>
              <th scope="col" className={`${th} hidden sm:table-cell`} aria-label={`${unit} won and lost`}>{unit[0]!.toUpperCase() + unit.slice(1)}</th>
              {runouts ? <th scope="col" className={`${th} hidden sm:table-cell`}>Run-outs</th> : null}
              <th scope="col" className={th}>Win %</th>
            </tr>
          </thead>
          <tbody>
            {(all ? rows : rows.slice(0, 20)).map((r, i) => (
              <tr key={r.id} className="border-t border-line">
                <td className="tnum px-3 py-2 text-muted">{i + 1}</td>
                <td className="py-2"><span className="font-semibold">{r.name}</span><span className="block text-[12px] text-muted">{r.team}</span></td>
                <td className={td}>{r.played}</td>
                <td className={td}>{r.won}</td>
                <td className={td}>{r.lost}</td>
                <td className={`${td} hidden sm:table-cell`}>{r.framesFor}-{r.framesAgainst}</td>
                {runouts ? <td className={`${td} hidden sm:table-cell`}>{r.runouts}</td> : null}
                <td className={`${td} font-extrabold`}>{r.rate}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {rows.length > 20 && !all ? <Button className="self-start" onClick={() => setAll(true)}>Show all {rows.length}</Button> : null}
    </Section>
  );
}

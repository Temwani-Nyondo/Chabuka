import { standingsProfile } from '@chabuka/shared';
import type { TableRow } from '@chabuka/shared';
import { Card } from '../ui';

export default function LeagueTable({ rows, name, sport, unit, onTeam }: { rows: TableRow[]; sport?: string | null; unit?: string; name: (teamId: string) => string; onTeam?: (teamId: string) => void }) {
  const diff = unit === 'games' ? 'Games' : sport ? standingsProfile(sport).heads.diff : 'GD';
  return (
    <Card className="overflow-x-auto p-0">
      <table className="w-full border-collapse text-[14px]">
        <thead>
          <tr className="text-left text-[12px] text-muted">
            <th className="px-3 py-2">#</th>
            <th className="py-2">Team</th>
            {['P', 'W', 'D', 'L', diff, 'Pts'].map((h) => (
              <th key={h} className="px-1.5 py-2 text-right last:pr-3">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.teamId} className="border-t border-line">
              <td className="tnum px-3 py-2 text-muted">{i + 1}</td>
              <td className="py-2 font-semibold">
                {onTeam ? (
                  <button type="button" onClick={() => onTeam(r.teamId)} className="cursor-pointer border-0 bg-transparent p-0 text-left font-semibold text-ink">{name(r.teamId)}</button>
                ) : (
                  name(r.teamId)
                )}
              </td>
              {[r.played, r.won, r.drawn, r.lost, r.goalDifference].map((v, at) => (
                <td key={at} className="tnum px-1.5 py-2 text-right text-muted">{v}</td>
              ))}
              <td className="tnum py-2 pl-1.5 pr-3 text-right font-extrabold">{r.points}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

import { useState } from 'react';
import { settleTieGame, tieScore } from '@chabuka/shared';
import type { TieGameResult, TieView } from '@chabuka/shared';
import { parseScore } from '../ScoreInput';
import { Button, ErrorNote, cx } from '../ui';
import type { GameScore } from '../../lib/ties';
import { sideNames } from './TieScorer';

type Row = { h: number | null; a: number | null };

/** A match played on paper: every game on one screen, saved together. Games after the match is won can't be filled in. */
export default function TieSheet({ tie, busy, error, onSave }: { tie: TieView; busy: boolean; error: string | null; onSave: (games: GameScore[]) => void }) {
  const [rows, setRows] = useState<Record<number, Row>>({});
  const set = (no: number, row: Row) => setRows((r) => ({ ...r, [no]: row }));
  // Read from the top, as the match was played, so the running score and the game that won it are always right.
  const done: TieGameResult[] = tie.games.filter((g) => g.status === 'finished');
  const lines = tie.games.filter((g) => g.status !== 'finished' && g.status !== 'cancelled').map((g) => {
    const before = tieScore(done, tie.rules);
    const over = tie.rules.target !== null && Math.max(before.home, before.away) >= tie.rules.target;
    const row = rows[g.gameNo] ?? { h: null, a: null };
    if (over || row.h === null || row.a === null) return { g, row, over, problem: null, ok: false };
    const out = settleTieGame(done, { homeScore: row.h, awayScore: row.a, raceTo: g.raceTo }, tie.rules);
    if (out.ok) done.push({ gameNo: g.gameNo, homeScore: row.h, awayScore: row.a, winner: out.winner, status: 'finished' });
    return { g, row, over, problem: out.ok ? null : out.reason, ok: out.ok };
  });
  const score = tieScore(done, tie.rules);
  const ready = lines.filter((l) => l.ok);
  return (
    <div className="flex flex-col gap-3">
      <p className="tnum sticky -top-4 z-10 m-0 bg-surface py-2 text-center text-[18px] font-black">{tie.homeName} {score.home}-{score.away} {tie.awayName}</p>
      <ol className="m-0 flex list-none flex-col p-0">
        {lines.map(({ g, row, over, problem }) => {
          const names = sideNames(tie, g);
          return (
            <li key={g.gameNo} className={cx('flex flex-col gap-1 border-t border-line py-2 first:border-t-0', over && 'opacity-50')}>
              <div className="grid grid-cols-[22px_1fr_1fr] items-center gap-2">
                <span className="tnum text-[13px] text-muted">{g.gameNo}</span>
                {(['h', 'a'] as const).map((k, i) =>
                  g.raceTo === 1 ? (
                    <button
                      key={k}
                      type="button"
                      disabled={busy || over}
                      aria-pressed={row[k] === 1}
                      onClick={() => set(g.gameNo, row[k] === 1 ? { h: null, a: null } : { h: k === 'h' ? 1 : 0, a: k === 'a' ? 1 : 0 })}
                      className={cx('h-11 min-w-0 cursor-pointer truncate rounded-xl border px-2 text-[14px] font-semibold', row[k] === 1 ? 'border-brand bg-brand text-on-brand' : 'border-line bg-surface text-ink')}
                    >
                      {names[i]}
                    </button>
                  ) : (
                    <label key={k} className="flex min-w-0 items-center gap-2 text-[14px] font-semibold">
                      <span className="min-w-0 flex-1 truncate">{names[i]}</span>
                      <input
                        className="tnum h-11 w-12 shrink-0 rounded-xl border border-line-strong bg-surface text-center text-[17px] font-extrabold text-ink"
                        inputMode="numeric"
                        aria-label={`Game ${g.gameNo}, ${names[i]}`}
                        disabled={busy || over}
                        value={row[k] ?? ''}
                        onChange={(e) => set(g.gameNo, { ...row, [k]: parseScore(e.target.value, g.raceTo) })}
                      />
                    </label>
                  ),
                )}
              </div>
              {problem ? <p className="m-0 pl-7 text-[13px] text-danger">{problem}</p> : null}
            </li>
          );
        })}
      </ol>
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || !ready.length || lines.some((l) => l.problem)} onClick={() => onSave(ready.map(({ g, row }) => ({ gameNo: g.gameNo, homeScore: row.h!, awayScore: row.a! })))}>
        Save {ready.length || ''} {ready.length === 1 ? 'game' : 'games'}
      </Button>
    </div>
  );
}

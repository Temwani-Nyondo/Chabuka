import { ResultPill } from '../ui';
import { Crest, cx } from '../ui';
import { sportBackdrop, sportTheme } from '../ui/sport';
import type { CentreSide } from '../../lib/matchCentre';

// The versus screen. The sport's own photo sits behind a scrim, each side is edged in its kit colour, and the middle is
// either the score or a bold VS. Restrained on purpose: the personality is the photo, the colours and the type.

interface Props {
  sport: string;
  a: CentreSide;
  b: CentreSide;
  idA: string;
  idB: string;
  scoreA: number | null;
  scoreB: number | null;
  winner: 'a' | 'b' | null;
  live: boolean;
  kicker: string;
  court: string | null;
  raceTo?: number | null;
}

function SideBlock({ side, id, win, align }: { side: CentreSide; id: string; win: boolean; align: 'left' | 'right' }) {
  const ring = side.colour ?? '#ffffff';
  return (
    <div className={cx('flex min-w-0 flex-1 flex-col items-center gap-2 text-center', win && 'drop-shadow-[0_2px_10px_rgba(0,0,0,0.35)]')}>
      <span className="relative inline-flex rounded-[22px] p-[3px]" style={{ background: ring }}>
        <Crest name={side.name} id={id} src={side.logoUrl} size={72} className="!rounded-[19px]" />
        {side.seed != null ? (
          <span className="absolute -bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-2 py-[1px] text-[10px] font-extrabold uppercase tracking-wide text-white">Seed {side.seed}</span>
        ) : null}
      </span>
      <span className={cx('mt-1 line-clamp-2 break-words text-[15px] font-extrabold leading-tight text-white', win && 'underline decoration-2 underline-offset-4')}>{side.name}</span>
      {side.form.length ? (
        <span className={cx('flex gap-1', align === 'right' && 'flex-row-reverse')} aria-label="Recent form">
          {side.form.map((r, i) => (
            <ResultPill key={i} r={r} size={16} />
          ))}
        </span>
      ) : null}
    </div>
  );
}

export function VersusHeader({ sport, a, b, idA, idB, scoreA, scoreB, winner, live, kicker, court, raceTo }: Props) {
  const theme = sportTheme(sport);
  const hasScore = scoreA != null && scoreB != null;
  return (
    <section
      className="relative overflow-hidden rounded-2xl text-white"
      style={{ backgroundColor: theme.surface, backgroundImage: `url(${sportBackdrop(sport)})`, backgroundSize: 'cover', backgroundPosition: 'center' }}
      aria-label="Match"
    >
      <div className="absolute inset-0" style={{ background: `${theme.surface}99` }} />
      <div className="relative grid gap-4 px-4 pb-6 pt-4">
        <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-[0.1em]">
          <span className="opacity-85">{kicker}</span>
          {live ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2 py-[2px] text-[10px] font-extrabold text-black">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#d92d20]" /> Live
            </span>
          ) : null}
        </div>
        <div className="flex items-start gap-2">
          <SideBlock side={a} id={idA} win={winner === 'a'} align="left" />
          <div className="flex w-[84px] shrink-0 flex-col items-center pt-3">
            {hasScore ? (
              <span className="text-[34px] font-black leading-none tracking-tight tabular-nums">
                {scoreA}
                <span className="mx-1 opacity-50">-</span>
                {scoreB}
              </span>
            ) : (
              <span className="text-[30px] font-black italic leading-none tracking-tight" style={{ color: theme.accent }}>VS</span>
            )}
            {raceTo ? <span className="mt-1.5 text-[10px] font-bold uppercase tracking-wide opacity-80">Race to {raceTo}</span> : null}
            {court ? <span className="mt-1.5 rounded-full border border-white/40 px-2 py-[1px] text-[10px] font-bold">{court}</span> : null}
          </div>
          <SideBlock side={b} id={idB} win={winner === 'b'} align="right" />
        </div>
      </div>
    </section>
  );
}

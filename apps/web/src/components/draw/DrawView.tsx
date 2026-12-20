import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Medal, Minus, Plus, Route, Trophy } from 'lucide-react';
import { Crest, cx, kitColour } from '../ui';
import { drawColumns, hasLosersBracket, pagerColumns, podiumOf } from '../../lib/draw';
import type { DrawBox, DrawColumn, DrawSideView } from '../../lib/draw';

// The draw for any sport. Phones get a round-by-round pager (the order it is played); wide screens get the whole
// flowchart, centre-out when there is a losers' bracket (round 1 in the middle, winners to the right, losers to the left).
// Every box carries its match number, court and time, and where the loser goes, so a player can follow their path.

function useWide(): boolean {
  const query = '(min-width: 900px)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

const ZOOMS = [0.7, 0.85, 1, 1.15];

export default function DrawView({
  boxes,
  onOpen,
  accent = 'var(--color-brand, #0b6b3a)',
  showPodium = true,
  preview = false,
}: {
  boxes: DrawBox[];
  onOpen?: (b: DrawBox) => void;
  /** The sport's accent, for live matches and the path. */
  accent?: string;
  showPodium?: boolean;
  /** A draw that isn't saved yet: no scores, no opening. */
  preview?: boolean;
}) {
  const wide = useWide();
  const cols = useMemo(() => drawColumns(boxes), [boxes]);
  const pages = useMemo(() => pagerColumns(cols), [cols]);
  const centreOut = hasLosersBracket(boxes);
  const hasMine = boxes.some((b) => b.mine);
  const [path, setPath] = useState(false);
  const [zoom, setZoom] = useState(2);
  // Phones open on the round being played now: the first column with an unplayed match.
  const current = Math.max(0, pages.findIndex((c) => c.boxes.some((b) => b.status !== 'finished' && b.status !== 'cancelled')));
  const [page, setPage] = useState<number | null>(null);
  const at = Math.min(page ?? current, Math.max(0, pages.length - 1));
  const podium = showPodium && !preview ? podiumOf(boxes) : null;

  if (!boxes.length) return null;

  const box = (b: DrawBox) => <MatchBox key={b.id} b={b} onOpen={preview ? undefined : onOpen} accent={accent} dim={path && !b.mine} />;

  return (
    <div className="flex flex-col gap-3">
      {podium ? <PodiumCard podium={podium} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        {hasMine ? (
          <button
            type="button"
            onClick={() => setPath((p) => !p)}
            className={cx(
              'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-bold',
              path ? 'border-transparent bg-ink text-surface' : 'border-line bg-surface text-ink hover:border-line-strong',
            )}
          >
            <Route size={14} /> Your path
          </button>
        ) : null}
        {wide ? (
          <div className="ml-auto inline-flex items-center gap-1 rounded-full border border-line bg-surface p-0.5">
            <button type="button" aria-label="Zoom out" disabled={zoom === 0} onClick={() => setZoom((z) => Math.max(0, z - 1))} className="grid h-7 w-7 place-items-center rounded-full text-ink disabled:opacity-35 hover:bg-line/40">
              <Minus size={14} />
            </button>
            <span className="tnum w-10 text-center text-[12px] font-bold text-muted">{Math.round((ZOOMS[zoom] ?? 1) * 100)}%</span>
            <button type="button" aria-label="Zoom in" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))} className="grid h-7 w-7 place-items-center rounded-full text-ink disabled:opacity-35 hover:bg-line/40">
              <Plus size={14} />
            </button>
          </div>
        ) : null}
      </div>

      {wide ? (
        <div className="no-scrollbar -mx-4 overflow-x-auto px-4 pb-2" role="region" aria-label="The draw">
          <div className="flex min-w-max items-stretch gap-5" style={{ zoom: ZOOMS[zoom] ?? 1 }}>
            {cols.map((c, i) => {
              const firstMain = centreOut && c.side === 'main' && cols[i - 1]?.side === 'losers';
              return (
                <div key={c.key} className={cx('flex w-[232px] flex-col', firstMain && 'border-l border-dashed border-line-strong pl-5')}>
                  <ColumnHead c={c} centreOut={centreOut} />
                  <div className="flex flex-1 flex-col justify-around gap-3">{c.boxes.map(box)}</div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4" role="tablist" aria-label="Rounds">
            {pages.map((c, i) => (
              <button
                key={c.key}
                type="button"
                role="tab"
                aria-selected={i === at}
                onClick={() => setPage(i)}
                className={cx(
                  'shrink-0 rounded-full border px-3 py-1.5 text-[12px] font-bold',
                  i === at ? 'border-transparent bg-ink text-surface' : 'border-line bg-surface text-muted',
                )}
              >
                {c.label}
              </button>
            ))}
          </div>
          {pages[at] ? (
            <>
              <ColumnHead c={pages[at]} centreOut={centreOut} />
              <div className="flex flex-col gap-2.5">{pages[at].boxes.map(box)}</div>
              <div className="flex items-center justify-between">
                <button type="button" disabled={at === 0} onClick={() => setPage(at - 1)} className="inline-flex items-center gap-1 text-[13px] font-bold text-ink disabled:opacity-30">
                  <ChevronLeft size={16} /> {pages[at - 1]?.label ?? ''}
                </button>
                <button type="button" disabled={at >= pages.length - 1} onClick={() => setPage(at + 1)} className="inline-flex items-center gap-1 text-[13px] font-bold text-ink disabled:opacity-30">
                  {pages[at + 1]?.label ?? ''} <ChevronRight size={16} />
                </button>
              </div>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}

function ColumnHead({ c, centreOut }: { c: DrawColumn; centreOut: boolean }) {
  const left = c.boxes.filter((b) => b.status !== 'finished' && b.status !== 'cancelled').length;
  return (
    <div className="mb-2 flex items-baseline justify-between gap-2">
      <span className="text-[12px] font-bold uppercase tracking-[0.06em] text-muted">{c.label}</span>
      {centreOut ? (
        <span className={cx('text-[11px] font-semibold', c.side === 'losers' ? 'text-muted' : 'text-muted/80')}>{c.side === 'losers' ? 'Second life' : ''}</span>
      ) : null}
      {left === 0 ? <span className="text-[11px] font-semibold text-muted">Done</span> : null}
    </div>
  );
}

function when(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function MatchBox({ b, onOpen, accent, dim }: { b: DrawBox; onOpen?: (b: DrawBox) => void; accent: string; dim: boolean }) {
  const done = b.status === 'finished';
  const row = (s: DrawSideView | null, waiting: string, score: number | null, side: 'a' | 'b') => {
    const won = b.winner === side;
    const lost = !!b.winner && !won;
    return (
      <div className={cx('relative flex items-center gap-2 py-2 pl-3 pr-2.5', lost && 'opacity-50')}>
        <span aria-hidden className="absolute inset-y-1.5 left-0 w-[3px] rounded-r" style={{ background: s ? s.kit ?? kitColour(s.id) : 'transparent' }} />
        {s ? <Crest id={s.id} name={s.name} src={s.src} size={22} /> : <span className="h-[22px] w-[22px] shrink-0 rounded-md border border-dashed border-line-strong" />}
        <span className={cx('min-w-0 flex-1 truncate text-[13px]', won ? 'font-extrabold' : 'font-semibold', !s && 'font-medium italic text-muted')}>
          {s ? s.name : waiting}
        </span>
        {s?.seed ? <span className="tnum text-[10px] font-bold text-muted">{s.seed}</span> : null}
        {score != null ? <span className={cx('tnum min-w-[18px] text-right text-[15px]', won ? 'font-black' : 'font-bold')}>{score}</span> : null}
      </div>
    );
  };
  const meta = [b.court ?? (done ? null : 'Court to be set'), !done && b.startsAt ? when(b.startsAt) : null].filter(Boolean).join(' · ');
  const body = (
    <>
      <div className="flex items-center gap-2 border-b border-line px-2.5 py-1.5 text-[11px] font-semibold text-muted">
        {b.matchNo != null ? <span className="tnum font-extrabold text-ink">#{b.matchNo}</span> : null}
        <span className="min-w-0 flex-1 truncate">{meta}</span>
        {b.live ? (
          <span className="inline-flex items-center gap-1 font-extrabold" style={{ color: accent }}>
            <span className="h-1.5 w-1.5 animate-pulse rounded-full" style={{ background: accent }} /> Live
          </span>
        ) : b.bracket === 'third' ? (
          <span className="font-bold">3rd place</span>
        ) : null}
      </div>
      {row(b.a, b.aWaiting, b.scoreA, 'a')}
      <div className="h-px bg-line" />
      {row(b.b, b.bWaiting, b.scoreB, 'b')}
      {b.note ? <div className="border-t border-line px-2.5 py-1 text-[11px] font-semibold text-muted">{b.note}</div> : null}
      {!done && b.loserTo != null ? <div className="border-t border-line px-2.5 py-1 text-[11px] font-semibold text-muted">Loser to #{b.loserTo}</div> : null}
    </>
  );
  const cls = cx(
    'overflow-hidden rounded-xl border bg-surface text-left text-ink transition-opacity',
    b.mine ? 'border-ink/60' : 'border-line',
    dim && 'opacity-30',
  );
  const style = b.live ? { boxShadow: `inset 0 0 0 1.5px ${accent}` } : undefined;
  if (onOpen) {
    return (
      <button type="button" onClick={() => onOpen(b)} className={cx(cls, 'w-full cursor-pointer p-0 hover:border-line-strong')} style={style}>
        {body}
      </button>
    );
  }
  return (
    <div className={cls} style={style}>
      {body}
    </div>
  );
}

function PodiumCard({ podium }: { podium: NonNullable<ReturnType<typeof podiumOf>> }) {
  const place = (s: DrawSideView | null, label: string, icon: ReactNode, big = false) =>
    s ? (
      <div className={cx('flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center', big ? 'order-2' : '')}>
        <span className="text-muted">{icon}</span>
        <Crest id={s.id} name={s.name} src={s.src} size={big ? 52 : 38} />
        <strong className={cx('max-w-full truncate', big ? 'text-[16px]' : 'text-[13px]')}>{s.name}</strong>
        <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted">{label}</span>
      </div>
    ) : null;
  return (
    <div className="flex items-end gap-3 rounded-2xl border border-line bg-surface p-4">
      <div className="order-1 flex min-w-0 flex-1 flex-col items-center">{place(podium.second, 'Runner-up', <Medal size={16} />)}</div>
      {place(podium.first, 'Champion', <Trophy size={20} />, true)}
      <div className="order-3 flex min-w-0 flex-1 flex-col items-center gap-2">
        {podium.third.map((t) => (
          <div key={t.id} className="w-full">{place(t, 'Third', <Medal size={14} />)}</div>
        ))}
      </div>
    </div>
  );
}

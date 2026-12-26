import { useState } from 'react';
import { Check } from 'lucide-react';
import type { PublicSpace } from '../../lib/venuePublic';
import { SportIcon, sportBackdrop } from '../ui/sport';
import { Sheet, cx } from '../ui';
import { lively, spacePriceLabel } from './look';

// The pitches, courts and halls, as picture cards. One is always chosen.
export default function SpaceCards({ spaces, sports, chosen, onChoose }: { spaces: PublicSpace[]; sports: string[]; chosen: string; onChoose: (id: string) => void }) {
  const [photo, setPhoto] = useState<{ url: string; name: string } | null>(null);
  return (
    <>
    <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-1" role="group" aria-label="Choose a space" style={{ scrollbarWidth: 'none' }}>
      {spaces.map((s) => {
        const sport = s.sports[0] ?? sports[0] ?? s.name;
        const colour = lively(sport);
        const on = s.id === chosen;
        return (
          <div key={s.id} className={cx('relative shrink-0 snap-start', spaces.length === 1 ? 'w-full' : 'w-[220px]')}>
          <button
            type="button"
            aria-pressed={on}
            onClick={() => onChoose(s.id)}
            className={cx('flex h-full w-full cursor-pointer flex-col overflow-hidden rounded-2xl border-2 bg-surface p-0 text-left')}
            style={{ borderColor: on ? colour : 'var(--border)' }}
          >
            <span className="relative block h-24 w-full">
              <img src={sportBackdrop(sport, null, true)} alt="" className="h-full w-full object-cover" />
              <span className="absolute left-2 top-2 flex h-8 w-8 items-center justify-center rounded-full text-white" style={{ background: colour }}>
                <SportIcon name={sport} size={18} />
              </span>
              {on ? (
                <span className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full text-white" style={{ background: colour }}>
                  <Check size={14} strokeWidth={3} />
                </span>
              ) : null}
            </span>
            <span className="flex flex-col gap-0.5 p-3">
              <span className="truncate text-[15px] font-bold text-ink">{s.name}</span>
              <span className="truncate text-[12px] text-muted">{[s.surface, s.size_note, s.unit_count > 1 ? `${s.unit_count} of these` : null].filter(Boolean).join(', ') || sport}</span>
              <span className="text-[14px] font-bold" style={{ color: colour }}>{spacePriceLabel(s)}</span>
            </span>
          </button>
            {s.photos[0] ? (
              <button type="button" aria-label={`Photo of ${s.name}`} onClick={() => setPhoto({ url: s.photos[0]!, name: s.name })} className="absolute right-2 top-[52px] h-11 w-14 cursor-pointer overflow-hidden rounded-lg border-2 border-white bg-black p-0">
                <img src={s.photos[0]} alt="" loading="lazy" className="h-full w-full object-cover" />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
    <Sheet open={photo !== null} onClose={() => setPhoto(null)} title={photo?.name ?? ''} wide>
      {photo ? <img src={photo.url} alt={photo.name} className="max-h-[70dvh] w-full rounded-xl object-contain" /> : null}
    </Sheet>
    </>
  );
}

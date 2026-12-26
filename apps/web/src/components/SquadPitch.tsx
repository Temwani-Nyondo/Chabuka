import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { useDataChanged } from '../lib/dataChanged';
import { BIB_PATH } from '../lib/sportArt';
import { fetchAvailability } from '../lib/teamAdmin';
import type { AvailabilityView } from '../lib/teamAdmin';
import { PitchSurface } from './Pitch';
import { Section } from './ui';
import type { LineupSubject } from '@chabuka/shared';

// The squad for the next game, standing on the pitch: who is in, who has not answered (a dashed bib), who is out.
const MOST = 16;

export default function SquadPitch({ type, id, colour }: { type: LineupSubject; id: string; colour: string }) {
  const token = useAuth().session?.access_token;
  const [view, setView] = useState<AvailabilityView | null>(null);
  const load = useCallback(() => {
    if (token) fetchAvailability(token, type, id).then(setView).catch(() => setView(null));
  }, [token, type, id]);
  useEffect(load, [load]);
  useDataChanged(load);

  const side = view ? (view.sides.find((s) => s.side === view.me.side) ?? view.sides[0]) : null;
  if (!view || view.subject.pickup || !side || side.players.length === 0) return null;
  const shown = side.players.slice(0, MOST);
  const said = { in: 'in', maybe: 'maybe', out: 'out' } as const;

  return (
    <Section title="The squad">
      <div className="w-full max-w-[420px]">
      <PitchSurface sport={view.subject.sport} variant="half" label={`${side.name}: ${side.counts.in} in, ${side.counts.none} not answered`}>
        <ul className="absolute inset-0 m-0 flex list-none flex-wrap content-center items-start justify-center gap-x-1 gap-y-2 p-2">
          {shown.map((p) => (
            <li key={p.userId} className={`flex w-[22%] flex-col items-center ${p.status === 'out' ? 'opacity-45' : ''}`}>
              <svg width="44" height="44" viewBox="0 0 64 64" aria-hidden="true">
                <path d={BIB_PATH} fill={p.status === 'in' || p.status === 'maybe' ? colour : 'rgba(0,0,0,0.35)'} stroke="#fff" strokeWidth="3" strokeDasharray={p.status ? undefined : '6 5'} strokeLinejoin="round" />
                <text x="32" y="46" textAnchor="middle" fontSize="22" fontWeight="800" fill="#fff" style={{ fontFamily: 'var(--font-head)' }}>
                  {p.shirt ?? (p.status === 'maybe' ? '?' : p.name.slice(0, 1))}
                </text>
              </svg>
              <span className="max-w-full truncate text-[12px] font-bold text-white">{p.name.split(' ')[0]}</span>
              <span className="sr-only">{p.status ? said[p.status] : 'not answered'}</span>
            </li>
          ))}
        </ul>
      </PitchSurface>
      </div>
      <p className="m-0 text-[13px] text-muted">
        Filled bibs are in, dashed have not answered, faded are out.{side.players.length > MOST ? ` ${side.players.length - MOST} more in the squad.` : ''}
      </p>
    </Section>
  );
}

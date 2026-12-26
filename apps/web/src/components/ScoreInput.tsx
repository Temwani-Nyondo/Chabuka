import { useId } from 'react';
import { Minus, Plus } from 'lucide-react';
import { cx } from './ui';

// One way to give a score, everywhere: tap the number and type it, or step it with the buttons beside it.

export type ScorePair = { home: number | null; away: number | null };

const SETS = ['tennis', 'padel', 'volleyball', 'badminton', 'table tennis', 'squash', 'pickleball'];

/** What the numbers count in this sport, and how to fill them in when that is not obvious. */
export function scoreWords(sport?: string | null): { unit: string; hint: string | null } {
  const s = (sport ?? '').toLowerCase();
  if (SETS.some((x) => s.includes(x))) return { unit: 'sets', hint: 'Enter the sets each side won, not the points.' };
  if (s.includes('cricket')) return { unit: 'runs', hint: 'Enter each side’s total runs.' };
  if (s.includes('pool') || s.includes('snooker')) return { unit: 'frames', hint: 'Enter the frames each side won.' };
  if (s.includes('basketball') || s.includes('rugby')) return { unit: 'points', hint: null };
  if (s.includes('chess')) return { unit: 'games', hint: 'Enter the games each side won.' };
  return { unit: 'goals', hint: null };
}

/** The first number in what was typed, never past the limit. Empty stays empty: it is not a nought. */
export function parseScore(text: string, max = 999): number | null {
  const digits = text.replace(/\D/g, '');
  return digits ? Math.min(max, Number(digits)) : null;
}

export default function ScoreInput({
  name,
  unit,
  value,
  onChange,
  max = 999,
  disabled,
}: {
  name: string;
  unit: string;
  value: number | null;
  onChange: (n: number | null) => void;
  max?: number;
  disabled?: boolean;
}) {
  const id = useId();
  const step = 'flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-line bg-surface text-ink disabled:opacity-40';
  return (
    <div className="flex min-w-0 flex-col items-center gap-2">
      <label htmlFor={id} className="max-w-full truncate text-center text-[13px] font-bold">
        {name}
      </label>
      <div className="flex items-center gap-1.5">
        <button type="button" className={step} aria-label={`One less for ${name}`} disabled={disabled || value === 0} onClick={() => onChange(Math.max(0, (value ?? 0) - 1))}>
          <Minus size={18} />
        </button>
        <input
          id={id}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          enterKeyHint="next"
          aria-label={`${name} ${unit}`}
          placeholder="0"
          disabled={disabled}
          value={value ?? ''}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange(parseScore(e.target.value, max))}
          className={cx(
            'tnum h-14 w-[68px] rounded-xl border border-line-strong bg-surface text-center text-[30px] font-extrabold text-ink placeholder:text-muted/50',
            'focus-visible:outline-2 focus-visible:outline-brand',
          )}
        />
        <button type="button" className={step} aria-label={`One more for ${name}`} disabled={disabled || value === max} onClick={() => onChange(Math.min(max, (value ?? 0) + 1))}>
          <Plus size={18} />
        </button>
      </div>
    </div>
  );
}

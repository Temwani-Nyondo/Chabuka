import { Building, Eye, GraduationCap, Shield, Trophy, Volleyball } from 'lucide-react';
import type { Intent } from '../lib/intent';
import { cx } from './ui';

export const ROLE_CHOICES: { value: Intent; label: string; sub: string; icon: typeof Volleyball }[] = [
  { value: 'play', label: 'I play', sub: 'Find games and runs, book pitches', icon: Volleyball },
  { value: 'team', label: 'I run a team', sub: 'Squad, availability and fixtures', icon: Shield },
  { value: 'league', label: 'I run a league', sub: 'Teams, fixtures and a live table', icon: Trophy },
  { value: 'school', label: 'School, club or organisation', sub: 'Teams, coaches and players in one place', icon: GraduationCap },
  { value: 'venue', label: 'I run a venue', sub: 'Take bookings for pitches, courts and halls', icon: Building },
  { value: 'follow', label: 'I follow teams', sub: 'Scores, fixtures and tables', icon: Eye },
];

/** "What do you do?": pick as many as are true. */
export default function RoleChoices({ picked, onChange }: { picked: Intent[]; onChange: (next: Intent[]) => void }) {
  return (
    <div className="flex flex-col gap-2">
      {ROLE_CHOICES.map((c) => {
        const on = picked.includes(c.value);
        return (
          <button
            key={c.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? picked.filter((i) => i !== c.value) : [...picked, c.value])}
            className={cx(
              'flex w-full cursor-pointer items-center gap-3 rounded-2xl border p-3.5 text-left text-ink',
              on ? 'border-brand bg-brand-soft' : 'border-line bg-surface hover:bg-surface-2',
            )}
          >
            <c.icon size={22} className="shrink-0 text-brand-text" />
            <span className="flex min-w-0 flex-1 flex-col">
              <strong>{c.label}</strong>
              <span className="text-[13px] text-muted">{c.sub}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

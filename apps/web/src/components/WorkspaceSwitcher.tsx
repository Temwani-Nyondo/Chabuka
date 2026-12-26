import { useState } from 'react';
import { Building, Check, ChevronsUpDown, CircleUserRound, GraduationCap, LogOut, Settings, Trophy } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import type { Place } from '../lib/places';
import { rememberWorkspace } from '../lib/workspace';
import { cx, ListRow, Sheet } from './ui';

const LOOK = {
  org: { icon: GraduationCap, kind: 'School or club' },
  league: { icon: Trophy, kind: 'League' },
  venue: { icon: Building, kind: 'Venue' },
} as const;

/** Someone who only plays never sees this. */
export default function WorkspaceSwitcher({ places, here, className }: { places: Place[]; here: Place | null; className?: string }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { signOut } = useAuth();
  if (!places.length) return null;
  const go = (path: string) => {
    setOpen(false);
    if (path === '/today') rememberWorkspace(null);
    navigate(path);
  };
  const Icon = here ? LOOK[here.type].icon : CircleUserRound;

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={cx('flex h-10 min-w-0 cursor-pointer items-center gap-2 rounded-xl border border-line bg-surface px-3 text-[13px] font-bold text-ink', className)}>
        <Icon size={16} className="shrink-0 text-brand-text" />
        <span className="min-w-0 flex-1 truncate text-left">{here?.name ?? 'You'}</span>
        <ChevronsUpDown size={14} className="shrink-0 text-muted" aria-hidden="true" />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Switch to">
        <div className="overflow-hidden rounded-2xl border border-line">
          <ListRow onClick={() => go('/today')} leading={<CircleUserRound size={20} />} title="You" sub="Your games and teams" trailing={!here ? <Check size={18} /> : null} />
          {places.map((p) => {
            const L = LOOK[p.type];
            return <ListRow key={p.path} onClick={() => go(p.path)} leading={<L.icon size={20} />} title={p.name} sub={L.kind} trailing={here?.path === p.path ? <Check size={18} /> : null} />;
          })}
        </div>
        {/* Inside a place the bottom bar has no You tab, so these are reached from here. */}
        <div className="mt-3 overflow-hidden rounded-2xl border border-line">
          <ListRow onClick={() => go('/you/settings')} leading={<Settings size={20} />} title="Settings" sub="Light or dark, your details" />
          <ListRow onClick={() => { setOpen(false); rememberWorkspace(null); void signOut(); }} leading={<LogOut size={20} />} title="Sign out" />
        </div>
      </Sheet>
    </>
  );
}

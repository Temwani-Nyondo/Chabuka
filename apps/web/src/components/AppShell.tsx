import PolicyGate from './PolicyGate';
import { ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState, Suspense } from 'react';
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeftRight,
  Bell,
  Building,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  CircleUserRound,
  Compass,
  Ellipsis,
  Flag,
  House,
  Radio,
  LogOut,
  MessageSquareText,
  Plus,
  Route as RouteIcon,
  Settings,
  Shield,
  Swords,
  Trophy,
  Volleyball,
} from 'lucide-react';
import CreateMatchForm from './CreateMatchForm';
import CreateTeamForm from './CreateTeamForm';
import FindOpponentForm from './FindOpponentForm';
import GafferPage from '../pages/GafferPage';
import { useUnreadCount } from '../lib/notifications';
import { useAuth } from '../auth/AuthContext';
import { claimTickets } from '../lib/waitapp';
import { useIsAdmin } from '../lib/admin';
import { IconButton, ListRow, Sheet, Wordmark, cx, PageSkeleton } from './ui';
import { PlacesContext, useLoadPlaces } from '../lib/places';
import type { Place } from '../lib/places';
import { workspaceActions, workspaceMenu } from '../lib/workspaceTabs';
import type { WorkAction } from '../lib/workspaceTabs';
import { rememberWorkspace } from '../lib/workspace';

type CreateMode = 'menu' | 'match' | 'team' | 'opponent' | 'competition' | 'place';

const TITLES: Record<CreateMode, string> = {
  menu: 'Create',
  match: 'Host a game, run or ride',
  team: 'Start a team',
  opponent: 'Challenge a team',
  competition: 'Start a competition',
  place: 'Add a school, club or venue',
};

const CREATE_EVENT = 'chabuka:create';

// Any screen can open the Create sheet, optionally straight on one form.
export function requestCreate(mode: CreateMode = 'menu'): void {
  window.dispatchEvent(new CustomEvent<CreateMode>(CREATE_EVENT, { detail: mode }));
}

// Which bib each kind of place wears. Everything else is you.
const BIB_OF: Record<Place['type'], string> = { team: 'team', venue: 'venue', org: 'school', league: 'league', competition: 'league', event: 'play', child: 'play' };

const TABS = [
  // Your own places are listed on Home, so they light it up.
  { to: '/today', label: 'Home', icon: House, match: ['/today', '/places', '/teams', '/orgs', '/seasons', '/family', '/venues/dashboard'] },
  { to: '/explore', label: 'Find', icon: Compass, match: ['/explore', '/board', '/competitions', '/leagues', '/venues/', '/games/', '/races', '/golf', '/pool'] },
  { to: '/circles', label: 'Circles', icon: Radio, match: ['/circles'] },
  { to: '/you', label: 'You', icon: CircleUserRound, match: ['/you', '/profile'] },
] as const;

// Home is asked first: a venue dashboard is yours, any other venue page is something you found.
function tabFor(pathname: string): string | null {
  return TABS.find((t) => t.match.some((p) => pathname.startsWith(p)))?.to ?? null;
}

/** After an invite: why it didn't fully go through ("This game is full."), or what to do next as a new captain. */
function InviteNotice() {
  const location = useLocation();
  const text = (location.state as { inviteNotice?: string } | null)?.inviteNotice ?? null;
  const [hidden, setHidden] = useState<string | null>(null);
  if (!text || hidden === location.key) return null;
  return (
    <div className="mx-auto mt-3 flex max-w-[720px] items-start gap-3 rounded-2xl border border-line bg-hl px-4 py-3 text-[14px] text-hl-text" role="status">
      <span className="flex-1">{text}</span>
      <button type="button" className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-bold text-hl-text" onClick={() => setHidden(location.key)}>
        OK
      </button>
    </div>
  );
}

export default function AppShell() {
  const [createOpen, setCreateOpen] = useState(false);
  const [mode, setMode] = useState<CreateMode>('menu');
  const [challengeTeam, setChallengeTeam] = useState<string | undefined>(undefined);
  const [moreOpen, setMoreOpen] = useState(false);
  const [gafferOpen, setGafferOpen] = useState(false);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const found = useLoadPlaces();
  const { places, here } = found;
  // Where to come back to: the place you run that you were last in, or nothing once you are back on Home.
  // A team you play for is not one, or a single look at it would replace Home.
  useEffect(() => {
    if (here && here.type !== 'team') rememberWorkspace(here.path);
    else if (pathname === '/today') rememberWorkspace(null);
  }, [here, pathname]);
  const unread = useUnreadCount();
  const { session, signOut } = useAuth();
  const isAdmin = useIsAdmin();
  const claimedFor = useRef<string | null>(null);

  // Tickets bought before this account existed are attached once per sign-in.
  useEffect(() => {
    const token = session?.access_token;
    const uid = session?.user.id ?? null;
    if (!token || !uid || claimedFor.current === uid) return;
    claimedFor.current = uid;
    void claimTickets(token).catch(() => undefined);
  }, [session]);

  useEffect(() => {
    const onCreate = (e: Event) => {
      setChallengeTeam(undefined);
      setMode((e as CustomEvent<CreateMode>).detail ?? 'menu');
      setCreateOpen(true);
    };
    window.addEventListener(CREATE_EVENT, onCreate);
    return () => window.removeEventListener(CREATE_EVENT, onCreate);
  }, []);

  useEffect(() => {
    if (!gafferOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGafferOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [gafferOpen]);

  // Detail screens carry their own bottom action bar.
  const detail = /^\/(games|lineup|rules)\/[^/]+/.test(pathname) || /^\/competitions\/(new|[^/]+\/register)$/.test(pathname) || /^\/races\/(new|[^/]+\/(enter|line))$/.test(pathname);

  // Another screen, another menu: the More sheet does not follow you there.
  useEffect(() => setMoreOpen(false), [pathname, search]);

  const openCreate = () => {
    setChallengeTeam(undefined);
    setMode('menu');
    setCreateOpen(true);
  };
  const closeCreate = () => {
    setCreateOpen(false);
    setMode('menu');
  };
  const go = (to: string) => {
    closeCreate();
    navigate(to);
  };
  const act = (a: WorkAction) => {
    if ('to' in a) go(a.to);
    else {
      setChallengeTeam(a.challenge);
      setMode('opponent');
    }
  };

  // Inside a place the menu is that place's own.
  const asked = new URLSearchParams(search).get('tab');
  const menu = here ? workspaceMenu(here) : null;
  // A place opens on its first tab. A school's inner screens live under More.
  const opensOn = menu?.tabs[0]?.tab;
  const underMore = asked !== null && !menu?.tabs.some((t) => t.tab === asked);
  const current = here?.type === 'org' && underMore ? 'more' : (asked ?? opensOn);
  const onPage = !!here && pathname === here.path;
  const inMore = onPage && !!menu?.more?.some((m) => m.tab === current);
  const bar: BarItem[] = menu
    ? [
        ...menu.tabs.map((t) => ({ key: t.tab, label: t.label, icon: t.icon, to: t.to, on: onPage && current === t.tab })),
        ...(menu.more ? [{ key: 'more', label: 'More', icon: Ellipsis, onClick: () => setMoreOpen(true), on: inMore }] : []),
      ]
    : TABS.map((t) => ({ key: t.to, label: t.label, icon: t.icon, to: t.to, on: tabFor(pathname) === t.to }));

  const actions = here ? workspaceActions(here) : [];
  const mine = places.filter((p) => p.type !== 'child').slice(0, 6);

  return (
    <div className="app min-h-dvh bg-bg text-ink" data-bib={here ? BIB_OF[here.type] : 'play'}>
      {/* Desktop sidebar: the same menu as the phone's bottom bar. */}
      <aside className="on-bib fixed inset-y-0 left-0 z-40 hidden w-64 flex-col overflow-y-auto overscroll-contain [&>*]:shrink-0 border-r-2 border-line px-3 py-4 lg:flex">
        <Link to="/today" className="mb-5 px-2 no-underline" aria-label="Chabuka home">
          <Wordmark />
        </Link>
        {here ? (
          <>
            <Link to="/today" className="mb-2 flex h-9 items-center gap-1 px-2 text-[13px] font-semibold text-muted no-underline hover:text-ink">
              <ChevronLeft size={16} /> Back to Home
            </Link>
            <SwitchPlace here={here} className="mb-3 w-full" />
          </>
        ) : null}
        <button
          type="button"
          onClick={openCreate}
          className="mb-4 flex h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border-0 bg-brand font-bold text-on-brand hover:brightness-[1.06]"
        >
          <Plus size={18} /> Create
        </button>
        <nav aria-label="Primary" className="flex flex-col gap-0.5">
          {bar.map((t) =>
            t.to ? (
              <SideLink key={t.key} to={t.to} icon={<t.icon size={20} />} on={t.on}>
                {t.label}
              </SideLink>
            ) : (
              <button
                key={t.key}
                type="button"
                onClick={t.onClick}
                className={cx('flex h-11 cursor-pointer items-center gap-3 rounded-xl border-0 px-3 text-left font-semibold', t.on ? 'bg-brand-soft text-brand-text' : 'bg-transparent text-ink hover:bg-surface-2')}
              >
                <t.icon size={20} /> {t.label}
              </button>
            ),
          )}
          <SideLink to="/notifications" icon={<Bell size={20} />} on={pathname === '/notifications'} badge={unread}>
            Notifications
          </SideLink>
        </nav>
        {!here && mine.length ? (
          <>
            <p className="mb-1 mt-6 px-3 text-[11px] font-bold uppercase tracking-[0.08em] text-muted">My places</p>
            <nav aria-label="My places" className="flex flex-col gap-0.5">
              {mine.map((p) => (
                <Link key={p.path} to={p.path} className="truncate rounded-xl px-3 py-2 text-[14px] font-semibold text-ink no-underline hover:bg-surface-2">
                  {p.name}
                </Link>
              ))}
            </nav>
          </>
        ) : null}
        <div className="mt-auto flex flex-col gap-0.5 pt-4">
          <SideLink to={`/safeguarding/report?from=${encodeURIComponent(pathname)}`} icon={<ShieldAlert size={20} />} on={pathname.startsWith('/safeguarding')}>
            Child safety
          </SideLink>
          {isAdmin ? (
            <SideLink to="/admin/venues" icon={<Settings size={20} />} on={pathname.startsWith('/admin')}>
              Admin
            </SideLink>
          ) : null}
          <button
            type="button"
            onClick={() => setGafferOpen(true)}
            className="flex h-11 cursor-pointer items-center gap-3 rounded-xl border-0 bg-transparent px-3 text-left font-semibold text-ink hover:bg-surface-2"
          >
            <MessageSquareText size={20} /> Ask Gaffer
          </button>
          <SideLink to="/you/settings" icon={<Settings size={20} />} on={pathname === '/you/settings'}>
            Settings
          </SideLink>
          <button
            type="button"
            onClick={() => void signOut()}
            className="flex h-11 cursor-pointer items-center gap-3 rounded-xl border-0 bg-transparent px-3 text-left font-semibold text-muted hover:bg-surface-2 hover:text-ink"
          >
            <LogOut size={20} /> Sign out
          </button>
        </div>
      </aside>

      <div className="lg:pl-64">
        {/* Phone top bar */}
        <header className="on-bib sticky top-0 z-30 flex h-14 items-center justify-between gap-1 border-b-2 border-line pl-4 pr-2 lg:hidden">
          {here ? (
            <>
              <Link to="/today" aria-label="Back to Home" className="-ml-2 flex h-11 shrink-0 items-center text-[13px] font-semibold text-muted no-underline">
                <ChevronLeft size={20} /> Home
              </Link>
              <SwitchPlace here={here} className="min-w-0 flex-1" />
            </>
          ) : (
            <Link to="/today" aria-label="Chabuka home" className="no-underline">
              <Wordmark size={28} />
            </Link>
          )}
          <div className="flex shrink-0 items-center">
            <IconButton label="Ask Gaffer" onClick={() => setGafferOpen(true)}>
              <MessageSquareText size={22} />
            </IconButton>
            <IconButton label="Notifications" badge={unread} onClick={() => navigate('/notifications')}>
              <Bell size={22} />
            </IconButton>
          </div>
        </header>

        <main className={cx(detail ? 'pb-28' : 'pb-28 lg:pb-12')}>
          {/* A screen that loads on first open shows this inside the frame; the navigation stays put. */}
          <InviteNotice />
          <PolicyGate />
          <Suspense fallback={<PageSkeleton />}>
            <PlacesContext.Provider value={found}>
              <Outlet />
            </PlacesContext.Provider>
          </Suspense>
        </main>
      </div>

      {/* Phone tab bar */}
      {!detail ? (
        <nav
          aria-label="Primary"
          style={{ gridTemplateColumns: `repeat(${bar.length + 1}, minmax(0, 1fr))` }}
          className="fixed inset-x-0 bottom-0 z-30 grid items-center gap-1 border-t-2 border-ink bg-surface px-1 pb-[max(10px,env(safe-area-inset-bottom))] pt-1.5 lg:hidden"
        >
          {bar.slice(0, 2).map((t) => (
            <TabLink key={t.key} item={t} />
          ))}
          <span className="flex justify-center">
            <button
              type="button"
              aria-label="Create"
              onClick={openCreate}
              className="flex h-12 w-12 cursor-pointer items-center justify-center rounded-2xl border-0 bg-brand text-on-brand"
            >
              <Plus size={24} strokeWidth={2.4} />
            </button>
          </span>
          {bar.slice(2).map((t) => (
            <TabLink key={t.key} item={t} />
          ))}
        </nav>
      ) : null}

      <Sheet open={moreOpen && !!menu?.more} onClose={() => setMoreOpen(false)} title={here?.name ?? 'More'}>
        <div className="overflow-hidden rounded-2xl border border-line">
          {menu?.more?.map((m) => (
            <ListRow key={m.to} onClick={() => { setMoreOpen(false); navigate(m.to); }} leading={<m.icon size={20} />} title={m.title} chevron />
          ))}
        </div>
      </Sheet>

      <Sheet open={createOpen} onClose={closeCreate} title={TITLES[mode]} wide={mode === 'match' || mode === 'team' || mode === 'opponent'}>
        {mode === 'menu' ? (
          here && actions.length ? (
            <CreateGroup label={here.name}>
              {actions.map((a) => (
                <CreateItem key={a.title} icon={<a.icon size={20} />} title={a.title} sub="" onClick={() => act(a)} />
              ))}
            </CreateGroup>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-line">
              <CreateItem icon={<Volleyball size={20} />} title="Host a game, run or ride" sub="Anyone nearby can join" onClick={() => setMode('match')} />
              <CreateItem icon={<Swords size={20} />} title="Challenge a team" sub="Find an opponent for your side" onClick={() => setMode('opponent')} />
              <CreateItem icon={<Shield size={20} />} title="Start a team" sub="Squad, captains and games" onClick={() => setMode('team')} />
              <CreateItem icon={<Trophy size={20} />} title="Start a competition" sub="League, cup, race, golf day or pool" onClick={() => setMode('competition')} />
              <CreateItem icon={<Building size={20} />} title="Add a school, club or venue" sub="Teams and pupils, or slots people can book" onClick={() => setMode('place')} />
            </div>
          )
        ) : (
          <div className="flex flex-col gap-3">
            <button
              type="button"
              onClick={() => setMode('menu')}
              className="self-start cursor-pointer border-0 bg-transparent p-0 text-[13px] font-semibold text-brand-text"
            >
              Back to options
            </button>
            {mode === 'match' ? <CreateMatchForm onDone={closeCreate} /> : null}
            {mode === 'team' ? <CreateTeamForm onDone={closeCreate} /> : null}
            {mode === 'opponent' ? <FindOpponentForm onDone={closeCreate} prefill={challengeTeam ? { teamId: challengeTeam } : undefined} /> : null}
            {mode === 'competition' ? (
              <div className="overflow-hidden rounded-2xl border border-line">
                <CreateItem icon={<CalendarRange size={20} />} title="League" sub="Season after season: teams, games and a live table" onClick={() => go('/leagues/new')} />
                <CreateItem icon={<Trophy size={20} />} title="Tournament or cup" sub="A one-off: entries, draw and results" onClick={() => go('/competitions/new')} />
                <CreateItem icon={<RouteIcon size={20} />} title="Race or ride" sub="Runs, rides and fun runs: a mapped course and results" onClick={() => go('/races/new')} />
                <CreateItem icon={<Flag size={20} />} title="Golf day" sub="Flights, tee times and live scores" onClick={() => go('/golf/new')} />
                <CreateItem icon={<CircleDot size={20} />} title="Pool and billiards" sub="Challenge a player or run a tournament" onClick={() => go('/pool')} />
                <CreateItem icon={<CalendarRange size={20} />} title="Schools or association league" sub="One season across many schools or clubs" onClick={() => go('/seasons')} />
              </div>
            ) : null}
            {mode === 'place' ? (
              <div className="overflow-hidden rounded-2xl border border-line">
                <CreateItem icon={<Building size={20} />} title="School, club or academy" sub="Teams, coaches and players" onClick={() => go('/orgs?create=1')} />
                <CreateItem icon={<Building size={20} />} title="Venue" sub="Publish slots and take bookings" onClick={() => go('/venues/dashboard?create=1')} />
              </div>
            ) : null}
          </div>
        )}
      </Sheet>

      {gafferOpen ? (
        <div className="gaffer-overlay" role="dialog" aria-modal="true" aria-label="Ask Gaffer" onClick={() => setGafferOpen(false)}>
          <div className="gaffer-panel" onClick={(e) => e.stopPropagation()}>
            <GafferPage onClose={() => setGafferOpen(false)} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SideLink({ to, icon, on, badge, children }: { to: string; icon: ReactNode; on: boolean; badge?: number; children: ReactNode }) {
  return (
    <Link
      to={to}
      aria-current={on ? 'page' : undefined}
      className={cx(
        'flex h-11 items-center gap-3 rounded-xl px-3 font-semibold no-underline',
        on ? 'bg-brand-soft text-brand-text' : 'text-ink hover:bg-surface-2',
      )}
    >
      {icon}
      <span className="flex-1">{children}</span>
      {badge ? (
        <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-live px-1.5 text-[11px] font-bold text-white">
          {badge > 9 ? '9+' : badge}
        </span>
      ) : null}
    </Link>
  );
}

interface BarItem {
  key: string;
  label: string;
  icon: LucideIcon;
  on: boolean;
  /** A place's More opens a sheet instead of going somewhere. */
  to?: string;
  onClick?: () => void;
}

function TabLink({ item }: { item: BarItem }) {
  const cls = cx('flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-[10px] text-[12px] font-bold no-underline', item.on ? 'bg-[var(--bib)] text-[#141414]' : 'bg-transparent text-muted');
  const inside = (
    <>
      <item.icon size={22} />
      {item.label}
    </>
  );
  return item.to ? (
    <Link to={item.to} aria-current={item.on ? 'page' : undefined} className={cls}>
      {inside}
    </Link>
  ) : (
    <button type="button" onClick={item.onClick} className={cx(cls, 'cursor-pointer border-0 p-0')}>
      {inside}
    </button>
  );
}

/** The place you are in; tapping it goes to My places to change. */
function SwitchPlace({ here, className }: { here: Place; className?: string }) {
  return (
    <Link to="/places" aria-label={`${here.name}. Switch place`} className={cx('flex h-11 items-center gap-2 rounded-xl border-2 border-line bg-surface px-3 text-[15px] font-bold text-ink no-underline', className)}>
      <span className="min-w-0 flex-1 truncate">{here.name}</span>
      <ArrowLeftRight size={14} className="shrink-0 text-muted" aria-hidden="true" />
    </Link>
  );
}

function CreateGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="px-1 text-[11px] font-bold uppercase tracking-[0.08em] text-muted">{label}</span>
      <div className="overflow-hidden rounded-2xl border border-line">{children}</div>
    </div>
  );
}

function CreateItem({ icon, title, sub, onClick }: { icon: ReactNode; title: string; sub: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full cursor-pointer items-center gap-3 border-0 bg-surface px-3.5 py-3 text-left text-ink hover:bg-surface-2 [&+&]:border-t [&+&]:border-line"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-text">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <strong>{title}</strong>
        {sub ? <span className="text-[13px] text-muted">{sub}</span> : null}
      </span>
      <ChevronRight size={18} className="text-muted" aria-hidden="true" />
    </button>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building, CalendarCheck, GraduationCap, MapPin, Moon, Navigation, Search, Shield, Sun, Timer, Trophy, UserPlus } from 'lucide-react';
import AuthForm from '../components/AuthForm';
import { Button, ButtonLink, Sheet, Wordmark, cx } from '../components/ui';
import { sportBackdrop, sportLabel } from '../components/GameCard';
import { useTheme } from '../lib/theme';
import { API_BASE } from '../lib/api';
import { stashIntents } from '../lib/intent';
import type { Intent } from '../lib/intent';

// Live data: what is coming up in each sport and approved venues from the public landing
// endpoint. A signed-out visitor sees no personal data, only game and venue
// details. Joining needs an account, so Join opens sign-up.

interface Upcoming {
  id: string;
  kind: 'game' | 'event' | 'race';
  sport: string;
  title: string;
  area: string | null;
  placeName: string | null;
  lat: number | null;
  lng: number | null;
  startsAt: string | null;
  priceLabel: string | null;
  spotsLeft: number | null;
  path: string | null;
}

interface LiveVenue {
  id: string;
  name: string;
  area: string | null;
  sports: string[];
  priceNote: string | null;
}

const STEPS = [
  { icon: Search, title: 'Find a game or a run', body: 'Search by sport and area, or browse what’s open near you.' },
  { icon: UserPlus, title: 'Join your side', body: 'Tap Join and the host sees you are in. No calls, no group chats.' },
  { icon: Navigation, title: 'Show up and play', body: 'Directions, kick-off time and the live score in one place.' },
];

const ORGANISERS: { icon: typeof Shield; title: string; body: string; start?: { intent: Intent; label: string } }[] = [
  { icon: Shield, title: 'Run your team', body: 'Squad, captains, availability for every fixture and your lineup on the pitch.' },
  { icon: Trophy, title: 'Run a league', body: 'Add teams yourself or invite captains on WhatsApp. Fixtures, confirmed results and a live table.', start: { intent: 'league', label: 'Start a league' } },
  { icon: GraduationCap, title: 'Clubs and schools', body: 'Your teams, coaches and players in one place. Share one link in the club WhatsApp group; schools add pupils with parent links.', start: { intent: 'school', label: 'Add your school or club' } },
  { icon: Timer, title: 'Officiate', body: 'A shared match clock, score and cards that everyone can follow live.' },
  { icon: Building, title: 'List a venue', body: 'Publish slots, take booking requests and check players in.', start: { intent: 'venue', label: 'List your venue' } },
];

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

export default function LandingPage() {
  const [sport, setSport] = useState('All');
  const [upcoming, setUpcoming] = useState<Upcoming[]>([]);
  const [shown, setShown] = useState<string | null>(null);
  const [venues, setVenues] = useState<LiveVenue[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState('');
  const [authMode, setAuthMode] = useState<'signin' | 'signup' | null>(null);
  const { theme, toggle } = useTheme();

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_BASE}/api/public/landing`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('landing'))))
      .then((d: { upcoming?: Upcoming[]; venues: LiveVenue[] }) => {
        if (cancelled) return;
        setUpcoming(d.upcoming ?? []);
        setVenues(d.venues);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const sportChips = useMemo(() => ['All', ...new Set(upcoming.map((g) => g.sport))], [upcoming]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return upcoming.filter((g) => {
      if (sport !== 'All' && g.sport.toLowerCase() !== sport.toLowerCase()) return false;
      if (!q) return true;
      return [g.title, g.area, g.placeName, g.sport].some((v) => (v ?? '').toLowerCase().includes(q));
    });
  }, [upcoming, sport, query]);

  // One card per sport with something coming up, soonest first within each, busiest sport first.
  const bySport = useMemo(() => {
    const groups = new Map<string, Upcoming[]>();
    for (const g of visible) groups.set(g.sport, [...(groups.get(g.sport) ?? []), g]);
    return [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  }, [visible]);
  const panel = bySport.find(([name]) => name === shown)?.[1] ?? [];

  // The general buttons forget an earlier "list your venue" tap, so the first screen asks.
  const signUp = (intent: Intent | null = null) => {
    stashIntents(intent ? [intent] : []);
    setAuthMode('signup');
  };

  return (
    <div className="min-h-dvh bg-bg text-ink">
      <header className="sticky top-0 z-40 border-b border-line bg-bg/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-[1120px] items-center gap-6 px-4">
          <Link to="/" className="no-underline" aria-label="Chabuka home">
            <Wordmark />
          </Link>
          <nav aria-label="Primary" className="hidden gap-5 text-[14px] font-semibold md:flex">
            <a href="#games" className="text-muted no-underline hover:text-ink">What’s on</a>
            <a href="#organisers" className="text-muted no-underline hover:text-ink">For organisers</a>
            <a href="#venues" className="text-muted no-underline hover:text-ink">Venues</a>
          </nav>
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggle}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border-0 bg-transparent text-ink hover:bg-surface-2"
            >
              {theme === 'dark' ? <Sun size={19} /> : <Moon size={19} />}
            </button>
            <ButtonLink to="/login" variant="ghost" size="sm">
              Log in
            </ButtonLink>
            <Button variant="primary" size="sm" onClick={() => signUp()}>
              Sign up
            </Button>
          </div>
        </div>
      </header>

      <main>
        <section className="relative bg-cover bg-center" style={{ backgroundImage: `url("${sportBackdrop('football')}")` }}>
          <div className="absolute inset-0 bg-black/40" aria-hidden="true" />
          <div className="relative mx-auto flex max-w-[1120px] flex-col gap-5 px-4 py-16 text-white sm:py-24">
            <h1 className="m-0 max-w-[16ch] text-[38px] leading-[1.05] tracking-[-0.035em] text-white sm:text-[56px]">
              Find your game. Book the court. Just show up.
            </h1>
            <p className="m-0 max-w-[52ch] text-[16px] text-white/85">
              Games, races, golf days, pool nights, leagues and bookable venues in Lusaka.
            </p>
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                document.getElementById('games')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className="flex max-w-[640px] flex-col gap-2 rounded-2xl bg-surface p-2 text-ink sm:flex-row"
            >
              <select
                value={sport}
                onChange={(e) => setSport(e.target.value)}
                aria-label="Sport"
                className="h-12 rounded-xl border border-line bg-surface px-3 text-[15px] text-ink sm:w-44"
              >
                {sportChips.map((s) => (
                  <option key={s} value={s}>
                    {s === 'All' ? 'Any sport' : sportLabel(s)}
                  </option>
                ))}
              </select>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Area or game, e.g. Avondale"
                aria-label="Area or game"
                className="min-h-12 min-w-0 shrink-0 rounded-xl border border-line bg-surface px-3 text-[15px] text-ink sm:flex-1"
              />
              <Button type="submit" variant="primary" size="lg" icon={<Search size={18} />}>
                Search
              </Button>
            </form>
          </div>
        </section>

        <section id="games" className="mx-auto flex max-w-[1120px] scroll-mt-20 flex-col gap-4 px-4 pt-10" aria-label="What’s on">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="m-0 text-[24px] font-extrabold tracking-[-0.02em]">What’s on, by sport</h2>
            {sport !== 'All' || query ? (
              <button type="button" onClick={() => { setSport('All'); setQuery(''); }} className="min-h-11 cursor-pointer border-0 bg-transparent text-[14px] font-semibold text-brand-text">
                Show everything
              </button>
            ) : null}
          </div>
          {bySport.length === 0 ? (
            <p className="m-0 rounded-2xl border border-dashed border-line-strong p-6 text-center text-[15px] text-muted">
              {!loaded ? 'Loading…' : upcoming.length === 0 ? 'Nothing is on yet. Sign up and host the first game in your area.' : 'Nothing matches that search. Try another sport or area.'}
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {bySport.map(([name, list]) => (
                <button key={name} type="button" onClick={() => setShown(name)} className="flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-line bg-surface p-0 text-left text-ink hover:border-line-strong">
                  <span className="relative block h-24 w-full bg-cover bg-center sm:h-32" style={{ backgroundImage: `url("${sportBackdrop(name)}")` }}>
                    <span className="tnum absolute right-2.5 top-2.5 flex h-9 min-w-9 items-center justify-center rounded-xl bg-[#FFD60A] px-2 text-[15px] font-extrabold text-[#141414]">{list.length}</span>
                  </span>
                  <span className="flex flex-col gap-0.5 p-3">
                    <strong className="text-[16px]">{sportLabel(name)}</strong>
                    <span className="text-[13px] text-muted">{list[0]?.startsAt ? `Next ${dayFmt.format(new Date(list[0].startsAt))}` : 'Coming up'}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <Sheet open={panel.length > 0} onClose={() => setShown(null)} title={sportLabel(shown)} side>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {panel.map((g) => (
              <li key={g.id} className="flex flex-col gap-1.5 rounded-2xl border border-line p-3.5">
                <span className="text-[13px] font-bold text-muted">
                  {g.startsAt ? `${dayFmt.format(new Date(g.startsAt))}, ${timeFmt.format(new Date(g.startsAt))}` : 'Date to come'}
                </span>
                <strong>{g.title}</strong>
                <span className="flex items-center gap-1.5 text-[13px] text-muted">
                  <MapPin size={14} className="shrink-0" /> {g.placeName ?? g.area ?? 'Lusaka'}
                </span>
                <span className="text-[13px] text-muted">{[g.priceLabel, g.spotsLeft != null ? `${g.spotsLeft} spot${g.spotsLeft === 1 ? '' : 's'} left` : null].filter(Boolean).join(' · ')}</span>
                <div className="flex gap-2 pt-1">
                  {g.path ? (
                    <ButtonLink to={g.path} variant="primary" size="sm">
                      See it
                    </ButtonLink>
                  ) : (
                    <Button variant="primary" size="sm" onClick={() => { setShown(null); signUp(); }}>
                      {g.kind === 'game' ? 'Join' : 'Enter'}
                    </Button>
                  )}
                  {g.lat != null && g.lng != null ? (
                    <a href={`https://www.google.com/maps/dir/?api=1&destination=${g.lat},${g.lng}`} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-line px-3 text-[13px] font-bold text-ink no-underline hover:bg-surface-2">
                      <Navigation size={14} /> Directions
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </Sheet>

        <section className="mx-auto max-w-[1120px] px-4 pt-14" aria-label="How it works">
          <h2 className="m-0 mb-4 text-[24px] font-extrabold tracking-[-0.02em]">How it works</h2>
          <ol className="m-0 grid list-none gap-3 p-0 sm:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-5">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-soft text-brand-text">
                  <s.icon size={20} />
                </span>
                <strong className="text-[16px]">
                  {i + 1}. {s.title}
                </strong>
                <span className="text-[14px] text-muted">{s.body}</span>
              </li>
            ))}
          </ol>
        </section>

        <section id="organisers" className="mx-auto max-w-[1120px] scroll-mt-20 px-4 pt-14" aria-label="For organisers">
          <h2 className="m-0 text-[24px] font-extrabold tracking-[-0.02em]">For captains, clubs, schools, organisers and venues</h2>
          <p className="m-0 mb-4 mt-1 text-[15px] text-muted">The admin side of grassroots sport, without the spreadsheets and group chats.</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {ORGANISERS.map((o) => (
              <div key={o.title} className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-5">
                <o.icon size={22} className="text-brand-text" />
                <strong className="text-[16px]">{o.title}</strong>
                <span className="text-[14px] text-muted">{o.body}</span>
                {o.start ? (
                  <Button size="sm" className="mt-auto self-start" onClick={() => signUp(o.start!.intent)}>
                    {o.start.label}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        </section>

        <section id="venues" className="mx-auto max-w-[1120px] scroll-mt-20 px-4 pt-14" aria-label="Venues you can book">
          <h2 className="m-0 mb-4 text-[24px] font-extrabold tracking-[-0.02em]">Venues you can book</h2>
          {venues.length === 0 ? (
            <p className="m-0 text-[15px] text-muted">{loaded ? 'No venues listed yet. Own a pitch or court? Sign up and list it.' : 'Loading venues…'}</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {venues.map((v) => (
                <Link key={v.id} to={`/venues/${v.id}`} className="flex items-start gap-3 rounded-2xl border border-line bg-surface p-4 text-ink no-underline hover:border-line-strong">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-2">
                    <CalendarCheck size={20} />
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <strong>{v.name}</strong>
                    <span className="text-[13px] text-muted">{[v.area, v.sports.map(sportLabel).join(', ')].filter(Boolean).join(' · ')}</span>
                    {v.priceNote ? <span className="text-[13px] font-semibold">{v.priceNote}</span> : null}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="mx-auto max-w-[1120px] px-4 py-14" aria-label="Get started">
          <div className="relative overflow-hidden rounded-3xl bg-cover bg-center" style={{ backgroundImage: `url("${sportBackdrop('basketball')}")` }}>
            <div className="absolute inset-0 bg-black/40" aria-hidden="true" />
            <div className="relative flex flex-col items-start gap-3 p-8 text-white sm:p-12">
              <h2 className="m-0 max-w-[20ch] text-[28px] font-extrabold leading-tight tracking-[-0.02em] text-white">Your next game is already on</h2>
              <p className="m-0 text-white/85">Join a side, book a court, or ask Gaffer to sort it.</p>
              <Button variant="primary" size="lg" onClick={() => signUp()}>
                Sign up free
              </Button>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-[1120px] flex-wrap items-center justify-between gap-3 px-4 py-6 text-[13px] text-muted">
          <span>Chabuka · grassroots sport, organised</span>
          <nav aria-label="Legal" className={cx('flex flex-wrap gap-4')}>
            <Link to="/privacy" className="text-muted">Privacy</Link>
            <Link to="/terms" className="text-muted">Terms</Link>
            <Link to="/community" className="text-muted">Community</Link>
            <Link to="/data-deletion" className="text-muted">Data deletion</Link>
          </nav>
        </div>
      </footer>

      <Sheet open={authMode !== null} onClose={() => setAuthMode(null)} title={authMode === 'signin' ? 'Log in' : 'Create your account'}>
        {authMode ? <AuthForm key={authMode} initialMode={authMode} onAuthenticated={() => setAuthMode(null)} /> : null}
      </Sheet>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { TIME_BANDS, WEEK_DAYS } from '@chabuka/shared';
import type { Sport } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { runAction } from '../lib/api';
import { fetchSports } from '../lib/matches';
import { fetchMyWeek } from '../lib/records';
import type { MyWeek } from '../lib/records';
import { sportLabel } from './GameCard';
import { Button, Card, Chip, ErrorNote, Sheet, cx } from './ui';

// "My week": for each sport, the mornings, afternoons or evenings you usually can. Set once, changed any time.

const key = (s: { day: number; timeBand: string }) => `${s.day}-${s.timeBand}`;
// Monday first, as people plan a week.
const DAYS = [1, 2, 3, 4, 5, 6, 0];

/** "Tue evening, Sat morning", or a count once it gets long. */
function summary(slots: { day: number; timeBand: string }[]): string {
  if (slots.length > 4) return `${slots.length} times a week`;
  return [...slots]
    .sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day))
    .map((s) => `${WEEK_DAYS[s.day]} ${s.timeBand}`)
    .join(', ');
}

export default function MyWeekCard({ sports }: { sports?: Sport[] }) {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [all, setAll] = useState<Sport[]>(sports ?? []);
  const [week, setWeek] = useState<MyWeek | null>(null);
  const [open, setOpen] = useState(false);
  // Several sports can be given the same times at once.
  const [sportIds, setSportIds] = useState<string[]>([]);
  const sportId = sportIds[0] ?? '';
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [invite, setInvite] = useState(true);
  const [radius, setRadius] = useState(10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (sports?.length) setAll(sports);
    else fetchSports().then(setAll).catch(() => undefined);
  }, [sports]);
  useEffect(() => {
    if (token) fetchMyWeek(token).then(setWeek).catch(() => setWeek(null));
  }, [token]);
  if (!week) return null;

  const nameOf = (id: string) => sportLabel(all.find((s) => s.id === id)?.name) || 'Sport';
  // A sport not set yet starts from the times already given for playing in general.
  const slotsFor = (id: string) => new Set((week.sports.find((s) => s.sportId === id)?.slots ?? (week.sports.length ? [] : week.general)).map(key));
  const choose = (id: string) => {
    setSportIds(id ? [id] : []);
    setPicked(slotsFor(id));
    setError(null);
  };
  // The first sport picked brings its times; adding another keeps what is on screen.
  const toggle = (id: string) => {
    if (!sportIds.length) return choose(id);
    setSportIds((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  };
  const edit = (id?: string) => {
    setInvite(week.invite);
    setRadius(week.radiusKm);
    choose(id ?? week.sports[0]?.sportId ?? all[0]?.id ?? '');
    setOpen(true);
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const slots = [...picked].map((k) => {
        const [day, timeBand] = k.split('-');
        return { day: Number(day), timeBand };
      });
      for (const id of sportIds) await runAction('set_my_week', { sportId: id, slots, invite, radiusKm: radius }, token);
      setWeek(await fetchMyWeek(token));
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save your week.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card className="flex flex-col gap-2 p-3.5">
        <div className="flex items-center gap-3">
          <CalendarDays size={20} className="shrink-0 text-muted" />
          <div className="min-w-0 flex-1">
            <strong className="block text-[14px]">My week</strong>
            <span className="text-[13px] text-muted">
              {week.sports.length
                ? week.invite
                  ? `Organisers within ${week.radiusKm} km can invite you. They never see your name.`
                  : 'Saved for you. Nobody is invited from it.'
                : 'Say when you usually play, so what’s on at those times can find you.'}
            </span>
          </div>
          <Button size="sm" variant={week.sports.length ? 'secondary' : 'primary'} onClick={() => edit()}>
            {week.sports.length ? 'Change' : 'Set my week'}
          </Button>
        </div>
        {week.sports.map((s) => (
          <button key={s.sportId} type="button" onClick={() => edit(s.sportId)} className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl border border-line bg-transparent px-3 text-left text-[13px] text-ink hover:bg-surface-2">
            <strong>{nameOf(s.sportId)}</strong>
            <span className="text-right text-muted">{summary(s.slots)}</span>
          </button>
        ))}
      </Card>
      <Sheet open={open} onClose={() => setOpen(false)} title="My week">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Sport">
            {all.map((s) => (
              <Chip key={s.id} on={sportIds.includes(s.id)} onClick={() => toggle(s.id)}>
                {sportLabel(s.name)}
              </Chip>
            ))}
          </div>
          <div className="grid grid-cols-[44px_repeat(3,minmax(0,1fr))] gap-1.5" role="group" aria-label={`Times you usually play ${nameOf(sportId)}`}>
            <span />
            {TIME_BANDS.map((b) => (
              <span key={b} className="text-center text-[12px] font-semibold capitalize text-muted">
                {b}
              </span>
            ))}
            {DAYS.map((day) => (
              <div key={day} className="contents">
                <span className="self-center text-[13px] font-semibold">{WEEK_DAYS[day]}</span>
                {TIME_BANDS.map((b) => {
                  const k = `${day}-${b}`;
                  const on = picked.has(k);
                  return (
                    <button
                      key={b}
                      type="button"
                      aria-pressed={on}
                      aria-label={`${WEEK_DAYS[day]} ${b}`}
                      onClick={() => {
                        const next = new Set(picked);
                        if (on) next.delete(k);
                        else next.add(k);
                        setPicked(next);
                      }}
                      className={cx('h-11 cursor-pointer rounded-xl border', on ? 'border-brand bg-brand' : 'border-line bg-transparent hover:bg-surface-2')}
                    />
                  );
                })}
              </div>
            ))}
          </div>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[14px]">
            <input type="checkbox" checked={invite} onChange={(e) => setInvite(e.target.checked)} className="h-5 w-5" />
            Organisers nearby can invite me, at most once a day
          </label>
          {invite ? (
            <label className="flex items-center gap-3 text-[14px]">
              Within
              <input type="range" min={2} max={30} value={radius} onChange={(e) => setRadius(Number(e.target.value))} className="flex-1" />
              <strong className="w-14 text-right">{radius} km</strong>
            </label>
          ) : null}
          <p className="m-0 text-[13px] text-muted">Organisers see how many players usually play then, never who.</p>
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          <Button variant="primary" disabled={busy || !sportId} onClick={() => void save()}>
            {busy ? 'Saving…' : sportIds.length > 1 ? `Save for ${sportIds.length} sports` : `Save ${nameOf(sportId)}`}
          </Button>
        </div>
      </Sheet>
    </>
  );
}

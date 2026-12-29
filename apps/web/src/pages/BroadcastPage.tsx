import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ChevronLeft, Tv, X } from 'lucide-react';
import type { Broadcast, BroadcastScreen } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { runAction } from '../lib/api';
import { fetchBroadcast } from '../lib/broadcast';
import type { BroadcastSetup } from '../lib/broadcast';
import ScoreLinks from '../components/ScoreLinks';
import { Field, ImageField, SponsorManager, fieldCls } from '../components/CompetitionForms';
import type { Sponsor } from '../lib/competitions';
import { Button, ButtonLink, Card, ErrorNote } from '../components/ui';

// One place for everything an organiser puts on their event's Chabuka TV screen.

const SCREEN_NAMES: Record<BroadcastScreen, string> = {
  map: 'Course map',
  splits: 'Timing points',
  champion: 'Winner',
  course: 'Who is still running',
  results: 'Results',
  h2h: 'Head to head',
  draw: 'The draw',
  table: 'Table or leaderboard',
  next: 'Up next',
  side: 'Side contests',
};

const screensFor = (kind: string): BroadcastScreen[] =>
  kind === 'activity' ? ['table', 'results'] : kind === 'race' ? ['map', 'splits', 'course', 'results', 'champion'] : kind === 'golf_day' ? ['table', 'side'] : ['h2h', 'draw', 'table', 'results', 'next', 'champion'];

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

const Check = ({ label, hint, on, set }: { label: string; hint?: string; on: boolean; set: (v: boolean) => void }) => (
  <label className="flex cursor-pointer items-start gap-2.5 text-[14px] font-semibold">
    <input type="checkbox" className="mt-0.5 h-4 w-4" checked={on} onChange={(e) => set(e.target.checked)} />
    <span>
      {label}
      {hint ? <span className="block text-[12.5px] font-normal text-muted">{hint}</span> : null}
    </span>
  </label>
);

export default function BroadcastPage() {
  const { id = '' } = useParams();
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [data, setData] = useState<BroadcastSetup | null>(null);
  const [draft, setDraft] = useState<Broadcast | null>(null);
  const [tvLive, setTvLive] = useState(false);
  const [stream, setStream] = useState('');
  const [points, setPoints] = useState<Record<string, string>>({});
  const [isPublic, setPublic] = useState(false);
  const [sponsorName, setSponsorName] = useState('');
  const [sponsorLogo, setSponsorLogo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(
    async (fresh: boolean) => {
      if (!token) return;
      try {
        const d = await fetchBroadcast(token, id);
        setData(d);
        // Adding a sponsor reloads the page's facts without throwing away what is still unsaved.
        if (fresh) {
          setDraft(d.broadcast);
          setTvLive(!!d.tvLive);
          setPublic(!!d.isPublic);
          setStream(d.streamUrl ?? '');
          setPoints(Object.fromEntries(d.distances.map((x) => [x.id, x.splitKm.join(', ')])));
        }
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not open the broadcast.');
      }
    },
    [token, id],
  );
  useEffect(() => {
    void load(true);
  }, [load]);

  if (!data || !draft) return <div className="p-4">{error ? <ErrorNote>{error}</ErrorNote> : 'Loading…'}</div>;

  const change = (patch: Partial<Broadcast>) => {
    setDraft({ ...draft, ...patch });
    setSaved(false);
  };
  const school = data.kind === 'activity';

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const splitPoints = data.distances.flatMap((d) => {
        const km = (points[d.id] ?? '').split(/[,; ]+/).filter(Boolean).map(Number);
        if (km.some((k) => !(k > 0))) throw new Error(`Timing points for ${d.name} must be distances in km, such as 2.5, 5.`);
        return [{ distanceId: d.id, km }];
      });
      // One request: the server checks all of it before it writes any of it.
      await runAction(
        'save_broadcast',
        {
          competitionId: id,
          broadcast: { ...draft, message: draft.message?.trim() || null },
          ...(data.tvLive === null ? {} : { tvLive }),
          ...(school ? { isPublic } : { streamUrl: stream.trim() }),
          splitPoints,
        },
        token,
      );
      await load(true);
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  const back = school ? `/a/${id}` : data.kind === 'race' ? `/races/${id}` : data.kind === 'golf_day' ? `/golf/${id}` : `/competitions/${id}`;
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5 p-4">
      <header className="flex flex-col gap-2">
        <ButtonLink to={back} variant="ghost" size="sm" className="self-start" icon={<ChevronLeft size={18} />}>
          {data.name}
        </ButtonLink>
        <h1 className="m-0 text-[22px] font-extrabold">Your broadcast</h1>
        <p className="m-0 text-[14px] text-muted">What shows on Chabuka TV for this event. Open screens pick up changes within a minute.</p>
        {data.isPrivate ? <ErrorNote>This event is private, so it has no TV screen yet.</ErrorNote> : null}
        <ButtonLink to={`/tv/${id}?view=tv`} className="self-start" icon={<Tv size={16} />}>
          Watch the screen
        </ButtonLink>
      </header>

      <section className="flex flex-col gap-3">
        <h2 className="m-0 text-[16px] font-bold">Sponsors</h2>
        {school ? (
          <>
            {draft.sponsors.map((s) => (
              <Card key={s.id} className="flex items-center gap-3 p-3">
                {s.logo_url ? <img src={s.logo_url} alt="" className="h-9 w-9 rounded-lg object-contain" /> : <span className="h-9 w-9 rounded-lg bg-surface-2" />}
                <strong className="min-w-0 flex-1 truncate text-[14px]">{s.name}</strong>
                <Button size="sm" variant="ghost" aria-label={`Remove ${s.name}`} icon={<X size={15} />} onClick={() => change({ sponsors: draft.sponsors.filter((x) => x.id !== s.id) })} />
              </Card>
            ))}
            <Card className="flex flex-col gap-3 p-3.5">
              <Field label="Sponsor's name">
                <input className={fieldCls} maxLength={120} value={sponsorName} onChange={(e) => setSponsorName(e.target.value)} />
              </Field>
              <ImageField label="Logo" value={sponsorLogo} folder={`activities/${id}/sponsors`} onChange={setSponsorLogo} />
              <Button
                className="self-start"
                disabled={!sponsorName.trim() || draft.sponsors.length >= 30}
                onClick={() => {
                  // The first one added heads the list.
                  change({ sponsors: [...draft.sponsors, { id: newId(), name: sponsorName.trim(), logo_url: sponsorLogo, tier: draft.sponsors.length ? 'partner' : 'title' }] });
                  setSponsorName('');
                  setSponsorLogo(null);
                }}
              >
                Add sponsor
              </Button>
            </Card>
          </>
        ) : (
          <SponsorManager competitionId={id} sponsors={data.sponsors as unknown as Sponsor[]} onChanged={() => void load(false)} />
        )}
        <Check label="Presented by" hint="Names the title sponsor under the event name." on={draft.presentedBy} set={(v) => change({ presentedBy: v })} />
        <Check label="Logo in the corner" hint="Sponsors take turns." on={draft.sponsorBadge} set={(v) => change({ sponsorBadge: v })} />
        <Check label="Sponsor screen" hint="All your sponsors on one screen, now and then." on={draft.sponsorScreen} set={(v) => change({ sponsorScreen: v })} />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="m-0 text-[16px] font-bold">Adverts</h2>
        <p className="m-0 text-[13px] text-muted">Full screen pictures or short videos, shown between the action. Videos play without sound.</p>
        {draft.slides.map((s) => (
          <Card key={s.id} className="flex items-center gap-3 p-3">
            <img src={s.url} alt="" className="h-14 w-24 rounded-lg object-cover" />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <input className={fieldCls} maxLength={120} placeholder="Caption (optional)" aria-label="Caption" value={s.caption ?? ''} onChange={(e) => change({ slides: draft.slides.map((x) => (x.id === s.id ? { ...x, caption: e.target.value || null } : x)) })} />
              <select className={fieldCls} aria-label="How long it stays on" value={s.seconds} onChange={(e) => change({ slides: draft.slides.map((x) => (x.id === s.id ? { ...x, seconds: Number(e.target.value) } : x)) })}>
                {[...new Set([8, 12, 20, 30, s.seconds])].sort((a, b) => a - b).map((n) => (
                  <option key={n} value={n}>
                    {n} seconds
                  </option>
                ))}
              </select>
            </div>
            <Button size="sm" variant="ghost" aria-label="Remove advert" icon={<X size={15} />} onClick={() => change({ slides: draft.slides.filter((x) => x.id !== s.id) })} />
          </Card>
        ))}
        {draft.slides.length < 12 ? (
          <Card className="p-3.5">
            <ImageField label="Add a picture" value={null} folder={`competitions/${id}/broadcast`} onChange={(url) => url && change({ slides: [...draft.slides, { id: newId(), url, caption: null, seconds: 12 }] })} wide />
          </Card>
        ) : null}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="m-0 text-[16px] font-bold">On screen</h2>
        <Field label="Message along the bottom (optional)">
          <input className={fieldCls} maxLength={160} value={draft.message ?? ''} onChange={(e) => change({ message: e.target.value })} placeholder="Prize giving at 11:00 by the clubhouse" />
        </Field>
        {school ? (
          <>
            <Check label="Families and supporters can watch with the link" hint="Houses, points and lane or bib numbers only. Pupils' names are never shown." on={isPublic} set={(v) => { setPublic(v); setSaved(false); }} />
            <Check label="Also list it in the public channel guide" hint="Leave this off to keep it to the people you send the link to." on={draft.listed} set={(v) => change({ listed: v })} />
            {isPublic ? (
              <Button className="self-start" onClick={() => void navigator.clipboard?.writeText(`${window.location.origin}/tv/${id}`)}>
                Copy the link for families
              </Button>
            ) : null}
          </>
        ) : (
          <Field label="Live video link (YouTube, Facebook, Twitch or TikTok, optional)">
            <input className={fieldCls} maxLength={300} value={stream} onChange={(e) => { setStream(e.target.value); setSaved(false); }} placeholder="https://" />
          </Field>
        )}
        {data.tvLive === null ? null : (
          <Check label={data.kind === 'race' ? 'Show times before they are official' : 'Show scores while they play'} hint="They are marked Provisional until you publish." on={tvLive} set={(v) => { setTvLive(v); setSaved(false); }} />
        )}
        <div className="flex flex-col gap-2">
          <strong className="text-[13px]">Screens</strong>
          {screensFor(data.kind).map((k) => (
            <Check key={k} label={SCREEN_NAMES[k]} on={!draft.hidden.includes(k)} set={(on) => change({ hidden: on ? draft.hidden.filter((x) => x !== k) : [...draft.hidden, k] })} />
          ))}
        </div>
      </section>

      {data.distances.length ? (
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-[16px] font-bold">Timing points</h2>
          <p className="m-0 text-[13px] text-muted">Where volunteers stand to type bibs as runners pass. The screen then shows who leads at each point and the pace between them. Leave empty to time the finish only.</p>
          {data.distances.map((d) => (
            <Field key={d.id} label={`${d.name}: at which km?`}>
              <input className={fieldCls} inputMode="decimal" value={points[d.id] ?? ''} onChange={(e) => { setPoints({ ...points, [d.id]: e.target.value }); setSaved(false); }} placeholder="5" />
            </Field>
          ))}
        </section>
      ) : null}

      <ScoreLinks eventId={id} token={token} />

      <div className="sticky bottom-0 flex items-center gap-3 border-t border-line bg-bg py-3">
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save broadcast'}
        </Button>
        {saved ? <span className="text-[13px] font-semibold text-brand-text">Saved</span> : null}
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </div>
    </div>
  );
}

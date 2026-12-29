import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Download } from 'lucide-react';
import { packPoints, SPONSOR_TIERS, venueTime } from '@chabuka/shared';
import type { RaceSettings } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { fetchRace } from '../lib/races';
import type { RaceView } from '../lib/races';
import { RacePoster, SIZES } from '../components/posters/RacePosters';
import type { PosterData, PosterKind, PosterLayout, PosterSize } from '../components/posters/RacePosters';
import { imageAsDataUrl, loadPosterFonts, posterToPng, sharePng } from '../components/posters/exportPoster';
import { buildRouteMap } from '../components/posters/routeMap';
import type { RouteMap } from '../components/posters/routeMap';
import { runAction } from '../lib/api';
import { uploadImage } from '../lib/upload';
import { SchemeSwatches, defaultBrand } from '../components/RaceDay';
import { Button, Card, ErrorNote, PageHeader, Segmented, Skeleton } from '../components/ui';
import { Field, fieldCls } from '../components/CompetitionForms';

// Poster studio for a race: start times and race-pack collection, in three designed layouts and two sizes, made from
// the race's own details, colours, logo and sponsors. The organiser can rewrite any line before downloading.

export default function RacePostersPage() {
  const { id = '' } = useParams();
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [view, setView] = useState<RaceView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<PosterKind>('start');
  // Colours being tried on this page (not saved until "Keep these colours").
  const [tryColours, setTryColours] = useState<{ primary: string; accent: string } | null>(null);
  const [colourNote, setColourNote] = useState<string | null>(null);
  const [layout, setLayout] = useState<PosterLayout>('bold');
  const [size, setSize] = useState<PosterSize>('square');
  const [images, setImages] = useState<{ logo: string | null; sponsors: (string | null)[] }>({ logo: null, sponsors: [] });
  const [edits, setEdits] = useState<{ script: string; block: string; gates: string; late: string; footer: string; place: string; note: string }>({ script: '', block: '', gates: '', late: '', footer: '', place: '', note: '' });
  const [rowEdits, setRowEdits] = useState<Record<string, { label: string; time: string }>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [distanceId, setDistanceId] = useState<string>('');
  const [routeMap, setRouteMap] = useState<RouteMap | null>(null);
  const [ownImages, setOwnImages] = useState<Record<string, string>>({});
  const [ownData, setOwnData] = useState<string | null>(null);
  const [mapBusy, setMapBusy] = useState(false);

  useEffect(() => {
    void loadPosterFonts();
  }, []);

  useEffect(() => {
    if (!token) return;
    fetchRace(token, id)
      .then(async (v) => {
        setView(v);
        setDistanceId((cur) => cur || v.routes[0]?.distance_id || v.distances[0]?.id || '');
        setOwnImages((v.settings as RaceSettings).routeImages ?? {});
        const s = v.settings as RaceSettings;
        const sponsors = [...v.sponsors].sort((a, b) => SPONSOR_TIERS.indexOf(a.tier as never) - SPONSOR_TIERS.indexOf(b.tier as never));
        const [logo, ...logos] = await Promise.all([imageAsDataUrl(s.brand?.logoUrl ?? v.race.host_logo_url), ...sponsors.map((sp) => imageAsDataUrl(sp.logo_url))]);
        setImages({ logo, sponsors: logos });
      })
      .catch((e: Error) => setError(e.message));
  }, [token, id]);

  // The route poster's map: the organiser's own image if they gave one, else the drawn course on a street map.
  const stripH = view && view.sponsors.length ? (size === 'story' ? 130 : 110) : 0;
  useEffect(() => {
    if (!view || kind !== 'route' || !distanceId) return;
    const own = ownImages[distanceId];
    setRouteMap(null);
    setOwnData(null);
    if (own) {
      void imageAsDataUrl(own).then(setOwnData);
      return;
    }
    const r = view.routes.find((x) => x.distance_id === distanceId);
    if (!r || r.points.length < 2) return;
    const { w, h } = SIZES[size];
    const box = size === 'square' ? { w: w - 380, h: h - stripH } : { w, h: h - stripH - 520 - 300 };
    setMapBusy(true);
    buildRouteMap(r.points, r.pois, Math.round(box.w), Math.round(box.h))
      .then(setRouteMap)
      .catch(() => setRouteMap(null))
      .finally(() => setMapBusy(false));
  }, [view, kind, distanceId, size, ownImages, stripH]);

  const data: PosterData | null = useMemo(() => {
    if (!view) return null;
    const s = view.settings as RaceSettings;
    const brand = { ...(s.brand ?? { ...defaultBrand(view), logoUrl: null }), ...(tryColours ?? {}) };
    const sponsors = [...view.sponsors].sort((a, b) => SPONSOR_TIERS.indexOf(a.tier as never) - SPONSOR_TIERS.indexOf(b.tier as never));
    const rows = [...view.distances]
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      .map((d) => {
        const e = rowEdits[d.id];
        return { label: e?.label ?? d.name, time: e?.time ?? `${venueTime(d.starts_at, view.race.time_zone ?? undefined)}` };
      });
    const yearMatch = /\b(20\d\d)\b/.exec(view.race.name);
    const raceName = yearMatch ? view.race.name.replace(yearMatch[0], '').trim() : view.race.name;
    const points = packPoints(s);
    const first = points[0];
    const pd = first ? new Date(`${first.date}T12:00:00Z`) : null;
    return {
      raceName,
      year: yearMatch?.[1] ?? view.race.starts_on.slice(0, 4),
      logo: images.logo,
      primary: brand.primary,
      accent: brand.accent,
      sponsors: sponsors.map((sp, i) => ({ name: sp.name, logo: images.sponsors[i] ?? null })),
      rows,
      gatesOpen: edits.gates || s.gatesOpenAt || null,
      lateNote: edits.late || (s.lateStartMinutes ? `Be on time: no joining ${view?.discipline === 'ride' ? 'the ride' : 'a race'} after ${s.lateStartMinutes} minutes.` : null),
      pack:
        first && pd
          ? {
              weekday: pd.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }),
              day: pd.toLocaleDateString('en-GB', { day: '2-digit', timeZone: 'UTC' }),
              month: pd.toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' }),
              from: first.from,
              to: first.to,
              place: edits.place || first.place,
              note: edits.note || (points.length > 1 ? `Or ${points.length - 1} other place${points.length > 2 ? 's' : ''}: see the race page` : first.note || null),
            }
          : null,
      headline: kind === 'start' ? { script: edits.script || 'Start', block: edits.block || 'Times' } : kind === 'route' ? { script: edits.script || 'Route', block: '' } : { script: edits.script || 'Collect your', block: edits.block || 'Race pack' },
      route: (() => {
        if (kind !== 'route') return null;
        const d = view.distances.find((x) => x.id === distanceId);
        if (!d) return null;
        const km = Number(d.distance_km);
        // The title usually is the distance ("6 km"); only repeat the length when the name doesn't already say it.
        const kmText = `${km % 1 ? km.toFixed(1) : km} km`;
        const title = edits.block || d.name;
        return { title, subtitle: /\d/.test(title) ? `Start ${venueTime(d.starts_at, view.race.time_zone ?? undefined)}` : `${kmText} · start ${venueTime(d.starts_at, view.race.time_zone ?? undefined)}`, map: routeMap, ownImage: ownData };
      })(),
      footer: edits.footer || null,
    };
  }, [view, images, edits, rowEdits, kind, distanceId, routeMap, ownData, tryColours]);

  if (!view || !data) return <div className="mx-auto max-w-3xl px-4 pt-4">{error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-96" />}</div>;
  if (!view.isOrganiser) return <div className="mx-auto max-w-3xl px-4 pt-4"><ErrorNote>Only the race organisers make its posters.</ErrorNote></div>;

  const s = view.settings as RaceSettings;
  const warnings: string[] = [];
  if (!data.logo) warnings.push('No logo yet: add one in Manage, Race day and posters.');
  if (kind === 'start' && !data.gatesOpen) warnings.push('No gates-open time set.');
  if (kind === 'pack' && !data.pack) warnings.push('Set the race-pack day, times and place first (Manage, Race day and posters).');
  if (kind === 'route' && !ownImages[distanceId] && !view.routes.some((r) => r.distance_id === distanceId && r.points.length >= 2)) warnings.push('This distance has no course yet. Draw it or upload a GPX or KML file under Courses, or use your own map image below.');
  if (kind === 'route' && mapBusy) warnings.push('Drawing the map...');
  if (data.rows.some((r) => r.label.length > 14)) warnings.push('A distance name is long and will be set smaller. Shorten it here if you like.');
  view.sponsors.forEach((sp, i) => {
    if (sp.logo_url && !images.sponsors[i]) warnings.push(`${sp.name}'s logo could not be loaded, so its name is shown instead.`);
  });

  const download = async () => {
    if (!svgRef.current) return;
    setBusy(true);
    setNotice(null);
    try {
      const { w, h } = SIZES[size];
      const blob = await posterToPng(svgRef.current, w, h);
      const which = kind === 'start' ? 'start-times' : kind === 'pack' ? 'race-pack' : `route-${(view.distances.find((d) => d.id === distanceId)?.name ?? 'course').replace(/[^\w]+/g, '-').toLowerCase()}`;
      const name = `${view.race.name.replace(/[^\w]+/g, '-').toLowerCase()}-${which}-${size}.png`;
      const how = await sharePng(blob, name);
      setNotice(how === 'shared' ? 'Shared.' : how === 'saved' ? 'Saved to Downloads.' : 'Downloaded.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make the picture.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 px-4 pb-24 pt-4">
      <PageHeader title="Race posters" sub={view.race.name} back={`/races/${view.race.id}`} />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <div className="flex flex-col gap-3">
          <div className={size === 'story' ? 'mx-auto w-full max-w-[380px]' : 'mx-auto w-full max-w-[560px]'}>
            <Card className="overflow-hidden p-0">
              <RacePoster ref={svgRef} kind={kind} layout={layout} size={size} data={data} />
            </Card>
          </div>
          <Button variant="primary" icon={<Download size={16} />} disabled={busy || (kind === 'pack' && !data.pack) || (kind === 'route' && (mapBusy || (!data.route?.map && !data.route?.ownImage)))} onClick={() => void download()} className="self-center">
            {busy ? 'Making the picture...' : 'Download or share'}
          </Button>
          {notice ? <p className="m-0 text-center text-[14px]">{notice}</p> : null}
        </div>
        <div className="flex flex-col gap-3">
          <Card className="flex flex-col gap-2 p-3">
            <span className="text-[13px] font-semibold">Colours</span>
            <SchemeSwatches primary={data.primary} accent={data.accent} onPick={(p, a) => { setTryColours({ primary: p, accent: a }); setColourNote(null); }} />
            {tryColours ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={async () => {
                    const s = view.settings as RaceSettings;
                    try {
                      await runAction('update_race_settings', { competitionId: view.race.id, settings: { ...s, brand: { primary: tryColours.primary, accent: tryColours.accent, logoUrl: s.brand?.logoUrl ?? null } } }, token);
                      setView(await fetchRace(token, view.race.id));
                      setTryColours(null);
                      setColourNote('Saved as the race colours.');
                    } catch (e) {
                      setColourNote(e instanceof Error ? e.message : 'Could not save the colours.');
                    }
                  }}
                >
                  Keep these colours
                </Button>
                <Button size="sm" onClick={() => setTryColours(null)}>Undo</Button>
              </div>
            ) : null}
            {colourNote ? <span className="text-[13px] text-muted">{colourNote}</span> : null}
          </Card>
          <Segmented<PosterKind> label="Poster" value={kind} onChange={(k) => { setKind(k); setEdits((e) => ({ ...e, script: '', block: '' })); }} options={[{ value: 'start', label: 'Start times' }, { value: 'pack', label: 'Race pack' }, { value: 'route', label: 'Route' }]} />
          {kind === 'route' ? (
            <Card className="flex flex-col gap-2 p-3">
              <Field label="Distance">
                <select className={fieldCls} value={distanceId} onChange={(e) => setDistanceId(e.target.value)}>
                  {view.distances.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </Field>
              <label className="text-[13px] font-semibold">Use your own route map image (optional)</label>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f || !distanceId) return;
                  void (async () => {
                    try {
                      const url = await uploadImage(`race-routes/${view.race.id}`, f);
                      const next = { ...ownImages, [distanceId]: url };
                      await runAction('update_race_settings', { competitionId: view.race.id, settings: { ...(view.settings as RaceSettings), routeImages: next } }, token);
                      setOwnImages(next);
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Could not use that image.');
                    }
                  })();
                }}
              />
              {ownImages[distanceId] ? (
                <button
                  type="button"
                  className="cursor-pointer self-start border-0 bg-transparent p-0 text-[13px] underline"
                  onClick={() => {
                    const next = { ...ownImages };
                    delete next[distanceId];
                    void runAction('update_race_settings', { competitionId: view.race.id, settings: { ...(view.settings as RaceSettings), routeImages: next } }, token).then(() => setOwnImages(next));
                  }}
                >
                  Use the drawn course instead
                </button>
              ) : null}
            </Card>
          ) : null}
          {kind !== 'route' ? <Segmented<PosterLayout> label="Layout" value={layout} onChange={setLayout} options={[{ value: 'bold', label: 'Bold' }, { value: 'clean', label: 'Clean' }, { value: 'split', label: 'Split' }]} /> : null}
          <Segmented<PosterSize> label="Size" value={size} onChange={setSize} options={[{ value: 'square', label: 'Square' }, { value: 'story', label: 'Story' }]} />
          {warnings.length ? (
            <Card className="flex flex-col gap-1 p-3 text-[13px] text-muted">
              {warnings.map((w) => <span key={w}>{w}</span>)}
            </Card>
          ) : null}
          <Card className="flex flex-col gap-3 p-3">
            <strong className="text-[14px]">Words on the poster</strong>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Script word"><input className={fieldCls} value={edits.script} placeholder={data.headline.script} maxLength={20} onChange={(e) => setEdits({ ...edits, script: e.target.value })} /></Field>
              <Field label={kind === 'route' ? 'Title' : 'Big word'}><input className={fieldCls} value={edits.block} placeholder={kind === 'route' ? data.route?.title ?? '' : data.headline.block} maxLength={16} onChange={(e) => setEdits({ ...edits, block: e.target.value })} /></Field>
            </div>
            {kind === 'route' ? null : kind === 'start' ? (
              <>
                {[...view.distances].sort((a, b) => a.starts_at.localeCompare(b.starts_at)).map((d) => (
                  <div key={d.id} className="grid grid-cols-[1fr_90px] gap-2">
                    <input className={fieldCls} aria-label="Distance" value={rowEdits[d.id]?.label ?? d.name} maxLength={24} onChange={(e) => setRowEdits({ ...rowEdits, [d.id]: { label: e.target.value, time: rowEdits[d.id]?.time ?? venueTime(d.starts_at, view.race.time_zone ?? undefined) } })} />
                    <input className={fieldCls} aria-label="Start time" value={rowEdits[d.id]?.time ?? venueTime(d.starts_at, view.race.time_zone ?? undefined)} maxLength={10} onChange={(e) => setRowEdits({ ...rowEdits, [d.id]: { label: rowEdits[d.id]?.label ?? d.name, time: e.target.value } })} />
                  </div>
                ))}
                <Field label="Gates line"><input className={fieldCls} value={edits.gates} placeholder={s.gatesOpenAt ?? '03:50'} onChange={(e) => setEdits({ ...edits, gates: e.target.value })} /></Field>
                <Field label="Small print"><input className={fieldCls} value={edits.late} placeholder={data.lateNote ?? (view?.discipline === 'ride' ? 'Riders are advised to observe time.' : 'Runners are advised to observe time.')} maxLength={90} onChange={(e) => setEdits({ ...edits, late: e.target.value })} /></Field>
              </>
            ) : (
              <>
                <Field label="Place"><input className={fieldCls} value={edits.place} placeholder={packPoints(s)[0]?.place ?? ''} maxLength={60} onChange={(e) => setEdits({ ...edits, place: e.target.value })} /></Field>
                <Field label="What to bring"><input className={fieldCls} value={edits.note} placeholder={packPoints(s)[0]?.note ?? 'Bring your ID and entry confirmation'} maxLength={90} onChange={(e) => setEdits({ ...edits, note: e.target.value })} /></Field>
              </>
            )}
            <Field label="Bottom line (optional)"><input className={fieldCls} value={edits.footer} placeholder="chabuka.waitapp.online" maxLength={70} onChange={(e) => setEdits({ ...edits, footer: e.target.value })} /></Field>
          </Card>
        </div>
      </div>
    </div>
  );
}

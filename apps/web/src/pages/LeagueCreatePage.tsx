import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { createLeagueSchema, namesFromRows, parseTeamList } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import * as api from '../lib/leagues';
import type { TeamMatch } from '../lib/leagues';
import { Field, fieldCls } from '../components/CompetitionForms';
import FileUpload, { appendLines } from '../components/FileUpload';
import { sportLabel } from '../components/GameCard';
import { Button, Card, Chip, ErrorNote, PageHeader, Segmented } from '../components/ui';
import { myToday } from '../lib/place';

// Moving a league onto Chabuka: its details, its teams (matched to ones already here, so nothing is made twice), then
// the league page, where fixtures or where-you-are-now are added.

const today = () => myToday();

export default function LeagueCreatePage() {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const navigate = useNavigate();
  const [sports, setSports] = useState<{ id: string; name: string }[]>([]);
  const [name, setName] = useState('');
  const [sportId, setSportId] = useState('');
  const [area, setArea] = useState('');
  const [label, setLabel] = useState(() => today().slice(0, 4));
  const [startsOn, setStartsOn] = useState(today);
  const [endsOn, setEndsOn] = useState('');
  const [legs, setLegs] = useState<'1' | '2'>('2');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [divisions, setDivisions] = useState<{ name: string; text: string }[]>([{ name: '', text: '' }]);
  // Set once the teams have been checked: what was found, and which existing team each name means ('' = a new one).
  const [checked, setChecked] = useState<TeamMatch[] | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.loadSports().then(setSports);
  }, []);

  // Already on Chabuka? Its organiser can send a link to help run it.
  const [found, setFound] = useState<{ id: string; name: string; area?: string | null }[]>([]);
  useEffect(() => {
    const wanted = name.trim();
    if (!token || wanted.length < 3) {
      setFound([]);
      return;
    }
    const t = setTimeout(() => void api.browseLeagues(token, wanted).then((r) => setFound(r.leagues.slice(0, 5))).catch(() => setFound([])), 300);
    return () => clearTimeout(t);
  }, [token, name]);

  const lists = divisions.map((d) => parseTeamList(d.text));
  const names = lists.flat();

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const check = () =>
    run(async () => {
      if (name.trim().length < 2) throw new Error('Add the league name.');
      if (!sportId) throw new Error('Pick the sport.');
      if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) throw new Error('A team is in two divisions.');
      const out = names.length ? (await api.matchTeams(token, sportId, names)).matches : [];
      // The same name already on Chabuka is picked for them; a merely similar one is offered, never assumed.
      setPicked(Object.fromEntries(out.map((m) => [m.name, m.teams.filter((t) => t.fit === 'same').length === 1 ? m.teams[0]!.id : ''])));
      setChecked(out);
    });

  const create = () =>
    run(async () => {
      const parsed = createLeagueSchema.safeParse({
        name,
        sportId,
        area: area.trim() || undefined,
        visibility,
        season: { label, startsOn, endsOn: endsOn || null },
        legs: Number(legs),
        divisions: divisions.map((d, i) => ({ name: d.name.trim() || undefined, teams: lists[i]!.map((n) => ({ name: n, teamId: picked[n] || undefined })) })),
      });
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Check the form.');
      const { leagueId } = await api.createLeague(token, parsed.data);
      navigate(`/leagues/${leagueId}?tab=home`, { replace: true });
    });

  const setDivision = (i: number, patch: Partial<{ name: string; text: string }>) => setDivisions((cur) => cur.map((d, at) => (at === i ? { ...d, ...patch } : d)));
  const similar = (checked ?? []).filter((m) => m.teams.length);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 pb-24 pt-4">
      <PageHeader title="Start a league" sub="New or already running: your table and history carry on from here." back="/leagues" />
      {!checked ? (
        <>
          <Card className="flex flex-col gap-3 p-4">
            <Field label="League name">
              <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Kabulonga Sunday League" />
            </Field>
            {found.length ? (
              <div className="flex flex-col gap-1 rounded-2xl border border-line bg-surface-2 p-3">
                <strong className="text-[13px]">Already on Chabuka? To help run one, ask its organiser for an organiser link.</strong>
                {found.map((l) => (
                  <Link key={l.id} to={`/leagues/${l.id}`} className="inline-flex min-h-11 items-center text-[14px] font-semibold text-brand-text">
                    {l.name}{l.area ? `, ${l.area}` : ''}
                  </Link>
                ))}
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Sport">
              {sports.map((s) => (
                <Chip key={s.id} on={sportId === s.id} onClick={() => setSportId(s.id)}>{sportLabel(s.name)}</Chip>
              ))}
            </div>
            <Field label="Area (optional)">
              <input className={fieldCls} value={area} onChange={(e) => setArea(e.target.value)} maxLength={80} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Season">
                <input className={fieldCls} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} placeholder="2026/27" />
              </Field>
              <Field label="Starts">
                <input type="date" className={fieldCls} value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
              </Field>
              <Field label="Ends (optional)">
                <input type="date" className={fieldCls} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
              </Field>
            </div>
            <Segmented<'1' | '2'> label="How often teams meet" value={legs} onChange={setLegs} options={[{ value: '1', label: 'Play once' }, { value: '2', label: 'Home and away' }]} />
            <Segmented<'public' | 'private'> label="Who can see it" value={visibility} onChange={setVisibility} options={[{ value: 'public', label: 'Anyone can follow' }, { value: 'private', label: 'Only its teams' }]} />
          </Card>
          {divisions.map((d, i) => (
            <Card key={i} className="flex flex-col gap-2 p-4">
              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <Field label={divisions.length > 1 ? 'Division name' : 'Division name (only if you have more than one)'}>
                    <input className={fieldCls} value={d.name} onChange={(e) => setDivision(i, { name: e.target.value })} maxLength={60} />
                  </Field>
                </div>
                {divisions.length > 1 ? (
                  <Button icon={<Trash2 size={16} />} onClick={() => setDivisions((cur) => cur.filter((_, at) => at !== i))}>Remove</Button>
                ) : null}
              </div>
              <Field label={`Teams (${lists[i]!.length})`} hint="One per line. Paste your list straight from WhatsApp, or upload an Excel or CSV file.">
                <textarea className={`${fieldCls} h-40 py-2`} value={d.text} onChange={(e) => setDivision(i, { text: e.target.value })} />
              </Field>
              <FileUpload onRows={(rows) => setDivision(i, { text: appendLines(d.text, namesFromRows(rows).join('\n')) })} />
            </Card>
          ))}
          {divisions.length < 10 ? (
            <Button icon={<Plus size={15} />} onClick={() => setDivisions((cur) => [...cur, { name: '', text: '' }])}>Add a division</Button>
          ) : null}
          <ErrorNote>{error}</ErrorNote>
          <Button variant="primary" size="lg" disabled={busy} onClick={() => void check()}>{busy ? 'Checking…' : 'Continue'}</Button>
        </>
      ) : (
        <>
          <Card className="flex flex-col gap-3 p-4">
            <p className="m-0 text-[14px]">
              <strong>{names.length} {names.length === 1 ? 'team' : 'teams'}.</strong>{' '}
              {similar.length ? 'Some look like teams already on Chabuka. Pick the right one, so its history stays together.' : 'You can also add teams later.'}
            </p>
            {similar.map((m) => (
              <Field key={m.name} label={m.name}>
                <select className={fieldCls} value={picked[m.name] ?? ''} onChange={(e) => setPicked((cur) => ({ ...cur, [m.name]: e.target.value }))}>
                  <option value="">A different team: make a new one</option>
                  {m.teams.map((t) => (
                    <option key={t.id} value={t.id}>{`Use ${t.name}${t.area ? `, ${t.area}` : ''}${t.claimed ? '' : ' (not claimed yet)'}`}</option>
                  ))}
                </select>
              </Field>
            ))}
          </Card>
          <ErrorNote>{error}</ErrorNote>
          <Button variant="primary" size="lg" disabled={busy} onClick={() => void create()}>{busy ? 'Creating…' : 'Create the league'}</Button>
          <Button onClick={() => setChecked(null)}>Back</Button>
        </>
      )}
    </div>
  );
}

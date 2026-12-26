import { useEffect, useRef, useState } from 'react';
import { clearPendingInvite, peekPendingInvite, peekPendingNext } from '../lib/pendingInvite';
import { afterClaimPath, claimInviteLinkAction, fetchInvitePreview } from '../lib/api';
import type { InvitePreview } from '@chabuka/shared';
import { clearStashedFrom, readStashedFrom } from '../components/AuthForm';
import { peekIntent, playsSport, saveIntents, setUpPath } from '../lib/intent';
import type { Intent } from '../lib/intent';
import { Building, ChevronRight, Eye, GraduationCap, Shield, Trophy, Volleyball } from 'lucide-react';
import type { ChangeEvent, FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { onboardingSchema, sportListSchema } from '@chabuka/shared';
import type { Level, Sport } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { supabase } from '../lib/supabase';
import OnboardingChat from '../components/OnboardingChat';
import { Button, Card, Chip, ErrorNote, LogoMark, Segmented, cx } from '../components/ui';
import { sportBackdrop, sportLabel } from '../components/GameCard';
import PlaceFields from '../components/PlaceFields';
import { myCountry, myZone } from '../lib/place';

const LEVELS: { value: Level; label: string }[] = [
  { value: 'recreational', label: 'Recreational' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'competitive', label: 'Competitive' },
];

type SetupMode = 'wizard' | 'chat';

const CHOICES: { value: Intent; label: string; sub: string; icon: typeof Volleyball }[] = [
  { value: 'play', label: 'I play', sub: 'Find games and book pitches', icon: Volleyball },
  { value: 'team', label: 'I run a team', sub: 'Squad, availability and fixtures', icon: Shield },
  { value: 'league', label: 'I run a league', sub: 'Teams, fixtures and a live table', icon: Trophy },
  { value: 'school', label: 'School, club or organisation', sub: 'Teams, coaches and players in one place', icon: GraduationCap },
  { value: 'venue', label: 'I run a venue', sub: 'Take bookings for pitches, courts and halls', icon: Building },
  { value: 'follow', label: 'I follow teams', sub: 'Scores, fixtures and tables', icon: Eye },
];

/** What the invite is for, in a few words: "Thursday 5s", "Matero United", "the Saturday League". */
function inviteTarget(p: InvitePreview): string {
  if (p.kind === 'match' && p.game) return p.game.title;
  if (p.kind === 'circle' && p.circle) return p.circle.name;
  if (p.kind === 'team' && p.team) return p.team.name;
  if (p.kind === 'club' && p.club) return p.club.team ? p.club.team.name : p.club.name;
  if (p.kind === 'competition' && p.competition) return p.competition.name;
  return 'Chabuka';
}

export default function OnboardingPage() {
  const { user, session, refreshProfile, signOut, needsOnboarding } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState<SetupMode>('wizard');
  // Already set up when they got here: nothing to do. Decided once, because finishing set-up changes the answer while
  // this screen is still choosing where to send them.
  const [doneOnArrival] = useState(() => !needsOnboarding);
  // Came from an invite (or a staff, parent or family link): one short step, then straight to it.
  const [pendingCode] = useState(() => peekPendingInvite(user));
  const [pendingNext] = useState(() => peekPendingNext(user));
  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const [fullSetup, setFullSetup] = useState(false);
  useEffect(() => {
    if (!pendingCode) return;
    fetchInvitePreview(pendingCode)
      .then((p) => {
        if (!p.valid) return;
        setInvite(p);
        if (p.sportId) setPicked((cur) => (cur.length ? cur : [p.sportId as string]));
        if (p.area) setArea((cur) => cur || (p.area as string));
      })
      .catch(() => undefined);
  }, [pendingCode]);
  const quick = !fullSetup && (!!invite || (!pendingCode && !!pendingNext));
  // Someone who came for a link is taken to it, so they are not asked what brings them here.
  const [pendingIntent] = useState(() => peekIntent(user));
  const [intents, setIntents] = useState<Intent[]>(() => (pendingIntent ? [pendingIntent] : []));
  const [asked, setAsked] = useState(() => !!pendingIntent || !!pendingCode || !!pendingNext);
  const [sports, setSports] = useState<Sport[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [area, setArea] = useState('');
  const [town, setTown] = useState('');
  // A first guess from the device, which they can change.
  const [place, setPlace] = useState(() => ({ country: myCountry().code, zone: myZone() }));
  const [gender, setGender] = useState('');
  const [level, setLevel] = useState<Level>('recreational');
  const [picked, setPicked] = useState<string[]>([]);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [remoteAvatar, setRemoteAvatar] = useState<string | null>(null);
  const didPrefill = useRef(false);

  // Social sign-in prefill (Amendment 2, section 7): same profile row as
  // email, prefilled with name and photo where the provider supplies them.
  // Fills once so later typing is never clobbered.
  useEffect(() => {
    if (didPrefill.current || !user) return;
    didPrefill.current = true;
    const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
    const fullName = typeof meta['full_name'] === 'string' ? meta['full_name'].trim() : '';
    const givenName = typeof meta['name'] === 'string' ? meta['name'].trim() : '';
    const prefillName = fullName || givenName;
    if (prefillName) setName(prefillName);
    const avatar =
      typeof meta['avatar_url'] === 'string' && meta['avatar_url'].length > 0
        ? (meta['avatar_url'] as string)
        : typeof meta['picture'] === 'string' && meta['picture'].length > 0
          ? (meta['picture'] as string)
          : null;
    if (avatar) setRemoteAvatar(avatar);
  }, [user]);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const stepError = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (step === 0 && (!name.trim() || !area.trim())) {
      setError('Add your name and area to continue.');
      return;
    }
    setStep((s) => Math.min(2, s + 1));
  };

  useEffect(() => {
    if (!supabase) {
      setLoadError('Supabase is not configured.');
      return;
    }
    supabase
      .from('sports')
      .select('id,name,formats')
      .order('name')
      .then(({ data, error: err }) => {
        if (err) {
          setLoadError(err.message);
          return;
        }
        const parsed = sportListSchema.safeParse(data);
        if (parsed.success) setSports(parsed.data);
        else setLoadError('Unexpected sports data from the server.');
      });
  }, []);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  const toggleSport = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((s) => s !== id) : [...p, id]));

  const onPhoto = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    setPhotoFile(f);
    setPreview(f ? URL.createObjectURL(f) : null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setWarning(null);
    if (!supabase || !user) {
      setError('Not signed in.');
      return;
    }
    let photoUrl: string | undefined;
    if (photoFile) {
      const ext = photoFile.name.split('.').pop() ?? 'jpg';
      const path = `${user.id}/${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from('avatars')
        .upload(path, photoFile, { upsert: true });
      if (upErr) {
        setWarning('Photo upload failed — continuing without a photo.');
      } else {
        photoUrl = supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl;
      }
    }
    const parsed = onboardingSchema.safeParse({
      name: name.trim(),
      area: area.trim(),
      photoUrl: photoUrl ?? remoteAvatar ?? undefined,
      sportIds: picked,
      level,
      town: town.trim() || undefined,
      gender: gender.trim() || undefined,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the form and try again.');
      return;
    }
    setBusy(true);
    try {
      const { error: pErr } = await supabase.from('profiles').upsert({
        id: user.id,
        name: parsed.data.name,
        area: parsed.data.area,
        city: parsed.data.town ?? null,
        country_code: place.country,
        time_zone: place.zone,
        gender: parsed.data.gender ?? null,
        photo_url: parsed.data.photoUrl ?? null,
      });
      if (pErr) throw pErr;
      if (parsed.data.sportIds.length) {
        const { error: dErr } = await supabase.from('user_sports').delete().eq('user_id', user.id);
        if (dErr) throw dErr;
        const rows = parsed.data.sportIds.map((sport_id) => ({
          user_id: user.id,
          sport_id,
          level: parsed.data.level,
        }));
        const { error: iErr } = await supabase.from('user_sports').insert(rows);
        if (iErr) throw iErr;
      }
      await refreshProfile();
      await afterSetup();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save your profile.');
    } finally {
      setBusy(false);
    }
  };

  /**
   * Back to what brought them here. An invite is claimed straight away (no second tap) and they land on the game,
   * circle, team, club or competition; a staff, parent or family link reopens; otherwise the page they wanted, or Today.
   */
  const afterSetup = async () => {
    const code = peekPendingInvite(user);
    const token = session?.access_token;
    if (code && token) {
      try {
        const out = await claimInviteLinkAction(code, token);
        clearPendingInvite();
        const { path, notice } = afterClaimPath(out);
        navigate(path, { replace: true, state: notice ? { inviteNotice: notice } : undefined });
        return;
      } catch {
        // Expired or revoked since: the invite page says why.
        navigate(`/i/${encodeURIComponent(code)}`, { replace: true });
        return;
      }
    }
    const next = peekPendingNext(user);
    if (next) {
      clearPendingInvite();
      navigate(next, { replace: true });
      return;
    }
    const setUp = setUpPath(intents);
    if (intents.length) void saveIntents(intents);
    if (setUp) {
      clearStashedFrom();
      navigate(setUp, { replace: true });
      return;
    }
    const from = readStashedFrom();
    if (from) clearStashedFrom();
    navigate(from && from.startsWith('/') && !from.startsWith('/onboarding') ? from : '/', { replace: true });
  };

  const firstSport = sports.find((s) => s.id === picked[0])?.name ?? null;

  if (doneOnArrival) return <Navigate to="/today" replace />;

  if (quick) {
    const target = invite ? inviteTarget(invite) : null;
    const inviteSport = invite?.sportId ? sports.find((s) => s.id === invite.sportId) ?? null : null;
    const cta = !invite
      ? 'Continue'
      : invite.kind === 'competition'
        ? 'Continue to enter your team'
        : invite.kind === 'team' && invite.team?.captainClaim
          ? `Take over ${target}`
          : `Join ${target}`;
    return (
      <div className="min-h-dvh bg-bg pb-10">
        <div className="relative flex h-40 items-end bg-cover bg-center" style={{ backgroundImage: `url(${sportBackdrop(inviteSport?.name ?? null)})` }}>
          <div className="absolute inset-0 bg-black/45" aria-hidden="true" />
          <div className="relative mx-auto w-full max-w-[480px] px-4 pb-5 text-white">
            <span className="mb-2 inline-flex items-center gap-2 text-[15px] font-extrabold tracking-[-0.02em]">
              <LogoMark size={24} /> Chabuka
            </span>
            <h1 className="m-0 text-white">{target ? `One step, then you're in ${target}` : 'One step, then back to your link'}</h1>
          </div>
        </div>
        <form
          className="mx-auto flex max-w-[480px] flex-col gap-4 px-4 pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || !area.trim()) {
              setError('Add your name and area to continue.');
              return;
            }
            void submit(e);
          }}
        >
          <Card className="flex flex-col gap-3 p-4">
            <label className="field">
              Your name
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" maxLength={80} autoComplete="name" />
            </label>
            <label className="field">
              Your area
              <input className="input" value={area} onChange={(e) => setArea(e.target.value)} placeholder="e.g. Woodlands" maxLength={80} />
            </label>
            {inviteSport ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] font-semibold">You play</span>
                <div className="flex flex-wrap gap-2">
                  <Chip on={picked.includes(inviteSport.id)} onClick={() => toggleSport(inviteSport.id)}>
                    {sportLabel(inviteSport.name)}
                  </Chip>
                </div>
                <span className="text-[12px] text-muted">Add more sports later in Settings.</span>
              </div>
            ) : null}
          </Card>
          {warning ? <p className="hint">{warning}</p> : null}
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          <Button type="submit" variant="primary" size="lg" block disabled={busy}>
            {busy ? 'One moment…' : cta}
          </Button>
          <button className="btn btn-ghost" type="button" onClick={() => setFullSetup(true)}>
            Set up my full profile instead
          </button>
          <button className="btn btn-ghost" type="button" onClick={() => void signOut()}>
            Use a different account
          </button>
        </form>
      </div>
    );
  }
  if (!asked) {
    return (
      <div className="min-h-dvh bg-bg pb-10">
        <div className="mx-auto flex max-w-[480px] flex-col gap-4 px-4 pt-8">
          <span className="inline-flex items-center gap-2 text-[15px] font-extrabold tracking-[-0.02em]">
            <LogoMark size={24} /> Chabuka
          </span>
          <div>
            <h1 className="m-0">What brings you here?</h1>
            <p className="m-0 mt-1 text-[14px] text-muted">Pick all that apply. You can do the others later.</p>
          </div>
          <div className="flex flex-col gap-2">
            {CHOICES.map((c) => {
              const on = intents.includes(c.value);
              return (
                <button
                  key={c.value}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setIntents((cur) => (on ? cur.filter((i) => i !== c.value) : [...cur, c.value]))}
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
          <Button variant="primary" size="lg" block disabled={intents.length === 0} onClick={() => setAsked(true)}>
            Continue
          </Button>
          <button className="btn btn-ghost" type="button" onClick={() => void signOut()}>
            Use a different account
          </button>
        </div>
      </div>
    );
  }

  // Here to run something or to follow: a name and an area, then straight to it.
  if (!playsSport(intents)) {
    const first = intents.find((i) => i !== 'follow') ?? 'follow';
    const next = first === 'school' ? 'Set up your school or club' : first === 'venue' ? 'Add your venue' : first === 'league' ? 'Set up your league' : 'Find teams to follow';
    return (
      <div className="min-h-dvh bg-bg pb-10">
        <form
          className="mx-auto flex max-w-[480px] flex-col gap-4 px-4 pt-8"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || !area.trim()) {
              setError('Add your name and area to continue.');
              return;
            }
            void submit(e);
          }}
        >
          <span className="inline-flex items-center gap-2 text-[15px] font-extrabold tracking-[-0.02em]">
            <LogoMark size={24} /> Chabuka
          </span>
          <div>
            <h1 className="m-0">First, about you</h1>
            <p className="m-0 mt-1 text-[14px] text-muted">
              {first === 'follow' ? 'Just a name and an area.' : 'This is your own sign-in. What you run gets its own page, which you set up next.'}
            </p>
          </div>
          <Card className="flex flex-col gap-3 p-4">
            <label className="field">
              Your name
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" />
            </label>
            <label className="field">
              Your area
              <input className="input" value={area} onChange={(e) => setArea(e.target.value)} placeholder="e.g. Woodlands" maxLength={80} />
            </label>
          </Card>
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          <Button type="submit" variant="primary" size="lg" block disabled={busy} icon={<ChevronRight size={18} />}>
            {busy ? 'One moment…' : next}
          </Button>
          <button className="btn btn-ghost" type="button" onClick={() => setAsked(false)}>
            Change what brings you here
          </button>
          <button className="btn btn-ghost" type="button" onClick={() => void signOut()}>
            Use a different account
          </button>
        </form>
      </div>
    );
  }

  const STEP_NAMES = ['You', 'Your sports', 'Finish'];

  return (
    <div className="min-h-dvh bg-bg pb-10">
      <div
        className="relative flex h-48 items-end bg-cover bg-center transition-[background-image] duration-500 sm:h-56"
        style={{ backgroundImage: `url(${sportBackdrop(firstSport)})` }}
      >
        <div className="absolute inset-0 bg-black/45" aria-hidden="true" />
        <div className="relative mx-auto w-full max-w-[480px] px-4 pb-5 text-white">
          <span className="mb-2 inline-flex items-center gap-2 text-[15px] font-extrabold tracking-[-0.02em]">
            <LogoMark size={24} /> Chabuka
          </span>
          <h1 className="m-0 text-white">Set up your player profile</h1>
          <p className="m-0 text-[14px] text-white/85">
            {firstSport ? `${sportLabel(firstSport)} it is. ` : ''}Thirty seconds, then you are in.
          </p>
        </div>
      </div>
      <div className="mx-auto flex max-w-[480px] flex-col gap-4 px-4 pt-4">
      {loadError ? <p className="error">{loadError}</p> : null}
      <Segmented<SetupMode>
        label="Setup style"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'wizard', label: 'Step by step' },
          { value: 'chat', label: 'Chat with Gaffer' },
        ]}
      />
      {mode === 'wizard' ? (
      <>
      <ol className="m-0 grid list-none grid-cols-3 gap-2 p-0" aria-label="Progress">
        {STEP_NAMES.map((label, i) => (
          <li key={label} className="flex flex-col gap-1.5" aria-current={i === step ? 'step' : undefined}>
            <span className={cx('h-1.5 rounded-full', i <= step ? 'bg-brand' : 'bg-surface-3')} />
            <span className={cx('text-[12px] font-bold', i === step ? 'text-ink' : 'text-muted')}>{label}</span>
          </li>
        ))}
      </ol>
      <form
        className="card"
        onSubmit={(e) => {
          if (step < 2) stepError(e);
          else void submit(e);
        }}
      >
        {step === 0 ? (
          <>
            <h2>Who are you?</h2>
            <label className="field">
              Name
              <input
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                maxLength={80}
              />
            </label>
            <label className="field">
              Photo (optional)
              <input className="input" type="file" accept="image/*" onChange={onPhoto} />
            </label>
            {preview ?? remoteAvatar ? (
              <img
                className="avatar-preview"
                src={(preview ?? remoteAvatar) as string}
                alt="Profile photo preview"
              />
            ) : null}
            <label className="field">
              Area
              <input
                className="input"
                value={area}
                onChange={(e) => setArea(e.target.value)}
                placeholder="e.g. Woodlands"
                maxLength={80}
              />
            </label>
            <PlaceFields country={place.country} zone={place.zone} onChange={(country, zone) => setPlace({ country, zone })} />
            <label className="field">
              Town / locality (optional)
              <input
                className="input"
                value={town}
                onChange={(e) => setTown(e.target.value)}
                placeholder="e.g. Lusaka"
                maxLength={80}
              />
            </label>
          </>
        ) : null}
        {step === 1 ? (
          <>
            <h2>What do you play?</h2>
            <p className="muted">Optional. You can pick these later in Settings.</p>
            <div className="field">
              <span>My sports</span>
              <div className="chips">
                {sports.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={picked.includes(s.id) ? 'chip chip-active' : 'chip'}
                    onClick={() => toggleSport(s.id)}
                  >
                    {sportLabel(s.name)}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <span>Level</span>
              <div className="chips">
                {LEVELS.map((l) => (
                  <button
                    key={l.value}
                    type="button"
                    className={level === l.value ? 'chip chip-active' : 'chip'}
                    onClick={() => setLevel(l.value)}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        ) : null}
        {step === 2 ? (
          <>
            <h2>Almost done</h2>
            <p className="muted">Optional — helps place you in the right games.</p>
            <label className="field">
              Gender (optional)
              <input
                className="input"
                value={gender}
                onChange={(e) => setGender(e.target.value)}
                placeholder="How you describe yourself"
                maxLength={40}
              />
            </label>
          </>
        ) : null}
        {warning ? <p className="hint">{warning}</p> : null}
        {error ? <p className="error">{error}</p> : null}
        <div className="wizard-nav">
          {step > 0 ? (
            <button className="btn" type="button" onClick={() => { setError(null); setStep((s) => s - 1); }}>
              Back
            </button>
          ) : null}
          {step < 2 ? (
            <button className="btn btn-primary" type="submit">
              Continue
            </button>
          ) : (
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Start playing'}
            </button>
          )}
        </div>
      </form>
      </>
      ) : (
      <div className="card card-flush">
        <OnboardingChat
          onDone={async () => {
            await refreshProfile();
            await afterSetup();
          }}
        />
      </div>
      )}
      <button
        className="btn btn-ghost"
        type="button"
        onClick={() => {
          void signOut();
        }}
      >
        Use a different account
      </button>
      </div>
    </div>
  );
}

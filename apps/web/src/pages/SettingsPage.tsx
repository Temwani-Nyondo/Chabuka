import { useEffect, useState } from 'react';
import { GENDER_OPTIONS, genderValue } from '../lib/gender';
import type { FormEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, Copy, LogOut, Monitor, Moon, Sun } from 'lucide-react';
import MyWeekCard from '../components/MyWeek';
import { GAME_TYPES } from '@chabuka/shared';
import type { GameType, ProfileVisibility } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { supabase } from '../lib/supabase';
import { uploadImage } from '../lib/upload';
import { useTheme } from '../lib/theme';
import type { ThemePref } from '../lib/theme';
import {
  API_BASE,
  fetchAgentTokens,
  mintAgentToken,
  revokeAgentToken,
  runAction,
  setGameTypesAction,
} from '../lib/api';
import type { AgentTokenRow } from '../lib/api';
import { useIsAdmin } from '../lib/admin';
import { CreatorSettings, PrivacySettings } from '../components/SettingsSocial';
import MySportsEditor from '../components/MySportsEditor';
import WaitAppPersonCard from '../components/WaitAppPersonCard';
import PhoneNotifications from '../components/PhoneNotifications';
import { isNativeApp } from '../native/platform';
import { Avatar, Button, Card, Chip, ErrorNote, PageHeader, Segmented, cx } from '../components/ui';
import PlaceFields from '../components/PlaceFields';
import { myCountry, myZone } from '../lib/place';

// Plain words for the stored game-type values.
const GAME_TYPE_WORDS: Record<(typeof GAME_TYPES)[number], string> = {
  corporate: 'Workplace games',
  charitable: 'Charity games',
  awareness: 'Awareness days',
  neighbourhood: 'Neighbourhood games',
  skill_based: 'Skills sessions',
  reunion: 'Reunions',
  routine: 'Regular weekly games',
};

const fieldCls = 'h-11 w-full rounded-xl border border-line bg-surface px-3 text-[15px] text-ink focus-visible:outline-2 focus-visible:outline-brand';

function Block({ id, title, sub, children, collapsible }: { id?: string; title: string; sub?: string; children: ReactNode; collapsible?: boolean }) {
  // Rarely used settings sit closed as one row; a link straight to them (#creator) opens them.
  if (collapsible) {
    const linked = typeof window !== 'undefined' && !!id && window.location.hash === `#${id}`;
    return (
      <section id={id} className="scroll-mt-20" aria-label={title}>
        <details open={linked} className="group rounded-2xl border border-line bg-surface">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-4 [&::-webkit-details-marker]:hidden">
            <span className="min-w-0">
              <strong className="block text-[16px]">{title}</strong>
              {sub ? <span className="block text-[13px] text-muted">{sub}</span> : null}
            </span>
            <ChevronDown size={18} className="shrink-0 text-muted transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="flex flex-col gap-3.5 border-t border-line p-4">{children}</div>
        </details>
      </section>
    );
  }
  return (
    <section id={id} className="flex scroll-mt-20 flex-col gap-2.5" aria-label={title}>
      <div>
        <h2 className="m-0">{title}</h2>
        {sub ? <p className="m-0 mt-0.5 text-[13px] text-muted">{sub}</p> : null}
      </div>
      <Card className="flex flex-col gap-3.5 p-4">{children}</Card>
    </section>
  );
}

function Saved({ msg }: { msg: string | null }) {
  if (!msg) return null;
  const ok = msg === 'Saved';
  return (
    <span role="status" className={cx('inline-flex items-center gap-1 text-[13px] font-semibold', ok ? 'text-brand-text' : 'text-danger')}>
      {ok ? <Check size={15} /> : null}
      {msg}
    </span>
  );
}

export default function SettingsPage() {
  const { profile, user, session, signOut, refreshProfile } = useAuth();
  const token = session?.access_token;
  const isAdmin = useIsAdmin();
  const { pref, choose } = useTheme();

  // Profile basics
  const [name, setName] = useState(profile?.name ?? '');
  const [area, setArea] = useState(profile?.area ?? '');
  const [place, setPlace] = useState(() => ({ country: myCountry().code, zone: myZone() }));
  useEffect(() => {
    setPlace({ country: myCountry().code, zone: myZone() });
  }, [profile?.country_code, profile?.time_zone]);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);
  const [imgBusy, setImgBusy] = useState(false);
  const [gender, setGender] = useState<'' | 'female' | 'male'>('');
  useEffect(() => {
    setName(profile?.name ?? '');
    setArea(profile?.area ?? '');
    setGender(genderValue(profile?.gender));
  }, [profile?.name, profile?.area, profile?.gender]);

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setProfileBusy(true);
    setProfileMsg(null);
    try {
      await runAction('update_profile', { name: name.trim(), area: area.trim(), countryCode: place.country, timeZone: place.zone, gender: gender || null }, token);
      await refreshProfile();
      setProfileMsg('Saved');
    } catch (err) {
      setProfileMsg(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setProfileBusy(false);
    }
  };

  const setPicture = async (kind: 'photo' | 'cover', file: File | null) => {
    if (!user || !supabase) return;
    setImgBusy(true);
    setProfileMsg(null);
    try {
      const url = file ? await uploadImage(kind === 'photo' ? `profile-photos/${user.id}` : `profile-covers/${user.id}`, file) : null;
      const { error } = await supabase.from('profiles').upsert({ id: user.id, ...(kind === 'photo' ? { photo_url: url } : { cover_url: url }) });
      if (error) throw new Error(error.message);
      await refreshProfile();
      setProfileMsg('Saved');
    } catch (err) {
      setProfileMsg(err instanceof Error ? err.message : 'Image upload failed.');
    } finally {
      setImgBusy(false);
    }
  };

  // Game types
  const [gameTypes, setGameTypes] = useState<GameType[]>([]);
  const [typesSaved, setTypesSaved] = useState<GameType[]>([]);
  const [typesMsg, setTypesMsg] = useState<string | null>(null);
  const [typesBusy, setTypesBusy] = useState(false);

  useEffect(() => {
    if (!user || !supabase) return;
    void Promise.all([
      supabase.from('user_game_types').select('game_type').eq('user_id', user.id),
    ])
      .then(([{ data: types }]) => {
        const t = ((types ?? []) as { game_type: string }[])
          .map((x) => x.game_type)
          .filter((g): g is GameType => (GAME_TYPES as readonly string[]).includes(g));
        setGameTypes(t);
        setTypesSaved(t);
      })
      .catch(() => undefined);
  }, [user]);

  const typesDirty = gameTypes.length !== typesSaved.length || gameTypes.some((g) => !typesSaved.includes(g));

  const saveTypes = async () => {
    if (!token) return;
    setTypesBusy(true);
    setTypesMsg(null);
    try {
      await setGameTypesAction({ gameTypes }, token);
      setTypesSaved(gameTypes);
      setTypesMsg('Saved');
    } catch (err) {
      setTypesMsg(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setTypesBusy(false);
    }
  };

  // AI assistant keys
  const [tokens, setTokens] = useState<AgentTokenRow[]>([]);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const mcpUrl = `${API_BASE}/mcp`;

  const reloadKeys = async () => {
    if (!token) return;
    try {
      setTokens(await fetchAgentTokens(token));
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'Could not load keys.');
    }
  };
  useEffect(() => {
    void reloadKeys();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per login token
  }, [token]);

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      setKeyError('Copy failed. Long-press and copy it by hand.');
    }
  };

  const mint = async () => {
    if (!token) return;
    setKeyBusy(true);
    setKeyError(null);
    try {
      const { token: key } = await mintAgentToken('Agent', token);
      setNewKey(key);
      await reloadKeys();
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'Could not create the key.');
    } finally {
      setKeyBusy(false);
    }
  };

  const revoke = async (id: string) => {
    if (!token) return;
    setKeyBusy(true);
    try {
      await revokeAgentToken(id, token);
      await reloadKeys();
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'Could not revoke the key.');
    } finally {
      setKeyBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-[720px] flex-col gap-6 px-4 pt-4">
      <PageHeader title="Settings" back="/you" />

      <Block title="Profile" sub="What teammates and players in your games see.">
        <div className="flex items-center gap-3">
          <Avatar name={profile?.name} src={profile?.photo_url} size={56} />
          <div className="flex flex-wrap gap-2">
            <label className="inline-flex h-9 cursor-pointer items-center rounded-[10px] border border-line px-3 text-[13px] font-bold hover:bg-surface-2">
              {profile?.photo_url ? 'Change photo' : 'Add photo'}
              <input type="file" accept="image/*" hidden disabled={imgBusy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void setPicture('photo', f); e.target.value = ''; }} />
            </label>
            <label className="inline-flex h-9 cursor-pointer items-center rounded-[10px] border border-line px-3 text-[13px] font-bold hover:bg-surface-2">
              {profile?.cover_url ? 'Change cover' : 'Add cover'}
              <input type="file" accept="image/*" hidden disabled={imgBusy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void setPicture('cover', f); e.target.value = ''; }} />
            </label>
            {profile?.photo_url ? (
              <Button size="sm" variant="ghost" disabled={imgBusy} onClick={() => void setPicture('photo', null)}>
                Remove photo
              </Button>
            ) : null}
          </div>
        </div>
        <form onSubmit={saveProfile} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-[13px] font-semibold">
            Name
            <input className={fieldCls} value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1.5 text-[13px] font-semibold">
            Area
            <input className={fieldCls} value={area} maxLength={80} required onChange={(e) => setArea(e.target.value)} placeholder="Woodlands" />
          </label>
          <label className="flex flex-col gap-1.5 text-[13px] font-semibold">
            Gender
            <select className={fieldCls} value={gender} onChange={(e) => setGender(e.target.value as '' | 'female' | 'male')}>
              {GENDER_OPTIONS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
            </select>
            <span className="font-normal text-muted">Used for women's and men's games and circles. Not shown to other players.</span>
          </label>
          <PlaceFields className="flex flex-col gap-1.5 text-[13px] font-semibold" country={place.country} zone={place.zone} onChange={(country, zone) => setPlace({ country, zone })} />
          <div className="flex items-center gap-3">
            <Button type="submit" variant="primary" disabled={profileBusy}>
              {profileBusy ? 'Saving…' : 'Save'}
            </Button>
            <Saved msg={imgBusy ? 'Uploading…' : profileMsg} />
          </div>
        </form>
      </Block>

      <Block id="sports" title="Your sports" sub="Games, teams and circles in these are shown to you first.">
        <MySportsEditor />
      </Block>

      {token && user ? (
        <Block id="privacy" title="Privacy" sub="Chabuka keeps social features small: no messages, no comments.">
          <PrivacySettings token={token} userId={user.id} current={(profile as { visibility?: ProfileVisibility } | null)?.visibility} />
        </Block>
      ) : null}

      {token ? (
        <Block id="creator" title="Become a creator" sub="Publish match reports and news people can follow." collapsible>
          <CreatorSettings token={token} />
        </Block>
      ) : null}

      {token ? (
        <Block id="waitapp" title="WaitApp">
          <WaitAppPersonCard token={token} />
        </Block>
      ) : null}

      <Block title="Appearance">
        <Segmented<ThemePref>
          label="Theme"
          value={pref}
          onChange={choose}
          options={[
            { value: 'light', label: <span className="inline-flex items-center gap-1.5"><Sun size={15} /> Light</span> },
            { value: 'dark', label: <span className="inline-flex items-center gap-1.5"><Moon size={15} /> Dark</span> },
            { value: 'system', label: <span className="inline-flex items-center gap-1.5"><Monitor size={15} /> System</span> },
          ]}
        />
      </Block>

      <Block id="week" title="My week" sub="When you usually play each sport.">
        <MyWeekCard />
      </Block>

      <Block title="Kinds of games you like" sub="Games like these are shown to you first.">
        <div className="flex flex-wrap gap-2">
          {GAME_TYPES.map((g) => (
            <Chip
              key={g}
              on={gameTypes.includes(g)}
              onClick={() => {
                setTypesMsg(null);
                setGameTypes((prev) => (prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]));
              }}
            >
              {GAME_TYPE_WORDS[g]}
            </Chip>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <Button variant="primary" disabled={typesBusy || !typesDirty} onClick={() => void saveTypes()}>
            {typesBusy ? 'Saving…' : 'Save'}
          </Button>
          <Saved msg={typesMsg} />
        </div>
      </Block>

      <Block id="assistant" title="Connect your AI assistant" sub="Let an assistant like Claude check your games, find courts and book for you." collapsible>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-semibold">1. Server link</span>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-[10px] bg-surface-2 px-3 py-2 text-[13px]">{mcpUrl}</code>
            <Button size="sm" icon={<Copy size={14} />} onClick={() => void copy('url', mcpUrl)}>
              {copied === 'url' ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-semibold">2. Your key</span>
          {newKey ? (
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-[10px] bg-surface-2 px-3 py-2 text-[13px]">{newKey}</code>
              <Button size="sm" icon={<Copy size={14} />} onClick={() => void copy('key', newKey)}>
                {copied === 'key' ? 'Copied' : 'Copy'}
              </Button>
            </div>
          ) : (
            <Button variant="primary" className="self-start" disabled={keyBusy} onClick={() => void mint()}>
              {keyBusy ? 'Working…' : 'Create a key'}
            </Button>
          )}
          <span className="text-[13px] text-muted">
            3. In your assistant, add a custom MCP server with the link, and send the key as a Bearer authorization header. The key is shown once; only its hash is stored.
          </span>
        </div>
        <ErrorNote>{keyError}</ErrorNote>
        {tokens.length > 0 ? (
          <details>
            <summary className="cursor-pointer text-[13px] font-semibold text-muted">Manage keys ({tokens.filter((t) => !t.revoked_at).length} active)</summary>
            <div className="mt-2 flex flex-col">
              {tokens.map((t) => (
                <div key={t.id} className="flex items-center justify-between border-t border-line py-2 text-[13px]">
                  <span className="text-muted">
                    {t.label} · {t.revoked_at ? 'revoked' : 'active'}
                  </span>
                  {!t.revoked_at ? (
                    <Button size="sm" variant="ghost" disabled={keyBusy} onClick={() => void revoke(t.id)}>
                      Revoke
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </details>
        ) : null}
      </Block>

      {isNativeApp() && token ? (
        <Block title="Phone notifications">
          <PhoneNotifications token={token} />
        </Block>
      ) : null}

      <Block title="Account">
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-[14px]">
          <Link to="/notifications">Notifications</Link>
          {isAdmin ? <Link to="/admin/venues">Admin: venues</Link> : null}
          {isAdmin ? <Link to="/admin/safeguarding">Admin: safeguarding reports</Link> : null}
          <Link to="/safeguarding/report">Report a child safety concern</Link>
          <Link to="/safeguarding">Safeguarding</Link>
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
          <Link to="/community">Community and safety</Link>
          <Link to="/data-deletion">Delete my data</Link>
        </div>
        <Button variant="danger" className="self-start" icon={<LogOut size={16} />} onClick={() => void signOut()}>
          Sign out
        </Button>
      </Block>
    </div>
  );
}

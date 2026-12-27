import { useDataChanged } from '../lib/dataChanged';
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Newspaper, Plus, Radio, Trophy } from 'lucide-react';
import { SportThumb, sportAccent } from '../components/ui/sport';
import { bannerFit, sportBackdrop } from '../lib/sportArt';
import { AGE_BANDS, LEVEL_LABELS, circleEligibility } from '@chabuka/shared';
import type { Circle, Level, Profile, Sport } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { noteCircleOpen } from '../lib/circles';
import { createCircleAction, joinCircleAction } from '../lib/api';
import { uploadImage } from '../lib/upload';
import { fetchSports } from '../lib/matches';
import { supabase } from '../lib/supabase';
import { fetchCircleList, fetchFollowing, timeAgo } from '../lib/social';
import type { CircleSummary, FeedItem } from '../lib/social';
import { sportLabel } from '../components/GameCard';
import SportChips from '../components/ui/SportChips';
import { circleSports } from '../lib/circleSports';
import { ArticleView, PhotoGrid, ReactionBar } from '../components/Social';
import { Avatar, Badge, Button, Card, Chip, Crest, EmptyState, ErrorNote, PageHeader, Segmented, Sheet, Skeleton } from '../components/ui';
import { Field, fieldCls } from '../components/CompetitionForms';
import { CircleRulesFields } from '../components/CircleRules';
import type { CircleRulesValue } from '../components/CircleRules';

// Circles hub: your channels (newest post first, with unread counts), the Following feed (creators, teams, events you
// follow) and Discover. Circles are channels: their admins post, members read, react and vote.

type Tab = 'yours' | 'following' | 'discover';

// Same rules the API enforces on join_circle: show the reason instead of a Join button the server will refuse.
function blockReason(circle: Circle, profile: Profile | null, levels: Record<string, string>): string | null {
  // ageConfirmed: true here because the circle page asks for that confirmation; only a hard mismatch hides Join.
  const reason = circleEligibility({ birthYear: profile?.birth_year ?? null, gender: profile?.gender ?? null, ageBands: circle.age_bands, genders: circle.genders, ageConfirmed: true });
  if (reason) return reason;
  if (circle.sport_id && circle.levels.length > 0) {
    const level = levels[circle.sport_id];
    if (!level || !(circle.levels as string[]).includes(level)) return `For ${circle.levels.map((l) => LEVEL_LABELS[l as Level] ?? l).join(', ')} players.`;
  }
  return null;
}

// The circle's own photo if it has one, else its sport's photo, with the sport badge in the corner.
function CircleAvatar({ circle, sport, size = 48 }: { circle: Circle; sport: string | null; size?: number }) {
  return <SportThumb name={sport} src={circle.photo_url} size={size} />;
}

export default function CirclesPage() {
  const { session, user, profile } = useAuth();
  const token = session?.access_token ?? '';
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'yours';
  const [data, setData] = useState<{ yours: CircleSummary[]; discover: CircleSummary[]; trending?: CircleSummary[]; mySportIds?: string[] } | null>(null);
  // Discover is browsed by sport: a circle is the community for one sport.
  const [sportFilter, setSportFilter] = useState<string[]>([]);
  const toggleSport = (id: string) => setSportFilter((f) => (f.includes(id) ? f.filter((x) => x !== id) : [...f, id]));
  const [sports, setSports] = useState<Sport[]>([]);
  const [levels, setLevels] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(() => params.get('create') === '1');

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setData(await fetchCircleList(token));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load circles.');
    }
  }, [token]);

  const signedIn = !!token;
  useEffect(() => {
    if (token) noteCircleOpen(token, 'hub');
  }, [signedIn]);

  useDataChanged(load);
  useEffect(() => {
    void load();
    fetchSports().then(setSports).catch(() => setSports([]));
  }, [load]);

  useEffect(() => {
    if (!user || !supabase) return;
    void supabase
      .from('user_sports')
      .select('sport_id,level')
      .eq('user_id', user.id)
      .then(({ data: rows }) => setLevels(Object.fromEntries(((rows ?? []) as { sport_id: string; level: string }[]).map((r) => [r.sport_id, r.level]))));
  }, [user]);

  const setTab = (t: Tab) =>
    setParams((p) => {
      p.set('tab', t);
      p.delete('create');
      return p;
    });
  const sportName = (id: string | null | undefined) => (id ? sportLabel(sports.find((s) => s.id === id)?.name) : null);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pb-24 pt-4">
      <PageHeader
        title="Circles"
        sub="Channels for your sport and area, and the people and teams you follow."
        actions={<Button size="sm" icon={<Plus size={16} />} onClick={() => setCreating(true)}>New circle</Button>}
      />
      <Segmented<Tab>
        label="Circles sections"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'yours', label: `Your circles${data?.yours.some((c) => c.unread) ? ` (${data.yours.reduce((n, c) => n + c.unread, 0)})` : ''}` },
          { value: 'following', label: 'Following' },
          { value: 'discover', label: 'Discover' },
        ]}
      />
      {error ? <ErrorNote>{error}</ErrorNote> : null}

      {tab === 'yours' ? (
        !data ? (
          <Skeleton className="h-48" />
        ) : data.yours.length === 0 ? (
          <EmptyState icon={<Radio size={22} />} title="No circles yet" body="Join a circle for your sport and area to hear what's coming up and the news." action={<Button variant="primary" onClick={() => setTab('discover')}>Find circles</Button>} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {data.yours.map((c) => {
              const sport = sportName(c.circle.sport_id);
              return (
                <Link key={c.circle.id} to={`/circles/${c.circle.id}`} className="flex flex-col overflow-hidden rounded-2xl border-2 border-ink text-ink no-underline">
                  <span className="relative block h-[70px]">
                    <img src={c.circle.cover_url || sportBackdrop(sport)} alt="" className={`h-full w-full ${c.circle.cover_url ? 'object-cover' : bannerFit(sport)}`} loading="lazy" />
                    <span className="absolute -bottom-3.5 left-3">
                      <Crest name={c.circle.name} id={c.circle.id} src={c.circle.photo_url} size={44} />
                    </span>
                  </span>
                  <span className="flex min-w-0 flex-col items-start gap-0.5 px-3 pb-3 pt-5">
                    <h2 className="m-0 max-w-full truncate text-[20px] leading-tight">{c.circle.name}</h2>
                    <span className="max-w-full truncate text-[12px] font-bold" style={{ color: sportAccent(sport) }}>
                      {[sport, c.circle.area, `${c.memberCount} member${c.memberCount === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
                    </span>
                    <span className="line-clamp-2 text-[14px] text-muted">{c.last?.body || 'No posts yet.'}</span>
                    <span className="flex w-full items-center justify-between gap-2 pt-1">
                      {c.unread ? <Badge tone="live">{c.unread} new</Badge> : c.notify === 'none' ? <Badge tone="muted">Muted</Badge> : <span />}
                      {c.last ? <span className="text-[12px] text-muted">{timeAgo(c.last.at)}</span> : null}
                    </span>
                  </span>
                </Link>
              );
            })}
          </div>
        )
      ) : null}

      {tab === 'following' ? <FollowingFeed token={token} /> : null}

      {tab === 'discover' ? (
        !data ? (
          <Skeleton className="h-48" />
        ) : data.discover.length === 0 ? (
          <EmptyState icon={<Radio size={22} />} title="Nothing new to join" body="Start a circle for your sport and area." />
        ) : (
          <>
            {data.trending?.length && !sportFilter.length ? (
              <div className="flex flex-col gap-2">
                <strong className="text-[15px]">Trending this month</strong>
                <div className="flex gap-3 overflow-x-auto pb-1">
                  {data.trending.map((c) => (
                    <Link key={c.circle.id} to={`/circles/${c.circle.id}`} className="flex w-44 shrink-0 flex-col gap-1.5 rounded-2xl border border-line p-3 text-ink no-underline hover:bg-surface-2">
                      <CircleAvatar circle={c.circle} sport={sportName(c.circle.sport_id)} size={40} />
                      <strong className="line-clamp-1 text-[14px]">{c.circle.name}</strong>
                      <span className="text-[12px] text-muted">{c.activity} posts · {c.memberCount} members</span>
                    </Link>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Chip on={!sportFilter.length} onClick={() => setSportFilter([])}>All sports</Chip>
              {[...new Set(data.discover.flatMap((c) => circleSports(c.circle)))]
                .sort((a, b) => Number((data.mySportIds ?? []).includes(b)) - Number((data.mySportIds ?? []).includes(a)) || (sportName(a) ?? '').localeCompare(sportName(b) ?? ''))
                .map((id) => (
                  <Chip key={id} on={sportFilter.includes(id)} onClick={() => toggleSport(id)}>
                    {sportName(id)}
                  </Chip>
                ))}
            </div>
            <Card className="overflow-hidden">
              {data.discover.filter((c) => !sportFilter.length || circleSports(c.circle).some((id) => sportFilter.includes(id))).map((c) => {
                const reason = blockReason(c.circle, profile, levels);
                const privacy = c.circle.privacy ?? 'public';
                // Circles with rules, a welcome, or approval open the circle page so the person reads them first.
                const readFirst = privacy !== 'public' || !!c.circle.rules?.length || !!c.circle.welcome || c.invited || (c.circle.age_bands.length > 0 && !profile?.birth_year);
                return (
                  <div key={c.circle.id} className="flex items-center gap-3 px-3.5 py-3 [&+&]:border-t [&+&]:border-line">
                    <Link to={`/circles/${c.circle.id}`} className="flex min-w-0 flex-1 items-center gap-3 text-ink no-underline">
                      <CircleAvatar circle={c.circle} sport={sportName(c.circle.sport_id)} size={44} />
                      <span className="min-w-0">
                        <strong className="block truncate">{c.circle.name}</strong>
                        <span className="block text-[13px] text-muted">{[circleSports(c.circle).map(sportName).join(', '), c.circle.area, c.circle.category, `${c.memberCount} member${c.memberCount === 1 ? '' : 's'}`, privacy === 'private' ? 'Private' : null].filter(Boolean).join(' · ')}</span>
                        {c.org ? <span className="block text-[12px] font-semibold text-brand-text">Official circle of {c.org.name}</span> : null}
                        {reason ? <span className="block text-[12px] text-muted">{reason}</span> : null}
                      </span>
                    </Link>
                    {reason ? null : c.requested ? (
                      <span className="shrink-0 text-[13px] text-muted">Request sent</span>
                    ) : (
                      <Button
                        size="sm"
                        className="shrink-0"
                        onClick={() =>
                          readFirst
                            ? navigate(`/circles/${c.circle.id}`)
                            : void joinCircleAction(c.circle.id, token)
                                .then(() => navigate(`/circles/${c.circle.id}`))
                                .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not join.'))
                        }
                      >
                        {c.invited ? 'See invite' : privacy === 'private' ? 'Ask to join' : 'Join'}
                      </Button>
                    )}
                  </div>
                );
              })}
            </Card>
          </>
        )
      ) : null}

      <NewCircleSheet open={creating} sports={sports} token={token} userId={user?.id ?? 'me'} onClose={() => setCreating(false)} onCreated={(id) => navigate(`/circles/${id}`)} />
    </div>
  );
}

function FollowingFeed({ token }: { token: string }) {
  const [feed, setFeed] = useState<{ items: FeedItem[]; follows: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!token) return;
    fetchFollowing(token)
      .then(setFeed)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load your feed.'));
  }, [token]);
  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!feed) return <Skeleton className="h-48" />;
  if (feed.items.length === 0) {
    return (
      <EmptyState
        icon={<Newspaper size={22} />}
        title={feed.follows ? 'Nothing new yet' : 'Follow teams, events and creators'}
        body="Tap Follow on a team, a league or race, a venue or a creator's page. Their news shows up here."
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {feed.items.map((it, i) => <FeedCard key={i} item={it} />)}
    </div>
  );
}

export function FeedCard({ item }: { item: FeedItem }) {
  if (item.type === 'creator_post') {
    const p = item.post;
    return (
      <Card className="flex flex-col gap-2.5 p-3.5">
        <Link to={`/creator/${item.creator.handle}`} className="flex items-center gap-2 text-ink no-underline">
          <Avatar name={item.creator.displayName} src={item.creator.avatarUrl} size={32} />
          <strong className="text-[14px]">{item.creator.displayName}</strong>
          <span className="text-[12px] text-muted">@{item.creator.handle} · {timeAgo(item.at)}</span>
        </Link>
        {p.kind === 'article' ? (
          <Link to={`/creator/${item.creator.handle}/${p.id}`} className="flex flex-col gap-2 text-ink no-underline">
            {p.coverUrl ? <img src={p.coverUrl} alt="" className="max-h-56 w-full rounded-xl object-cover" /> : null}
            <strong className="text-[17px]">{p.title}</strong>
            <span className="text-[14px] text-muted">{p.excerpt}</span>
          </Link>
        ) : (
          <>
            {p.body ? <ArticleView body={p.body} /> : null}
            <PhotoGrid images={p.images} />
          </>
        )}
        <ReactionBar postType="creator" postId={p.id} counts={p.reactions} mine={p.myReactions} />
      </Card>
    );
  }
  if (item.type === 'team_result' || item.type === 'team_fixture') {
    return (
      <Link to={`/competitions/${item.competitionId}`} className="no-underline">
        <Card className="flex items-center gap-3 p-3.5 text-ink">
          <Trophy size={20} className="shrink-0 text-muted" />
          <span className="flex-1 text-[14px]">
            <strong>{item.home}</strong> {item.type === 'team_result' && item.homeScore != null ? `${item.homeScore}-${item.awayScore}` : 'v'} <strong>{item.away}</strong>
          </span>
          <span className="text-[12px] text-muted">{item.type === 'team_result' ? 'Result' : new Date(item.at).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</span>
        </Card>
      </Link>
    );
  }
  if (item.type === 'race_results') {
    return (
      <Link to={`/races/${item.competitionId}?tab=results`} className="no-underline">
        <Card className="flex items-center gap-3 p-3.5 text-ink">
          <Trophy size={20} className="shrink-0 text-muted" />
          <span className="flex-1 text-[14px]">
            <strong>{item.name}</strong>: {item.distance} results are out
          </span>
        </Card>
      </Link>
    );
  }
  return (
    <Link to={item.kind === 'race' ? `/races/${item.competitionId}` : `/competitions/${item.competitionId}?tab=news`} className="no-underline">
      <Card className="flex flex-col gap-1 p-3.5 text-ink">
        <span className="text-[12px] font-semibold text-muted">
          {item.name} · {timeAgo(item.at)}
        </span>
        <span className="text-[14px]">{item.text}</span>
      </Card>
    </Link>
  );
}

function NewCircleSheet({ open, sports, token, userId, onClose, onCreated }: { open: boolean; sports: Sport[]; token: string; userId: string; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [area, setArea] = useState('');
  const [sportIds, setSportIds] = useState<string[]>([]);
  const sportId = sportIds[0] ?? '';
  const [description, setDescription] = useState('');
  const [ageBand, setAgeBand] = useState('');
  const [only, setOnly] = useState<'' | 'Women' | 'Men'>('');
  const [level, setLevel] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [joining, setJoining] = useState<CircleRulesValue>({ privacy: 'public', category: '', rules: [], welcome: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const photoUrl = photo ? await uploadImage(`circle-photos/${userId}`, photo) : undefined;
      const out = (await createCircleAction(
        { name: name.trim(), area: area.trim(), sportId, alsoSportIds: sportIds.slice(1), description: description.trim() || undefined, ageBands: ageBand ? [ageBand] : [], genders: only ? [only] : [], levels: level ? [level] : [], photoUrl, privacy: joining.privacy, rules: joining.rules, welcome: joining.welcome.trim() || undefined, category: joining.category || undefined },
        token,
      )) as { circle?: { id: string } };
      if (out.circle?.id) onCreated(out.circle.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the circle.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open={open} onClose={onClose} title="New circle">
      <form className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
        <p className="m-0 text-[13px] text-muted">A circle is the community for a sport in your area: you and the admins you choose post; members read, react and vote. For a squad with fixtures, start a team instead.</p>
        <Field label="Name">
          <input className={fieldCls} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Lusaka Sunday Runners" />
        </Field>
        <Field label="Area">
          <input className={fieldCls} value={area} maxLength={80} onChange={(e) => setArea(e.target.value)} />
        </Field>
        <SportChips sports={sports} value={sportIds} onChange={setSportIds} />
        <Field label="About (optional)">
          <textarea className={`${fieldCls} h-20 py-2`} value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="flex flex-col gap-1.5 text-[13px] font-semibold">
          Who can join (optional)
          <div className="flex flex-wrap gap-2">
            {(['Women', 'Men'] as const).map((g) => (
              <Chip key={g} on={only === g} onClick={() => setOnly(only === g ? '' : g)}>
                {g} only
              </Chip>
            ))}
            {AGE_BANDS.filter((b) => b !== 'Under 18').map((b) => (
              <Chip key={b} on={ageBand === b} onClick={() => setAgeBand(ageBand === b ? '' : b)}>
                {b}
              </Chip>
            ))}
          </div>
          {sportId ? (
            <div className="flex flex-wrap gap-2">
              {(Object.keys(LEVEL_LABELS) as Level[]).map((l) => (
                <Chip key={l} on={level === l} onClick={() => setLevel(level === l ? '' : l)}>
                  {LEVEL_LABELS[l]}
                </Chip>
              ))}
            </div>
          ) : null}
        </div>
        <CircleRulesFields value={joining} onChange={setJoining} />
        <Field label="Photo (optional)">
          <input type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
        </Field>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        <Button type="submit" variant="primary" block disabled={busy || !name.trim() || !area.trim() || !sportId}>
          {busy ? 'Creating…' : 'Create circle'}
        </Button>
      </form>
    </Sheet>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import TicketAccountCard from '../components/TicketAccountCard';
import WaitAppShare from '../components/WaitAppShare';
import { WaitAppHere } from '../components/WaitAppEvents';
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Bell, BellOff, BellRing, CalendarDays, ChevronLeft, ImagePlus, Megaphone, MessageCircle, Pin, Settings2, Trash2, Trophy, UserPlus, Users, Vote, X } from 'lucide-react';
import { NOTIFY_LABELS, activityNoun } from '@chabuka/shared';
import type { NotifyLevel } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { noteCircleOpen } from '../lib/circles';
import { joinCircleAction, leaveCircleAction, runAction, updateCircleAction } from '../lib/api';
import { uploadImage } from '../lib/upload';
import { fetchCirclePosts, fetchCircleView, timeAgo } from '../lib/social';
import { fetchSports } from '../lib/matches';
import SportChips from '../components/ui/SportChips';
import { circleSports } from '../lib/circleSports';
import type { Sport } from '@chabuka/shared';
import type { CirclePost, CircleView } from '../lib/social';
import { ArticleView, PhotoGrid, PollCard, ReactionBar } from '../components/Social';
import { Avatar, Badge, Button, Card, Crest, EmptyState, ErrorNote, ListRow, Section, Segmented, Sheet, Skeleton, cx } from '../components/ui';
import { bannerFit, sportBackdrop } from '../lib/sportArt';
import { sportLabel } from '../components/GameCard';
import { Field, ImageField, fieldCls } from '../components/CompetitionForms';
import { BannedMembers, CircleAdminExtras, InviteSheet, JoinRequests, MakeTeamSheet, TeamJoinSheet, circleCall } from '../components/CircleExtras';
import { CircleJoinSheet, CircleRulesFields } from '../components/CircleRules';
import type { CircleRulesValue } from '../components/CircleRules';
import ConfirmButton from '../components/ConfirmButton';
import FindOpponentForm from '../components/FindOpponentForm';
import FeeCard from '../components/FeeCard';

// A circle as a channel: admins post updates, photos and polls; the app posts new games, results and events; members
// read, react and vote. Newest at the bottom like a messaging channel, with the pinned post on top.

type Tab = 'posts' | 'events' | 'members';

export default function CircleChannelPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { session, user, profile } = useAuth();
  const token = session?.access_token ?? '';
  const [view, setView] = useState<CircleView | null>(null);
  const [posts, setPosts] = useState<CirclePost[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [admin, setAdmin] = useState(false);
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'events' ? 'events' : params.get('tab') === 'members' ? 'members' : 'posts';
  const setTab = (t: Tab) =>
    setParams((p) => {
      p.set('tab', t);
      return p;
    }, { replace: true });
  const [sports, setSports] = useState<Sport[]>([]);
  useEffect(() => {
    fetchSports().then(setSports).catch(() => setSports([]));
  }, []);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [teamOpen, setTeamOpen] = useState(false);
  const [makeOpen, setMakeOpen] = useState(false);
  const [challengeOpen, setChallengeOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const [joining, setJoining] = useState(false);
  const bottom = useRef<HTMLDivElement | null>(null);

  const signedIn = !!token;
  useEffect(() => {
    if (token) noteCircleOpen(token, 'circle');
  }, [signedIn, id]);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [v, p] = await Promise.all([fetchCircleView(token, id), fetchCirclePosts(token, id)]);
      setView(v);
      setPosts(p.posts.slice().reverse());
      setHasMore(p.hasMore);
      if (v.isMember) void runAction('mark_circle_read', { circleId: id }, token).catch(() => undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the circle.');
    }
  }, [token, id]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [posts.length]);

  const earlier = async () => {
    const oldest = posts[0];
    if (!oldest) return;
    const p = await fetchCirclePosts(token, id, oldest.createdAt);
    setPosts([...p.posts.slice().reverse(), ...posts]);
    setHasMore(p.hasMore);
  };

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    }
  };

  if (!view) return <div className="mx-auto max-w-3xl px-4 pt-4">{error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-64" />}</div>;
  const c = view.circle;
  const pinned = posts.find((p) => p.id === view.pinnedPostId) ?? null;
  const canPost = !!view.role;
  const staff = !!view.role || !!view.moderator;
  const privacy = c.privacy ?? 'public';
  const rules = c.rules ?? [];
  // An age-banded circle asks the person to confirm the range, unless a birth year is already on their profile.
  const confirmAge = (c.age_bands ?? []).length > 0 && !profile?.birth_year ? c.age_bands : [];
  const join = (ageConfirmed = false) => {
    setJoining(true);
    void act(() => joinCircleAction(id, token, ageConfirmed)).finally(() => { setJoining(false); setJoinOpen(false); });
  };
  // A join that shows the welcome, rules or age confirm first; a public circle with none of these joins in one tap.
  const startJoin = () => (rules.length || c.welcome || confirmAge.length || (privacy === 'private' && !view.invited) ? setJoinOpen(true) : join());

  const sport = sports.find((s) => s.id === c.sport_id)?.name ?? null;
  const noun = activityNoun(sport);
  const nouns = `${noun.charAt(0).toUpperCase()}${noun.slice(1)}s`;
  const today = new Date().toISOString().slice(0, 10);
  // Games and events in one list, soonest first; events already held go under Earlier.
  const coming = [
    ...view.games.map((g) => ({
      key: g.id,
      to: `/games/${g.id}`,
      at: g.starts_at,
      title: g.title,
      sub: [new Date(g.starts_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }), g.venue_name ?? g.area, g.going ? `${g.going} going` : null].filter(Boolean).join(' · '),
    })),
    ...view.events.filter((e) => e.starts_on >= today).map((e) => ({ key: e.id, to: e.kind === 'race' ? `/races/${e.id}` : `/competitions/${e.id}`, at: e.starts_on, title: e.name, sub: e.kind === 'race' ? 'Race or ride' : e.kind === 'golf_day' ? 'Golf day' : 'Competition' })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const earlierEvents = view.events.filter((e) => e.starts_on < today);
  const roleOf = new Map(view.admins.map((a) => [a.userId, a.role]));
  const people = [...view.admins, ...view.members.filter((m) => !roleOf.has(m.userId))];

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 pb-28 pt-3 lg:pb-8">
      <Link to="/circles" className="-ml-1 inline-flex h-9 items-center gap-1 self-start text-[14px] font-semibold text-ink no-underline">
        <ChevronLeft size={20} /> Circles
      </Link>
      <header className="rounded-2xl border-2 border-ink">
        <img src={c.cover_url || sportBackdrop(sport)} alt="" className={cx('h-24 w-full rounded-t-[14px] lg:h-36', c.cover_url ? 'object-cover' : bannerFit(sport))} />
        <div className="flex flex-col gap-2 p-3.5">
          <div className="flex items-start gap-3">
            {c.photo_url ? <img src={c.photo_url} alt="" className="h-14 w-14 shrink-0 rounded-2xl object-cover" /> : null}
            <div className="min-w-0 flex-1">
              <h1 className="m-0 line-clamp-2 text-[24px] leading-tight">{c.name}</h1>
              <p className="m-0 text-[13px] text-muted">
                {[sport ? sportLabel(sport) : null, c.area, `${view.memberCount} member${view.memberCount === 1 ? '' : 's'}`, privacy === 'private' ? 'private' : privacy === 'invite_only' ? 'invite only' : 'public', view.role ? (view.role === 'owner' ? 'you own it' : 'you are an admin') : view.moderator ? 'you are a moderator' : null].filter(Boolean).join(' · ')}
              </p>
              {view.org ? (
                <Link to={`/o/${view.org.id}`} className="text-[13px] font-semibold text-brand-text no-underline">
                  Official circle of {view.org.name}
                </Link>
              ) : null}
            </div>
          </div>
          {c.description ? <p className="m-0 line-clamp-3 whitespace-pre-line text-[14px]">{c.description}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            {view.isMember && !view.archived ? <Button size="sm" variant="primary" icon={<UserPlus size={15} />} onClick={() => setInviteOpen(true)}>Invite</Button> : null}
            {view.whatsappUrl ? (
              <a href={view.whatsappUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-line px-3 text-[13px] font-bold text-ink no-underline hover:bg-surface-2">
                <MessageCircle size={15} /> WhatsApp group
              </a>
            ) : null}
            {staff ? (
              <Button size="sm" icon={<Settings2 size={15} />} onClick={() => setAdmin(true)}>
                {view.role ? 'Manage' : 'Moderate'}{view.requestCount ? ` (${view.requestCount})` : ''}
              </Button>
            ) : null}
            {!view.isMember && !view.removed && !view.archived ? (
              view.requested ? (
                <Button size="sm" onClick={() => void act(() => leaveCircleAction(id, token))}>Requested · Cancel</Button>
              ) : view.invited ? (
                <>
                  <Button size="sm" variant="primary" onClick={startJoin}>Accept invite</Button>
                  <Button size="sm" variant="ghost" onClick={() => void act(() => circleCall('/api/circles/invite/decline', token, { circleId: id }))}>Decline</Button>
                </>
              ) : privacy === 'invite_only' ? (
                <span className="text-[13px] text-muted">Invite only</span>
              ) : (
                <Button size="sm" variant="primary" onClick={startJoin}>{privacy === 'private' ? 'Ask to join' : 'Join'}</Button>
              )
            ) : null}
            {view.myTeamsToAdd?.length && !view.archived ? (
              <Button size="sm" icon={<Users size={15} />} onClick={() => setTeamOpen(true)}>Join as a team</Button>
            ) : null}
            {view.isMember || view.role ? (
              <Link to={`/money/circle/${id}`} className="inline-flex h-9 items-center rounded-[10px] border border-line px-3 text-[13px] font-bold text-ink no-underline hover:bg-surface-2">
                Money
              </Link>
            ) : null}
            {view.isMember ? <NotifyMenu value={view.notify} onChange={(n) => void act(() => runAction('set_circle_notify', { circleId: id, notify: n }, token))} /> : null}
          </div>
        </div>
      </header>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {view.removed ? <p className="m-0 rounded-xl bg-surface-2 p-3 text-[14px] text-muted">The admins removed you from this circle.</p> : null}
      {view.invited && !view.isMember ? <p className="m-0 rounded-xl bg-brand-soft p-3 text-[14px]">You&apos;re invited to {c.name}. Accept to join, or decline.</p> : null}
      {view.requested && !view.isMember ? <p className="m-0 rounded-xl bg-surface-2 p-3 text-[14px] text-muted">Request sent. The circle&apos;s admins will let you in.</p> : null}
      {view.archived ? <p className="m-0 rounded-xl bg-surface-2 p-3 text-[14px] text-muted">This circle is archived: you can read it, but there are no new posts or members.{view.role === 'owner' ? ' Bring it back from Manage.' : ''}</p> : null}

      <WaitAppHere kind="circle" id={c.id} />

      <Segmented<Tab>
        label="Circle sections"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'posts', label: 'Posts' },
          { value: 'events', label: `${nouns} and events${coming.length ? ` (${coming.length})` : ''}` },
          { value: 'members', label: 'Members' },
        ]}
      />

      {tab === 'posts' ? (
        <section className="flex min-w-0 flex-col gap-3" aria-label="Posts">
          {pinned ? (
            <Card className="flex items-start gap-2 border-brand p-3">
              <Pin size={16} className="mt-0.5 shrink-0 text-brand-text" />
              <span className="line-clamp-2 text-[14px]">{pinned.body || (pinned.poll ? 'Poll' : 'Photo')}</span>
            </Card>
          ) : null}
          {hasMore ? <Button size="sm" className="self-center" onClick={() => void earlier()}>Load earlier posts</Button> : null}
          {posts.length === 0 ? (
            <EmptyState icon={<Megaphone size={22} />} title="No posts yet" body={canPost ? 'Post the first update: a meet-up time, a photo or a poll.' : 'Updates from the circle admins appear here.'} />
          ) : (
            posts.map((p) => <PostCard key={p.id} post={p} view={view} token={token} onChanged={() => void load()} canReact={view.isMember || !!view.role} />)
          )}
          <div ref={bottom} />
          {canPost && !view.archived ? <Composer circleId={id} token={token} userId={user?.id ?? 'me'} onPosted={() => void load()} /> : null}
        </section>
      ) : null}

      {tab === 'events' ? (
        <div className="flex flex-col gap-4">
          {coming.length === 0 ? (
            <EmptyState icon={<CalendarDays size={22} />} title="Nothing planned yet" body={`${nouns} and events posted to this circle show here.`} />
          ) : (
            <Card className="overflow-hidden">
              {coming.map((e) => (
                <ListRow key={e.key} to={e.to} leading={<DateBlock at={e.at} />} title={e.title} sub={e.sub} />
              ))}
            </Card>
          )}
          {view.results?.length || earlierEvents.length ? (
            <Section title="Earlier">
              <Card className="overflow-hidden">
                {(view.results ?? []).map((r, i) => (
                  <ListRow
                    key={`${r.id}-${i}`}
                    to={r.type === 'match' ? `/games/${r.id}` : `/competitions/${r.id}`}
                    leading={<Trophy size={18} className="text-muted" />}
                    title={r.type === 'match' ? `${r.title}${r.homeScore != null ? ` · ${r.homeScore} - ${r.awayScore}` : ''}` : `${r.home} ${r.homeScore} - ${r.awayScore} ${r.away}`}
                    sub={r.at ? new Date(r.at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) : undefined}
                  />
                ))}
                {earlierEvents.map((e) => (
                  <ListRow key={e.id} to={e.kind === 'race' ? `/races/${e.id}` : `/competitions/${e.id}`} leading={<Trophy size={18} className="text-muted" />} title={e.name} sub={e.starts_on} />
                ))}
              </Card>
            </Section>
          ) : null}
        </div>
      ) : null}

      {tab === 'members' ? (
        <div className="flex flex-col gap-4">
          <Card className="overflow-hidden">
            {people.map((m) => (
              <ListRow
                key={m.userId}
                to={`/players/${m.userId}`}
                leading={<Crest name={m.name} id={m.userId} src={m.photo} size={34} />}
                title={m.name}
                sub={roleOf.get(m.userId) === 'owner' ? 'Owner' : roleOf.get(m.userId) === 'admin' ? 'Admin' : roleOf.get(m.userId) === 'moderator' ? 'Moderator' : undefined}
              />
            ))}
          </Card>
          {!view.isMember && !staff ? <p className="m-0 text-[13px] text-muted">Join to see who else is in it.</p> : null}
          {view.isMember && token && !view.archived ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setMakeOpen(true)}>Make a team</Button>
              {view.teams?.length ? <Button size="sm" onClick={() => setChallengeOpen(true)}>Challenge in this circle</Button> : null}
              <MakeTeamSheet open={makeOpen} onClose={() => setMakeOpen(false)} circleId={c.id} members={view.members} token={token} onDone={() => void load()} />
              <Sheet open={challengeOpen} onClose={() => setChallengeOpen(false)} title="Challenge in this circle">
                <FindOpponentForm prefill={{ area: c.area, circle: { id: c.id, name: c.name, teamIds: (view.teams ?? []).map((t) => t.id) } }} onDone={() => setChallengeOpen(false)} />
              </Sheet>
            </div>
          ) : null}
          {view.teams?.length ? (
            <Section title="Teams">
              <Card className="overflow-hidden">
                {view.teams.map((t) => (
                  <ListRow key={t.id} to={`/teams/${t.id}`} leading={<Crest name={t.name} id={t.id} src={t.logoUrl} size={34} />} title={t.name} />
                ))}
              </Card>
            </Section>
          ) : null}
          {/* Admins may pay a team's fee. Cards show only once fees are on. */}
          {view.role && token ? (view.teams ?? []).slice(0, 20).map((t) => <FeeCard key={t.id} token={token} teamId={t.id} label={t.name} />) : null}
          {rules.length ? (
            <Section title="Circle rules">
              <ol className="m-0 flex flex-col gap-1 pl-5 text-[14px] text-muted">
                {rules.map((r) => <li key={r}>{r}</li>)}
              </ol>
            </Section>
          ) : null}
          {view.isMember && view.role !== 'owner' ? (
            <button type="button" className="cursor-pointer self-center border-0 bg-transparent text-[13px] text-muted underline" onClick={() => void act(() => leaveCircleAction(id, token)).then(() => navigate('/circles'))}>
              Leave this circle
            </button>
          ) : null}
        </div>
      ) : null}

      {staff ? <AdminSheet open={admin} view={view} token={token} onClose={() => setAdmin(false)} onChanged={() => void load()} /> : null}
      <CircleJoinSheet open={joinOpen} name={c.name} privacy={privacy} rules={rules} welcome={c.welcome ?? null} invited={view.invited} busy={joining} ageBands={confirmAge} onJoin={join} onClose={() => setJoinOpen(false)} />
      <InviteSheet open={inviteOpen} onClose={() => setInviteOpen(false)} circleId={id} circleName={c.name} token={token} />
      {view.myTeamsToAdd?.length ? <TeamJoinSheet open={teamOpen} onClose={() => setTeamOpen(false)} circleId={id} teams={view.myTeamsToAdd} token={token} onDone={() => void load()} /> : null}
    </div>
  );
}

function DateBlock({ at }: { at: string }): ReactNode {
  const d = new Date(at);
  return (
    <span className="flex w-11 shrink-0 flex-col items-center rounded-xl bg-surface-2 py-1 leading-tight">
      <span className="text-[11px] font-bold uppercase text-muted">{d.toLocaleDateString(undefined, { weekday: 'short' })}</span>
      <strong className="text-[18px]">{d.getDate()}</strong>
    </span>
  );
}

function NotifyMenu({ value, onChange }: { value: NotifyLevel; onChange: (n: NotifyLevel) => void }) {
  const [open, setOpen] = useState(false);
  const Icon = value === 'none' ? BellOff : value === 'important' ? Bell : BellRing;
  return (
    <div className="relative">
      <Button size="sm" icon={<Icon size={15} />} onClick={() => setOpen(!open)} aria-label={`Notifications: ${NOTIFY_LABELS[value]}`}>
        <span className="hidden sm:inline">{value === 'none' ? 'Muted' : value === 'important' ? 'Important' : 'All posts'}</span>
      </Button>
      {open ? (
        <div className="absolute right-0 z-50 mt-1 flex w-56 flex-col rounded-xl border border-line bg-surface p-1 shadow-lg">
          {(['all', 'important', 'none'] as NotifyLevel[]).map((n) => (
            <button key={n} type="button" className={cx('cursor-pointer rounded-lg border-0 bg-transparent px-3 py-2 text-left text-[14px] hover:bg-surface-2', n === value && 'font-bold')} onClick={() => { setOpen(false); onChange(n); }}>
              {NOTIFY_LABELS[n]}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function PostCard({ post, view, token, onChanged, canReact }: { post: CirclePost; view: CircleView; token: string; onChanged: () => void; canReact: boolean }) {
  const auto = !post.author;
  const isAdmin = !!view.role;
  const canRemove = isAdmin || !!view.moderator;
  const link = post.link;
  const linkTo = link ? (link.type === 'match' ? `/games/${link.id}` : link.type === 'race' ? `/races/${link.id}` : `/competitions/${link.id}`) : null;
  return (
    <Card className={cx('flex flex-col gap-2.5 p-3.5', post.important && 'border-hl-text')}>
      <div className="flex items-center gap-2">
        {auto ? (
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-soft text-brand-text">{link?.type === 'match' ? <CalendarDays size={16} /> : <Trophy size={16} />}</span>
        ) : (
          <Avatar name={post.author!.name} src={post.author!.photo} size={32} />
        )}
        <div className="min-w-0 flex-1">
          <strong className="block truncate text-[14px]">{auto ? view.circle.name : post.author!.name}</strong>
          <span className="text-[12px] text-muted">
            {timeAgo(post.createdAt)}
            {post.editedAt ? ' · edited' : ''}
          </span>
        </div>
        {post.important ? <Badge tone="hl">Important</Badge> : null}
        {post.pinned ? <Pin size={15} className="text-brand-text" aria-label="Pinned" /> : null}
      </div>
      {post.body ? <ArticleView body={post.body} /> : null}
      <PhotoGrid images={post.images} />
      {post.poll ? <PollCard postId={post.id} poll={post.poll} canVote={view.isMember} onVoted={onChanged} /> : null}
      {link && linkTo ? (
        <Link to={linkTo} className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-[14px] font-semibold text-ink no-underline hover:bg-surface-2">
          {link.type === 'match' ? <CalendarDays size={16} className="text-muted" /> : <Trophy size={16} className="text-muted" />}
          <span className="flex-1 truncate">{String((link.data?.['title'] ?? link.data?.['name'] ?? 'Open')) }</span>
          {link.data?.['home_score'] != null ? <span className="font-mono">{String(link.data['home_score'])}-{String(link.data['away_score'])}</span> : null}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ReactionBar postType="circle" postId={post.id} counts={post.reactions} mine={post.myReactions} disabled={!canReact} />
        {canRemove || post.mine ? (
          <div className="flex gap-1">
            {isAdmin ? (
              <Button size="sm" variant="ghost" aria-label={post.pinned ? 'Unpin' : 'Pin'} onClick={() => void runAction('pin_circle_post', { postId: post.id, pinned: !post.pinned }, token).then(onChanged)}>
                <Pin size={15} />
              </Button>
            ) : null}
            <ConfirmButton size="sm" variant="ghost" aria-label="Delete post" question="Delete this post?" confirmLabel="Delete" onConfirm={() => void runAction('delete_circle_post', { postId: post.id }, token).then(onChanged)}>
              <Trash2 size={15} />
            </ConfirmButton>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function Composer({ circleId, token, userId, onPosted }: { circleId: string; token: string; userId: string; onPosted: () => void }) {
  const [body, setBody] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [poll, setPoll] = useState<string[] | null>(null);
  const [important, setImportant] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await runAction(
        'post_to_circle',
        { circleId, body: body.trim(), images, important, ...(poll ? { poll: { options: poll.map((o) => o.trim()).filter(Boolean) } } : {}) },
        token,
      );
      setBody('');
      setImages([]);
      setPoll(null);
      setImportant(false);
      onPosted();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not post.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="sticky bottom-20 flex flex-col gap-2 p-3 shadow-sm lg:bottom-4">
      <textarea className={`${fieldCls} h-20 py-2`} placeholder="Post to the circle" maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Post text" />
      {images.length ? (
        <div className="flex flex-wrap gap-2">
          {images.map((src) => (
            <span key={src} className="relative">
              <img src={src} alt="" className="h-16 w-16 rounded-lg object-cover" />
              <button type="button" aria-label="Remove photo" className="absolute -right-1.5 -top-1.5 cursor-pointer rounded-full border-0 bg-ink p-0.5 text-bg" onClick={() => setImages(images.filter((x) => x !== src))}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {poll ? (
        <div className="flex flex-col gap-1.5">
          {poll.map((o, i) => (
            <input key={i} className={`${fieldCls} h-10`} placeholder={`Option ${i + 1}`} maxLength={80} value={o} onChange={(e) => setPoll(poll.map((x, j) => (j === i ? e.target.value : x)))} />
          ))}
          <div className="flex gap-2">
            {poll.length < 6 ? <Button size="sm" onClick={() => setPoll([...poll, ''])}>Add option</Button> : null}
            <Button size="sm" variant="ghost" onClick={() => setPoll(null)}>Remove poll</Button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[10px] border border-line px-3 text-[13px] font-bold hover:bg-surface-2">
          <ImagePlus size={15} /> Photo
          <input
            type="file"
            accept="image/*"
            hidden
            disabled={images.length >= 6}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void uploadImage(`circle-posts/${userId}`, f).then((url) => setImages((l) => [...l, url])).catch(() => setError('Upload failed.'));
            }}
          />
        </label>
        {!poll ? <Button size="sm" icon={<Vote size={15} />} onClick={() => setPoll(['', ''])}>Poll</Button> : null}
        <label className="inline-flex items-center gap-1.5 text-[13px] font-semibold">
          <input type="checkbox" checked={important} onChange={(e) => setImportant(e.target.checked)} className="h-4 w-4" />
          Important
        </label>
        <Button variant="primary" size="sm" className="ml-auto" disabled={busy || (!body.trim() && !images.length && !poll)} onClick={() => void send()}>
          {busy ? 'Posting…' : 'Post'}
        </Button>
      </div>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
    </Card>
  );
}

function AdminSheet({ open, view, token, onClose, onChanged }: { open: boolean; view: CircleView; token: string; onClose: () => void; onChanged: () => void }) {
  const c = view.circle;
  const [name, setName] = useState(c.name);
  const [area, setArea] = useState(c.area ?? '');
  const [sportIds, setSportIds] = useState<string[]>(circleSports(c));
  const sportId = sportIds[0] ?? '';
  const [sports, setSports] = useState<Sport[]>([]);
  useEffect(() => {
    if (open) fetchSports().then(setSports).catch(() => setSports([]));
  }, [open]);
  const [about, setAbout] = useState(c.description ?? '');
  const [photo, setPhoto] = useState<string | null>(c.photo_url ?? null);
  const [cover, setCover] = useState<string | null>(c.cover_url ?? null);
  const [rulesValue, setRulesValue] = useState<CircleRulesValue>({ privacy: c.privacy ?? 'public', category: c.category ?? '', rules: c.rules ?? [], welcome: c.welcome ?? '' });
  const [bannedKey, setBannedKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const owner = view.role === 'owner';
  const isAdmin = !!view.role;
  const myRank = owner ? 3 : view.role === 'admin' ? 2 : 1;
  const rankOf = (userId: string) => {
    const r = view.admins.find((a) => a.userId === userId)?.role;
    return r === 'owner' ? 3 : r === 'admin' ? 2 : r === 'moderator' ? 1 : 0;
  };
  const adminIds = new Set(view.admins.map((a) => a.userId));
  const run = (fn: () => Promise<unknown>) =>
    void fn()
      .then(onChanged)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Something went wrong.'));
  return (
    <Sheet open={open} onClose={onClose} title={isAdmin ? 'Manage circle' : 'Moderate circle'} wide>
      <div className="flex flex-col gap-4">
        <JoinRequests circleId={c.id} token={token} onChanged={onChanged} />
        {isAdmin ? (<>
        <Field label="Name">
          <input className={fieldCls} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Area">
          <input className={fieldCls} value={area} maxLength={80} onChange={(e) => setArea(e.target.value)} />
        </Field>
        <SportChips sports={sports} value={sportIds} onChange={setSportIds} />
        <Field label="About">
          <textarea className={`${fieldCls} h-24 py-2`} value={about} maxLength={1000} onChange={(e) => setAbout(e.target.value)} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <ImageField label="Photo" value={photo} folder="circle-photos" onChange={setPhoto} />
          <ImageField label="Cover" value={cover} folder="circle-covers" wide onChange={setCover} />
        </div>
        <Button variant="primary" onClick={() => run(() => updateCircleAction({ circleId: c.id, name: name.trim(), area: area.trim(), ...(sportId ? { sportId, alsoSportIds: sportIds.slice(1) } : {}), description: about.trim() || null, photoUrl: photo, coverUrl: cover } as never, token))}>
          Save details
        </Button>
        <strong className="text-[15px]">Joining and rules</strong>
        <CircleRulesFields value={rulesValue} onChange={setRulesValue} />
        <Button onClick={() => run(() => updateCircleAction({ circleId: c.id, privacy: rulesValue.privacy, category: rulesValue.category || null, rules: rulesValue.rules, welcome: rulesValue.welcome.trim() || null } as never, token))}>
          Save joining and rules
        </Button>
        </>) : null}
        <strong className="text-[15px]">Members ({view.members.length})</strong>
        <Card>
          {view.members.map((m) => {
            const role = view.admins.find((a) => a.userId === m.userId)?.role;
            return (
              <ListRow
                key={m.userId}
                leading={<Avatar name={m.name} src={m.photo} size={32} />}
                title={m.name}
                sub={role === 'owner' ? 'Owner' : role === 'admin' ? 'Admin' : role === 'moderator' ? 'Moderator' : 'Member'}
                trailing={
                  role === 'owner' || rankOf(m.userId) >= myRank ? null : (
                    <div className="flex flex-wrap justify-end gap-1">
                      {owner && role !== 'admin' ? (
                        <Button size="sm" onClick={() => run(() => runAction('add_circle_admin', { circleId: c.id, userId: m.userId, role: 'admin' }, token))}>Make admin</Button>
                      ) : null}
                      {isAdmin && !role ? (
                        <Button size="sm" variant="ghost" onClick={() => run(() => runAction('add_circle_admin', { circleId: c.id, userId: m.userId, role: 'moderator' }, token))}>Make moderator</Button>
                      ) : null}
                      {isAdmin && adminIds.has(m.userId) ? (
                        <Button size="sm" variant="ghost" onClick={() => run(() => runAction('remove_circle_admin', { circleId: c.id, userId: m.userId }, token))}>{role === 'admin' ? 'Remove admin' : 'Remove moderator'}</Button>
                      ) : null}
                      {owner ? (
                        <Button size="sm" variant="ghost" onClick={() => run(() => runAction('transfer_circle_ownership', { circleId: c.id, userId: m.userId }, token))}>Make owner</Button>
                      ) : null}
                      <Button size="sm" variant="ghost" onClick={() => run(() => runAction('remove_circle_member', { circleId: c.id, userId: m.userId }, token))}>Remove</Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => {
                          if (!window.confirm(`Ban ${m.name}? They leave the circle and cannot join again, even with an invite link, until you let them back in.`)) return;
                          run(() => circleCall('/api/circles/ban', token, { circleId: c.id, userId: m.userId }).then(() => setBannedKey((k) => k + 1)));
                        }}
                      >
                        Ban
                      </Button>
                    </div>
                  )
                }
              />
            );
          })}
        </Card>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        <BannedMembers circleId={c.id} token={token} refreshKey={bannedKey} />
        {isAdmin && token ? <TicketAccountCard token={token} kind="circle" id={c.id} name={c.name} /> : null}
        {isAdmin && token ? <WaitAppShare token={token} circleId={c.id} /> : null}
        {isAdmin ? <CircleAdminExtras circleId={c.id} circleName={c.name} owner={owner} archived={!!view.archived} whatsappUrl={view.whatsappUrl ?? null} token={token} onChanged={onChanged} /> : null}
      </div>
    </Sheet>
  );
}

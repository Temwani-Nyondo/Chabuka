import { useDataChanged } from '../lib/dataChanged';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarDays, Copy, KeyRound, Plus, Shield, Smartphone, Trash2, UserPlus, Users } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import * as fam from '../lib/family';
import type { Child, ChildDashboard } from '../lib/family';
import { Avatar, Badge, Button, Card, Chip, EmptyState, ErrorNote, PageHeader, Section, Segmented, Sheet, RowsSkeleton } from '../components/ui';
import { Field, fieldCls } from '../components/CompetitionForms';
import { myZone } from '../lib/place';

// Family: a parent or guardian manages their children. A child has no login under 16; the guardian gives them a pass
// for their phone (view-only, optional PIN) and a calendar feed instead. From 16 the child can have their own login.

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: myZone() }) : 'Time to be set';

const STATUS: Record<string, string> = { cancelled: 'Cancelled', postponed: 'Postponed', finished: 'Played', full: 'Full', game_on: 'Game on', open: 'On', scheduled: 'On' };

export function WeekList({ data, onAnswer, onAnswerGame }: { data: ChildDashboard; onAnswer?: (pollId: string, r: 'in' | 'out' | 'maybe') => void; onAnswerGame?: (a: NonNullable<ChildDashboard['asks']>[number], r: 'in' | 'out' | 'maybe') => void }) {
  return (
    <div className="flex flex-col gap-4">
      {onAnswerGame && data.asks?.length ? (
        <div>
          <h3 className="mb-2 text-[13px] font-semibold text-muted">Can {data.firstName} play?</h3>
          <ul className="flex flex-col gap-2">
            {data.asks.map((a) => (
              <li key={a.id} className="rounded-xl border border-line px-3 py-2">
                <p className="m-0 text-[14px]"><strong>{a.title}</strong></p>
                <p className="m-0 text-[13px] text-muted">{when(a.startsAt)} · {a.team}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {(['in', 'maybe', 'out'] as const).map((r) => (
                    <Chip key={r} on={a.answer === r} onClick={() => onAnswerGame(a, r)}>
                      {r === 'in' ? 'Available' : r === 'out' ? 'Not available' : 'Maybe'}
                    </Chip>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div>
        <h3 className="mb-2 text-[13px] font-semibold text-muted">Coming up</h3>
        {data.upcoming.length === 0 ? <p className="text-[14px] text-muted">Nothing scheduled yet.</p> : null}
        <ul className="flex flex-col gap-2">
          {data.upcoming.map((i) => (
            <li key={`${i.kind}-${i.id}`} className="rounded-xl border border-line px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-[15px]">{i.title}</strong>
                <Badge tone={i.status === 'cancelled' || i.status === 'postponed' ? 'live' : 'brand'}>{STATUS[i.status] ?? i.status}</Badge>
              </div>
              <p className="text-[13px] text-muted">{when(i.startsAt)}{i.place ? ` · ${i.place}` : ''}</p>
            </li>
          ))}
        </ul>
      </div>
      {data.polls.length > 0 ? (
        <div>
          <h3 className="mb-2 text-[13px] font-semibold text-muted">Can you play?</h3>
          <ul className="flex flex-col gap-2">
            {data.polls.map((p) => (
              <li key={p.id} className="rounded-xl border border-line px-3 py-2">
                <p className="text-[14px]"><strong>{p.team}:</strong> {p.question}</p>
                <div className="mt-2 flex gap-2">
                  {(['in', 'maybe', 'out'] as const).map((r) => (
                    <Chip key={r} on={p.answer === r} onClick={onAnswer ? () => onAnswer(p.id, r) : undefined}>
                      {r === 'in' ? 'Available' : r === 'out' ? 'Not available' : 'Maybe'}
                    </Chip>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {data.recent.length > 0 ? (
        <div>
          <h3 className="mb-2 text-[13px] font-semibold text-muted">Recent results</h3>
          <ul className="flex flex-col gap-1">
            {data.recent.slice(0, 6).map((i) => (
              <li key={`${i.kind}-${i.id}`} className="flex justify-between gap-2 text-[14px]">
                <span>{i.title}</span>
                <span className="text-muted">{i.score ?? (STATUS[i.status] ?? i.status)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {data.news.length > 0 ? (
        <div>
          <h3 className="mb-2 text-[13px] font-semibold text-muted">News</h3>
          <ul className="flex flex-col gap-1">
            {data.news.map((n) => (
              <li key={n.id} className="text-[14px]">{n.text}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function CopyLink({ url, label }: { url: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="rounded-xl border border-line bg-surface-2 p-3">
      <p className="mb-2 text-[13px] text-muted">{label}</p>
      <p className="break-all text-[13px]">{url}</p>
      <Button
        size="sm"
        className="mt-2"
        icon={<Copy size={14} />}
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(() => setDone(true));
        }}
      >
        {done ? 'Copied' : 'Copy link'}
      </Button>
    </div>
  );
}

function ChildSheet({ child, token, onClose, onChanged }: { child: Child; token: string; onClose: () => void; onChanged: () => void }) {
  const [week, setWeek] = useState<ChildDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [teamLink, setTeamLink] = useState('');
  const [pin, setPin] = useState('');
  const [allowAvail, setAllowAvail] = useState(true);
  const [made, setMade] = useState<{ url: string; label: string } | null>(null);
  const [email, setEmail] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const first = child.name.split(/\s+/)[0] || 'them';

  const loadWeek = useCallback(() => {
    fam.childDashboard(token, child.id).then(setWeek).catch((e: Error) => setError(e.message));
  }, [token, child.id]);
  useEffect(loadWeek, [loadWeek]);
  useDataChanged(loadWeek);

  const run = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      after?.();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title={child.name} wide>
      <div className="flex flex-col gap-6">
        {error ? <ErrorNote>{error}</ErrorNote> : null}

        <Section title={`${first}'s week`}>
          {week ? (
            <WeekList data={week} onAnswerGame={(a, r) => void run(() => fam.answerForChild(token, child.id, a.type, a.id, r), loadWeek)} onAnswer={(pollId, response) => void run(() => fam.actForChild(token, child.id, 'answer_poll', { pollId, response }), loadWeek)} />
          ) : (
            <RowsSkeleton />
          )}
        </Section>

        <Section title="Teams">
          {child.teams.length ? (
            <ul className="mb-3 flex flex-wrap gap-2">
              {child.teams.map((t) => (
                <li key={t.id}><Badge>{t.name}</Badge></li>
              ))}
            </ul>
          ) : (
            <p className="mb-3 text-[14px] text-muted">Not in a team yet.</p>
          )}
          <Field label="Join a team with its invite link" hint="Paste the link the coach or team shared.">
            <input className={fieldCls} value={teamLink} onChange={(e) => setTeamLink(e.target.value)} placeholder="https://chabuka.waitapp.online/i/…" />
          </Field>
          <Button
            className="mt-2"
            size="sm"
            disabled={busy || !teamLink.trim()}
            onClick={() => void run(() => fam.actForChild(token, child.id, 'claim_invite_link', { code: fam.inviteCodeFrom(teamLink) }), () => setTeamLink(''))}
          >
            Join as {first}
          </Button>
        </Section>

        <Section title={`${first}'s own access`}>
          {child.ownLogin ? (
            <p className="text-[14px]">{first} signs in with their own login. You still see their games and get their notifications.</p>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-[14px] text-muted">
                {child.canHaveOwnLogin
                  ? `${first} can have their own login, or keep using a pass.`
                  : `Under 16, ${first} uses a pass on their phone instead of a login: they see their games, changes, results and team news, and nothing else.`}
              </p>
              <div className="rounded-xl border border-line p-3">
                <p className="mb-2 flex items-center gap-2 text-[14px] font-semibold"><Smartphone size={16} /> Pass for their phone</p>
                <Field label="PIN (optional, 4 digits)">
                  <input className={fieldCls} inputMode="numeric" maxLength={4} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
                </Field>
                <label className="mt-2 flex items-center gap-2 text-[14px]">
                  <input type="checkbox" checked={allowAvail} onChange={(e) => setAllowAvail(e.target.checked)} /> Let {first} mark available or not
                </label>
                <Button
                  className="mt-2"
                  size="sm"
                  disabled={busy || (pin.length > 0 && pin.length !== 4)}
                  onClick={() =>
                    void run(async () => {
                      const r = await fam.createPass(token, { childId: child.id, kind: 'device', pin: pin || undefined, canSetAvailability: allowAvail, label: 'Phone' });
                      setMade({ url: r.url, label: `Open this on ${first}'s phone and add it to the home screen. It is shown once.` });
                      setPin('');
                    })
                  }
                >
                  Make a pass
                </Button>
              </div>
              <div className="rounded-xl border border-line p-3">
                <p className="mb-2 flex items-center gap-2 text-[14px] font-semibold"><CalendarDays size={16} /> Games in their phone calendar</p>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const r = await fam.createPass(token, { childId: child.id, kind: 'calendar', label: 'Calendar' });
                      setMade({ url: r.webcal ?? r.url, label: `Open this on ${first}'s phone to subscribe. Games update when they move or are cancelled.` });
                    })
                  }
                >
                  Make a calendar link
                </Button>
              </div>
              {made ? <CopyLink url={made.url} label={made.label} /> : null}
              {child.passes.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {child.passes.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2 text-[14px]">
                      <span>
                        {p.kind === 'device' ? 'Phone pass' : 'Calendar link'}
                        {p.kind === 'device' && p.canSetAvailability ? ' · can mark availability' : ''}
                        <span className="text-muted"> · {p.lastUsedAt ? `used ${new Date(p.lastUsedAt).toLocaleDateString('en-GB')}` : 'not used yet'}</span>
                      </span>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => fam.revokePass(token, p.id))}>
                        Switch off
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {child.canHaveOwnLogin ? (
                <div className="rounded-xl border border-line p-3">
                  <p className="mb-2 flex items-center gap-2 text-[14px] font-semibold"><KeyRound size={16} /> Their own login</p>
                  <Field label={`${first}'s email`} hint="They sign in with a code sent to this email. You stay linked until they turn 18.">
                    <input className={fieldCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                  </Field>
                  <Button className="mt-2" size="sm" disabled={busy || !email.includes('@')} onClick={() => void run(() => fam.enableOwnLogin(token, child.id, email))}>
                    Give {first} their own login
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </Section>

        <Section title="What others can see">
          <p className="mb-2 text-[13px] text-muted">
            Off by default. Without these, others see only {first}'s first name and initial, no photo, and results stay within their teams.
          </p>
          <div className="flex flex-wrap gap-2">
            {([
              ['consentPublicName', 'Full name', child.consents.publicName],
              ['consentPhotos', 'Photos', child.consents.photos],
              ['consentPublicResults', 'Results in public', child.consents.publicResults],
              ['consentLiveStream', 'Live stream', child.consents.liveStream],
            ] as const).map(([key, label, on]) => (
              <Chip key={key} on={on} onClick={() => void run(() => fam.updateChild(token, { childId: child.id, [key]: !on }))}>
                {label}: {on ? 'allowed' : 'off'}
              </Chip>
            ))}
          </div>
        </Section>

        <Section title="Guardians">
          <p className="mb-2 text-[14px] text-muted">{child.guardians === 1 ? 'Only you.' : `${child.guardians} guardians, including you.`}</p>
          {child.otherGuardians?.length ? (
            <ul className="mb-3 flex flex-col gap-2">
              {child.otherGuardians.map((g) => (
                <li key={g.id} className="flex items-center justify-between gap-2 text-[14px]">
                  <span className="min-w-0 truncate">{g.name}</span>
                  <Button
                    size="sm"
                    variant={removing === g.id ? 'danger' : 'ghost'}
                    disabled={busy}
                    onClick={() => (removing === g.id ? void run(() => fam.removeGuardian(token, child.id, g.id), () => setRemoving(null)) : setRemoving(g.id))}
                  >
                    {removing === g.id ? `Yes, remove ${g.name.split(' ')[0]}` : 'Remove'}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <Button
            size="sm"
            icon={<UserPlus size={15} />}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const r = await fam.inviteGuardian(token, child.id);
                setMade({ url: r.url, label: 'Send this to the other parent or guardian. It works once, for 7 days.' });
              })
            }
          >
            Add another parent or guardian
          </Button>
          {/* A child with their own login has no block above to show the link in. */}
          {child.ownLogin && made ? <div className="mt-3"><CopyLink url={made.url} label={made.label} /></div> : null}
        </Section>

        <div className="border-t border-line pt-4">
          {confirmRemove ? (
            <div className="flex flex-col gap-2">
              <p className="text-[14px]">
                {child.isPrimary && !child.ownLogin
                  ? `This deletes ${first}'s Chabuka profile, teams and history for good.`
                  : `This removes you as ${first}'s guardian.`}
              </p>
              <div className="flex gap-2">
                <Button variant="danger" size="sm" disabled={busy} onClick={() => void run(() => fam.removeChild(token, child.id), onClose)}>
                  Yes, remove
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(false)}>
                  Keep
                </Button>
              </div>
            </div>
          ) : (
            <Button size="sm" variant="ghost" icon={<Trash2 size={15} />} onClick={() => setConfirmRemove(true)}>
              {child.isPrimary && !child.ownLogin ? `Remove ${first}` : 'Stop being their guardian'}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}

export default function FamilyPage() {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [data, setData] = useState<{ allowed: boolean; children: Child[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // A "can they play?" notice arrives as ?child=…: open that child.
  const [params] = useSearchParams();
  const [openId, setOpenId] = useState<string | null>(() => params.get('child'));
  const [name, setName] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [sex, setSex] = useState<'male' | 'female'>('female');
  const [relationship, setRelationship] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!token) return;
    fam.fetchFamily(token).then(setData).catch((e: Error) => setError(e.message));
  }, [token]);
  useEffect(load, [load]);
  useDataChanged(load);

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await fam.addChild(token, { name, birthDate, sex, relationship: relationship || undefined });
      setAdding(false);
      setName('');
      setBirthDate('');
      setRelationship('');
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add the child.');
    } finally {
      setBusy(false);
    }
  };

  const open = data?.children.find((c) => c.id === openId) ?? null;

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 pb-24 pt-4">
      <PageHeader
        title="Family"
        sub="Your children's sport: their teams, games and who can see what."
        back="/you"
        actions={data?.allowed ? <Button size="sm" variant="primary" icon={<Plus size={15} />} onClick={() => setAdding(true)}>Add a child</Button> : undefined}
      />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {data && !data.allowed && data.children.length === 0 ? (
        <EmptyState icon={<Users size={22} />} title="Family accounts are coming soon" body="You'll be able to add your children, manage their teams and see their games here." />
      ) : null}
      {data && data.allowed && data.children.length === 0 ? (
        <EmptyState
          icon={<Shield size={22} />}
          title="Add your child"
          body="Children don't get a login of their own until 16. You manage their teams and entries, and give them a pass for their phone so they can see their games."
          action={<Button variant="primary" icon={<Plus size={15} />} onClick={() => setAdding(true)}>Add a child</Button>}
        />
      ) : null}
      <div className="flex flex-col gap-3">
        {data?.children.map((c) => (
          <Card key={c.id}>
            <button type="button" className="flex w-full items-center gap-3 text-left" onClick={() => setOpenId(c.id)}>
              <Avatar name={c.name} src={c.photoUrl} size={44} />
              <span className="flex-1">
                <strong className="block text-[16px]">{c.name}</strong>
                <span className="text-[13px] text-muted">
                  {c.age != null ? `${c.age} years` : ''}
                  {c.teams.length ? ` · ${c.teams.map((t) => t.name).join(', ')}` : ' · no team yet'}
                </span>
              </span>
              {c.ownLogin ? <Badge>Own login</Badge> : null}
            </button>
          </Card>
        ))}
      </div>

      <Sheet open={adding} onClose={() => setAdding(false)} title="Add a child">
        <div className="flex flex-col gap-3">
          <Field label="Their name">
            <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </Field>
          <Field label="Date of birth" hint="Used for age groups. Their age is worked out from it.">
            <input className={fieldCls} type="date" value={birthDate} onChange={(e) => setBirthDate(e.target.value)} />
          </Field>
          <Segmented label="Sex" options={[{ value: 'female', label: 'Girl' }, { value: 'male', label: 'Boy' }]} value={sex} onChange={setSex} />
          <Field label="You are their (optional)" hint="For example mother, father, aunt, guardian.">
            <input className={fieldCls} value={relationship} onChange={(e) => setRelationship(e.target.value)} maxLength={40} />
          </Field>
          <Button variant="primary" disabled={busy || name.trim().length < 2 || !birthDate} onClick={() => void add()}>
            Add child
          </Button>
        </div>
      </Sheet>

      {open ? <ChildSheet child={open} token={token} onClose={() => setOpenId(null)} onChanged={load} /> : null}
    </div>
  );
}

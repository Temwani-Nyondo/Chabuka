import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Copy, MessageCircle, Users } from 'lucide-react';
import { API_BASE } from '../lib/api';
import { Avatar, Button, Card, ErrorNote, ListRow, Sheet } from './ui';
import { fieldCls } from './CompetitionForms';

// Circle tools: invite (WhatsApp link, or people you play with), bring your team in, and the owner's archive / delete.

async function call<T>(path: string, token: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? 'That did not work.');
  return data;
}

export function InviteSheet({ open, onClose, circleId, circleName, token }: { open: boolean; onClose: () => void; circleId: string; circleName: string; token: string }) {
  const [link, setLink] = useState<{ url: string; text: string } | null>(null);
  const [people, setPeople] = useState<{ userId: string; name: string; photo: string | null }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    call<{ url: string; text: string }>('/api/circles/invite-link', token, { circleId }).then(setLink).catch((e: Error) => setError(e.message));
    call<{ people: { userId: string; name: string; photo: string | null }[] }>(`/api/circles/${circleId}/invitable`, token).then((r) => setPeople(r.people)).catch(() => setPeople([]));
  }, [open, circleId, token]);

  const whatsapp = link ? `https://wa.me/?text=${encodeURIComponent(link.text)}` : null;
  return (
    <Sheet open={open} onClose={onClose} title={`Invite to ${circleName}`}>
      <div className="flex flex-col gap-4">
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        <div className="flex flex-col gap-2">
          <p className="m-0 text-[14px] text-muted">Send the circle&apos;s link. People see what the circle is about, sign up or sign in, and land in it.</p>
          <div className="flex flex-wrap gap-2">
            {whatsapp ? <a href={whatsapp} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center gap-2 rounded-xl bg-brand px-4 text-[14px] font-semibold text-on-brand no-underline"><MessageCircle size={16} /> Share on WhatsApp</a> : null}
            <Button
              icon={<Copy size={15} />}
              disabled={!link}
              onClick={() => link && void navigator.clipboard?.writeText(link.url).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2000); })}
            >
              {copied ? 'Copied' : 'Copy link'}
            </Button>
          </div>
        </div>
        {people.length ? (
          <div className="flex flex-col gap-2">
            <strong className="text-[15px]">People you play with</strong>
            <Card>
              {people.map((p) => (
                <label key={p.userId} className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 text-[14px] [&+&]:border-t [&+&]:border-line">
                  <input type="checkbox" checked={picked.includes(p.userId)} onChange={(e) => setPicked((l) => (e.target.checked ? [...l, p.userId] : l.filter((x) => x !== p.userId)))} />
                  <Avatar name={p.name} src={p.photo} size={28} />
                  {p.name}
                </label>
              ))}
            </Card>
            <Button
              variant="primary"
              className="self-start"
              disabled={!picked.length}
              onClick={() =>
                void call<{ invited: number }>('/api/circles/invite-people', token, { circleId, userIds: picked })
                  .then((r) => { setNotice(`Invited ${r.invited}. They decide whether to join.`); setPicked([]); })
                  .catch((e: Error) => setError(e.message))
              }
            >
              Invite {picked.length || ''}
            </Button>
          </div>
        ) : null}
        {notice ? <p className="m-0 text-[14px]">{notice}</p> : null}
      </div>
    </Sheet>
  );
}

export function TeamJoinSheet({ open, onClose, circleId, teams, token, onDone }: { open: boolean; onClose: () => void; circleId: string; teams: { id: string; name: string }[]; token: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ joined: number; skipped: { name: string; reason: string }[] } | null>(null);
  return (
    <Sheet open={open} onClose={onClose} title="Join as a team">
      <div className="flex flex-col gap-3">
        <p className="m-0 text-[14px] text-muted">Your players join the circle, and so do players who join your team later. Anyone the circle&apos;s rules don&apos;t allow is left out, and you&apos;ll see who.</p>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        {teams.map((t) => (
          <Button
            key={t.id}
            icon={<Users size={15} />}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              void call<{ joined: number; skipped: { name: string; reason: string }[] }>('/api/circles/join-as-team', token, { circleId, teamId: t.id })
                .then((r) => { setResult(r); onDone(); })
                .catch((e: Error) => setError(e.message))
                .finally(() => setBusy(false));
            }}
          >
            Bring in {t.name}
          </Button>
        ))}
        {result ? (
          <div className="text-[14px]">
            <p className="m-0">{result.joined} {result.joined === 1 ? 'player is' : 'players are'} in the circle.</p>
            {result.skipped.length ? (
              <ul className="m-0 mt-1 pl-5 text-muted">
                {result.skipped.map((s, i) => <li key={i}>{s.name}: {s.reason}</li>)}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

/** Starts a team from people in the circle. Each of them gets its invite and decides. */
export function MakeTeamSheet({ open, onClose, circleId, members, token, onDone }: { open: boolean; onClose: () => void; circleId: string; members: { userId: string; name: string; photo: string | null }[]; token: string; onDone: () => void }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ teamId: string; invited: number; feeDue: boolean } | null>(null);
  const submit = () => {
    setBusy(true);
    setError(null);
    void call<{ teamId: string; invited: number; feeDue: boolean }>('/api/circles/make-team', token, { circleId, name: name.trim(), userIds: picked })
      .then((r) => { setMade(r); onDone(); })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <Sheet open={open} onClose={onClose} title="Make a team">
      {made ? (
        <p className="m-0 text-[14px]">
          {made.feeDue ? 'The team is made. Pay its yearly fee, then invite people from the team page. ' : `The team is made. ${made.invited} ${made.invited === 1 ? 'person has' : 'people have'} been invited. `}
          <a href={`/teams/${made.teamId}`} className="font-semibold">Open the team</a>
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Team name" maxLength={80} />
          <p className="m-0 text-[14px] text-muted">Pick who to invite. Each person decides whether to join. A team has the usual yearly fee.</p>
          <Card className="max-h-72 overflow-y-auto">
            {members.map((m) => (
              <label key={m.userId} className="flex items-center gap-3 border-b border-line px-3.5 py-2.5 last:border-b-0">
                <input type="checkbox" checked={picked.includes(m.userId)} onChange={(e) => setPicked(e.target.checked ? [...picked, m.userId] : picked.filter((id) => id !== m.userId))} />
                <Avatar name={m.name} src={m.photo} size={28} />
                <span className="text-[14px]">{m.name}</span>
              </label>
            ))}
          </Card>
          <Button variant="primary" disabled={busy || !name.trim() || !picked.length} onClick={submit}>
            Make the team
          </Button>
        </div>
      )}
    </Sheet>
  );
}

/** Inside "Manage circle": the WhatsApp link, invite links, and the owner's archive and delete. */
export function CircleAdminExtras({ circleId, circleName, owner, archived, whatsappUrl, token, onChanged }: { circleId: string; circleName: string; owner: boolean; archived: boolean; whatsappUrl: string | null; token: string; onChanged: () => void }) {
  const navigate = useNavigate();
  const [wa, setWa] = useState(whatsappUrl ?? '');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = (fn: () => Promise<unknown>, done?: string) =>
    void fn()
      .then(() => { if (done) setNotice(done); onChanged(); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'That did not work.'));

  return (
    <div className="flex flex-col gap-4">
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {notice ? <p className="m-0 text-[14px]">{notice}</p> : null}
      <div className="flex flex-col gap-2">
        <strong className="text-[15px]">WhatsApp community</strong>
        <p className="m-0 text-[13px] text-muted">Where the circle&apos;s conversation happens. Only members see the link.</p>
        <input className={fieldCls} placeholder="https://chat.whatsapp.com/..." value={wa} onChange={(e) => setWa(e.target.value)} />
        <Button size="sm" className="self-start" onClick={() => run(async () => {
          const { updateCircleAction } = await import('../lib/api');
          await updateCircleAction({ circleId, whatsappUrl: wa.trim() || null } as never, token);
        }, 'Saved.')}>Save the link</Button>
      </div>

      <div className="flex flex-col gap-2">
        <strong className="text-[15px]">Invite links</strong>
        <Button size="sm" variant="ghost" className="self-start" onClick={() => run(() => call('/api/circles/invite-link/revoke', token, { circleId }), 'All invite links to this circle are off. Members can make new ones.')}>Turn off every invite link</Button>
      </div>

      {owner ? (
        <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
          <strong className="text-[15px]">Archive or delete</strong>
          {archived ? (
            <Button size="sm" className="self-start" onClick={() => run(() => call('/api/circles/unarchive', token, { circleId }), 'The circle is back.')}>Bring the circle back</Button>
          ) : (
            <>
              <p className="m-0 text-[13px] text-muted">Archiving hides it from Discover and stops new posts and members. Its history stays and you can bring it back.</p>
              <Button size="sm" className="self-start" onClick={() => run(() => call('/api/circles/archive', token, { circleId }), 'Archived.')}>Archive the circle</Button>
            </>
          )}
          <p className="m-0 mt-2 text-[13px] text-muted">Deleting removes the circle and its posts for good. Games and events stay. Type the circle&apos;s name to confirm.</p>
          <input className={fieldCls} placeholder={circleName} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <Button
            size="sm"
            variant="danger"
            className="self-start"
            disabled={confirm.trim().toLowerCase() !== circleName.trim().toLowerCase()}
            onClick={() => void call('/api/circles/delete', token, { circleId, confirmName: confirm }).then(() => navigate('/circles')).catch((e: Error) => setError(e.message))}
          >
            Delete the circle
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** People asking to join a private circle: the owner, admins and moderators let them in or decline. */
export function JoinRequests({ circleId, token, onChanged }: { circleId: string; token: string; onChanged: () => void }) {
  const [requests, setRequests] = useState<{ userId: string; name: string; photo: string | null }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => call<{ requests: { userId: string; name: string; photo: string | null }[] }>(`/api/circles/${circleId}/requests`, token).then((r) => setRequests(r.requests)).catch(() => setRequests([]));
  useEffect(() => { void load(); }, [circleId, token]); // eslint-disable-line react-hooks/exhaustive-deps
  const decide = (userId: string, approve: boolean) =>
    void call('/api/circles/requests/decide', token, { circleId, userId, approve })
      .then(() => { void load(); onChanged(); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'That did not work.'));
  if (!requests?.length) return null;
  return (
    <div className="flex flex-col gap-2">
      <strong className="text-[15px]">Asking to join ({requests.length})</strong>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <Card>
        {requests.map((r) => (
          <ListRow
            key={r.userId}
            leading={<Avatar name={r.name} src={r.photo} size={32} />}
            title={r.name}
            trailing={
              <div className="flex gap-1">
                <Button size="sm" variant="primary" onClick={() => decide(r.userId, true)}>Let in</Button>
                <Button size="sm" variant="ghost" onClick={() => decide(r.userId, false)}>Decline</Button>
              </div>
            }
          />
        ))}
      </Card>
    </div>
  );
}

/** Banned people (they cannot join, even by link) and the way to let them back in. */
export function BannedMembers({ circleId, token, refreshKey }: { circleId: string; token: string; refreshKey?: number }) {
  const [banned, setBanned] = useState<{ userId: string; name: string }[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    call<{ removed: { userId: string; name: string }[] }>(`/api/circles/${circleId}/removed`, token).then((r) => setBanned(r.removed)).catch(() => setBanned([]));
  }, [circleId, token, refreshKey]);
  if (!banned.length && !notice) return null;
  return (
    <div className="flex flex-col gap-2">
      <strong className="text-[15px]">Banned</strong>
      {notice ? <p className="m-0 text-[14px]">{notice}</p> : null}
      {banned.length ? (
        <Card>
          {banned.map((m) => (
            <ListRow
              key={m.userId}
              title={m.name}
              trailing={
                <Button size="sm" variant="ghost" onClick={() => void call('/api/circles/restore-member', token, { circleId, userId: m.userId }).then(() => { setBanned((l) => l.filter((x) => x.userId !== m.userId)); setNotice(`${m.name} can join again.`); })}>
                  Let back in
                </Button>
              }
            />
          ))}
        </Card>
      ) : null}
    </div>
  );
}

export { call as circleCall };

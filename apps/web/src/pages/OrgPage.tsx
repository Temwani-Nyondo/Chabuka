import ConfirmButton from '../components/ConfirmButton';
import { declareStaffChecked } from '../lib/fees';
import ParentConsent from '../components/org/ParentConsent';
import YouthSafetyIntro from '../components/YouthSafetyIntro';
import { UNDER_18_NAME } from '@chabuka/shared';
import { useDataChanged } from '../lib/dataChanged';
import OrgHome from '../components/org/OrgHome';
import TicketAccountCard from '../components/TicketAccountCard';
import { WaitAppHere } from '../components/WaitAppEvents';
import OrgGroups from '../components/org/OrgGroups';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Check, Copy, Download, Plus, Upload, UserPlus } from 'lucide-react';
import type { Sport } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { fetchSports } from '../lib/matches';
import { saveFile } from '../lib/saveFile';
import * as api from '../lib/orgs';
import type { OrgTeam, OrgView, RosterRow, StaffRole } from '../lib/orgs';
import { Badge, Button, Card, Chip, EmptyState, ErrorNote, ListRow, PageHeader, Section, Segmented, Sheet, PageSkeleton } from '../components/ui';
import { Field, fieldCls } from '../components/CompetitionForms';
import OrgEventsPanel from '../components/OrgEventsPanel';
import OrgActivities from '../components/activity/OrgActivities';
import LinkShare from '../components/LinkShare';
import { groupInviteLinkAction } from '../lib/api';
import SportChips from '../components/ui/SportChips';
import { OrgTeamRequests } from '../components/OrgTeams';
import OrgPlaces from '../components/OrgPlaces';
import FeeCard from '../components/FeeCard';
import { Awards, Duties, OurSports, SchoolCalendar, Timetable } from '../components/org/SchoolYear';
import { FormerStudentsList, Grounds } from '../components/org/SchoolGrounds';

// One organisation (school, club or academy), for its staff: the roster (upload, parent links), teams and squads,
// and staff. Categories on teams are whatever the organisation calls them.

type Tab = 'home' | 'events' | 'teams' | 'more' | 'players' | 'groups' | 'staff' | 'sports' | 'calendar' | 'grounds' | 'timetable' | 'duties' | 'awards' | 'former-students';
const TABS: Tab[] = ['home', 'events', 'teams', 'more', 'players', 'groups', 'staff', 'sports', 'calendar', 'grounds', 'timetable', 'duties', 'awards', 'former-students'];
/** Screens reached from More, with a way back to it. */
const INNER: Tab[] = ['players', 'groups', 'staff', 'awards', 'former-students'];

function copy(text: string, done: () => void) {
  void navigator.clipboard?.writeText(text).then(done);
}

function RosterUpload({ token, orgId, onDone }: { token: string; orgId: string; onDone: () => void }) {
  const [rows, setRows] = useState<RosterRow[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.importRoster>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = api.parseRoster(String(reader.result ?? ''));
      setRows(parsed.rows);
      setProblems(parsed.problems);
      setResult(null);
    };
    reader.readAsText(file);
  };

  const upload = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.importRoster(token, orgId, rows));
      setRows([]);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not upload.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[14px] text-muted">
        A spreadsheet saved as CSV with the headings Name, Date of birth, Sex (M or F), Form date and Form number, and optionally Grade, Ref and the four Show columns (Y or N, as the parent ticked). Dates like 2014-05-01 or 01/05/2014.
        Only upload pupils whose parent has signed the <Link to="/consent-notice">paper consent form</Link>, and keep the forms.
        Date of birth puts each pupil in the right age group (U12, U14...) and lets their parent prove it is their child; only your staff and the parent see it.
        Each pupil gets a link for their parent or guardian. Uploading the same file again skips pupils already on the roster.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="inline-flex items-center gap-1.5 rounded-xl border border-line px-3 py-2 text-[14px]" onClick={() => void saveFile('chabuka-roster.csv', api.ROSTER_TEMPLATE, 'text/csv').catch(() => undefined)}>
          <Download size={15} /> Template
        </button>
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-line px-3 py-2 text-[14px]">
          <Upload size={15} /> Choose file
          <input type="file" accept=".csv,text/csv,text/plain" hidden onChange={(e) => read(e.target.files?.[0])} />
        </label>
      </div>
      {problems.length ? (
        <ErrorNote>
          {problems.slice(0, 8).map((p) => (
            <span key={p} className="block">{p}</span>
          ))}
          {problems.length > 8 ? <span className="block">and {problems.length - 8} more.</span> : null}
        </ErrorNote>
      ) : null}
      {rows.length ? (
        <Button variant="primary" disabled={busy} onClick={() => void upload()}>
          Add {rows.length} {rows.length === 1 ? 'pupil' : 'pupils'}
        </Button>
      ) : null}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {result ? (
        <div className="rounded-xl border border-line p-3 text-[14px]">
          <p><strong>{result.added.length}</strong> added{result.skipped.length ? `, ${result.skipped.length} skipped` : ''}.</p>
          {result.skipped.slice(0, 10).map((s) => (
            <p key={`${s.row}-${s.name}`} className="text-muted">{s.name}: {s.reason}</p>
          ))}
          {result.added.length ? <p className="mt-2 text-muted">Parent links are on each pupil in the roster below.</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function SquadSheet({ team, view, token, onClose, onChanged }: { team: OrgTeam; view: OrgView; token: string; onClose: () => void; onChanged: () => void }) {
  const [picked, setPicked] = useState<Set<string>>(new Set(team.squad));
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = view.players.filter((p) => p.status === 'active' && p.name.toLowerCase().includes(filter.toLowerCase()));
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const add = [...picked].filter((id) => !team.squad.includes(id));
      const remove = team.squad.filter((id) => !picked.has(id));
      await api.setSquad(token, team.id, add, remove);
      onChanged();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open onClose={onClose} title={`${team.name} squad`} wide>
      <div className="flex flex-col gap-3">
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        <input className={fieldCls} placeholder="Search the roster" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <ul className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
          {active.map((p) => (
            <li key={p.playerId}>
              <label className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-[14px] hover:bg-surface-2">
                <input
                  type="checkbox"
                  checked={picked.has(p.playerId)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(p.playerId);
                    else next.delete(p.playerId);
                    setPicked(next);
                  }}
                />
                <span className="flex-1">{p.name}</span>
                <span className="text-muted">{p.age != null ? `${p.age}` : ''}{p.sex ? ` · ${p.sex === 'female' ? 'F' : 'M'}` : ''}{p.grade ? ` · ${p.grade}` : ''}</span>
              </label>
            </li>
          ))}
        </ul>
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          Save squad ({picked.size})
        </Button>
      </div>
    </Sheet>
  );
}

export default function OrgPage() {
  const { id = '' } = useParams();
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [view, setView] = useState<OrgView | null>(null);
  const [params, setParams] = useSearchParams();
  // Kept in the address, so the workspace's bottom bar and this page always agree.
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'home';
  const setTab = (t: Tab) => {
    params.set('tab', t);
    setParams(params, { replace: true });
  };
  const [circleSport, setCircleSport] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sports, setSports] = useState<Sport[]>([]);
  const [uploading, setUploading] = useState(false);
  const [newTeam, setNewTeam] = useState(false);
  const [teamName, setTeamName] = useState('');
  const [teamSports, setTeamSports] = useState<string[]>([]);
  const [teamCategory, setTeamCategory] = useState('');
  const [squadFor, setSquadFor] = useState<OrgTeam | null>(null);
  const [link, setLink] = useState<{ url: string; label: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [inviteRole, setInviteRole] = useState<StaffRole>('coach');
  const [busy, setBusy] = useState(false);
  const [joinTeam, setJoinTeam] = useState('');
  const [groups, setGroups] = useState<api.GroupsView | null>(null);
  const [teamGroup, setTeamGroup] = useState('');
  const [youthAgreed, setYouthAgreed] = useState(false);

  const load = useCallback(() => {
    if (!token) return;
    api.fetchOrg(token, id).then(setView).catch((e: Error) => setError(e.message));
    api.fetchGroups(token, id).then(setGroups).catch(() => setGroups(null));
  }, [token, id]);
  useEffect(load, [load]);
  useDataChanged(load);
  useEffect(() => {
    fetchSports().then(setSports).catch(() => setSports([]));
  }, []);

  // The + button's shortcuts arrive as ?do=new-team or ?do=upload.
  const wanted = params.get('do');
  useEffect(() => {
    if (!view || (wanted !== 'new-team' && wanted !== 'upload')) return;
    if (wanted === 'new-team') {
      setError(null);
      setNewTeam(true);
    } else setUploading(true);
    params.delete('do');
    setParams(params, { replace: true });
  }, [view, wanted, params, setParams]);

  const nameOf = useMemo(() => new Map((view?.players ?? []).map((p) => [p.playerId, p.name])), [view]);
  const staffName = useMemo(() => new Map((view?.staff ?? []).map((s) => [s.userId, s.name])), [view]);
  const canRoster = view?.role === 'director' || view?.role === 'admin';
  const canTeams = view?.role === 'director' || view?.role === 'coach' || view?.role === 'lead';

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  if (!view) {
    return (
      <div className="mx-auto max-w-3xl px-4 pt-4">
        {error ? <ErrorNote>{error}</ErrorNote> : <PageSkeleton />}
      </div>
    );
  }

  const unclaimed = view.players.filter((p) => p.guardians === 0 && p.age != null && p.age < 18).length;
  const isClub = view.org.kind === 'club' || view.org.kind === 'academy';
  const youthTeam = view.org.kind === 'school' || UNDER_18_NAME.test(`${teamName} ${teamCategory}`);
  const education = api.isEducation(view.org.kind);
  // Colleges and universities: students join as adults, and clubs have a captain and a staff patron.
  const higher = view.org.kind === 'college' || view.org.kind === 'university';
  const pending = view.org.review_status === 'pending';
  const approved = view.org.review_status === 'approved';
  // Clubs and academies start with adults while Chabuka checks them; schools wait.
  const canStart = approved || (isClub && pending);
  const steps = [
    { done: view.teams.length > 0, title: 'Add your teams', body: isClub ? 'One for each side you run: Men, Ladies, Veterans…' : 'One for each sport and age group you enter, for example U14 Girls Netball.', go: canStart ? () => { setTab('teams'); setNewTeam(true); } : undefined, hide: !canTeams },
    { done: view.staff.length > 1, title: 'Invite your coaches', body: 'They run teams, line-ups and results.', go: () => setTab('staff'), hide: view.role !== 'director' },
    ...(isClub || higher
      ? [{ done: view.players.length > 0, title: higher ? 'Get your students in' : 'Get your players in', body: `Share your join link in their WhatsApp group. Adults join straight in.`, go: approved || isClub ? () => setTab('players') : undefined }]
      : [
          { done: (groups?.sets.length ?? 0) > 0, title: 'Add your houses or classes', body: 'So teams and points can be for one of them.', go: () => setTab('groups') },
          // Pupil names are only asked for where Chabuka may hold them.
          ...(groups?.childrenAllowed ? [{ done: view.players.length > 0, title: 'Add your pupils', body: 'Upload your roster from a spreadsheet. Each pupil gets a link for their parent.', go: approved ? () => { setTab('players'); if (canRoster) setUploading(true); } : undefined }] : []),
        ]),
    { done: approved, title: 'Chabuka checks your organisation', body: isClub ? 'Usually within a day. Then under-18 teams, pupil rosters and parent links open.' : 'Usually within a day. Then rosters, parent links and teams open.', go: undefined },
  ];
  const mySteps = steps.filter((st) => !('hide' in st && st.hide));
  const showSteps = (view.role === 'director' || view.role === 'admin') && view.org.review_status !== 'rejected' && mySteps.some((st) => !st.done);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 pb-24 pt-4">
      <PageHeader title={view.org.name} sub={`${api.ORG_KIND_LABEL[view.org.kind]}${view.org.area ? ` · ${view.org.area}` : ''} · you are ${api.ROLE_LABEL[view.role].toLowerCase()}`} back="/orgs" />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {pending ? (
        <Card className="p-4">
          <p className="text-[14px]">
            <strong>Chabuka is checking {view.org.name}.</strong> Usually within a day.{' '}
            {isClub
              ? 'Until then you can add adult teams and players, and invite coaches. Under-18 teams, pupil rosters and parent links open once it is checked.'
              : 'You can invite staff now. Rosters, parent links and teams open once it is checked.'}
          </p>
        </Card>
      ) : null}
      {showSteps && tab === 'home' ? (
        <Card className="flex flex-col gap-1 p-4">
          <strong className="text-[16px]">Getting started</strong>
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {mySteps.map((st, i) => (
              <li key={st.title} className="flex items-start gap-3">
                <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-bold ${st.done ? 'bg-brand text-on-brand' : 'bg-surface-2 text-muted'}`}>{st.done ? <Check size={14} aria-label="Done" /> : i + 1}</span>
                <span className="min-w-0 flex-1">
                  <strong className={`block text-[14px] ${st.done ? 'text-muted line-through' : ''}`}>{st.title}</strong>
                  {!st.done ? <span className="block text-[13px] text-muted">{st.body}</span> : null}
                </span>
                {!st.done && st.go ? <Button size="sm" onClick={st.go}>Go</Button> : null}
              </li>
            ))}
          </ol>
        </Card>
      ) : null}
      {view.org.review_status === 'rejected' ? (
        <Card>
          <p className="text-[14px]"><strong>Chabuka did not approve this organisation.</strong> {view.org.review_note ?? ''}</p>
        </Card>
      ) : null}
      <Segmented<Tab>
        className="hidden lg:flex"
        label="Sections"
        options={
          education
            ? [
                { value: 'home', label: 'Home' },
                { value: 'sports', label: 'Our sports' },
                { value: 'calendar', label: 'Calendar' },
                { value: 'grounds', label: 'Grounds' },
                { value: 'more', label: 'More' },
              ]
            : [
                { value: 'home', label: 'Home' },
                { value: 'events', label: 'Activities' },
                { value: 'teams', label: `Teams (${view.teams.length})` },
                { value: 'more', label: 'More' },
              ]
        }
        value={
          INNER.includes(tab) || (education && (tab === 'events' || tab === 'teams')) ? 'more' : tab === 'timetable' || tab === 'duties' ? 'calendar' : tab
        }
        onChange={setTab}
      />

      {(tab === 'home' || tab === 'more') && token && ['school', 'college', 'university'].includes(view.org.kind) ? <FeeCard token={token} orgId={view.org.id} /> : null}
      {tab === 'home' && token ? <OrgHome token={token} orgId={view.org.id} /> : null}
      {tab === 'home' ? <WaitAppHere kind="org" id={view.org.id} /> : null}
      {INNER.includes(tab) || (education && (tab === 'events' || tab === 'teams')) ? (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setTab('more')}>Back to More</Button>
      ) : null}
      {tab === 'timetable' || tab === 'duties' ? (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setTab('calendar')}>Back to Calendar</Button>
      ) : null}
      {tab === 'sports' ? <OurSports view={view} groups={groups} sports={sports} onTeams={() => setTab('teams')} /> : null}
      {tab === 'calendar' && token ? <SchoolCalendar token={token} orgId={view.org.id} onOpen={setTab} /> : null}
      {tab === 'timetable' && token ? <Timetable token={token} orgId={view.org.id} /> : null}
      {tab === 'duties' && token ? <Duties token={token} orgId={view.org.id} /> : null}
      {tab === 'awards' && token ? <Awards token={token} view={view} /> : null}
      {tab === 'grounds' && token ? <Grounds token={token} orgId={view.org.id} isSchool={view.org.kind === 'school'} /> : null}
      {tab === 'former-students' && token && canRoster ? <FormerStudentsList token={token} orgId={view.org.id} /> : null}
      {tab === 'more' && token && (view.role === 'director' || view.role === 'admin') ? <TicketAccountCard token={token} kind="org" id={view.org.id} name={view.org.name} /> : null}
      {tab === 'more' ? (
        <Card>
          {education ? (
            <>
              <ListRow onClick={() => setTab('teams')} title={higher ? 'Teams and clubs' : 'Teams'} sub={`${view.teams.length}`} chevron />
              <ListRow onClick={() => setTab('events')} title="Sports days and activities" sub="Events, points and results" chevron />
              <ListRow onClick={() => setTab('awards')} title="Awards" sub="Players and teams" chevron />
              {canRoster ? <ListRow onClick={() => setTab('former-students')} title="Former students" sub="Who asks to be listed" chevron /> : null}
            </>
          ) : null}
          {isClub || higher || groups?.childrenAllowed || view.players.length ? <ListRow onClick={() => setTab('players')} title={isClub ? 'Players' : higher ? 'Students' : 'Pupils'} sub={`${view.players.length} on the roster`} chevron /> : null}
          <ListRow onClick={() => setTab('groups')} title={isClub ? 'Groups' : higher ? 'Hostels and faculties' : 'Houses and classes'} sub={groups?.sets.map((g) => g.name).join(', ') || 'None yet'} chevron />
          <ListRow onClick={() => setTab('staff')} title="Staff" sub={`${view.staff.length}`} chevron />
          {view.role === 'director' || view.role === 'admin' ? (
            <Link to={`/money/org/${view.org.id}`} className="block text-ink no-underline">
              <ListRow title="Money" sub={view.org.kind === 'school' ? 'School fees for sport and fundraisers' : 'Membership fees and fundraisers'} chevron />
            </Link>
          ) : null}
          <ListRow to={`/o/${view.org.id}`} title="Public page" sub="What others see" />
          {canRoster ? <ListRow to={`/orgs/${view.org.id}/setup`} title="Set-up" sub="Your role, sports, groups and staff" /> : null}
        </Card>
      ) : null}
      {tab === 'groups' && token && groups ? <OrgGroups token={token} orgId={view.org.id} view={groups} players={view.players.filter((p) => p.status !== 'left')} onChanged={load} /> : null}

      {tab === 'events' && token ? <OrgActivities token={token} orgId={view.org.id} canManage={view.role === 'director' || view.role === 'admin'} /> : null}
      {tab === 'events' && token ? <OrgEventsPanel token={token} view={view} onChanged={load} /> : null}

      {tab === 'players' && view.joinRequests?.length ? (
        <Section title={`Asking to join (${view.joinRequests.length})`}>
          <ul className="flex flex-col divide-y divide-line">
            {view.joinRequests.map((r) => (
              <li key={r.userId} className="flex flex-wrap items-center gap-2 py-2 text-[14px]">
                <strong className="min-w-0 flex-1">{r.name}</strong>
                {canRoster ? (
                  <>
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => api.decideOrgJoin(token, { orgId: view.org.id, userId: r.userId, approve: true }))}>Let in</Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.decideOrgJoin(token, { orgId: view.org.id, userId: r.userId, approve: false }))}>Decline</Button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {tab === 'players' && (isClub || (higher && approved)) && canRoster && view.org.review_status !== 'rejected' ? (
        <Section title="Join link">
          <p className="mb-3 text-[14px] text-muted">
            One link for your {higher ? 'students' : 'players'}&apos; WhatsApp group. Adults who open it sign up and join {view.org.name} straight away{joinTeam ? ', and the team you picked' : ''}. Under-18s are added by you, with a parent link.
          </p>
          {view.teams.length ? (
            <div className="mb-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Straight into a team">
              <Chip on={!joinTeam} onClick={() => setJoinTeam('')}>Whole club</Chip>
              {view.teams.map((t) => (
                <Chip key={t.id} on={joinTeam === t.id} onClick={() => setJoinTeam(t.id)}>{t.name}</Chip>
              ))}
            </div>
          ) : null}
          <LinkShare
            deps={`${view.org.id}:${joinTeam}`}
            load={() => groupInviteLinkAction({ orgId: view.org.id, ...(joinTeam ? { orgTeamId: joinTeam } : {}) }, token)}
          />
        </Section>
      ) : null}

      {tab === 'players' && token && canRoster && !isClub && approved && !view.awaitingCheck ? (
        <ParentConsent token={token} orgId={view.org.id} isDirector={view.role === 'director'} groups={groups?.sets.flatMap((s) => s.groups.map((g) => ({ id: g.id, name: g.name }))) ?? []} onChanged={load} />
      ) : null}

      {tab === 'players' ? (
        <>
        {view.awaitingCheck ? <p className="m-0 rounded-xl border border-line px-3.5 py-2.5 text-[14px]">Children show here once your director confirms you have been checked.</p> : null}
        <Section title="Roster" action={canRoster && (approved || (isClub && canStart)) ? <Button size="sm" icon={<Upload size={15} />} onClick={() => setUploading(true)}>Upload</Button> : undefined}>
          {unclaimed > 0 ? <p className="mb-3 text-[14px] text-muted">{unclaimed} {unclaimed === 1 ? 'pupil has' : 'pupils have'} no parent or guardian linked yet. Send each family their link.</p> : null}
          {view.players.length === 0 ? (
            <EmptyState title="No players yet" body={isClub ? 'Share the join link above, or upload a roster from a spreadsheet.' : !approved ? 'Rosters open once Chabuka has checked your organisation.' : canRoster ? 'Upload your roster from a spreadsheet.' : 'Your director or admin uploads the roster.'} />
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {view.players.map((p) => (
                <li key={p.playerId} className="flex flex-wrap items-center gap-2 py-2 text-[14px]">
                  <span className="min-w-0 flex-1">
                    <strong>{p.name}</strong>
                    <span className="text-muted"> · {p.age != null ? `${p.age}` : '?'}{p.sex ? ` · ${p.sex === 'female' ? 'F' : 'M'}` : ''}{p.grade ? ` · ${p.grade}` : ''}{p.status === 'left' ? ' · left' : ''}</span>
                  </span>
                  {(p.guardians ?? 0) > 0 ? (
                    <Badge tone="brand">Parent linked</Badge>
                  ) : p.claimUrl ? (
                    <Button size="sm" variant="ghost" icon={<Copy size={14} />} onClick={() => copy(p.claimUrl!, () => setCopied(p.playerId))}>
                      {copied === p.playerId ? 'Copied' : 'Parent link'}
                    </Button>
                  ) : canRoster && p.age != null && p.age < 18 ? (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.renewClaim(token, view.org.id, p.playerId))}>
                      New parent link
                    </Button>
                  ) : null}
                  {canRoster ? (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.updateMember(token, { orgId: view.org.id, playerId: p.playerId, status: p.status === 'left' ? 'active' : 'left' }))}>
                      {p.status === 'left' ? 'Back on roster' : 'Mark as left'}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Section>
        </>
      ) : null}

      {tab === 'teams' ? (
        <Section title="Official circles">
          <p className="mb-3 text-[14px] text-muted">
            One circle per sport: the community around your teams. Your teams in that sport are in it, and members who play it join. To take part in wider circles, such as a city league&apos;s, each team uses &quot;Join as a team&quot; on that circle.
          </p>
          {(view.circles ?? []).length ? (
            <ul className="mb-3 flex flex-col gap-1">
              {(view.circles ?? []).map((c) => (
                <li key={c.id} className="text-[14px]">
                  <Link to={`/circles/${c.id}`} className="font-semibold">{c.name}</Link> <span className="text-muted">· {c.sport}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {canRoster && canStart ? (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Start a circle for">
                <select className={fieldCls} value={circleSport} onChange={(e) => setCircleSport(e.target.value)}>
                  <option value="" disabled>Pick the sport</option>
                  {sports.filter((s) => !(view.circles ?? []).some((c) => c.sportId === s.id)).map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </Field>
              <Button variant="primary" disabled={busy || !circleSport} onClick={() => void run(async () => { await api.createOrgCircle(token, { orgId: view.org.id, sportId: circleSport }); setCircleSport(''); })}>
                Start circle
              </Button>
            </div>
          ) : null}
        </Section>
      ) : null}

      {tab === 'teams' ? (
        <>
        {token && (view.role === 'director' || view.role === 'admin') ? <OrgTeamRequests token={token} orgId={view.org.id} onChanged={load} /> : null}
        {token && (view.role === 'director' || view.role === 'admin') ? <OrgPlaces token={token} orgId={view.org.id} version={view.teams.length} /> : null}
        <Section title="Teams" action={canTeams && canStart ? <Button size="sm" icon={<Plus size={15} />} onClick={() => { setError(null); setNewTeam(true); }}>New team</Button> : undefined}>
          {view.teams.length === 0 ? <EmptyState title="No teams yet" body={canStart ? 'Make a team for each discipline and category you enter, for example U14 Girls Netball.' : 'Teams open once Chabuka has checked your organisation.'} /> : null}
          <div className="flex flex-col gap-3">
            {view.teams.map((t) => (
              <Card key={t.id} className="p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <Link to={`/teams/${t.id}`} className="min-w-0 flex-1 text-ink no-underline">
                    <strong className="text-[16px]">{t.name} &rsaquo;</strong>
                    <p className="text-[13px] text-muted">{t.sport}{t.category ? ` · ${t.category}` : ''} · {t.squad.length} in squad</p>
                    {t.coaches.length ? <p className="text-[13px] text-muted">Coaches: {t.coaches.map((c) => staffName.get(c) ?? 'Staff').join(', ')}</p> : null}
                  </Link>
                  {canTeams ? <Button size="sm" onClick={() => setSquadFor(t)}>Squad</Button> : null}
                </div>
                {t.squad.length ? <p className="mt-2 text-[13px]">{t.squad.map((s) => nameOf.get(s) ?? '').filter(Boolean).join(', ')}</p> : null}
                {higher && (canRoster || canTeams) ? (
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <Field label="Student captain">
                      <select className={fieldCls} value={t.captainId ?? ''} disabled={busy} onChange={(e) => void run(() => api.setClubCaptain(token, t.id, e.target.value || null))}>
                        <option value="">None</option>
                        {t.squad.map((s) => <option key={s} value={s}>{nameOf.get(s) ?? 'Student'}</option>)}
                      </select>
                    </Field>
                    {canRoster ? (
                      <Field label="Staff patron">
                        <select className={fieldCls} value={t.patronId ?? ''} disabled={busy} onChange={(e) => void run(() => api.setPatron(token, view.org.id, t.id, e.target.value || null))}>
                          <option value="">None</option>
                          {view.staff.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
                        </select>
                      </Field>
                    ) : null}
                  </div>
                ) : null}
                {canTeams ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {view.staff.filter((s) => !t.coaches.includes(s.userId)).map((s) => (
                      <Chip key={s.userId} onClick={() => void run(() => api.addTeamCoach(token, t.id, s.userId))}>
                        + {s.name} as coach
                      </Chip>
                    ))}
                  </div>
                ) : null}
              </Card>
            ))}
          </div>
        </Section>
        </>
      ) : null}

      {tab === 'staff' ? (
        <Section title="Staff">
          <ul className="mb-4 flex flex-col divide-y divide-line">
            {view.staff.map((s) => (
              <li key={s.userId} className="flex items-center justify-between gap-2 py-2 text-[14px]">
                <span className="min-w-0">
                  <strong>{s.name}</strong>{' '}
                  <span className="text-muted">· {api.ROLE_LABEL[s.role]}{s.role === 'lead' ? `: ${sports.filter((sp) => s.sportIds?.includes(sp.id)).map((sp) => sp.name).join(', ')}` : ''}</span>
                  {view.role === 'director' && (s.role === 'coach' || s.role === 'lead') ? (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-[13px] font-semibold">Sports they lead</summary>
                      <span className="mt-1 flex flex-wrap gap-1.5">
                        {sports.map((sp) => {
                          const on = !!s.sportIds?.includes(sp.id);
                          return (
                            <Chip key={sp.id} on={on} onClick={() => void run(() => api.setSportLead(token, view.org.id, s.userId, on ? (s.sportIds ?? []).filter((x) => x !== sp.id) : [...(s.sportIds ?? []), sp.id]))}>
                              {sp.name}
                            </Chip>
                          );
                        })}
                      </span>
                    </details>
                  ) : null}
                  {['school', 'academy', 'club'].includes(view.org.kind) && s.role !== 'director' && !s.checked ? (
                    <span className="mt-1 flex flex-wrap items-center gap-2 text-[13px]">
                      Not confirmed as checked, so sees no children.
                      {view.role === 'director' ? (
                        <ConfirmButton size="sm" disabled={busy} question={`Have you checked ${s.name}'s identity and suitability to work with children? Your name and today's date are recorded.`} confirmLabel="Yes, checked" onConfirm={() => void run(() => declareStaffChecked(token, view.org.id, s.userId))}>
                          Confirm checked
                        </ConfirmButton>
                      ) : null}
                    </span>
                  ) : null}
                </span>
                {view.role === 'director' ? (
                  <span className="flex gap-1">
                    {s.role !== 'director' ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`Make ${s.name} the director? You will become an admin.`)) void run(() => api.transferDirector(token, view.org.id, s.userId));
                        }}
                      >
                        Make director
                      </Button>
                    ) : null}
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.removeStaff(token, view.org.id, s.userId))}>
                      Remove
                    </Button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {view.role === 'director' ? (
            <div className="flex flex-col gap-2">
              <Segmented label="Role" options={[{ value: 'coach', label: 'Coach' }, { value: 'admin', label: 'Admin' }, { value: 'director', label: 'Director' }]} value={inviteRole} onChange={setInviteRole} />
              <p className="text-[13px] text-muted">
                Coach: teams and squads. Admin: roster and parent links. Director: everything, including staff.
              </p>
              <Button
                size="sm"
                icon={<UserPlus size={15} />}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const r = await api.inviteStaff(token, view.org.id, inviteRole);
                    setLink({ url: r.url, label: `Send this to the new ${api.ROLE_LABEL[inviteRole].toLowerCase()}. It works once, for 14 days.` });
                  })
                }
              >
                Make an invite link
              </Button>
              {link ? (
                <div className="rounded-xl border border-line bg-surface-2 p-3 text-[13px]">
                  <p className="mb-1 text-muted">{link.label}</p>
                  <p className="break-all">{link.url}</p>
                  <Button size="sm" className="mt-2" icon={<Copy size={14} />} onClick={() => copy(link.url, () => setCopied('staff'))}>
                    {copied === 'staff' ? 'Copied' : 'Copy link'}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </Section>
      ) : null}

      <Sheet open={uploading} onClose={() => setUploading(false)} title="Upload the roster" wide>
        <RosterUpload token={token} orgId={view.org.id} onDone={load} />
      </Sheet>

      <Sheet open={newTeam} onClose={() => setNewTeam(false)} title="New team">
        <div className="flex flex-col gap-3">
          <Field label="Team name">
            <input className={fieldCls} value={teamName} onChange={(e) => setTeamName(e.target.value)} placeholder={approved ? `${view.org.name} U14 Girls` : `${view.org.name} Men`} />
          </Field>
          <SportChips sports={sports} value={teamSports} onChange={setTeamSports} label="Sports (a team for each one you pick)" />
          <Field label="Category (optional)" hint={approved ? 'Whatever you call it: U14 Girls, Under-16 Boys, First XI…' : 'Adult teams only until Chabuka has checked your club: Men, Ladies, First XI, Veterans…'}>
            <input className={fieldCls} value={teamCategory} onChange={(e) => setTeamCategory(e.target.value)} maxLength={60} />
          </Field>
          {groups?.sets.length ? (
            <Field label="For one house or class (optional)">
              <select className={fieldCls} value={teamGroup} onChange={(e) => setTeamGroup(e.target.value)}>
                <option value="">The whole {isClub ? 'club' : view.org.kind === 'school' ? 'school' : view.org.kind}</option>
                {groups.sets.map((set) => (
                  <optgroup key={set.id} label={set.name}>
                    {set.groups.map((g) => (
                      <option key={g.id} value={g.id}>{g.name}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
          ) : null}
          {youthTeam ? <YouthSafetyIntro kind={view.org.kind === 'school' ? 'school' : 'team'} agreed={youthAgreed} onAgree={setYouthAgreed} /> : null}
          <ErrorNote>{error}</ErrorNote>
          <Button
            variant="primary"
            disabled={busy || teamName.trim().length < 2 || !teamSports.length || (youthTeam && !youthAgreed)}
            onClick={() =>
              void run(async () => {
                for (const sportId of teamSports) {
                  const sport = sports.find((x) => x.id === sportId)?.name ?? '';
                  const name = teamSports.length > 1 ? `${teamName.trim()} ${sport.charAt(0).toUpperCase()}${sport.slice(1)}` : teamName;
                  await api.createOrgTeam(token, { orgId: view.org.id, name, sportId, categoryLabel: teamCategory || undefined, groupId: teamGroup || undefined });
                  // Kept off the list as it is made, so a retry after a failure does not make it twice.
                  setTeamSports((left) => left.filter((x) => x !== sportId));
                }
                setTeamGroup('');
                setNewTeam(false);
                setTeamName('');
                setTeamCategory('');
              })
            }
          >
            {teamSports.length > 1 ? `Create ${teamSports.length} teams` : 'Create team'}
          </Button>
        </div>
      </Sheet>

      {squadFor ? <SquadSheet team={squadFor} view={view} token={token} onClose={() => setSquadFor(null)} onChanged={load} /> : null}
    </div>
  );
}

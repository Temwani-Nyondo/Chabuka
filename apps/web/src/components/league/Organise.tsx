import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { MessageCircle } from 'lucide-react';
import { gameLinesFromRows, scoreUnit, standingsProfile, LEAGUE_ROLE_LABELS, namesFromRows, parseGames, parseTeamList, instantIn } from '@chabuka/shared';
import type { LeagueRole } from '@chabuka/shared';
import * as api from '../../lib/leagues';
import type { LeagueDesk, LeagueView } from '../../lib/leagues';
import { Field, fieldCls, ImageField } from '../CompetitionForms';
import BringSeason from './BringSeason';
import FileUpload, { appendLines } from '../FileUpload';
import { Badge, Button, Card, ErrorNote, ListRow, Section, Segmented, Sheet, RowsSkeleton } from '../ui';
import { myZone } from '../../lib/place';
import MatchSetup from '../tie/MatchSetup';
import PointsForm from '../tie/PointsForm';
import { answerMove } from '../../lib/ties';
import { fetchFees, payFee, type FeeStatus } from '../../lib/fees';
import { isNativeApp } from '../../native/platform';

// The organisers' tools for one season, shown inside the league's own tabs: what is waiting and who runs it on Home,
// making and adding games on Fixtures, teams and their claim links on Teams.

type Act = (work: () => Promise<unknown>, done: string) => Promise<boolean>;
type Panel = 'bring' | 'add-team' | 'paste' | 'totals' | 'points' | 'leave' | 'next' | 'close' | 'squads' | 'edit' | 'match' | 'table-points' | null;

export type OrganisePart = 'home' | 'fixtures' | 'teams';

export default function Organise({ part, view, token, divisionId, onChanged }: { part: OrganisePart; view: LeagueView; token: string; divisionId: string; onChanged: () => void }) {
  const leagueId = view.league.id;
  const [desk, setDesk] = useState<LeagueDesk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  // The + button's shortcuts arrive as ?do=add-team or ?do=paste.
  const [params, setParams] = useSearchParams();
  const wanted = params.get('do');
  useEffect(() => {
    if (wanted !== 'add-team' && wanted !== 'paste') return;
    setPanel(wanted);
    params.delete('do');
    setParams(params, { replace: true });
  }, [wanted, params, setParams]);

  const load = useCallback(() => {
    api.fetchDesk(token, leagueId, view.seasonId).then(setDesk).catch((e: Error) => setError(e.message));
  }, [token, leagueId, view.seasonId]);
  useEffect(load, [load]);

  const act: Act = async (work, done) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await work();
      setNotice(done);
      setPanel(null);
      load();
      onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  // Yearly fees, once switched on: who is due, and one payment for those nobody has claimed.
  const [fees, setFees] = useState<FeeStatus | null>(null);
  const teamIds = desk?.teams.filter((t) => !t.left).map((t) => t.teamId).join(',') ?? '';
  useEffect(() => {
    if (part !== 'teams' || !teamIds) return;
    fetchFees(token, teamIds.split(',').slice(0, 100)).then(setFees).catch(() => undefined);
  }, [token, part, teamIds]);

  if (!desk) return <ErrorNote>{error}</ErrorNote>;
  const division = desk.divisions.find((d) => d.id === divisionId);
  const season = view.seasons.find((s) => s.id === view.seasonId);
  const teams = desk.teams.filter((t) => t.competitionId === divisionId);
  const organiser = desk.role === 'organiser';
  const unclaimed = teams.filter((t) => !t.claimed && !t.left);
  const feeOf = new Map((fees?.on ? fees.teams : []).map((f) => [f.teamId, f]));
  const dueUnclaimed = unclaimed.filter((t) => feeOf.get(t.teamId)?.state === 'listed').map((t) => t.teamId);
  const feeWord = (teamId: string) => {
    const f = feeOf.get(teamId);
    return !f || f.state === 'off' || f.state === 'free' ? null : f.state === 'paid' || f.state === 'grace' ? 'Fee paid' : f.canEnter ? 'Fee not yet paid' : 'Fee due';
  };
  const run = (name: string, body: unknown, done: string) => act(() => api.leagueAction(token, name, body), done);

  return (
    <div className="flex flex-col gap-5">
      {notice ? <p className="m-0 rounded-xl bg-brand-soft px-3 py-2 text-[14px] font-semibold text-brand-text">{notice}</p> : null}
      <ErrorNote>{error}</ErrorNote>

      {part === 'home' || (part === 'teams' && desk.needs.claims.length > 0) ? (
      <Section title="Waiting for you">
        <Card>
          {desk.needs.claims.map((c) => (
            <div key={c.id} className="flex flex-col gap-2 px-3.5 py-3 [&+&]:border-t [&+&]:border-line">
              <span className="text-[14px]">
                <strong>{c.person}</strong> says they run <strong>{c.teamName}</strong>
                {c.message ? <span className="text-muted">: {c.message}</span> : null}
              </span>
              <span className="flex gap-2">
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(() => api.decideClaim(token, c.id, true), `${c.teamName} is theirs.`)}>Approve</Button>
                <Button size="sm" disabled={busy} onClick={() => void act(() => api.decideClaim(token, c.id, false), 'Declined.')}>Decline</Button>
              </span>
            </div>
          ))}
          {part === 'home' ? (
            <>
              {[...desk.needs.toConfirm.map((g) => ({ g, why: 'Score to confirm' })), ...desk.needs.late.map((g) => ({ g, why: 'No result yet' }))].map(({ g, why }) => (
                <ListRow key={g.id} to={`/competitions/${g.competitionId}?tab=fixtures`} title={`${g.home} v ${g.away}`} sub={api.gameTime(g.startsAt, desk.timeZone)} trailing={<Badge tone="hl">{why}</Badge>} />
              ))}
              {desk.needs.moving.map((g) => (
                <div key={g.id} className="flex flex-col gap-2 border-t border-line px-3.5 py-3 first:border-t-0">
                  <span className="text-[14px]">
                    <strong>{g.move!.side === 'home' ? g.home : g.away}</strong> asked {g.move!.side === 'home' ? g.away : g.home} to play on <strong>{api.gameTime(g.move!.startsAt, desk.timeZone)}</strong>
                    <span className="block text-[13px] text-muted">Now: {api.gameTime(g.startsAt, desk.timeZone)}</span>
                  </span>
                  <span className="flex gap-2">
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(() => answerMove(token, g.id, true), 'Moved. Both teams have been told.')}>Move it</Button>
                    <Button size="sm" disabled={busy} onClick={() => void act(() => answerMove(token, g.id, false), 'It stays where it is.')}>Say no</Button>
                  </span>
                </div>
              ))}
              {desk.needs.undated ? <ListRow to={`/competitions/${divisionId}?tab=fixtures`} title={`${desk.needs.undated} games have no date`} /> : null}
              {!desk.needs.claims.length && !desk.needs.toConfirm.length && !desk.needs.late.length && !desk.needs.moving.length && !desk.needs.undated ? <ListRow title="Nothing waiting" /> : null}
            </>
          ) : null}
        </Card>
      </Section>
      ) : null}

      {part === 'home' && desk.next.length ? (
        <Section title="Coming up">
          <Card>
            {desk.next.map((g) => (
              <ListRow key={g.id} to={`/match/fixture/${g.id}`} title={`${g.home} v ${g.away}`} sub={[api.gameTime(g.startsAt, desk.timeZone), g.venue].filter(Boolean).join(' · ')} />
            ))}
          </Card>
        </Section>
      ) : null}

      {part === 'fixtures' && organiser && division && season?.status === 'open' ? (
        <Section title="Games and results">
          {division.games === 0 && !division.totalsEntered ? (
            <p className="m-0 text-[14px] text-muted">Starting fresh? Make the fixtures. Already part-way? Paste what has been played, or enter the table as it stands.</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {!division.totalsEntered ? (
              <Button variant={division.games === 0 ? 'primary' : 'secondary'} disabled={busy || teams.length < 2} onClick={() => void run('fill-fixtures', { competitionId: divisionId }, 'Fixtures are ready.')}>
                {division.games === 0 ? 'Make the fixtures' : 'Make any missing games'}
              </Button>
            ) : null}
            <Button onClick={() => setPanel('paste')}>Paste or upload results</Button>
            <Button onClick={() => setPanel('bring')}>Bring a season over</Button>
            <Button onClick={() => setPanel('totals')}>Enter the current table</Button>
            <Link to={`/competitions/${divisionId}?tab=fixtures`} className="btn">Dates and scores</Link>
          </div>
        </Section>
      ) : null}

      {part === 'teams' && organiser ? (
        <Section title="Teams" count={teams.length}>
          {unclaimed.length ? <p className="m-0 text-[14px] text-muted">{unclaimed.length} not claimed yet. Send each captain their link.</p> : null}
          {dueUnclaimed.length && !isNativeApp() ? (
            <Button className="self-start" onClick={() => void payFee(token, { teamIds: dueUnclaimed.slice(0, 40) }).catch(() => undefined)}>
              Pay the yearly fee for {dueUnclaimed.length} unclaimed
            </Button>
          ) : null}
          <Card>
            {teams.map((t) => (
              <ListRow
                key={t.teamId}
                title={t.name}
                sub={t.left ? 'Left the league' : [t.claimed ? 'Claimed' : 'Not claimed', feeWord(t.teamId)].filter(Boolean).join(' · ')}
                trailing={
                  t.claimUrl && !t.left ? (
                    <a className="btn" href={api.whatsappShare(`${t.name} is in ${view.league.name} on Chabuka. Captain, take over your team here: ${t.claimUrl}`)} target="_blank" rel="noreferrer">
                      <MessageCircle size={15} /> Send link
                    </a>
                  ) : null
                }
              />
            ))}
          </Card>
          {season?.status === 'open' ? (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setPanel('add-team')}>Add a team</Button>
              <Button onClick={() => setPanel('leave')}>A team is leaving</Button>
              <Button onClick={() => setPanel('points')}>Add or take points</Button>
              <Button onClick={() => setPanel('squads')}>Squad rules</Button>
            </div>
          ) : null}
        </Section>
      ) : null}

      {part === 'home' && organiser ? (
        <Section title="Running it">
          <Card>
            {desk.people.map((p) => (
              <ListRow
                key={p.userId}
                title={p.you ? `${p.name} (you)` : p.name}
                sub={LEAGUE_ROLE_LABELS[p.role]}
                trailing={
                  desk.people.length > 1 ? (
                    <Button size="sm" disabled={busy} onClick={() => window.confirm(p.you ? 'Stop running this league?' : `Remove ${p.name}?`) && void run('remove-person', { leagueId, userId: p.userId }, 'Removed.')}>
                      {p.you ? 'Leave' : 'Remove'}
                    </Button>
                  ) : null
                }
              />
            ))}
          </Card>
          <div className="flex flex-wrap gap-2">
            {(['scorer', 'organiser'] as LeagueRole[]).map((role) => (
              <Button
                key={role}
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const { text } = await api.leagueAction<{ text: string }>(token, 'invite', { leagueId, role });
                    window.open(api.whatsappShare(text), '_blank', 'noreferrer');
                  }, 'Invite ready to send.')
                }
              >
                Invite {role === 'scorer' ? 'a scorer' : 'an organiser'}
              </Button>
            ))}
            <Button onClick={() => setPanel('edit')}>Edit league details</Button>
            {division && season?.status === 'open' ? <Button onClick={() => setPanel('match')}>How a match works</Button> : null}
            {division && season?.status === 'open' ? <Button onClick={() => setPanel('table-points')}>Points for the table</Button> : null}
            {season?.status === 'open' ? <Button onClick={() => setPanel('close')}>Close this season</Button> : null}
            {season ? <Button onClick={() => setPanel('next')}>Start the next season</Button> : null}
          </div>
        </Section>
      ) : null}

      <Sheet open={panel === 'add-team'} onClose={() => setPanel(null)} title="Add teams">
        <AddTeam
          busy={busy}
          error={error}
          onAdd={(names) =>
            void act(async () => {
              for (const [i, name] of names.entries()) {
                try {
                  await api.leagueAction(token, 'add-team', { competitionId: divisionId, name });
                } catch (e) {
                  load();
                  onChanged();
                  throw new Error(`${i} of ${names.length} added. ${name}: ${e instanceof Error ? e.message : 'could not be added.'}`);
                }
              }
            }, names.length === 1 ? `${names[0]} is in.` : `${names.length} teams are in.`)
          }
        />
      </Sheet>
      <Sheet open={panel === 'paste'} onClose={() => setPanel(null)} title="Fixtures or results" wide>
        <PasteGames zone={desk.timeZone ?? myZone()} teams={teams.map((t) => ({ id: t.teamId, name: t.name }))} busy={busy} onSave={(games) => void run('add-games', { competitionId: divisionId, games }, `${games.length} games saved.`)} />
      </Sheet>
      <Sheet open={panel === 'bring'} onClose={() => setPanel(null)} title="Bring a season over" wide>
        {panel === 'bring' ? (
          <BringSeason
            token={token}
            competitionId={divisionId}
            sportId={view.league.sportId}
            sport={view.league.sport}
            zone={desk.timeZone ?? myZone()}
            here={teams.filter((t) => !t.left).map((t) => ({ id: t.teamId, name: t.name }))}
            onSaved={() => {
              load();
              onChanged();
            }}
          />
        ) : null}
      </Sheet>
      <Sheet open={panel === 'totals'} onClose={() => setPanel(null)} title="The table as it stands" wide>
        <Totals teams={teams.filter((t) => !t.left)} busy={busy} onSave={(rows) => void run('opening-table', { competitionId: divisionId, rows }, 'Table saved. Results from now on add to it.')} />
      </Sheet>
      <Sheet open={panel === 'leave'} onClose={() => setPanel(null)} title="A team is leaving">
        <TeamLeaves walkover={division?.walkover ?? 3} teams={teams.filter((t) => !t.left)} busy={busy} onLeave={(teamId, mode) => void run('leave', { competitionId: divisionId, teamId, mode, walkoverScore: division?.walkover ?? 3 }, 'Done. The other teams have been told.')} />
      </Sheet>
      <Sheet open={panel === 'points'} onClose={() => setPanel(null)} title="Add or take points">
        <Points teams={teams.filter((t) => !t.left)} busy={busy} onSave={(teamId, points, reason) => void run('adjust-points', { competitionId: divisionId, teamId, points, reason }, 'Saved. The reason shows under the table.')} />
      </Sheet>
      <Sheet open={panel === 'edit'} onClose={() => setPanel(null)} title="League details">
        {panel === 'edit' ? <Details league={view.league} busy={busy} error={error} onSave={(body) => void run('update', { leagueId, ...body }, 'Saved.')} /> : null}
      </Sheet>
      <Sheet open={panel === 'match'} onClose={() => setPanel(null)} title="How a match works" wide>
        {division ? <MatchSetup key={`${division.id}:${panel}`} token={token} competitionId={division.id} games={division.ties} rules={division.tieRules} divisions={desk.divisions.length} onSaved={() => void act(async () => undefined, 'Saved. Every match in this season works that way.')} /> : null}
      </Sheet>
      <Sheet open={panel === 'table-points'} onClose={() => setPanel(null)} title="Points for the table">
        {division && panel === 'table-points' ? <PointsForm saved={division.points} unit={scoreUnit({ ties: division.ties, tie_rules: division.tieRules }, standingsProfile(view.league.sport).unit)} divisions={desk.divisions.length} busy={busy} error={error} onSave={(body) => void run('points', { competitionId: divisionId, ...body }, 'Saved. The table has been worked out again.')} /> : null}
      </Sheet>
      <Sheet open={panel === 'squads'} onClose={() => setPanel(null)} title="Squad rules">
        <SquadRules zone={desk.timeZone ?? myZone()} busy={busy} error={error} onSave={(body) => void run('squad-rules', { competitionId: divisionId, ...body }, 'Squad rules saved.')} />
      </Sheet>
      <Sheet open={panel === 'close'} onClose={() => setPanel(null)} title={`Close ${season?.label ?? 'the season'}`}>
        <div className="flex flex-col gap-3">
          <p className="m-0 text-[14px]">The tables become final and the top team is champion. Games with no result are called off and count for nothing.</p>
          <ErrorNote>{error}</ErrorNote>
          <Button variant="primary" disabled={busy} onClick={() => void run('close-season', { seasonId: view.seasonId, unplayed: 'cancel' }, 'Season closed.')}>Close the season</Button>
        </div>
      </Sheet>
      <Sheet open={panel === 'next'} onClose={() => setPanel(null)} title="Start the next season">
        {panel === 'next' && view.seasonId ? <NextSeason token={token} leagueId={leagueId} from={view.seasonId} busy={busy} error={error} onStart={(body) => void run('next-season', body, 'The new season is ready. Pick it at the top.')} /> : null}
      </Sheet>
    </div>
  );
}

function AddTeam({ busy, error, onAdd }: { busy: boolean; error: string | null; onAdd: (names: string[]) => void }) {
  const [text, setText] = useState('');
  const names = parseTeamList(text);
  return (
    <div className="flex flex-col gap-3">
      <Field label="Team names, one per line" hint="If the league has started, their games against everyone are added too.">
        <textarea className={`${fieldCls} h-32 py-2`} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <FileUpload onRows={(rows) => setText((t) => appendLines(t, namesFromRows(rows).join('\n')))} />
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || !names.length} onClick={() => onAdd(names)}>{names.length > 1 ? `Add ${names.length} teams` : 'Add'}</Button>
    </div>
  );
}

type GameRow = { homeTeamId: string; awayTeamId: string; homeScore: number | null; awayScore: number | null; startsAt: string | null };

function PasteGames({ zone, teams, busy, onSave }: { zone: string; teams: { id: string; name: string }[]; busy: boolean; onSave: (games: GameRow[]) => void }) {
  const [text, setText] = useState('');
  const { games, problems } = parseGames(text, teams);
  return (
    <div className="flex flex-col gap-3">
      <Field label="One game per line" hint="For example: 02/11/2026 Matero 2-1 Kabwata, or Matero vs Kabwata 14/12/2026 15:00. A date with no time is saved as 15:00.">
        <textarea className={`${fieldCls} h-48 py-2`} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <FileUpload onRows={(rows) => setText((t) => appendLines(t, gameLinesFromRows(rows)))} />
      {problems.map((p) => (
        <p key={p.line} className="m-0 text-[13px] text-danger">Line {p.line}: {p.reason}</p>
      ))}
      <Button
        variant="primary"
        disabled={busy || games.length === 0 || problems.length > 0}
        onClick={() => onSave(games.map((g) => ({ homeTeamId: g.homeTeamId, awayTeamId: g.awayTeamId, homeScore: g.homeScore, awayScore: g.awayScore, startsAt: g.date ? instantIn(g.date, g.time ?? '15:00', zone).toISOString() : null })))}
      >
        Save {games.length || ''} {games.length === 1 ? 'game' : 'games'}
      </Button>
    </div>
  );
}

const COLUMNS = [['won', 'W'], ['drawn', 'D'], ['lost', 'L'], ['goalsFor', 'For'], ['goalsAgainst', 'Ag.'], ['points', 'Pts']] as const;
type Key = (typeof COLUMNS)[number][0];
type TotalRow = { teamId: string; played: number } & Record<Key, number>;

function Totals({ teams, busy, onSave }: { teams: { teamId: string; name: string }[]; busy: boolean; onSave: (rows: TotalRow[]) => void }) {
  const [cells, setCells] = useState<Record<string, Partial<Record<Key, string>>>>({});
  const num = (teamId: string, k: Key) => Number(cells[teamId]?.[k] ?? 0) || 0;
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-[14px] text-muted">Copy each team's line from your own table. Games played is worked out from wins, draws and losses.</p>
      {teams.map((t) => (
        <div key={t.teamId} className="flex flex-col gap-1">
          <strong className="text-[14px]">{t.name}</strong>
          <div className="grid grid-cols-6 gap-1">
            {COLUMNS.map(([k, label]) => (
              <label key={k} className="flex flex-col text-[11px] text-muted">
                {label}
                <input type="number" inputMode="numeric" className={`${fieldCls} h-10 px-1.5`} value={cells[t.teamId]?.[k] ?? ''} onChange={(e) => setCells((c) => ({ ...c, [t.teamId]: { ...c[t.teamId], [k]: e.target.value } }))} />
              </label>
            ))}
          </div>
        </div>
      ))}
      <Button
        variant="primary"
        disabled={busy || !teams.length}
        onClick={() =>
          onSave(teams.map((t) => ({ teamId: t.teamId, played: num(t.teamId, 'won') + num(t.teamId, 'drawn') + num(t.teamId, 'lost'), won: num(t.teamId, 'won'), drawn: num(t.teamId, 'drawn'), lost: num(t.teamId, 'lost'), goalsFor: num(t.teamId, 'goalsFor'), goalsAgainst: num(t.teamId, 'goalsAgainst'), points: num(t.teamId, 'points') })))
        }
      >
        Save the table
      </Button>
    </div>
  );
}

function TeamSelect({ teams, value, onChange }: { teams: { teamId: string; name: string }[]; value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Team">
      <select className={fieldCls} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Pick a team</option>
        {teams.map((t) => (
          <option key={t.teamId} value={t.teamId}>{t.name}</option>
        ))}
      </select>
    </Field>
  );
}

function TeamLeaves({ teams, walkover, busy, onLeave }: { walkover: number; teams: { teamId: string; name: string }[]; busy: boolean; onLeave: (teamId: string, mode: 'void' | 'walkover') => void }) {
  const [teamId, setTeamId] = useState('');
  return (
    <div className="flex flex-col gap-3">
      <TeamSelect teams={teams} value={teamId} onChange={setTeamId} />
      <Button disabled={busy || !teamId} onClick={() => onLeave(teamId, 'walkover')}>Keep results, give opponents the rest as {walkover}-0 wins</Button>
      <Button disabled={busy || !teamId} onClick={() => onLeave(teamId, 'void')}>Cancel all their results and games</Button>
    </div>
  );
}

function Points({ teams, busy, onSave }: { teams: { teamId: string; name: string }[]; busy: boolean; onSave: (teamId: string, points: number, reason: string) => void }) {
  const [teamId, setTeamId] = useState('');
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  return (
    <div className="flex flex-col gap-3">
      <TeamSelect teams={teams} value={teamId} onChange={setTeamId} />
      <Field label="Points" hint="Use a minus sign to take points away, for example -3.">
        <input type="number" className={fieldCls} value={points} onChange={(e) => setPoints(e.target.value)} />
      </Field>
      <Field label="Reason (everyone sees it)">
        <input className={fieldCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
      </Field>
      <Button variant="primary" disabled={busy || !teamId || !Number(points) || reason.trim().length < 3} onClick={() => onSave(teamId, Number(points), reason.trim())}>Save</Button>
    </div>
  );
}

function NextSeason({ token, leagueId, from, busy, error, onStart }: { token: string; leagueId: string; from: string; busy: boolean; error: string | null; onStart: (body: unknown) => void }) {
  const [move, setMove] = useState(1);
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof api.fetchNextSeason>> | null>(null);
  const [label, setLabel] = useState('');
  const [startsOn, setStartsOn] = useState('');
  const [out, setOut] = useState<string[]>([]);
  useEffect(() => {
    api.fetchNextSeason(token, leagueId, from, move).then(setPlan).catch(() => setPlan(null));
  }, [token, leagueId, from, move]);
  if (!plan) return <RowsSkeleton />;
  return (
    <div className="flex flex-col gap-3">
      <Field label="Season name">
        <input className={fieldCls} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} placeholder="2027/28" />
      </Field>
      <Field label="Starts">
        <input type="date" className={fieldCls} value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
      </Field>
      {plan.divisions.length > 1 ? (
        <Field label="Teams going up and down">
          <input type="number" min={0} max={5} className={fieldCls} value={move} onChange={(e) => setMove(Number(e.target.value) || 0)} />
        </Field>
      ) : null}
      {plan.divisions.map((d) => (
        <div key={d.rank} className="flex flex-col gap-1">
          {d.name ? <strong className="text-[14px]">{d.name}</strong> : null}
          {d.teams.map((t) => (
            <label key={t.teamId} className="flex items-center gap-2 text-[14px]">
              <input type="checkbox" className="h-4 w-4" checked={!out.includes(t.teamId)} onChange={(e) => setOut((c) => (e.target.checked ? c.filter((x) => x !== t.teamId) : [...c, t.teamId]))} />
              <span className="flex-1">{t.name}</span>
              {t.change ? <Badge>{t.change === 'up' ? 'Promoted' : 'Relegated'}</Badge> : null}
            </label>
          ))}
        </div>
      ))}
      <ErrorNote>{error}</ErrorNote>
      <Button
        variant="primary"
        disabled={busy || !label.trim() || !startsOn}
        onClick={() => onStart({ leagueId, fromSeasonId: from, label: label.trim(), startsOn, divisions: plan.divisions.map((d) => ({ name: d.name, rank: d.rank, teamIds: d.teams.map((t) => t.teamId).filter((id) => !out.includes(id)) })) })}
      >
        Start the season
      </Button>
    </div>
  );
}

function SquadRules({ zone, busy, error, onSave }: { zone: string; busy: boolean; error: string | null; onSave: (body: Record<string, unknown>) => void }) {
  const [min, setMin] = useState('');
  const [max, setMax] = useState('');
  const [lock, setLock] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const body: Record<string, unknown> = {};
  if (min) body['minSquad'] = Number(min);
  if (max) body['maxSquad'] = Number(max);
  if (lock) body['squadLockAt'] = instantIn(lock, '23:59', zone).toISOString();
  if (from && to) body['windows'] = [{ from, to }];
  const number = (label: string, value: string, set: (v: string) => void) => (
    <Field label={label}>
      <input type="number" min={1} max={60} className={fieldCls} value={value} onChange={(e) => set(e.target.value)} />
    </Field>
  );
  const date = (label: string, value: string, set: (v: string) => void) => (
    <Field label={label}>
      <input type="date" className={fieldCls} value={value} onChange={(e) => set(e.target.value)} />
    </Field>
  );
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-[14px] text-muted">For this division, this season. Fill in only what you want to change.</p>
      <div className="grid grid-cols-2 gap-2">
        {number('Smallest squad', min, setMin)}
        {number('Largest squad', max, setMax)}
      </div>
      {date('Squads lock after', lock, setLock)}
      <div className="grid grid-cols-2 gap-2">
        {date('Transfer window from', from, setFrom)}
        {date('to', to, setTo)}
      </div>
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || !Object.keys(body).length} onClick={() => onSave(body)}>Save</Button>
    </div>
  );
}

function Details({ league, busy, error, onSave }: { league: LeagueView['league']; busy: boolean; error: string | null; onSave: (body: Record<string, unknown>) => void }) {
  const [name, setName] = useState(league.name);
  const [area, setArea] = useState(league.area ?? '');
  const [description, setDescription] = useState(league.description ?? '');
  const [logo, setLogo] = useState(league.logoUrl);
  const [visibility, setVisibility] = useState(league.visibility);
  return (
    <div className="flex flex-col gap-3">
      <Field label="Name">
        <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
      </Field>
      <ImageField label="Badge" value={logo} folder="competitions" onChange={setLogo} />
      <Field label="Area">
        <input className={fieldCls} value={area} onChange={(e) => setArea(e.target.value)} maxLength={80} />
      </Field>
      <Field label="About">
        <textarea className={`${fieldCls} h-28 py-2`} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
      </Field>
      <Segmented<'public' | 'private'> label="Who can see it" value={visibility} onChange={setVisibility} options={[{ value: 'public', label: 'Anyone can follow' }, { value: 'private', label: 'Only its teams' }]} />
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || name.trim().length < 2} onClick={() => onSave({ name: name.trim(), area: area.trim(), description: description.trim(), logoUrl: logo, visibility })}>Save</Button>
    </div>
  );
}

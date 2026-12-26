import { useDataChanged } from '../lib/dataChanged';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CalendarRange, Plus } from 'lucide-react';
import { COMPETITION_FORMATS, FORMAT_LABELS, formatMoney, instantIn, isoIn } from '@chabuka/shared';
import type { CompetitionFormat, Sport } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { fetchSports } from '../lib/matches';
import { fetchMyOrgs } from '../lib/orgs';
import type { MyOrg } from '../lib/orgs';
import * as api from '../lib/seasons';
import ActivityPanel from '../components/activity/ActivityPanel';
import type { CompetitionRules, SeasonView } from '../lib/seasons';
import { Badge, Button, Card, Chip, EmptyState, ErrorNote, ListRow, PageHeader, Section, Sheet } from '../components/ui';
import { Field, fieldCls } from '../components/CompetitionForms';
import { myZone } from '../lib/place';

// Seasons run by associations (or any organisation): periods and zones the organiser defines, the schools and clubs
// taking part, competitions with the organiser's own rules, and qualifiers moving up a level. Nothing is fixed here.

const nice = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

// --- the rules form: every rule off unless filled in ------------------------------------------------------------
export function RulesForm({ value, onChange }: { value: CompetitionRules; onChange: (r: CompetitionRules) => void }) {
  const set = (patch: Partial<CompetitionRules>) => {
    const next: CompetitionRules = { ...value, ...patch };
    for (const k of Object.keys(next) as (keyof CompetitionRules)[]) {
      const v = next[k];
      if (v === undefined || v === '' || v === false || (Array.isArray(v) && v.length === 0)) delete next[k];
    }
    onChange(next);
  };
  const num = (v: string) => (v.trim() === '' ? undefined : Math.max(1, Number(v) || 1));
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] text-muted">Leave anything blank to not have that rule.</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Born on or after"><input className={fieldCls} type="date" value={value.bornOnOrAfter ?? ''} onChange={(e) => set({ bornOnOrAfter: e.target.value || undefined })} /></Field>
        <Field label="Born on or before"><input className={fieldCls} type="date" value={value.bornOnOrBefore ?? ''} onChange={(e) => set({ bornOnOrBefore: e.target.value || undefined })} /></Field>
      </div>
      <Field label="Who can play">
        <select className={fieldCls} value={value.sex ?? ''} onChange={(e) => set({ sex: (e.target.value || undefined) as CompetitionRules['sex'] })}>
          <option value="">No rule</option>
          <option value="female">Girls / women</option>
          <option value="male">Boys / men</option>
          <option value="mixed">Mixed</option>
        </select>
      </Field>
      <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={!!value.seasonMembersOnly} onChange={(e) => set({ seasonMembersOnly: e.target.checked })} /> Only schools and clubs approved for the season</label>
      <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={!!value.sameZone} onChange={(e) => set({ sameZone: e.target.checked })} /> Only from this competition's zone</label>
      <div className="flex flex-wrap gap-2">
        {(['school', 'club', 'academy'] as const).map((k) => {
          const on = value.orgKinds?.includes(k) ?? false;
          return (
            <Chip key={k} on={on} onClick={() => set({ orgKinds: on ? (value.orgKinds ?? []).filter((x) => x !== k) : [...(value.orgKinds ?? []), k] })}>
              {k === 'school' ? 'Schools' : k === 'club' ? 'Clubs' : 'Academies'}
            </Chip>
          );
        })}
      </div>
      <Field label="Grades (optional, comma separated)" hint="As the schools write them, e.g. Grade 6, Grade 7">
        <input className={fieldCls} value={(value.grades ?? []).join(', ')} onChange={(e) => set({ grades: e.target.value.split(',').map((g) => g.trim()).filter(Boolean) })} />
      </Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label="Teams per player"><input className={fieldCls} inputMode="numeric" value={value.maxTeamsPerPlayer ?? ''} onChange={(e) => set({ maxTeamsPerPlayer: num(e.target.value) })} placeholder="No limit" /></Field>
        <Field label="Smallest squad"><input className={fieldCls} inputMode="numeric" value={value.minSquad ?? ''} onChange={(e) => set({ minSquad: num(e.target.value) })} /></Field>
        <Field label="Largest squad"><input className={fieldCls} inputMode="numeric" value={value.maxSquad ?? ''} onChange={(e) => set({ maxSquad: num(e.target.value) })} /></Field>
      </div>
      <Field label="Squads lock at (optional)">
        <input
          className={fieldCls}
          type="datetime-local"
          value={value.squadLockAt ? value.squadLockAt.slice(0, 16) : ''}
          onChange={(e) => set({ squadLockAt: e.target.value ? isoIn(instantIn(e.target.value.slice(0, 10), e.target.value.slice(11, 16), myZone()), myZone()) : undefined })}
        />
      </Field>
    </div>
  );
}

// --- /seasons --------------------------------------------------------------------------------------------------
export function SeasonsPage() {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const navigate = useNavigate();
  const [list, setList] = useState<Awaited<ReturnType<typeof api.fetchSeasons>>['seasons'] | null>(null);
  const [orgs, setOrgs] = useState<MyOrg[]>([]);
  const [creating, setCreating] = useState(false);
  const [orgId, setOrgId] = useState('');
  const [name, setName] = useState('');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [periods, setPeriods] = useState('');
  const [zones, setZones] = useState('');
  const [fee, setFee] = useState('');
  const [approval, setApproval] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    api.fetchSeasons(token).then((r) => setList(r.seasons)).catch((e: Error) => setError(e.message));
    fetchMyOrgs(token).then((r) => setOrgs(r.orgs.filter((o) => o.role === 'director' || o.role === 'admin'))).catch(() => setOrgs([]));
  }, [token]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      // Zones, one per line. "Lusaka East > Lusaka" puts Lusaka East inside Lusaka.
      const zoneList = zones.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
        const [child, parent] = l.split('>').map((x) => x.trim());
        return { name: child!, ...(parent ? { parent } : {}) };
      });
      const { seasonId } = await api.createSeason(token, {
        orgId,
        name,
        ...(startsOn ? { startsOn } : {}),
        ...(endsOn ? { endsOn } : {}),
        requiresApproval: approval,
        registrationFee: Number(fee) || 0,
        periods: periods.split(',').map((p) => p.trim()).filter(Boolean).map((p) => ({ name: p })),
        zones: zoneList,
      });
      navigate(`/seasons/${seasonId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the season.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 pb-24 pt-4">
      <PageHeader
        title="Seasons"
        sub="School and club leagues run by associations."
        actions={orgs.length ? <Button size="sm" variant="primary" icon={<Plus size={15} />} onClick={() => setCreating(true)}>New season</Button> : undefined}
      />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {list && list.length === 0 ? <EmptyState icon={<CalendarRange size={22} />} title="No open seasons yet" body="When an association opens a season, schools and clubs can register here." /> : null}
      <div className="flex flex-col">
        {list?.map((s) => (
          <ListRow key={s.id} to={`/seasons/${s.id}`} title={s.name} sub={`${s.runBy}${s.startsOn ? ` · ${nice(s.startsOn)}` : ''}${s.fee ? ` · fee ${s.fee}` : ''}`} />
        ))}
      </div>
      <Sheet open={creating} onClose={() => setCreating(false)} title="New season" wide>
        <div className="flex flex-col gap-3">
          <Field label="Run by">
            <select className={fieldCls} value={orgId} onChange={(e) => setOrgId(e.target.value)}>
              <option value="">Choose…</option>
              {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </Field>
          <Field label="Name"><input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="2027 Schools Season" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Starts"><input className={fieldCls} type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></Field>
            <Field label="Ends"><input className={fieldCls} type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></Field>
          </div>
          <Field label="Periods (optional, comma separated)" hint="Your own: Term 1, Term 2, Term 3, or anything else.">
            <input className={fieldCls} value={periods} onChange={(e) => setPeriods(e.target.value)} />
          </Field>
          <Field label="Zones (optional, one per line)" hint='Put a zone inside another with ">": Lusaka East > Lusaka'>
            <textarea className={`${fieldCls} h-28 py-2`} value={zones} onChange={(e) => setZones(e.target.value)} />
          </Field>
          <Field label="Registration fee for the season (0 = free)" hint="In your WaitApp account's currency; schools pay on WaitApp."><input className={fieldCls} inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
          <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={approval} onChange={(e) => setApproval(e.target.checked)} /> Approve each school or club before it takes part</label>
          <Button variant="primary" disabled={busy || !orgId || name.trim().length < 2} onClick={() => void create()}>Create season</Button>
        </div>
      </Sheet>
    </div>
  );
}

// --- /seasons/:id ----------------------------------------------------------------------------------------------
export function SeasonPage() {
  const { id = '' } = useParams();
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [v, setV] = useState<SeasonView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sports, setSports] = useState<Sport[]>([]);
  const [regZone, setRegZone] = useState<Record<string, string>>({});
  const [newComp, setNewComp] = useState(false);
  const [rulesFor, setRulesFor] = useState<SeasonView['competitions'][number] | null>(null);
  const [rules, setRules] = useState<CompetitionRules>({});
  const [nextComp, setNextComp] = useState('');
  const [topN, setTopN] = useState('2');
  const [feeInput, setFeeInput] = useState<Record<string, string>>({});
  // Payment links open WaitApp's checkout; the payment shows here once WaitApp confirms it.
  const pay = (get: () => Promise<{ state: string; checkoutUrl: string | null }>) =>
    void run(async () => {
      const r = await get();
      if (r.checkoutUrl) window.location.href = r.checkoutUrl;
    });
  const [c, setC] = useState({ name: '', sportId: '', format: 'round_robin' as CompetitionFormat, area: '', startsOn: '', maxEntries: '8', periodId: '', zoneId: '', level: '' });

  const load = useCallback(() => {
    if (!token) return;
    api.fetchSeason(token, id).then(setV).catch((e: Error) => setError(e.message));
  }, [token, id]);
  useEffect(load, [load]);
  useDataChanged(load);
  useEffect(() => {
    fetchSports().then(setSports).catch(() => setSports([]));
  }, []);

  const run = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      after?.();
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  if (!v) return <div className="mx-auto max-w-2xl px-4 pt-4">{error ? <ErrorNote>{error}</ErrorNote> : <p className="text-muted">Loading…</p>}</div>;
  const staff = !!v.staffRole;
  const zoneName = new Map(v.zones.map((z) => [z.id, z.name]));
  const periodName = new Map(v.periods.map((p) => [p.id, p.name]));
  const zoneLabel = (z: SeasonView['zones'][number]) => (z.parent_id ? `${z.name} (in ${zoneName.get(z.parent_id) ?? ''})` : z.name);
  // A school activity between its own houses has no other schools to register; its points come first.
  const otherSchools = !v.kind || v.kind !== 'inter_house';

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 pb-24 pt-4">
      <PageHeader title={v.name} sub={`${v.runBy?.name ?? ''}${v.startsOn ? ` · ${nice(v.startsOn)}` : ''}${v.endsOn ? ` to ${nice(v.endsOn)}` : ''}`} back={v.kind && staff && v.runBy ? `/orgs/${v.runBy.id}?tab=events` : '/seasons'} />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {v.kind && token ? <ActivityPanel token={token} seasonId={v.id} version={v} /> : null}
      {!v.kind ? (
      <Card>
        <div className="flex flex-wrap gap-2">
          <Badge tone={v.status === 'open' ? 'brand' : 'muted'}>{v.status === 'open' ? 'Taking registrations' : v.status}</Badge>
          {v.fee ? <Badge>{formatMoney(v.fee, v.feeCurrency)} for the season</Badge> : <Badge>Free to take part</Badge>}
          {v.requiresApproval ? <Badge>Approval needed</Badge> : null}
          {v.transfers ? <Badge>{v.transfers.allowed ? (v.transfers.until ? `Transfers until ${nice(v.transfers.until)}` : 'Transfers allowed') : 'No transfers'}</Badge> : null}
        </div>
        {v.periods.length ? <p className="mt-2 text-[14px]"><strong>Periods:</strong> {v.periods.map((p) => p.name).join(', ')}</p> : null}
        {v.zones.length ? <p className="mt-1 text-[14px]"><strong>Zones:</strong> {v.zones.map(zoneLabel).join(', ')}</p> : null}
        {staff && v.fee > 0 && !v.paymentsOpen ? (
          <div className="mt-3 flex items-center gap-2">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => api.openSeasonPayments(token, v.id))}>Open payments</Button>
            <span className="text-[13px] text-muted">Schools pay the season fee on WaitApp, into your WaitApp account.</span>
          </div>
        ) : null}
        {staff && v.paymentsOpen ? <p className="mt-2 text-[13px] text-muted">Payments are open on WaitApp. {v.members.filter((m) => m.feeStatus === 'paid').length} paid.</p> : null}
      </Card>
      ) : null}

      {v.myTeamEntries.length ? (
        <Section title="Your teams' entries">
          <ul className="flex flex-col gap-2">
            {v.myTeamEntries.map((e) => {
              const comp = v.competitions.find((x) => x.id === e.competitionId);
              return (
                <li key={`${e.competitionId}-${e.teamId}`}className="flex flex-wrap items-center gap-2 text-[14px]">
                  <span className="flex-1"><strong>{e.team}</strong> <span className="text-muted">in {e.competition}</span></span>
                  {e.feeStatus === 'paid' ? <Badge tone="brand">Entry paid</Badge> : null}
                  {e.feeStatus === 'due' && comp ? (
                    comp.paymentsOpen ? (
                      <Button size="sm" variant="primary" disabled={busy} onClick={() => pay(() => api.teamPayLink(token, e.competitionId, e.teamId))}>Pay {formatMoney(comp.teamEntryFee, comp.feeCurrency)}</Button>
                    ) : (
                      <span className="text-[13px] text-muted">Entry fee due: payments open soon</span>
                    )
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Section>
      ) : null}

      {otherSchools && v.myOrgs.length ? (
        <Section title="Take part">
          <ul className="flex flex-col gap-2">
            {v.myOrgs.map((o) => (
              <li key={o.orgId} className="flex flex-wrap items-center gap-2 text-[14px]">
                <strong className="flex-1">{o.name}</strong>
                {o.status === 'approved' || o.status === 'pending' ? (
                  <>
                    <Badge tone={o.status === 'approved' ? 'brand' : 'neutral'}>{o.status === 'approved' ? 'Taking part' : 'Waiting for approval'}</Badge>
                    {o.feeStatus === 'paid' ? <Badge tone="brand">Fee paid</Badge> : null}
                    {o.feeStatus === 'due' ? (
                      v.paymentsOpen ? (
                        <Button size="sm" variant="primary" disabled={busy} onClick={() => pay(() => api.seasonPayLink(token, v.id, o.orgId))}>Pay {formatMoney(v.fee, v.feeCurrency)}</Button>
                      ) : (
                        <span className="text-[13px] text-muted">Fee due: payments open soon</span>
                      )
                    ) : null}
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.withdrawFromSeason(token, v.id, o.orgId))}>Withdraw</Button>
                  </>
                ) : (
                  <>
                    {v.zones.length ? (
                      <select className={`${fieldCls} w-48`} value={regZone[o.orgId] ?? ''} onChange={(e) => setRegZone({ ...regZone, [o.orgId]: e.target.value })}>
                        <option value="">Zone (optional)</option>
                        {v.zones.map((z) => <option key={z.id} value={z.id}>{zoneLabel(z)}</option>)}
                      </select>
                    ) : null}
                    <Button size="sm" variant="primary" disabled={busy || v.status !== 'open'} onClick={() => void run(() => api.registerForSeason(token, { seasonId: v.id, orgId: o.orgId, ...(regZone[o.orgId] ? { zoneId: regZone[o.orgId] } : {}) }))}>
                      Register
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {otherSchools ? (
      <Section title={`Schools and clubs (${v.members.filter((m) => m.status === 'approved').length})`}>
        {v.members.length === 0 ? <p className="text-[14px] text-muted">None yet.</p> : null}
        <ul className="flex flex-col divide-y divide-line">
          {v.members.map((m) => (
            <li key={m.orgId} className="flex flex-wrap items-center gap-2 py-2 text-[14px]">
              <span className="flex-1"><strong>{m.name}</strong> <span className="text-muted">· {m.kind}{m.zoneId ? ` · ${zoneName.get(m.zoneId) ?? ''}` : ''}</span></span>
              {m.status !== 'approved' ? <Badge>{m.status}</Badge> : null}
              {m.feeStatus && api.FEE_STATUS[m.feeStatus] ? <Badge tone={m.feeStatus === 'paid' ? 'brand' : m.feeStatus === 'due' ? 'live' : 'muted'}>{api.FEE_STATUS[m.feeStatus]}</Badge> : null}
              {staff && v.zones.length ? (
                <select className={`${fieldCls} w-40`} value={m.zoneId ?? ''} onChange={(e) => void run(() => api.decideMember(token, { seasonId: v.id, orgId: m.orgId, zoneId: e.target.value || null }))}>
                  <option value="">No zone</option>
                  {v.zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                </select>
              ) : null}
              {staff && m.status === 'pending' ? (
                <>
                  <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => api.decideMember(token, { seasonId: v.id, orgId: m.orgId, decision: 'approve' }))}>Approve</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.decideMember(token, { seasonId: v.id, orgId: m.orgId, decision: 'reject' }))}>Reject</Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </Section>
      ) : null}

      <Section title="Competitions" action={staff ? <Button size="sm" icon={<Plus size={15} />} onClick={() => setNewComp(true)}>New</Button> : undefined}>
        {v.competitions.length === 0 ? <p className="text-[14px] text-muted">None yet.</p> : null}
        <div className="flex flex-col gap-3">
          {v.competitions.map((comp) => (
            <Card key={comp.id}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <Link to={`/competitions/${comp.id}`} className="text-[16px] font-semibold">{comp.name}</Link>
                  <p className="text-[13px] text-muted">
                    {[comp.level, comp.zoneId ? zoneName.get(comp.zoneId) : null, comp.periodId ? periodName.get(comp.periodId) : null, nice(comp.startsOn)].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <Badge>{comp.status === 'registration' ? 'Entries open' : comp.status}</Badge>
              </div>
              {api.describeRules(comp.rules).length ? (
                <div className="mt-2 flex flex-wrap gap-1.5">{api.describeRules(comp.rules).map((r) => <Badge key={r} tone="muted">{r}</Badge>)}</div>
              ) : null}
              {comp.teamEntryFee > 0 ? <p className="mt-2 text-[13px]">Team entry {formatMoney(comp.teamEntryFee, comp.feeCurrency)}{comp.paymentsOpen ? ' · payments open' : ''}</p> : null}
              {staff && !comp.paymentsOpen ? (
                <div className="mt-2 flex items-center gap-2">
                  <input className={`${fieldCls} w-28`}inputMode="decimal" placeholder="Entry fee" value={feeInput[comp.id] ?? (comp.teamEntryFee ? String(comp.teamEntryFee) : '')} onChange={(e) => setFeeInput({ ...feeInput, [comp.id]: e.target.value.replace(/[^\d.]/g, '') })} />
                  <Button size="sm" disabled={busy || feeInput[comp.id] === undefined} onClick={() => void run(() => api.setTeamEntryFee(token, comp.id, Number(feeInput[comp.id]) || 0))}>Save fee</Button>
                  {comp.teamEntryFee > 0 ? <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => api.openTeamEntryPayments(token, comp.id))}>Open entry payments</Button> : null}
                </div>
              ) : null}
              {comp.progression ? (
                <p className="mt-2 text-[13px] text-muted">
                  {comp.progression.mode === 'top_n' ? `Top ${comp.progression.topN ?? 1}` : 'Picked teams'} go to {v.competitions.find((x) => x.id === comp.progression?.toCompetitionId)?.name ?? 'the next level'}.
                </p>
              ) : null}
              {staff ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => { setRulesFor(comp); setRules(comp.rules ?? {}); setNextComp(comp.progression?.toCompetitionId ?? ''); setTopN(String(comp.progression?.topN ?? 2)); }}>Rules and progression</Button>
                  {comp.progression ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.progressQualifiers(token, comp.id))}>Move qualifiers on</Button> : null}
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      </Section>

      <Sheet open={newComp} onClose={() => setNewComp(false)} title="New competition in this season" wide>
        <div className="flex flex-col gap-3">
          <Field label="Name"><input className={fieldCls} value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} placeholder="East Zone U12 Girls Netball" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Sport">
              <select className={fieldCls} value={c.sportId} onChange={(e) => setC({ ...c, sportId: e.target.value })}>
                <option value="">Choose…</option>
                {sports.map((s) => <option key={s.id} value={s.id}>{s.name.charAt(0).toUpperCase() + s.name.slice(1)}</option>)}
              </select>
            </Field>
            <Field label="Format">
              <select className={fieldCls} value={c.format} onChange={(e) => setC({ ...c, format: e.target.value as CompetitionFormat })}>
                {COMPETITION_FORMATS.filter((f) => f !== 'groups_knockout').map((f) => <option key={f} value={f}>{FORMAT_LABELS[f]}</option>)}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Area"><input className={fieldCls} value={c.area} onChange={(e) => setC({ ...c, area: e.target.value })} /></Field>
            <Field label="Starts"><input className={fieldCls} type="date" value={c.startsOn} onChange={(e) => setC({ ...c, startsOn: e.target.value })} /></Field>
            <Field label="Most teams"><input className={fieldCls} inputMode="numeric" value={c.maxEntries} onChange={(e) => setC({ ...c, maxEntries: e.target.value.replace(/\D/g, '') })} /></Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Period">
              <select className={fieldCls} value={c.periodId} onChange={(e) => setC({ ...c, periodId: e.target.value })}>
                <option value="">None</option>
                {v.periods.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="Zone">
              <select className={fieldCls} value={c.zoneId} onChange={(e) => setC({ ...c, zoneId: e.target.value })}>
                <option value="">None</option>
                {v.zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
              </select>
            </Field>
            <Field label="Level (optional)"><input className={fieldCls} value={c.level} onChange={(e) => setC({ ...c, level: e.target.value })} placeholder="Zone, Provincial…" /></Field>
          </div>
          <h3 className="text-[14px] font-semibold">Rules</h3>
          <RulesForm value={rules} onChange={setRules} />
          <Button
            variant="primary"
            disabled={busy || !c.name.trim() || !c.sportId || !c.area.trim() || !c.startsOn}
            onClick={() =>
              void run(
                () =>
                  api.createSeasonCompetition(token, {
                    seasonId: v.id,
                    ...(c.periodId ? { periodId: c.periodId } : {}),
                    ...(c.zoneId ? { zoneId: c.zoneId } : {}),
                    ...(c.level ? { levelLabel: c.level } : {}),
                    ...(Object.keys(rules).length ? { rules } : {}),
                    competition: { name: c.name, sportId: c.sportId, kind: c.format === 'round_robin' || c.format === 'double_round_robin' ? 'league' : 'tournament', format: c.format, area: c.area, startsOn: c.startsOn, maxEntries: Number(c.maxEntries) || 8 },
                  }),
                () => {
                  setNewComp(false);
                  setRules({});
                },
              )
            }
          >
            Create competition
          </Button>
        </div>
      </Sheet>

      <Sheet open={!!rulesFor} onClose={() => setRulesFor(null)} title={rulesFor ? `${rulesFor.name}: rules` : 'Rules'} wide>
        {rulesFor ? (
          <div className="flex flex-col gap-4">
            <RulesForm value={rules} onChange={setRules} />
            <h3 className="text-[14px] font-semibold">Where qualifiers go (optional)</h3>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Next level">
                <select className={fieldCls} value={nextComp} onChange={(e) => setNextComp(e.target.value)}>
                  <option value="">Nowhere</option>
                  {v.competitions.filter((x) => x.id !== rulesFor.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </Field>
              <Field label="How many go through"><input className={fieldCls} inputMode="numeric" value={topN} onChange={(e) => setTopN(e.target.value.replace(/\D/g, ''))} /></Field>
            </div>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() =>
                void run(
                  () =>
                    api.setCompetitionRules(token, {
                      competitionId: rulesFor.id,
                      rules: Object.keys(rules).length ? rules : null,
                      progression: nextComp ? { toCompetitionId: nextComp, mode: 'top_n', topN: Math.max(1, Number(topN) || 1) } : null,
                    }),
                  () => setRulesFor(null),
                )
              }
            >
              Save
            </Button>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}

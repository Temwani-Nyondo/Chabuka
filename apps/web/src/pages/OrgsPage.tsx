import YouthSafetyIntro from '../components/YouthSafetyIntro';
import { useCallback, useEffect, useState } from 'react';
import { planKindOf } from '@chabuka/shared';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Building2, CalendarRange, Plus } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import * as api from '../lib/orgs';
import type { MyOrg, OrgKind } from '../lib/orgs';
import FeeNote from '../components/FeeNote';
import { Badge, Button, Chip, EmptyState, ErrorNote, ListRow, PageHeader, Sheet } from '../components/ui';
import { Field, fieldCls } from '../components/CompetitionForms';

// The schools, clubs and academies you help run, and setting up a new one.

export default function OrgsPage() {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const navigate = useNavigate();
  const [orgs, setOrgs] = useState<MyOrg[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [params] = useSearchParams();
  const [creating, setCreating] = useState(() => params.get('create') === '1');
  const [kind, setKind] = useState<OrgKind>('school');
  const [name, setName] = useState('');
  const [area, setArea] = useState('');
  const [busy, setBusy] = useState(false);

  // Already on Chabuka? Ask to help run it rather than making a second one.
  const [found, setFound] = useState<Awaited<ReturnType<typeof api.findOrgs>>['orgs']>([]);
  const [asked, setAsked] = useState<string[]>([]);
  useEffect(() => {
    if (!token || !creating) return;
    const t = setTimeout(() => {
      api.findOrgs(token, name).then((r) => setFound(r.orgs.filter((o) => !o.mine))).catch(() => setFound([]));
    }, 300);
    return () => clearTimeout(t);
  }, [token, creating, name]);
  const askToHelp = async (orgId: string) => {
    setError(null);
    try {
      await api.orgAction(token, 'staff/ask', { orgId });
      setAsked((c) => [...c, orgId]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send your request.');
    }
  };

  const load = useCallback(() => {
    if (!token) return;
    api.fetchMyOrgs(token).then((r) => setOrgs(r.orgs)).catch((e: Error) => setError(e.message));
  }, [token]);
  useEffect(load, [load]);

  // Schools and academies work with children; a club says whether it does.
  const [youth, setYouth] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const withChildren = kind === 'school' || kind === 'academy' || (kind === 'club' && youth);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { orgId } = await api.createOrg(token, { kind, name, area: area || undefined, ...(withChildren ? { safeguardingAccepted: agreed } : {}) });
      navigate(`/orgs/${orgId}/setup`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create it.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 pb-24 pt-4">
      <PageHeader
        title="Schools and clubs"
        sub="Run your school, club, academy or association."
        back="/you"
        actions={<Button size="sm" variant="primary" icon={<Plus size={15} />} onClick={() => setCreating(true)}>Set one up</Button>}
      />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {orgs && orgs.length === 0 ? (
        <EmptyState
          icon={<Building2 size={22} />}
          title="Nothing here yet"
          body="Set up your school, club or academy, or ask its director for a staff invite link."
          action={<Button variant="primary" icon={<Plus size={15} />} onClick={() => setCreating(true)}>Set one up</Button>}
        />
      ) : null}
      <div className="flex flex-col">
        {orgs?.map((o) => (
          <ListRow
            key={o.id}
            to={`/orgs/${o.id}`}
            title={o.name}
            sub={`${api.ORG_KIND_LABEL[o.kind]}${o.area ? ` · ${o.area}` : ''}`}
            trailing={<Badge>{o.review_status === 'pending' ? 'Waiting for approval' : o.review_status === 'rejected' ? 'Not approved' : api.ROLE_LABEL[o.role]}</Badge>}
          />
        ))}
      </div>
      <Link to="/seasons" className="flex items-center gap-3 rounded-2xl border border-line bg-surface p-4 text-ink no-underline hover:bg-surface-2">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-soft text-brand-text">
          <CalendarRange size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <strong className="block text-[15px]">Seasons and leagues across schools and clubs</strong>
          <span className="block text-[13px] text-muted">For associations: zones, entry fees and qualifiers. Schools and clubs register their teams here.</span>
        </span>
      </Link>
      <Sheet open={creating} onClose={() => setCreating(false)} title="Set up a school or club">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Kind">
            {api.ORG_KINDS.map((k) => (
              <Chip key={k} on={kind === k} onClick={() => setKind(k)}>{api.ORG_KIND_LABEL[k]}</Chip>
            ))}
          </div>
          <Field label="Name">
            <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Kabulonga Primary School" />
          </Field>
          {found.length ? (
            <div className="flex flex-col gap-2 rounded-2xl border border-line bg-surface-2 p-3">
              <strong className="text-[13px]">Already on Chabuka? Ask to help run it instead of making another.</strong>
              {found.map((o) => (
                <span key={o.id} className="flex items-center gap-2 text-[14px]">
                  <span className="min-w-0 flex-1">{o.name}{o.area ? `, ${o.area}` : ''}</span>
                  {asked.includes(o.id) ? <span className="text-[13px] font-semibold text-brand-text">Asked</span> : <Button size="sm" onClick={() => void askToHelp(o.id)}>Ask to help run it</Button>}
                </span>
              ))}
              {error ? <ErrorNote>{error}</ErrorNote> : null}
            </div>
          ) : null}
          <Field label="Area (optional)">
            <input className={fieldCls} value={area} onChange={(e) => setArea(e.target.value)} placeholder="Kabulonga" />
          </Field>
          {token ? <FeeNote token={token} kind={planKindOf(kind)} noun={kind} /> : null}
          <p className="text-[13px] text-muted">
            You become its director. Chabuka checks every new organisation, usually within a day.
            {kind === 'club' || kind === 'academy' ? ' A club can start straight away with adult teams and players.' : ''}
          </p>
          {kind === 'club' ? (
            <label className="flex items-center gap-2 text-[14px]">
              <input type="checkbox" checked={youth} onChange={(e) => setYouth(e.target.checked)} />
              We have players under 18
            </label>
          ) : null}
          {withChildren ? <YouthSafetyIntro kind={kind === 'school' ? 'school' : 'club'} agreed={agreed} onAgree={setAgreed} /> : null}
          <Button variant="primary" disabled={busy || name.trim().length < 2 || (withChildren && !agreed)} onClick={() => void create()}>
            Create
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

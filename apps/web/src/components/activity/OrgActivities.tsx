import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { ACTIVITY_PRESETS, ACTIVITY_TYPES, BETWEEN_LABELS } from '@chabuka/shared';
import type { ActivityType, Between } from '@chabuka/shared';
import * as api from '../../lib/activities';
import type { OrgActivity } from '../../lib/activities';
import { fetchGroups } from '../../lib/orgs';
import type { GroupsView } from '../../lib/orgs';
import { Field, fieldCls } from '../CompetitionForms';
import { Badge, Button, Card, ErrorNote, ListRow, Section, Segmented, Sheet } from '../ui';
import { myToday } from '../../lib/place';

// A school's activities: the ones it runs and the ones it takes part in, with ready-made starts.

const today = () => myToday();

export default function OrgActivities({ token, orgId, canManage }: { token: string; orgId: string; canManage: boolean }) {
  const [list, setList] = useState<OrgActivity[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // The + button's "New school or club activity" arrives as ?do=activity.
  const [params, setParams] = useSearchParams();
  const wanted = params.get('do') === 'activity';
  useEffect(() => {
    if (!wanted || !canManage) return;
    setOpen(true);
    params.delete('do');
    setParams(params, { replace: true });
  }, [wanted, canManage, params, setParams]);
  useEffect(() => {
    api.fetchOrgActivities(token, orgId).then((r) => setList(r.activities)).catch((e: Error) => setError(e.message));
  }, [token, orgId]);
  return (
    <Section title="School activities" action={canManage ? <Button size="sm" variant="primary" icon={<Plus size={15} />} onClick={() => setOpen(true)}>New activity</Button> : undefined}>
      <ErrorNote>{error}</ErrorNote>
      {list && !list.length ? <p className="m-0 text-[14px] text-muted">Inter-house days, galas, tournaments and shared-house cups, each with its own points table.</p> : null}
      {list?.length ? (
        <Card>
          {list.map((a) => (
            <ListRow
              key={a.id}
              to={`/seasons/${a.id}`}
              title={a.name}
              sub={[ACTIVITY_PRESETS[a.type].label, a.date ? new Date(a.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null, a.hosted ? null : 'Run by another school'].filter(Boolean).join(' · ')}
              trailing={a.toConfirm ? <Badge tone="hl">Confirm houses</Badge> : a.status === 'draft' ? <Badge tone="muted">Draft</Badge> : null}
            />
          ))}
        </Card>
      ) : null}
      <Sheet open={open} onClose={() => setOpen(false)} title="New activity">
        {open ? <NewActivity token={token} orgId={orgId} /> : null}
      </Sheet>
    </Section>
  );
}

function NewActivity({ token, orgId }: { token: string; orgId: string }) {
  const navigate = useNavigate();
  const [type, setType] = useState<ActivityType | null>(null);
  const [between, setBetween] = useState<Between>('houses');
  const [name, setName] = useState('');
  const [date, setDate] = useState(today);
  const [sets, setSets] = useState<GroupsView['sets']>([]);
  const [setId, setSetId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchGroups(token, orgId)
      .then((g) => {
        setSets(g.sets);
        setSetId((g.sets.find((s) => s.kind === 'houses') ?? g.sets[0])?.id ?? '');
      })
      .catch(() => undefined);
  }, [token, orgId]);

  if (!type) {
    return (
      <Card>
        {ACTIVITY_TYPES.map((t) => (
          <ListRow
            key={t}
            chevron
            onClick={() => {
              setType(t);
              setBetween(ACTIVITY_PRESETS[t].between[0]!);
              setName(`${ACTIVITY_PRESETS[t].label} ${today().slice(0, 4)}`);
            }}
            title={ACTIVITY_PRESETS[t].label}
            sub={ACTIVITY_PRESETS[t].blurb}
          />
        ))}
      </Card>
    );
  }

  const preset = ACTIVITY_PRESETS[type];
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { seasonId } = await api.createActivity(token, { orgId, type, between, name: name.trim(), date, ...(between === 'houses' ? { setId } : {}) });
      navigate(`/seasons/${seasonId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create it.');
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <Field label="Name">
        <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
      </Field>
      <Field label="Date">
        <input type="date" className={fieldCls} value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      {preset.between.length > 1 ? (
        <Segmented<Between> label="Who competes" value={between} onChange={setBetween} options={preset.between.map((b) => ({ value: b, label: BETWEEN_LABELS[b] }))} />
      ) : null}
      {between === 'houses' ? (
        sets.length ? (
          <Field label="Which houses">
            <select className={fieldCls} value={setId} onChange={(e) => setSetId(e.target.value)}>
              {sets.map((s) => (
                <option key={s.id} value={s.id}>{`${s.name} (${s.groups.map((g) => g.name).join(', ')})`}</option>
              ))}
            </select>
          </Field>
        ) : (
          <p className="m-0 text-[14px]">Add your houses first, under More, Houses and classes.</p>
        )
      ) : (
        <p className="m-0 text-[14px] text-muted">Other schools find it under Seasons and register. You approve each one.</p>
      )}
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || name.trim().length < 2 || !date || (between === 'houses' && !setId)} onClick={() => void create()}>Create</Button>
      <Button variant="ghost" onClick={() => setType(null)}>Back</Button>
    </div>
  );
}

import { useState } from 'react';
import type { MutableRefObject } from 'react';
import { parseTeamList } from '@chabuka/shared';
import * as api from '../../lib/orgs';
import type { GroupKind, GroupsView, OrgGroup } from '../../lib/orgs';
import { Field, fieldCls } from '../CompetitionForms';
import { Button, Card, Chip, ErrorNote, ListRow, Section, Sheet } from '../ui';
import { myCountry } from '../../lib/place';

// Houses, grades, classes or the school's own sets. Sizes need no names; where the roster has pupils, each is put in one
// group per set.

const PRESETS: { kind: GroupKind; label: string; example: string }[] = [
  { kind: 'houses', label: 'Houses', example: 'Eagles\nFalcons\nHawks' },
  { kind: 'grades', label: 'Grades', example: 'Grade 1\nGrade 2\nGrade 3' },
  { kind: 'classes', label: 'Classes', example: '7A\n7B' },
  { kind: 'other', label: 'Something else', example: 'One per line. A college might list hostels or faculties.' },
];

export function NewGroupSet({ token, orgId, taken, onDone, unsaved }: { token: string; orgId: string; taken: GroupKind[]; onDone: () => void; unsaved?: MutableRefObject<(() => Promise<unknown>) | null> }) {
  const [kind, setKind] = useState<GroupKind>(() => PRESETS.find((p) => !taken.includes(p.kind))?.kind ?? 'other');
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preset = PRESETS.find((p) => p.kind === kind)!;
  // Grades are called different things in different countries.
  const usual = myCountry().grades;
  const groups = parseTeamList(text.replace(/^(.)$/gm, '$1 '));
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  // Short names ("A", "7") are fine for classes, so the lines are used as written.
  const list = [...new Set(lines)];
  const label = kind === 'other' ? name.trim() : preset.label;
  // Typed but not added: set-up's Continue saves it rather than throwing it away.
  if (unsaved)
    unsaved.current = !list.length
      ? null
      : label.length >= 2
        ? () => api.orgAction(token, 'group-sets', { orgId, name: label, kind, groups: list.map((n) => ({ name: n })) })
        : () => Promise.reject(new Error('Say what you call these groups first.'));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.orgAction(token, 'group-sets', { orgId, name: label, kind, groups: list.map((n) => ({ name: n })) });
      setText('');
      setName('');
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {PRESETS.map((p) => (
          <Chip key={p.kind} on={kind === p.kind} onClick={() => setKind(p.kind)}>{p.label}</Chip>
        ))}
      </div>
      {kind === 'other' ? (
        <Field label="What do you call them?">
          <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Dormitories" />
        </Field>
      ) : null}
      <Field label={`Names (${list.length || groups.length})`} hint="One per line, in order. Youngest first for grades and classes.">
        <textarea className={`${fieldCls} h-32 py-2`} value={text} onChange={(e) => setText(e.target.value)} placeholder={kind === 'grades' ? usual.slice(0, 3).join('\n') : preset.example} />
      </Field>
      {kind === 'grades' && !lines.length ? (
        <Button size="sm" className="self-start" onClick={() => setText(usual.join('\n'))}>Fill in {usual[0]} to {usual[usual.length - 1]}</Button>
      ) : null}
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || !list.length || label.length < 2} onClick={() => void save()}>Add {label || 'groups'}</Button>
    </div>
  );
}

export default function OrgGroups({ token, orgId, view, players, onChanged }: { token: string; orgId: string; view: GroupsView; players: { playerId: string; name: string }[]; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const [edit, setEdit] = useState<{ setId: string; group: OrgGroup | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const manage = view.role === 'director' || view.role === 'admin';

  const act = async (path: string, body: unknown) => {
    setBusy(true);
    setError(null);
    try {
      await api.orgAction(token, path, body);
      setEdit(null);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <ErrorNote>{edit ? null : error}</ErrorNote>
      {view.sets.length === 0 ? <p className="m-0 text-[14px] text-muted">{manage ? 'Add your houses, grades or classes. Teams and points can then be for one of them.' : 'Your director or admin adds houses and classes.'}</p> : null}
      {view.sets.map((s) => (
        <Section key={s.id} title={s.name}>
          <Card>
            {s.groups.map((g) => (
              <ListRow
                key={g.id}
                onClick={manage ? () => setEdit({ setId: s.id, group: g }) : undefined}
                title={g.name}
                sub={[g.playerIds.length ? `${g.playerIds.length} on the roster` : g.headCount != null ? `${g.headCount} pupils` : null, g.teams ? `${g.teams} ${g.teams === 1 ? 'team' : 'teams'}` : null].filter(Boolean).join(' · ') || undefined}
              />
            ))}
          </Card>
          {manage ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setEdit({ setId: s.id, group: null })}>Add one</Button>
              {s.kind !== 'houses' && s.groups.some((g) => g.playerIds.length || g.headCount != null) ? (
                <Button size="sm" disabled={busy} onClick={() => window.confirm(`Move everyone in ${s.name} up a year? Pupils in ${s.groups[s.groups.length - 1]?.name} are marked as left.`) && void act('groups/move-up', { orgId, setId: s.id })}>
                  Move everyone up a year
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => window.confirm(`Remove ${s.name} and all its groups? Teams stay.`) && void act('group-sets/remove', { orgId, setId: s.id })}>Remove {s.name}</Button>
            </div>
          ) : null}
        </Section>
      ))}
      {manage ? (
        <Button variant={view.sets.length ? 'secondary' : 'primary'} onClick={() => setAdding(true)}>Add a grouping</Button>
      ) : null}

      <Sheet open={adding} onClose={() => setAdding(false)} title="How do you group pupils?">
        {adding ? <NewGroupSet token={token} orgId={orgId} taken={view.sets.map((s) => s.kind)} onDone={() => { setAdding(false); onChanged(); }} /> : null}
      </Sheet>
      <Sheet open={edit !== null} onClose={() => setEdit(null)} title={edit?.group?.name ?? 'Add one'}>
        {edit ? (
          <GroupForm
            key={edit.group?.id ?? 'new'}
            set={view.sets.find((s) => s.id === edit.setId)!}
            group={edit.group}
            players={players}
            busy={busy}
            error={error}
            onSave={(fields) => void act('groups', { orgId, setId: edit.setId, ...(edit.group ? { groupId: edit.group.id } : {}), ...fields })}
            onAssign={(playerIds) => void act('groups/assign', { orgId, setId: edit.setId, groupId: edit.group!.id, playerIds })}
            onRemove={() => window.confirm(`Remove ${edit.group!.name}?`) && void act('groups/remove', { orgId, groupId: edit.group!.id })}
          />
        ) : null}
      </Sheet>
    </div>
  );
}

function GroupForm({ set, group, players, busy, error, onSave, onAssign, onRemove }: {
  set: GroupsView['sets'][number];
  group: OrgGroup | null;
  players: { playerId: string; name: string }[];
  busy: boolean;
  error: string | null;
  onSave: (fields: { name: string; headCount: number | null }) => void;
  onAssign: (playerIds: string[]) => void;
  onRemove: () => void;
}) {
  const [name, setName] = useState(group?.name ?? '');
  const [count, setCount] = useState(group?.headCount?.toString() ?? '');
  const [picked, setPicked] = useState<string[]>([]);
  const groupOf = new Map(set.groups.flatMap((g) => g.playerIds.map((p) => [p, g.name] as const)));
  const others = group ? players.filter((p) => !group.playerIds.includes(p.playerId)) : [];
  return (
    <div className="flex flex-col gap-3">
      <Field label="Name">
        <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
      </Field>
      <Field label="Number of pupils (optional)">
        <input type="number" min={0} className={fieldCls} value={count} onChange={(e) => setCount(e.target.value)} />
      </Field>
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || !name.trim()} onClick={() => onSave({ name: name.trim(), headCount: count === '' ? null : Number(count) })}>Save</Button>
      {others.length ? (
        <>
          <strong className="text-[14px]">Put pupils in {group!.name}</strong>
          <div className="flex max-h-60 flex-col gap-1.5 overflow-y-auto">
            {others.map((p) => (
              <label key={p.playerId} className="flex items-center gap-2 text-[14px]">
                <input type="checkbox" className="h-5 w-5" checked={picked.includes(p.playerId)} onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, p.playerId] : cur.filter((x) => x !== p.playerId)))} />
                <span className="flex-1">{p.name}</span>
                <span className="text-[12px] text-muted">{groupOf.get(p.playerId) ?? ''}</span>
              </label>
            ))}
          </div>
          <Button disabled={busy || !picked.length} onClick={() => onAssign(picked)}>Put {picked.length || ''} in {group!.name}</Button>
        </>
      ) : null}
      {group ? <Button variant="ghost" disabled={busy} onClick={onRemove}>Remove {group.name}</Button> : null}
    </div>
  );
}

import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { CIRCLE_CATEGORIES, CIRCLE_PRIVACY, CIRCLE_PRIVACY_LABEL, SUGGESTED_CIRCLE_RULES } from '@chabuka/shared';
import type { CirclePrivacy } from '@chabuka/shared';
import { Button, Chip, Sheet } from './ui';
import { Field, fieldCls } from './CompetitionForms';

// Who can join, the circle's rules and welcome, and its Discover category: used when creating a circle and in Manage.
// The same core rules as Angles circles: public, private (ask to join) or invite only.

export type CircleRulesValue = { privacy: CirclePrivacy; category: string; rules: string[]; welcome: string };

export function CircleRulesFields({ value, onChange }: { value: CircleRulesValue; onChange: (v: CircleRulesValue) => void }) {
  const [draft, setDraft] = useState('');
  const set = (patch: Partial<CircleRulesValue>) => onChange({ ...value, ...patch });
  const addRule = (r: string) => {
    const rule = r.trim();
    if (!rule || value.rules.includes(rule) || value.rules.length >= 10) return;
    set({ rules: [...value.rules, rule] });
    setDraft('');
  };
  return (
    <div className="flex flex-col gap-3.5">
      <Field label="Who can join">
        <select className={fieldCls} value={value.privacy} onChange={(e) => set({ privacy: e.target.value as CirclePrivacy })}>
          {CIRCLE_PRIVACY.map((p) => (
            <option key={p} value={p}>
              {CIRCLE_PRIVACY_LABEL[p]}
            </option>
          ))}
        </select>
      </Field>
      <div className="flex flex-col gap-1.5 text-[13px] font-semibold">
        Category (optional)
        <div className="flex flex-wrap gap-2">
          {CIRCLE_CATEGORIES.map((c) => (
            <Chip key={c} on={value.category === c} onClick={() => set({ category: value.category === c ? '' : c })}>
              {c}
            </Chip>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1.5 text-[13px] font-semibold">
        Circle rules (optional, up to 10)
        {value.rules.length ? (
          <ol className="m-0 flex flex-col gap-1 pl-5 font-normal">
            {value.rules.map((r, i) => (
              <li key={r} className="text-[14px]">
                <span className="flex items-start justify-between gap-2">
                  {r}
                  <button type="button" aria-label={`Remove rule ${i + 1}`} className="cursor-pointer border-0 bg-transparent p-0.5 text-muted hover:text-ink" onClick={() => set({ rules: value.rules.filter((x) => x !== r) })}>
                    <X size={14} />
                  </button>
                </span>
              </li>
            ))}
          </ol>
        ) : null}
        {value.rules.length < 10 ? (
          <>
            <div className="flex gap-2">
              <input className={fieldCls} value={draft} maxLength={200} placeholder="Write a rule" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addRule(draft); } }} />
              <Button size="sm" icon={<Plus size={15} />} disabled={!draft.trim()} onClick={() => addRule(draft)}>Add</Button>
            </div>
            <div className="flex flex-wrap gap-2 font-normal">
              {SUGGESTED_CIRCLE_RULES.filter((r) => !value.rules.includes(r)).map((r) => (
                <Chip key={r} on={false} onClick={() => addRule(r)}>
                  {r}
                </Chip>
              ))}
            </div>
          </>
        ) : null}
      </div>
      <Field label="Welcome message (optional)">
        <textarea className={`${fieldCls} h-20 py-2`} value={value.welcome} maxLength={500} placeholder="Shown to people as they join" onChange={(e) => set({ welcome: e.target.value })} />
      </Field>
    </div>
  );
}

/** Before joining: the circle's welcome and rules, with "I agree" when there are rules. */
export function CircleJoinSheet({ open, name, privacy, rules, welcome, invited, busy, ageBands = [], onJoin, onClose }: {
  open: boolean;
  name: string;
  privacy: string;
  rules: string[];
  welcome: string | null;
  invited?: boolean;
  busy?: boolean;
  /** The circle's age range, when the person has to confirm they are in it (no date of birth is asked). */
  ageBands?: string[];
  onJoin: (ageConfirmed: boolean) => void;
  onClose: () => void;
}) {
  const [agreed, setAgreed] = useState(false);
  const [ageOk, setAgeOk] = useState(false);
  const asks = privacy === 'private' && !invited;
  return (
    <Sheet open={open} onClose={onClose} title={asks ? `Ask to join ${name}` : `Join ${name}`}>
      <div className="flex flex-col gap-3">
        {welcome ? <p className="m-0 whitespace-pre-line rounded-xl bg-surface-2 p-3 text-[14px]">{welcome}</p> : null}
        {rules.length ? (
          <div>
            <strong className="text-[14px]">Circle rules</strong>
            <ol className="m-0 mt-1 flex flex-col gap-1 pl-5 text-[14px] text-muted">
              {rules.map((r) => <li key={r}>{r}</li>)}
            </ol>
            <label className="mt-3 flex items-center gap-2 text-[14px]">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> I agree to the circle rules
            </label>
          </div>
        ) : null}
        {ageBands.length ? (
          <label className="flex items-center gap-2 text-[14px]">
            <input type="checkbox" checked={ageOk} onChange={(e) => setAgeOk(e.target.checked)} /> This circle is for {ageBands.join(', ')}. I confirm I am in that age range.
          </label>
        ) : null}
        {asks ? <p className="m-0 text-[13px] text-muted">This circle is private: the admins see your request and let you in.</p> : null}
        <Button variant="primary" block disabled={busy || (rules.length > 0 && !agreed) || (ageBands.length > 0 && !ageOk)} onClick={() => onJoin(ageOk)}>
          {busy ? 'One moment…' : asks ? 'Send request' : invited ? 'Accept invite' : 'Join circle'}
        </Button>
      </div>
    </Sheet>
  );
}

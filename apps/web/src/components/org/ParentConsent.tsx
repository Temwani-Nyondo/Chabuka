import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy } from 'lucide-react';
import { Button, Chip, ErrorNote, Section } from '../ui';
import { Field, fieldCls } from '../CompetitionForms';
import * as api from '../../lib/consent';

// The school's side of parent consent: a link for each class, who is waiting to be confirmed, and how far each class is.

export default function ParentConsent({ token, orgId, isDirector, groups, onChanged }: { token: string; orgId: string; isDirector: boolean; groups: { id: string; name: string }[]; onChanged: () => void }) {
  const [board, setBoard] = useState<api.ConsentBoard | null>(null);
  const [label, setLabel] = useState('');
  const [groupId, setGroupId] = useState('');
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.fetchConsentBoard(token, orgId).then(setBoard).catch((e: Error) => setError(e.message));
  }, [token, orgId]);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };
  const url = (code: string) => `${window.location.origin}/consent/${code}`;

  if (!board) return error ? <ErrorNote>{error}</ErrorNote> : null;
  return (
    <>
      <Section title="Parent sign-up">
        <p className="mb-3 text-[14px] text-muted">
          Parents agree first, then add their own child. Share one link per class in its WhatsApp group or print it on a letter. For a parent without a smartphone, use the <Link to="/consent-notice">paper form</Link> and upload the pupil with the form&apos;s date and number.
        </p>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        {!board.agreed ? (
          <div className="flex flex-col gap-2 text-[14px]">
            <p className="m-0">
              Before any child is added, the director accepts the <Link to="/safeguarding">safeguarding policy</Link> and the <Link to="/school-agreement">data agreement</Link>.
            </p>
            {isDirector ? (
              <Button variant="primary" disabled={busy} onClick={() => void run(() => api.acceptAgreement(token, orgId))}>
                I accept them
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            <ul className="mb-3 flex flex-col divide-y divide-line">
              {board.links.map((l) => (
                <li key={l.code} className="flex flex-wrap items-center gap-2 py-2 text-[14px]">
                  <strong className="min-w-0 flex-1">{l.label}</strong>
                  <Button size="sm" variant="ghost" icon={<Copy size={14} />} onClick={() => void navigator.clipboard?.writeText(url(l.code)).then(() => setCopied(l.code))}>
                    {copied === l.code ? 'Copied' : 'Copy link'}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.revokeParentLink(token, l.code))}>
                    Close
                  </Button>
                </li>
              ))}
            </ul>
            {groups.length ? (
              <div className="mb-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Which class">
                {groups.map((g) => (
                  <Chip key={g.id} on={groupId === g.id} onClick={() => { setGroupId(g.id); setLabel(g.name); }}>{g.name}</Chip>
                ))}
              </div>
            ) : null}
            <div className="flex flex-wrap items-end gap-2">
              <Field label="New link for">
                <input className={fieldCls} value={label} onChange={(e) => { setLabel(e.target.value); setGroupId(''); }} placeholder="Grade 6 Blue" maxLength={80} />
              </Field>
              <Button variant="primary" disabled={busy || !label.trim()} onClick={() => void run(async () => { await api.createParentLink(token, orgId, label.trim(), groupId || undefined); setLabel(''); setGroupId(''); })}>
                Make link
              </Button>
            </div>
          </>
        )}
      </Section>

      {board.waiting.length ? (
        <Section title={`To confirm (${board.waiting.length})`}>
          <p className="mb-2 text-[14px] text-muted">Confirm only children you know are your pupils.</p>
          <ul className="flex flex-col divide-y divide-line">
            {board.waiting.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center gap-2 py-2 text-[14px]">
                <span className="min-w-0 flex-1">
                  <strong>{w.child}</strong>
                  <span className="text-muted">
                    {w.birthDate ? ` · born ${w.birthDate}` : ''}{w.sex ? ` · ${w.sex === 'female' ? 'F' : 'M'}` : ''}{w.group ? ` · ${w.group}` : ''}{w.parent ? ` · added by ${w.parent}` : ''}
                  </span>
                </span>
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => api.decideConsent(token, w.id, true))}>Confirm</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.decideConsent(token, w.id, false))}>Not our pupil</Button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {board.progress.length ? (
        <Section title="Progress by class">
          <ul className="flex flex-col divide-y divide-line">
            {board.progress.map((g) => (
              <li key={g.name} className="flex justify-between gap-2 py-2 text-[14px]">
                <span>{g.name}</span>
                <span className="text-muted">{g.confirmed}{g.pupils ? ` of ${g.pupils}` : ''} confirmed{g.waiting ? `, ${g.waiting} waiting` : ''}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}

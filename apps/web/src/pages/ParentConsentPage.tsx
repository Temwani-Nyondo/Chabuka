import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Button, Card, Chip, ErrorNote, PageHeader } from '../components/ui';
import { Field, fieldCls } from '../components/CompetitionForms';
import JoinGate from '../components/JoinGate';
import * as api from '../lib/consent';
import * as fam from '../lib/family';

// The school's link: a parent reads what is kept, agrees, and adds their child. The school then confirms the pupil.

const NO_CHOICES: api.ConsentChoices = { publicName: false, photos: false, publicResults: false, liveStream: false };

export default function ParentConsentPage() {
  const { code = '' } = useParams();
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [p, setP] = useState<api.ParentLinkPreview | null>(null);
  const [children, setChildren] = useState<fam.Child[]>([]);
  const [childId, setChildId] = useState('');
  const [name, setName] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [sex, setSex] = useState<'male' | 'female' | ''>('');
  const [askMyDob, setAskMyDob] = useState(false);
  const [myDob, setMyDob] = useState('');
  const [isGuardian, setIsGuardian] = useState(false);
  const [takePart, setTakePart] = useState(false);
  const [choices, setChoices] = useState(NO_CHOICES);
  const [done, setDone] = useState<'waiting' | 'confirmed' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.parentLinkPreview(code).then(setP).catch((e: Error) => setError(e.message));
  }, [code]);
  useEffect(() => {
    if (token) fam.fetchFamily(token).then((r) => setChildren(r.children)).catch(() => undefined);
  }, [token]);

  const ready = isGuardian && takePart && (childId || (name.trim().length > 1 && birthDate && sex)) && (!askMyDob || myDob);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.giveConsent(token, {
        code,
        ...(childId ? { childId } : { child: { name: name.trim(), birthDate, sex: sex as 'male' | 'female' } }),
        ...(myDob ? { parentBirthDate: myDob } : {}),
        isGuardian,
        takePart,
        ...choices,
      });
      setDone(r.state);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not save your consent.';
      if (message.includes('your own date of birth')) setAskMyDob(true);
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const closed = p?.state === 'closed' ? 'This link is closed. Ask the school for a new one.' : null;
  return (
    <JoinGate
      title={p ? `${p.orgName} asks for your consent` : 'Parent consent'}
      loading={!p && !error}
      closed={closed ?? (!p ? error : null)}
      details={
        <>
          <p className="m-0">
            {p?.orgName ?? 'The school'} runs its sport ({p?.label}) on Chabuka. Nothing about your child is kept until you agree. You then add them, and the school confirms they are its pupil.
          </p>
          <p className="m-0 text-muted">
            Sign up as yourself, the parent or guardian. <Link to="/consent-notice">Read the full notice</Link>.
          </p>
        </>
      }
    >
      <div className="mx-auto flex max-w-md flex-col gap-4 px-4 pb-8 pt-4">
        <PageHeader title="Parent consent" />
        {closed ? <ErrorNote>{closed}</ErrorNote> : null}
        {done ? (
          <Card className="flex flex-col gap-2 p-4 text-[14px]">
            <p className="m-0 font-semibold">{done === 'waiting' ? `Sent to ${p?.orgName}.` : 'Your choices are saved.'}</p>
            {done === 'waiting' ? <p className="m-0">You will be told when the school confirms your child.</p> : null}
            <p className="m-0"><Link to="/family">Open Family</Link> to change your choices or withdraw consent at any time.</p>
          </Card>
        ) : p?.state === 'open' ? (
          <Card className="flex flex-col gap-3 p-4 text-[14px]">
            <p className="m-0">
              <strong>{p.orgName}</strong>, {p.label}. Chabuka keeps your child&apos;s name, date of birth and sex, and the teams, games and results from school sport. Only you and the school staff responsible see them.{' '}
              <Link to="/consent-notice">Full notice</Link>
            </p>
            {children.length ? (
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Which child">
                {children.map((c) => (
                  <Chip key={c.id} on={childId === c.id} onClick={() => setChildId(c.id)}>{c.name}</Chip>
                ))}
                <Chip on={!childId} onClick={() => setChildId('')}>Another child</Chip>
              </div>
            ) : null}
            {!childId ? (
              <>
                <Field label="Child's full name">
                  <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
                </Field>
                <Field label="Child's date of birth">
                  <input className={fieldCls} type="date" value={birthDate} onChange={(e) => setBirthDate(e.target.value)} />
                </Field>
                <div className="flex gap-2" role="radiogroup" aria-label="Sex">
                  <Chip on={sex === 'female'} onClick={() => setSex('female')}>Girl</Chip>
                  <Chip on={sex === 'male'} onClick={() => setSex('male')}>Boy</Chip>
                </div>
              </>
            ) : null}
            {askMyDob ? (
              <Field label="Your own date of birth">
                <input className={fieldCls} type="date" value={myDob} onChange={(e) => setMyDob(e.target.value)} />
              </Field>
            ) : null}
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={isGuardian} onChange={(e) => setIsGuardian(e.target.checked)} />
              <span>I am this child&apos;s parent or legal guardian.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={takePart} onChange={(e) => setTakePart(e.target.checked)} />
              <span>I agree to my child taking part and being listed for the school&apos;s teams and events. (Needed)</span>
            </label>
            <p className="m-0 font-semibold">Your choice. All off unless you tick them.</p>
            {api.CHOICE_LABEL.map(([key, label]) => (
              <label key={key} className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={choices[key]} onChange={(e) => setChoices({ ...choices, [key]: e.target.checked })} />
                <span>{label}</span>
              </label>
            ))}
            {error ? <ErrorNote>{error}</ErrorNote> : null}
            <Button variant="primary" disabled={busy || !ready} onClick={() => void send()}>
              Give consent
            </Button>
          </Card>
        ) : null}
      </div>
    </JoinGate>
  );
}

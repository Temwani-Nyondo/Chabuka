import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { reportConcern } from '../lib/fees';
import { fieldCls } from '../components/CompetitionForms';
import { Button, Card, ErrorNote, PageHeader } from '../components/ui';

export default function SafeguardingReportPage() {
  const { session } = useAuth();
  const [params] = useSearchParams();
  const [about, setAbout] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = () => {
    if (!session?.access_token) return;
    setBusy(true);
    setError(null);
    reportConcern(session.access_token, about, params.get('from') ?? undefined)
      .then(() => setSent(true))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3 px-4 pb-28 pt-3 lg:pb-8">
      <PageHeader title="Report a safeguarding concern" sub="Worried about a child's safety? Tell us." back="/" />
      <Card className="flex flex-col gap-3 p-4 text-[14px]">
        <p className="m-0"><strong>If a child is in immediate danger, contact the police first.</strong></p>
        {sent ? (
          <p className="m-0">Thank you. Your report has been sent and we aim to answer within 24 hours. Tell your school or club&apos;s safeguarding lead too.</p>
        ) : (
          <>
            <textarea className={fieldCls} rows={6} maxLength={4000} value={about} onChange={(e) => setAbout(e.target.value)} placeholder="What happened or worries you, where and when, and which team or school." />
            <ErrorNote>{error}</ErrorNote>
            <Button variant="primary" disabled={busy || about.trim().length < 10} onClick={send}>Send report</Button>
          </>
        )}
        <Link to="/safeguarding" className="font-semibold text-ink underline">How Chabuka protects children</Link>
      </Card>
    </div>
  );
}

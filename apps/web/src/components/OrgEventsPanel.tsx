import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BadgeCheck, ExternalLink, Plus } from 'lucide-react';
import * as api from '../lib/orgs';
import type { OrgView } from '../lib/orgs';
import { uploadImage } from '../lib/upload';
import { Badge, Button, Card, EmptyState, ErrorNote, Section } from './ui';
import { fieldCls } from './CompetitionForms';

const STATUS_LABEL: Record<string, string> = { registration: 'Entries open', live: 'Live', finished: 'Finished', cancelled: 'Cancelled' };

// The organisation's events and public face: create events hosted by the organisation, edit what the public page
// says, and (for charities) send the registration that unlocks fundraising.
export default function OrgEventsPanel({ token, view, onChanged }: { token: string; view: OrgView; onChanged: () => void }) {
  const navigate = useNavigate();
  const org = view.org;
  const canManage = view.role === 'director' || view.role === 'admin';
  const approved = org.review_status === 'approved';
  const [about, setAbout] = useState(org.about ?? '');
  const [website, setWebsite] = useState(org.website ?? '');
  const [registrar, setRegistrar] = useState('');
  const [regNumber, setRegNumber] = useState('');
  const [docUrl, setDocUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const charity = org.charity_status ?? 'none';

  return (
    <div className="flex flex-col gap-4">
      {error ? <ErrorNote>{error}</ErrorNote> : null}

      <Section
        title="Events"
        action={canManage && approved ? <Button size="sm" variant="primary" icon={<Plus size={15} />} onClick={() => navigate(`/competitions/new?org=${org.id}`)}>New event</Button> : undefined}
      >
        {!approved ? <p className="mb-2 text-[14px] text-muted">Events open once Chabuka has approved the organisation.</p> : null}
        {view.events.length === 0 ? (
          <EmptyState title="No events yet" body="Tournaments and leagues you host as this organisation show here and on your public page." />
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {view.events.map((e) => (
              <li key={e.id} className="flex items-center gap-2 py-2 text-[14px]">
                <Link to={`/competitions/${e.id}`} className="min-w-0 flex-1 truncate font-semibold text-ink">{e.name}</Link>
                {e.visibility === 'private' ? <Badge tone="muted">Private</Badge> : null}
                <Badge tone={e.status === 'live' ? 'live' : e.status === 'registration' ? 'brand' : 'muted'}>{STATUS_LABEL[e.status] ?? e.status}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {approved ? (
        <Section title="Public page">
          <p className="mb-2 text-[14px] text-muted">Anyone with the link sees who you are, your public events and your totals. Never your roster or staff.</p>
          <Link to={`/o/${org.id}`} target="_blank" className="inline-flex items-center gap-1 text-[14px] font-semibold underline">
            Open your public page <ExternalLink size={14} />
          </Link>
          {canManage ? (
            <div className="mt-3 flex flex-col gap-2">
              <label className="text-[13px] font-semibold" htmlFor="org-about">About</label>
              <textarea id="org-about" className={`${fieldCls} h-24 py-2`} maxLength={1000} value={about} onChange={(e) => setAbout(e.target.value)} placeholder="What you do and why you play." />
              <label className="text-[13px] font-semibold" htmlFor="org-web">Website</label>
              <input id="org-web" className={fieldCls} value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" />
              <Button
                className="self-start"
                disabled={busy}
                onClick={() => void run(() => api.updateOrgDetails(token, { orgId: org.id, about: about.trim(), website: website.trim() })).then((ok) => {
                  if (ok) {
                    setSaved(true);
                    window.setTimeout(() => setSaved(false), 2000);
                  }
                })}
              >
                {saved ? 'Saved' : 'Save'}
              </Button>
            </div>
          ) : null}
        </Section>
      ) : null}

      {approved && (org.kind === 'ngo' || org.kind === 'faith' || org.kind === 'community' || charity !== 'none') ? (
        <Section title="Fundraising">
          {charity === 'verified' ? (
            <Card className="flex items-center gap-2 p-3 text-[14px]"><BadgeCheck size={18} /> Registered charity, checked by Chabuka. Your events can raise money for your cause.</Card>
          ) : charity === 'submitted' ? (
            <p className="text-[14px] text-muted">Chabuka is checking your registration. We will let you know.</p>
          ) : view.role !== 'director' ? (
            <p className="text-[14px] text-muted">Your director can send your registration so your events can raise money.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {charity === 'rejected' ? <p className="text-[14px]"><strong>Not verified.</strong> {org.charity_note ?? ''} You can send it again.</p> : null}
              <p className="text-[14px] text-muted">To raise money for a cause on Chabuka, send your registration. A Chabuka admin checks it before donations open.</p>
              <input className={fieldCls} value={registrar} onChange={(e) => setRegistrar(e.target.value)} placeholder="Registered with, for example Registrar of Societies" />
              <input className={fieldCls} value={regNumber} onChange={(e) => setRegNumber(e.target.value)} placeholder="Registration number" />
              <label className="text-[13px] font-semibold">Photo or scan of the certificate</label>
              <input
                type="file"
                accept="image/*"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void run(async () => setDocUrl(await uploadImage(`charity/${org.id}`, file)));
                }}
              />
              {docUrl ? <p className="text-[13px] text-muted">Certificate added.</p> : null}
              <Button
                variant="primary"
                className="self-start"
                disabled={busy || !registrar.trim() || !regNumber.trim() || !docUrl}
                onClick={() => void run(() => api.submitCharity(token, { orgId: org.id, registrar: registrar.trim(), registrationNumber: regNumber.trim(), documentUrl: docUrl }))}
              >
                Send for checking
              </Button>
            </div>
          )}
        </Section>
      ) : null}
    </div>
  );
}

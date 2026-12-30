import { Link } from 'react-router-dom';
import { INCLUDED_PLACES } from '@chabuka/shared';

// Shown where someone sets up a school, a club or academy with children, or an under-18 team: what it costs, what
// Chabuka does to protect children, and what they are taking on. They tick before going on.

export default function YouthSafetyIntro({ kind, agreed, onAgree }: { kind: 'school' | 'club' | 'team'; agreed: boolean; onAgree: (v: boolean) => void }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line p-3.5 text-[13px]">
      <div>
        <p className="m-0 text-[14px] font-bold">The plan</p>
        {kind === 'school' ? (
          <p className="m-0 text-muted">One yearly fee covers the school&apos;s sport: {INCLUDED_PLACES.school} teams, free house and class teams, leagues, seasons, activities and points. There is no fee per pupil. Extra teams pay the team fee.</p>
        ) : (
          <p className="m-0 text-muted">An academy or club with one youth team pays only that team&apos;s yearly fee. The organisation plan is for {INCLUDED_PLACES.organisation} teams, leagues and seasons.</p>
        )}
        <Link to="/plans" target="_blank" className="font-semibold text-ink underline">See the prices</Link>
      </div>
      <div>
        <p className="m-0 text-[14px] font-bold">How children are protected</p>
        <ul className="m-0 pl-5 text-muted">
          <li>Chabuka checks your organisation before any under-18 team or pupil.</li>
          <li>A parent consents before a child&apos;s details are entered, and can withdraw at any time.</li>
          <li>Children are hidden from search, circles and open games. Others see a short name and no photo unless the parent allows it.</li>
          <li>Staff see pupils only after your director records that they were checked. Opening a pupil list is logged.</li>
          <li>No medical notes. Children&apos;s names are not sent to the assistant&apos;s AI service.</li>
        </ul>
      </div>
      <div>
        <p className="m-0 text-[14px] font-bold">What you take on</p>
        <ul className="m-0 pl-5 text-muted">
          <li>Name a safeguarding lead and check every adult who works with the children.</li>
          <li>Get consent first, keep signed forms, and respect each parent&apos;s choices about photos, names and streams.</li>
          <li>Write to parents, not children. Report a concern or a data loss at once.</li>
        </ul>
        <p className="m-0 mt-1">
          <Link to="/safeguarding" target="_blank" className="font-semibold text-ink underline">Safeguarding rules</Link> ·{' '}
          <Link to="/school-agreement" target="_blank" className="font-semibold text-ink underline">Data agreement</Link> ·{' '}
          <Link to="/consent-notice" target="_blank" className="font-semibold text-ink underline">Parent consent form</Link>
        </p>
      </div>
      <label className="flex items-start gap-2 font-semibold">
        <input type="checkbox" className="mt-0.5" checked={agreed} onChange={(e) => onAgree(e.target.checked)} />
        <span>I have read this, and I am authorised to accept the safeguarding rules and data agreement for this organisation.</span>
      </label>
    </div>
  );
}

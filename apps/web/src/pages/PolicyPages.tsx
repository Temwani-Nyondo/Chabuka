import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { INCLUDED_PLACES } from '@chabuka/shared';

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="page page-narrow">
      <h1>{title}</h1>
      {children}
      <p className="muted">
        <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link> · <Link to="/community">Community &amp; safety</Link> ·{' '}
        <Link to="/safeguarding">Safeguarding</Link> · <Link to="/consent-notice">Parent consent</Link> ·{' '}
        <Link to="/school-agreement">School data agreement</Link> · <Link to="/data-deletion">Delete my data</Link>
      </p>
    </div>
  );
}

function Part({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="card">
      {title ? <h2>{title}</h2> : null}
      {children}
    </div>
  );
}

export const CONTACT_EMAIL = 'ahead.cglm@gmail.com';
const Mail = ({ subject }: { subject: string }) => <a href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}`}>{CONTACT_EMAIL}</a>;

export function DataDeletionPage() {
  return (
    <Shell title="Delete your data">
      <Part>
        <p>You can ask us to delete your Chabuka account and the data attached to it at any time.</p>
        <p className="muted">
          Email <Mail subject="Delete my Chabuka data" /> from the address you signed up with (or the one on your Google or Facebook account if you signed in that way),
          with the subject &ldquo;Delete my Chabuka data&rdquo;. We use that to check the request is really from you.
        </p>
        <p className="muted">
          We delete your profile and photo, sports, availability and settings, team memberships, game sign-ups, venue booking requests, notifications and agent access
          tokens. Games or results you organised for other people may stay without your name. We aim to finish within 30 days and will email you when it is done.
        </p>
      </Part>
      <Part title="Children">
        <p className="muted">
          A parent or guardian can remove their child&apos;s profile from Family at any time, or withdraw consent by emailing us. We then delete the child&apos;s
          details. Scores stay in results with no name.
        </p>
      </Part>
      <Part title="What we may keep">
        <p className="muted">
          Ticket, entry and fee payments are handled by WaitApp, and payment records held there are kept as the law requires. A safeguarding report and what was
          done about it may be kept where the law or a child&apos;s safety requires it.
        </p>
        <p className="muted">If you signed in with Facebook, you can also remove Chabuka in your Facebook settings under Apps and Websites.</p>
      </Part>
    </Shell>
  );
}

export function PrivacyPage() {
  return (
    <Shell title="Privacy">
      <Part>
        <p>
          Chabuka is run by WaitApp Online Orders, a business registered in Zambia, Plot 1177, New Avondale, Lusaka. This page says what Chabuka keeps, why, who can
          see it, where it goes and how to have it removed. Questions about your data: <Mail subject="My Chabuka data" />.
        </p>
      </Part>
      <Part title="What we keep, and why">
        <p className="muted"><strong>Your account:</strong> your name, how you sign in and what you add to your profile (photo, town and area, sports and level, optional year of birth shown only as an age band, optional gender). So people can find games and teams.</p>
        <p className="muted"><strong>What you do:</strong> games, teams, circles, tournaments, results and bookings you take part in, for your record and your teams&apos; records.</p>
        <p className="muted"><strong>Race entries:</strong> the runner&apos;s name, gender and age group, a phone number and an emergency contact. We keep no medical notes. The phone number and emergency contact are removed 30 days after the race.</p>
        <p className="muted"><strong>Organisations:</strong> staff of a school, club, academy or charity, who confirmed that a member of staff was checked, and who opened a list of pupils and on which day. A charity that wants to raise money also gives its registration details and certificate.</p>
        <p className="muted"><strong>Payments:</strong> paid on WaitApp. Chabuka keeps that a payment was made and its amount, never card or mobile money details. A company ordering a sponsorship gives a contact name, email and phone, which the event&apos;s organisers see.</p>
        <p className="muted"><strong>Public pages:</strong> we count how many people open an event&apos;s public page, once per visitor per day, with a one-way code that cannot be turned back into who you are.</p>
        <p className="muted">There is no private chat in Chabuka. Circle posts and polls are seen by that circle.</p>
      </Part>
      <Part title="Children">
        <p className="muted">
          Anyone under 18 is a child. A child cannot sign up alone. A parent or guardian agrees first, then the child&apos;s name, date of birth and sex are kept with
          the link to that parent and the team, school or club they play for. Taking part is the only required consent. Showing the full name publicly, photos, public
          results and appearing in a live stream are each optional and off until the parent turns them on. See the <Link to="/consent-notice">parent consent notice</Link>{' '}
          and <Link to="/safeguarding">Safeguarding</Link>.
        </p>
      </Part>
      <Part title="Who can see it">
        <p className="muted">
          Public pages show events, fixtures, results, team names, sponsors and totals, never contact details. A child is seen in full only by their parents and by
          checked staff of their school or club. Others see a shortened name and no photo unless the parent allowed it. Teammates, organisers of what you join and
          venues you book see what they need for that. We never sell personal data or use it for advertising.
        </p>
      </Part>
      <Part title="Who helps us run it, and where your data is">
        <p className="muted">Your data leaves Zambia. The database is stored in France (Supabase). The server runs in Belgium and the website is served by Google (Google Cloud and Firebase), which also delivers notifications and maps.</p>
        <p className="muted">Email is sent by Resend. Payments go through WaitApp and its payment providers, which receive the payer&apos;s name, email or phone to take the payment and send receipts. Error reports go to Sentry.</p>
        <p className="muted"><strong>Gaffer, the assistant:</strong> what you ask is sent to the AI services that answer it (Baseten and Meta), outside Zambia. Names and birth dates of children that Chabuka holds are removed from what Gaffer looks up before it is sent. Do not type a child&apos;s details into Gaffer yourself. If you connect your own assistant, the same removal applies.</p>
      </Part>
      <Part title="Keeping it, and your rights">
        <p className="muted">
          We keep your information while your account is open. You may ask to see it, correct it, stop a use of it, withdraw consent or have it deleted: see{' '}
          <Link to="/data-deletion">Delete my data</Link>. If we do not answer, you can complain to the Data Protection Commissioner of Zambia.
        </p>
      </Part>
    </Shell>
  );
}

export function TermsPage() {
  return (
    <Shell title="Terms">
      <Part>
        <p>Chabuka helps people organise and follow grassroots sport. By using it you agree to:</p>
        <p className="muted">Be 18 or older to hold your own account (a parent may give a 16 or 17 year old a linked login). Give true details, and only enter or manage someone else when you have the right to. Show up for games you join, or withdraw in time. Follow the community and safeguarding rules.</p>
      </Part>
      <Part title="What is free and what has a yearly fee">
        <p className="muted">People and circles are free. A team pays a yearly fee to compete. A club or organisation pays to run leagues, seasons and several teams, with {INCLUDED_PLACES.organisation} teams of its own included. A school, college or university pays for its whole programme, with {INCLUDED_PLACES.school} teams included. Prices are on the <Link to="/plans">Plans</Link> page and at payment.</p>
        <p className="muted">A new team or organisation has 30 free days. A person gets one free period in 12 months. After a fee runs out there are 14 more days; then new events and changes stop, running leagues finish and nothing is deleted.</p>
        <p className="muted">A team given one of an organisation&apos;s places keeps it for the year once it competes. A team that leaves has 30 days before its own fee is due, and the place stays used. House and class teams are free and play only in their own school&apos;s events.</p>
        <p className="muted">A yearly fee is refunded in full if asked within 14 days and no team on it has competed.</p>
      </Part>
      <Part title="Teams, circles and typed-in names">
        <p className="muted">A team is one side playing under one name. Its sport cannot change and its name is fixed while it is in a running competition. An organiser may type in a team&apos;s name; it is only a name until its captain claims it.</p>
        <p className="muted">Circles are for adults and do not compete. Their teams do, and pay like any team. A person may run up to five circles.</p>
      </Part>
      <Part title="Money">
        <p className="muted">Tickets, entry fees, memberships, donations, sponsorships, bookings and yearly fees are paid on WaitApp, under WaitApp&apos;s terms. A service fee of 5% applies (in Zambia not less than K5 a payment), paid by the buyer, except venue and grounds bookings, where the owner pays it. The smallest paid price in Zambia is K20. Chabuka itself never holds the money.</p>
        <p className="muted">Refunds of sales follow the organiser&apos;s refund setting and WaitApp&apos;s refund rules. An organiser who cancels after people paid must cancel and refund on WaitApp.</p>
      </Part>
      <Part title="Organisers">
        <p className="muted">When you create an event you are responsible for it: the right to run it and use the venue, names and images, honest descriptions, any permit or registration the law requires, and the safety of participants and spectators. We may unpublish an event or suspend an organiser that is misleading, unsafe or against these terms.</p>
      </Part>
      <Part title="Schools, clubs and academies">
        <p className="muted">Under-18 teams exist only inside an organisation Chabuka has approved. The organisation is responsible for the children in its care, for checking every person it gives access to pupils, and for parent consent before any child&apos;s details are entered. It accepts the <Link to="/school-agreement">school data agreement</Link>.</p>
      </Part>
      <Part title="The service">
        <p className="muted">Fixtures, results and standings come from what organisers and captains record, and schedules can change. Chabuka is provided as it is; we work to keep it running and accurate but cannot promise it always will be. We may suspend an account that breaks these terms.</p>
      </Part>
    </Shell>
  );
}

export function CommunityPage() {
  return (
    <Shell title="Community & safety">
      <Part>
        <p>Sport first, everyone welcome.</p>
        <p className="muted">Meet at public venues, ideally listed ones. Beginners are never shamed. Start on time, respect officials and opponents, and look after new players. If something feels wrong, tell the organiser or venue, and stop joining that group.</p>
        <p className="muted">Report a person or team from their profile. Accounts that repeatedly fail to show up, harass or endanger others lose access.</p>
      </Part>
      <Part title="Ages">
        <p className="muted">You must be 18 to sign up. Under-16s play only in a youth team run by an approved school, club or academy. A parent may also add a 16 or 17 year old to an adult team. Children cannot join circles or open pickup games, are hidden from search and cannot be challenged to games involving money.</p>
      </Part>
      <Part title="Worried about a child?">
        <p className="muted">If a child is in immediate danger, contact the police first. Then <Link to="/safeguarding/report">report a safeguarding concern</Link> or email <Mail subject="Child safety concern" />. We aim to answer within 24 hours.</p>
      </Part>
    </Shell>
  );
}

export function SafeguardingPage() {
  return (
    <Shell title="Safeguarding">
      <Part>
        <p>This is how Chabuka protects children, and what every school, club and academy must do.</p>
        <p><Link to="/safeguarding/report" className="btn btn-primary">Report a safeguarding concern</Link></p>
        <p className="muted">If a child is in immediate danger, contact the police first.</p>
      </Part>
      <Part title="Who is responsible">
        <p className="muted">The school, club or academy is responsible for the children in its care, and names a safeguarding lead among its staff. Chabuka checks each organisation before it can hold children&apos;s details, and acts on reports about the service.</p>
      </Part>
      <Part title="Staff and coaches">
        <p className="muted">Check every adult before giving them access to children: identity, references, and police clearance where your rules or the law require it. The director records that each was checked; until then that person sees no pupil list. Remove access on the day someone leaves.</p>
      </Part>
      <Part title="Contact with children">
        <p className="muted">Write to parents, not to children. Do not be alone with a child out of sight of others. Do not give lifts or meet a child privately without a parent&apos;s agreement. No bullying, humiliation or physical punishment.</p>
      </Part>
      <Part title="Photos, streams and names">
        <p className="muted">Only with the parent&apos;s consent for that use. Never post a child&apos;s school, home area or timetable beside their photo. Take down a picture as soon as a parent asks.</p>
      </Part>
      <Part title="Reporting and escalation">
        <p className="muted">Tell your safeguarding lead and report it here. We aim to answer within 24 hours. We may suspend accounts or events while it is looked at, and share what we hold with the police or the child protection authorities where a child may be at risk. Nobody is penalised for reporting honestly.</p>
      </Part>
    </Shell>
  );
}

export function ConsentNoticePage() {
  return (
    <Shell title="Parent or guardian consent">
      <Part>
        <p>For a parent or guardian, before a school, club or academy records your child on Chabuka. Version 2027-01.</p>
        <p className="muted"><strong>Who holds the data:</strong> WaitApp Online Orders (Chabuka), Lusaka, together with the school or club you name.</p>
        <p className="muted"><strong>What is kept:</strong> your child&apos;s name, date of birth, sex, class or group, teams, results, and your link to them. No medical notes.</p>
        <p className="muted"><strong>Why:</strong> to put your child in the right team and age group and to record fixtures and results.</p>
        <p className="muted"><strong>Where:</strong> outside Zambia (France and Belgium). <strong>How long:</strong> until you withdraw or ask us to delete it.</p>
        <p className="muted"><strong>Your choices:</strong> withdraw at any time from Family or by writing to <Mail subject="Withdraw consent" />. Read <Link to="/privacy">Privacy</Link> and <Link to="/safeguarding">Safeguarding</Link>.</p>
      </Part>
      <Part title="Form">
        <p>School or club: ______________________________</p>
        <p>Child&apos;s full name: ______________________________</p>
        <p>Date of birth: ______________ Sex: ______ Class or group: ______________</p>
        <p>[ ] <strong>Required:</strong> my child may take part and be listed for their school&apos;s or club&apos;s teams and events.</p>
        <p>[ ] Their full name may be shown publicly.</p>
        <p>[ ] Photos of them may be used.</p>
        <p>[ ] Their results may be shown publicly.</p>
        <p>[ ] They may appear in a live stream.</p>
        <p>I am this child&apos;s parent or legal guardian, I am 18 or older, and I have read the notice above.</p>
        <p>Name: ______________________ Phone or email: ______________________</p>
        <p>Signature: __________________ Date: ______________</p>
        <p className="muted">The school keeps the signed form and records its date and number on Chabuka.</p>
      </Part>
      <p><button type="button" className="btn" onClick={() => window.print()}>Print this form</button></p>
    </Shell>
  );
}

export function SchoolAgreementPage() {
  return (
    <Shell title="School data agreement">
      <Part>
        <p>Between WaitApp Online Orders (Chabuka) and a school, college, club or academy that records children. Version 2027-01. It is accepted by the person who sets the organisation up.</p>
      </Part>
      <Part title="The organisation will">
        <p className="muted">Get a parent&apos;s or guardian&apos;s consent before entering any child, and keep signed forms safely. Enter only what is asked, and no medical or other sensitive notes. Check every person given access to pupils and remove them when they leave. Follow the <Link to="/safeguarding">Safeguarding</Link> rules and name a safeguarding lead. Tell Chabuka at once, and within 24 hours at the latest, of any loss or misuse of pupil data. Respect a parent&apos;s choices about names, photos, results and streams, including outside Chabuka.</p>
      </Part>
      <Part title="Chabuka will">
        <p className="muted">Use pupil data only to run the organisation&apos;s sport, never sell it or advertise with it. Limit access to parents and checked staff. Keep it secure, record who opens pupil lists, delete it when a parent withdraws, and tell the organisation and the Data Protection Commissioner of a breach as the law requires. Data is stored outside Zambia, as the <Link to="/privacy">Privacy</Link> page sets out.</p>
      </Part>
      <Part title="Ending it">
        <p className="muted">Either side may end it. On request we delete the organisation&apos;s pupil records that no parent wants to keep, leaving results without names.</p>
      </Part>
    </Shell>
  );
}

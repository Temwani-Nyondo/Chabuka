import { Link } from 'react-router-dom';

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="page page-narrow">
      <h1>{title}</h1>
      {children}
      <p className="muted">
        <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link> ·{' '}
        <Link to="/community">Community &amp; safety</Link> ·{' '}
        <Link to="/data-deletion">Delete my data</Link>
      </p>
    </div>
  );
}

const DELETION_EMAIL = 'ahead.cglm@gmail.com';

export function DataDeletionPage() {
  return (
    <Shell title="Delete your data">
      <div className="card">
        <p>You can ask us to delete your Chabuka account and the data attached to it at any time.</p>
        <p className="muted">
          How to ask: email{' '}
          <a href={`mailto:${DELETION_EMAIL}?subject=Delete%20my%20Chabuka%20data`}>{DELETION_EMAIL}</a>{' '}
          from the email address you signed up with (or the one on your Google or Facebook account if
          you signed in that way), with the subject &ldquo;Delete my Chabuka data&rdquo;. We use that
          to check the request is really from you.
        </p>
        <p className="muted">
          What we delete: your profile and photo, your sports, availability and settings, your
          team memberships, game sign-ups, venue booking requests, notifications and agent access
          tokens. Games or results you organised for other people may stay without your name.
        </p>
        <p className="muted">
          Ticket payments are handled by WaitApp, not by Chabuka. Payment and ticket records held
          there may be kept as the law requires, under WaitApp&rsquo;s own policy.
        </p>
        <p className="muted">
          We aim to finish within 30 days and will email you when it is done. If you signed in with
          Facebook, you can also remove Chabuka from your Facebook settings under Apps and Websites.
        </p>
      </div>
    </Shell>
  );
}

export function PrivacyPage() {
  return (
    <Shell title="Privacy">
      <div className="card">
        <p>
          Chabuka is run by WaitApp Online Orders, a business registered in Zambia, Plot 1177, New Avondale, Lusaka. This
          page says what Chabuka keeps, why, who can see it, and how to have it removed.
        </p>
      </div>
      <div className="card">
        <h2>What we keep, and why</h2>
        <p className="muted">
          <strong>Your account:</strong> your name, how you sign in, and the profile you choose to fill in (photo, town and
          area, sports and level, an optional year of birth shown only as an age band, optional gender). It lets people find
          games and teams.
        </p>
        <p className="muted">
          <strong>What you do:</strong> the games, teams, tournaments, results and bookings you take part in, so they show on
          your record and your teams&apos; records.
        </p>
        <p className="muted">
          <strong>Race and event entries:</strong> when you enter a race we ask for the runner&apos;s date of birth and
          category, to check the race&apos;s age limit and place the runner in an age group for the results, plus a phone
          number and an emergency contact for race day. Entering yourself, you can keep your date of birth on your profile so
          you are not asked again. The organisers of that event see the entry details they need to run it safely.
        </p>
        <p className="muted">
          <strong>Children:</strong> a child&apos;s name, date of birth and sex, the parent or guardian linked to them, the
          school or club roster they are on, and the consent choices their parent or guardian makes. See Community &amp;
          safety for how children are protected.
        </p>
        <p className="muted">
          <strong>Organisations:</strong> the staff of a school, club or charity, and, for a charity that wants to raise
          money, its registration details and a copy of its certificate, which Chabuka admins check.
        </p>
        <p className="muted">
          <strong>Payments:</strong> tickets, entry fees, donations and sponsorships are paid on WaitApp. Chabuka keeps a
          record that a payment was made and its amount, never card or mobile money details. A company that orders a
          sponsorship gives a contact name, email and phone, which the event&apos;s organisers see.
        </p>
        <p className="muted">
          <strong>Public pages:</strong> we count how many people open an event&apos;s public page, once per visitor per day,
          using a one-way code that cannot be turned back into who you are or where you were.
        </p>
        <p className="muted">
          <strong>Gaffer, the assistant:</strong> what you ask Gaffer is sent to the AI service that answers it. Gaffer acts
          as you, under the same rules as the app. We keep only the short notes you ask Gaffer to remember, and you can ask it
          to forget them. Agent access tokens are stored only as a one-way hash.
        </p>
        <p className="muted">There is no chat between users in Chabuka, so there are no private messages to store.</p>
      </div>
      <div className="card">
        <h2>Who can see it</h2>
        <p className="muted">
          Public event and organisation pages show events, fixtures, results, team names, sponsors and totals, never players,
          contact details or anything about individual children. Your teammates, the organisers of what you join and the
          venues you book see what they need for that. Payments go through WaitApp, which receives the buyer&apos;s name and
          email to issue tickets and receipts. We never sell personal data or use it for advertising.
        </p>
      </div>
      <div className="card">
        <h2>Keeping it and removing it</h2>
        <p className="muted">
          We keep your information while your account is open. You can change your profile at any time, and ask us to delete
          your account: we delete your profile, photo, settings, team memberships, sign-ups and booking requests, and games or
          results you organised for other people may stay without your name. A parent or guardian can remove their
          child&apos;s profile from Family at any time. See{' '}
          <Link to="/data-deletion">Delete my data</Link>, or email{' '}
          <a href={`mailto:${DELETION_EMAIL}?subject=My%20Chabuka%20data`}>{DELETION_EMAIL}</a> to see, correct or remove
          what we hold about you.
        </p>
      </div>
    </Shell>
  );
}

export function TermsPage() {
  return (
    <Shell title="Terms">
      <div className="card">
        <p>Chabuka helps people organise and follow grassroots sport. By using it you agree to:</p>
        <p className="muted">
          Show up for games you join, or withdraw in time. Give true details about yourself, and only enter or manage
          someone else (a child, a teammate) when you have the right to. Follow the community rules.
        </p>
        <p className="muted">
          Tickets, entry fees, donations, sponsorships and venue bookings are paid on WaitApp, under WaitApp&apos;s terms,
          fees and refund rules. Chabuka never holds the money.
        </p>
        <p className="muted">
          Fixtures, results and standings come from what organisers and captains record. Schedules can change, so confirm
          with your organiser on the day. Chabuka is provided as it is; we work to keep it running and accurate but cannot
          promise it will always be available. We may suspend an account that breaks these terms or the community rules.
        </p>
      </div>
      <div className="card">
        <h2>Organiser terms: events, tournaments and fundraising</h2>
        <p className="muted">
          When you create an event on Chabuka you are its organiser and you are responsible for it. You must have the right
          to run it and to use the venue, names, logos and images you add, and you must describe the event, its cause and any
          fundraising honestly. If your event raises money for a cause, you are responsible for any registration, permits or
          reporting the law requires of you. Public events can be seen by anyone with the link; make an event private if it
          should not be.
        </p>
        <p className="muted">
          Entry fees and tickets are sold through WaitApp, in the currency of your WaitApp account, and paid out to you by
          WaitApp under its terms and fees. Chabuka never holds the money. Refunds follow your event&apos;s refund setting and
          WaitApp&apos;s refund rules.
        </p>
        <p className="muted">
          You are responsible for the safety of participants and spectators at your event, including first aid and
          safeguarding at the venue. Events involving children must follow your organisation&apos;s safeguarding policy and can
          only be run by an organisation Chabuka has approved. Our community rules apply to everything you post, and we may
          unpublish an event or suspend an organiser that is misleading, unsafe or against these terms.
        </p>
      </div>
    </Shell>
  );
}

export function CommunityPage() {
  return (
    <Shell title="Community & safety">
      <div className="card">
        <p>Sport first, everyone welcome:</p>
        <p className="muted">
          Meet at public venues, ideally listed ones. Beginners are never shamed — tiers reward
          showing up, not skill, and Chabuka has no individual skill rankings.
        </p>
        <p className="muted">
          Captains and organisers set the tone: start on time, respect officials and opponents,
          and look after new players. If something feels wrong at a game, tell the organiser or
          venue contact first, and stop joining that group.
        </p>
        <p className="muted">
          Report a problem through the organiser of the match or tournament involved. Accounts
          that repeatedly no-show, harass, or endanger others lose access.
        </p>
      </div>
      <div className="card">
        <h2>Child safety and safeguarding</h2>
        <p className="muted">
          You need to be 16 or older to have your own Chabuka login. Children under 16 do not log in: a parent or guardian
          adds and manages them. A 16 or 17 year old can have their own login, linked to their parent or guardian until they
          turn 18.
        </p>
        <p className="muted">
          A child&apos;s parent or guardian manages their profile, can invite a second guardian, decides whether the
          child&apos;s name, photo and results may be shown to others, and can remove the profile at any time. Schools and
          clubs can list pupils on a roster; a parent links to their child only by confirming the child&apos;s date of birth.
        </p>
        <p className="muted">
          Children are hidden from public search, cannot join open pickup games, circles or &ldquo;free tonight&rdquo; lists,
          and cannot be challenged to games involving money. Child profiles are being switched on gradually, for schools,
          clubs and organisations Chabuka has approved. Every organisation that handles children&apos;s details must be
          approved by Chabuka first, and is responsible for its own safeguarding duties towards the children in its care.
        </p>
        <p className="muted">
          Public event pages show team names, fixtures and results only, never players, contact details or anything about
          individual children. Competitions in a school or association season are private unless the organiser chooses
          otherwise.
        </p>
        <p className="muted">
          You can report a person or team from their profile. For anything involving a child&apos;s safety, email{' '}
          <a href={`mailto:${DELETION_EMAIL}?subject=Child%20safety%20concern`}>{DELETION_EMAIL}</a>; we aim to respond
          within 24 hours. Where a child may be at risk, we will share what we hold with the relevant authorities.
        </p>
      </div>
    </Shell>
  );
}

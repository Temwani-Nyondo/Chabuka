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
        <p>Chabuka stores what it needs to arrange games, and nothing else:</p>
        <p className="muted">
          Your profile (name, photo, town and locality, sports and level), optional year of birth
          shown only as an age band, optional gender, your matches, teams, bookings and tickets.
        </p>
        <p className="muted">
          There is no chat in Chabuka, so there are no messages to store. Agent access tokens are
          stored only as a hash; every AI call runs as you, under the same rules as the app.
        </p>
        <p className="muted">
          We never sell personal data. Deleting your account deletes your profile and tokens.
          Questions: ask through your team organiser or venue contact.
        </p>
      </div>
    </Shell>
  );
}

export function TermsPage() {
  return (
    <Shell title="Terms">
      <div className="card">
        <p>Chabuka arranges real-life grassroots sport. By using it you agree to:</p>
        <p className="muted">
          Show up for games you join, or withdraw in time. Organisers keep fixture details
          (time, place, capacity) accurate. All bookings and tickets are free during the demo;
          there are no payments in Chabuka.
        </p>
        <p className="muted">
          Standings are calculated from results organisers post. Chabuka is provided as-is for
          the hackathon demo; schedules can change, so confirm with your organiser on the day.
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

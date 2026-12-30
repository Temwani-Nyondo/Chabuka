import { peopleLabel } from './display.js';

// One place that turns a stored notification into words and a destination. Used by the bell list on the site and by
// the push sent to phones, so both read the same. Every type the server writes (see notifyUsers in
// apps/api/src/actions.ts) is covered; anything new still renders as a generic update.

export interface Note {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  created_at: string;
  read_at: string | null;
}


/** Times are shown in this zone when set (the server sets Zambia time); in a browser they follow the viewer's own clock. */
let noteTimeZone: string | undefined;
export function setNoteTimeZone(zone: string | undefined): void {
  noteTimeZone = zone;
}
const dayAndTime: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
const fmtDateTime = (iso: string): string => new Date(iso).toLocaleString(undefined, { ...dayAndTime, ...(noteTimeZone ? { timeZone: noteTimeZone } : {}) });

function text(value: unknown): string {
  // Numbers too (a bib, a position, a count): they used to vanish, leaving "is in: bib".
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' ? value : '';
}

/** "Sat 22 Nov, 08:00" rather than the browser's raw "22/11/2026, 08:00:00". */
function when(value: unknown): string {
  const d = new Date(text(value));
  if (Number.isNaN(d.getTime())) return '';
  return fmtDateTime(d.toISOString());
}

// One place that turns a stored notification into words and a destination.
// Every type the server writes (see notifyUsers in apps/api/src/actions.ts)
// is covered; anything new still renders as a generic update.
export function describeNote(n: Note): { title: string; body: string; href: string | null } {
  const d = describeOwn(n);
  // A copy sent to a guardian about their child: say which child, and open Family for the details.
  const child = text(n.payload.childName);
  if (!child || !text(n.payload.childId)) return d;
  // The game's page has no answer button for a parent: Family does.
  const href = n.type === 'availability_requested' ? `/family?child=${encodeURIComponent(text(n.payload.childId))}` : (d.href ?? '/family');
  return { ...d, title: `${child}: ${d.title}`, href };
}

function describeOwn(n: Note): { title: string; body: string; href: string | null } {
  const p = n.payload;
  switch (n.type) {
    case 'circle_event':
      return {
        title: 'New event in your circle',
        body: text(p.title),
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    case 'sport_requested':
      return {
        title: `A player asked for a new sport: ${text(p.name) || 'unnamed'}`,
        body: 'Add it to the sports list if it should be on Chabuka.',
        href: '/admin/venues',
      };
    case 'game_invite':
      return {
        title: `${text(p.from) || 'A player'} invited ${text(p.via) || 'you'} to join them`,
        body: text(p.title),
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    case 'invite_joined':
      return {
        title: `${text(p.name) || 'A friend'} joined Chabuka from your link`,
        body: 'Ask them to join you next time.',
        href: '/today',
      };
    case 'player_joined':
      return {
        title: `${text(p.playerName) || 'A player'} joined you`,
        body: text(p.title),
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    case 'poll_created':
      return {
        title: 'New team poll',
        body: text(p.question),
        href: text(p.teamId) ? `/teams/${text(p.teamId)}` : '/teams',
      };
    case 'booking_answered': {
      const decision = text(p.decision);
      const confirmed = Number(p.confirmed ?? 0);
      const declined = Number(p.declined ?? 0);
      const multi = confirmed + declined > 1;
      return {
        title:
          decision === 'confirm'
            ? multi
              ? `${confirmed} week${confirmed === 1 ? '' : 's'} confirmed${declined ? `, ${declined} already taken` : ''}`
              : 'Your booking was confirmed'
            : decision === 'decline'
              ? 'Your booking was declined'
              : decision === 'expired'
                ? 'The venue did not answer in time'
                : 'Your booking was answered',
        body: [text(p.title), when(p.startsAt), text(p.note)].filter(Boolean).join(' - '),
        href: text(p.venueId) ? `/venues/${text(p.venueId)}` : '/explore',
      };
    }
    case 'race_entry_confirmed':
      return {
        title: `${text(p.runner) || 'You'} ${text(p.runner) ? 'is' : 'are'} in: bib ${text(p.bib)}`,
        body: [text(p.title), text(p.distance)].filter(Boolean).join(' - '),
        href: text(p.competitionId) ? `/races/${text(p.competitionId)}` : '/competitions',
      };
    case 'race_bibs_out':
      return { title: `${text(p.distance)} has run out of bib numbers`, body: `${text(p.runner)} is in but has no number. Extend the range in ${text(p.title)}.`, href: text(p.competitionId) ? `/races/${text(p.competitionId)}` : '/competitions' };
    case 'entry_refund_due':
      return {
        title: `${text(p.who) || 'Someone'} needs a refund`,
        body: `${text(p.title)}: ${text(p.why) === 'twice' ? 'they paid twice for the same entry' : 'their payment arrived after the event was over or called off'}. Refund it from WaitApp.`,
        href: text(p.competitionId) ? `/competitions/${text(p.competitionId)}` : '/competitions',
      };
    case 'entry_payment_late':
      return {
        title: text(p.why) === 'twice' ? 'You paid twice' : 'Your payment arrived too late',
        body: `${text(p.title)}: the organiser has been asked to refund ${text(p.why) === 'twice' ? 'the second payment' : 'you'}.`,
        href: text(p.competitionId) ? `/competitions/${text(p.competitionId)}` : '/competitions',
      };
    case 'race_entry_refunded':
      return { title: 'Your race entry was refunded', body: [text(p.title), text(p.runner)].filter(Boolean).join(' - '), href: text(p.competitionId) ? `/races/${text(p.competitionId)}` : '/competitions' };
    case 'entry_pulled_out': {
      const at = text(p.kind) === 'golf' ? 'golf' : text(p.kind) === 'pool' ? 'pool' : 'races';
      return {
        title: `${text(p.who) || 'Someone'} pulled out`,
        body: text(p.title),
        href: text(p.competitionId) ? `/${at}/${text(p.competitionId)}` : '/competitions',
      };
    }
    case 'race_date_changed':
      return { title: `${text(p.title)} has a new date`, body: `Now on ${text(p.date)}. Check your start time.`, href: text(p.competitionId) ? `/races/${text(p.competitionId)}` : '/competitions' };
    case 'race_entry_cancelled':
      return { title: 'The organiser cancelled a race entry', body: [text(p.title), text(p.runner)].filter(Boolean).join(' - '), href: text(p.competitionId) ? `/races/${text(p.competitionId)}` : '/competitions' };
    case 'race_entry_moved':
      return {
        title: `Moved to the ${text(p.distance)}${text(p.bib) ? `, new bib ${text(p.bib)}` : ''}`,
        body: [text(p.title), text(p.runner)].filter(Boolean).join(' - '),
        href: text(p.competitionId) ? `/races/${text(p.competitionId)}` : '/competitions',
      };
    case 'race_result':
      return {
        title:
          text(p.status) === 'finished'
            ? `${text(p.runner)}: ${text(p.time)}${text(p.position) ? `, ${text(p.position)} of ${text(p.of)}` : ''}`
            : `${text(p.runner)}: results are out`,
        body: [text(p.title), text(p.distance)].filter(Boolean).join(' - '),
        href: text(p.competitionId) ? `/races/${text(p.competitionId)}?tab=results` : '/competitions',
      };
    case 'team_band_changed':
      return {
        title: `${text(p.title)} ${p.up ? 'moved up to' : 'is now'} ${text(p.label)}`,
        body: 'Level bands come from results against other teams.',
        href: text(p.teamId) ? `/teams/${text(p.teamId)}` : '/teams',
      };
    case 'golf_entry_confirmed':
      return { title: `${text(p.player)} is in`, body: text(p.title), href: text(p.competitionId) ? `/golf/${text(p.competitionId)}` : '/competitions' };
    case 'golf_entry_refunded':
      return { title: 'Golf day entry refunded', body: `${text(p.player)}, ${text(p.title)}`, href: text(p.competitionId) ? `/golf/${text(p.competitionId)}` : '/competitions' };
    case 'golf_entry_cancelled':
      return { title: 'Golf day entry cancelled', body: `${text(p.player)}, ${text(p.title)}. The organiser cancelled it.`, href: text(p.competitionId) ? `/golf/${text(p.competitionId)}` : '/competitions' };
    case 'golf_flight':
      return {
        title: `Your flight: ${text(p.flight)}`,
        body: [text(p.title), text(p.teeTime) ? fmtDateTime(text(p.teeTime)) : ''].filter(Boolean).join(' - '),
        href: text(p.competitionId) ? `/golf/${text(p.competitionId)}?tab=field` : '/competitions',
      };
    case 'golf_results':
      return { title: 'Golf day results are in', body: text(p.title), href: text(p.competitionId) ? `/golf/${text(p.competitionId)}?tab=leaderboard` : '/competitions' };
    case 'followed_team_result':
      return {
        title: `Result: ${text(p.score)}`,
        body: `${text(p.title)}, a team you follow.`,
        href: text(p.teamId) ? `/teams/${text(p.teamId)}` : '/you',
      };
    case 'venue_new_game':
      return {
        title: `New at ${text(p.title)}`,
        body: [text(p.game), text(p.startsAt) ? fmtDateTime(text(p.startsAt)) : '', Number(p.weeks ?? 1) > 1 ? `weekly for ${text(p.weeks)} weeks` : ''].filter(Boolean).join(' - '),
        href: text(p.matchId) ? `/games/${text(p.matchId)}` : '/explore',
      };
    case 'free_tonight_game':
      return {
        title: 'Near you, at a time you usually play',
        body: [text(p.title), text(p.startsAt) ? fmtDateTime(text(p.startsAt)) : ''].filter(Boolean).join(' - '),
        href: text(p.matchId) ? `/games/${text(p.matchId)}` : '/explore',
      };
    case 'circle_post':
      return {
        title: `${p.important ? 'Important: ' : ''}${text(p.title)}`,
        body: text(p.excerpt) || (text(p.kind) === 'poll' ? 'New poll' : text(p.kind) === 'game' ? 'Something new planned' : 'New post'),
        href: text(p.circleId) ? `/circles/${text(p.circleId)}` : '/circles',
      };
    case 'circle_admin_added':
      return { title: `You are now an admin of ${text(p.title)}`, body: 'You can post to the circle and manage members.', href: text(p.circleId) ? `/circles/${text(p.circleId)}` : '/circles' };
    case 'creator_pending':
      return { title: 'New creator application', body: `${text(p.title)} (@${text(p.handle)})`, href: '/admin/venues' };
    case 'creator_application_reviewed':
      return {
        title: text(p.status) === 'approved' ? 'You are a Chabuka creator' : text(p.status) === 'suspended' ? 'Your creator page is suspended' : 'Your creator application was not approved',
        body: text(p.note) || (text(p.status) === 'approved' ? 'Open the creator studio to publish your first post.' : ''),
        href: text(p.status) === 'approved' ? '/studio' : '/you/settings#creator',
      };
    case 'creator_post':
      return {
        title: `${text(p.title)} ${text(p.kind) === 'article' ? 'published an article' : 'posted'}`,
        body: text(p.excerpt),
        href: text(p.handle) ? (text(p.kind) === 'article' && text(p.postId) ? `/creator/${text(p.handle)}/${text(p.postId)}` : `/creator/${text(p.handle)}`) : '/circles?tab=following',
      };
    case 'race_payment_mismatch':
      return {
        title: 'A race payment needs a look',
        body: `${text(p.runner)} paid for "${text(p.tier)}", which matches no distance. Their entry is waiting for you.`,
        href: text(p.competitionId) ? `/races/${text(p.competitionId)}?tab=manage` : '/competitions',
      };
    case 'race_official_appointed':
      return {
        title: text(p.role) === 'finish' ? 'You are on the finish line' : 'You are on race-pack check-in',
        body: text(p.title),
        href: text(p.competitionId) ? `/races/${text(p.competitionId)}?tab=manage` : '/competitions',
      };
    case 'booking_moved':
      return { title: 'The time you asked for has moved', body: [text(p.title), when(p.startsAt)].filter(Boolean).join(' - '), href: text(p.venueId) ? `/venues/${text(p.venueId)}` : '/explore' };
    case 'challenge_accepted':
      return { title: 'Challenge accepted: it’s a game', body: [text(p.title), when(p.startsAt)].filter(Boolean).join(' - '), href: `/games/${encodeURIComponent(text(p.matchId))}` };
    case 'challenge_time_proposed':
      return { title: `${text(p.teamName) || 'A team'} wants to play you at another time`, body: when(p.startsAt), href: text(p.teamId) ? `/teams/${text(p.teamId)}` : '/teams' };
    case 'challenge_time_withdrawn':
      return { title: `${text(p.teamName) || 'The other team'} took back their proposed time`, body: 'Your challenge is open to other teams again.', href: text(p.teamId) ? `/teams/${text(p.teamId)}` : '/teams' };
    case 'challenge_declined':
      return p.turnedDown
        ? { title: `${text(p.teamName) || 'The other team'} turned down your challenge`, body: 'Your booking and your game stay as they are.', href: '/teams' }
        : { title: `${text(p.teamName) || 'The other team'} called off their challenge`, body: '', href: '/teams' };
    case 'challenge_expired':
      return { title: 'Your challenge has run out', body: 'No team took it up in time. Post a new one when you’re ready.', href: text(p.teamId) ? `/teams/${text(p.teamId)}` : '/teams' };
    case 'team_booking': {
      const dates = Array.isArray(p.dates) ? (p.dates as string[]) : [];
      const what = p.kind === 'match' ? 'match' : 'training';
      return {
        title: `${text(p.teamName)} ${what}: are you in?`,
        body: [text(p.venue), dates.length > 1 ? `${dates.length} weeks: ${dates.map((d) => fmtDateTime(d)).join(', ')}` : when(p.startsAt)].filter(Boolean).join(' - '),
        href: text(p.matchId) ? `/games/${text(p.matchId)}` : '/teams',
      };
    }
    case 'team_challenged':
      return { title: `${text(p.teamName) || 'A team'} challenged you to a match`, body: [text(p.venue), when(p.startsAt)].filter(Boolean).join(' - '), href: '/explore?tab=teams' };
    case 'booking_game_unvenued':
      return {
        title: Number(p.count ?? 1) > 1 ? `${text(p.count)} dates need a new venue` : 'You need a new venue',
        body: [text(p.title), `${text(p.venue)} cancelled the booking`, when(p.startsAt)].filter(Boolean).join(' - '),
        href: text(p.matchId) ? `/games/${text(p.matchId)}` : '/explore',
      };
    case 'booking_cancelled_by_venue':
      return {
        title: Number(p.count ?? 1) > 1 ? `The venue cancelled ${text(p.count)} of your bookings` : 'The venue cancelled your booking',
        body: [text(p.title), text(p.reason)].filter(Boolean).join(' - '),
        href: text(p.venueId) ? `/venues/${text(p.venueId)}` : '/explore',
      };
    case 'booking_cancelled_by_player':
      return {
        title: Number(p.count ?? 1) > 1 ? `${text(p.count)} bookings were cancelled` : 'A booking was cancelled',
        body: [text(p.title), when(p.startsAt)].filter(Boolean).join(' - '),
        href: text(p.venueId) ? `/venues/${text(p.venueId)}/manage` : '/venues/dashboard',
      };
    case 'venue_staff_added':
      return { title: 'You were added as a venue manager', body: text(p.title), href: text(p.venueId) ? `/venues/${text(p.venueId)}/manage` : '/venues/dashboard' };
    case 'waitapp_reconnect_needed':
      return {
        title: 'Reconnect WaitApp to manage your venue here',
        body: text(p.title),
        href: text(p.venueId) ? `/venues/${text(p.venueId)}/manage?tab=setup` : '/venues/dashboard',
      };
    case 'space_booking_declined':
      return { title: 'The venue declined your booking', body: [text(p.title), text(p.spaceName)].filter(Boolean).join(' - '), href: text(p.venueId) ? `/venues/${text(p.venueId)}` : '/explore' };
    case 'ticket_refunded':
      return {
        title: 'Your ticket was refunded',
        body: text(p.title),
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    case 'game_cancelled':
      return {
        title: 'Something you joined was cancelled',
        body: [text(p.title), text(p.reason)].filter(Boolean).join(' - '),
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : null,
      };
    case 'game_postponed': {
      const newTime = when(p.newDate);
      return {
        title: text(p.newDate) ? 'Something you joined has a new time' : 'Something you joined was postponed',
        body: [text(p.title), newTime ? `now ${newTime}` : '', text(p.reason)].filter(Boolean).join(' - '),
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    }
    case 'scoreboard_appointed':
      return {
        title: 'You are running a scoreboard',
        body: text(p.title),
        href: text(p.boardId) ? `/scoreboard/${text(p.boardId)}/control` : null,
      };
    case 'scoreboard_replaced':
      return { title: 'Someone else is now running the scoreboard', body: text(p.title), href: null };
    case 'game_result_corrected':
      return {
        title: 'Score corrected',
        body: `${text(p.homeName)} ${text(p.home)} - ${text(p.away)} ${text(p.awayName)}`,
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    case 'game_needs_result': {
      if (text(p.competitionId)) {
        const n = Number(p.count ?? 1);
        return { title: n === 1 ? 'A result is missing' : `${n} results are missing`, body: text(p.title), href: `/competitions/${text(p.competitionId)}?tab=fixtures` };
      }
      const scored = p.home != null && p.away != null;
      return {
        title: 'How did it finish?',
        body: scored ? `${text(p.title)}: the scoreboard stopped at ${text(p.home)}-${text(p.away)}.` : `${text(p.title)} has no result yet.`,
        href: `/games/${encodeURIComponent(text(p.matchId))}`,
      };
    }
    case 'late_taps':
      return {
        title: 'Late scores from a scorer’s phone',
        body: `${text(p.title)}: their taps arrived after the result and would make it ${text(p.home)}-${text(p.away)}. The result has not changed.`,
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : null,
      };
    case 'host_left':
      return {
        title: 'The host is no longer playing',
        body: text(p.title),
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    case 'player_left':
      return {
        title: text(p.playerName) ? `${text(p.playerName)} dropped out` : 'A player dropped out',
        body: text(p.title) ? `${text(p.title)} has a place free.` : 'There is a place free.',
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    case 'game_result':
      return {
        title: 'Final score',
        body: `${text(p.homeName)} ${text(p.home)} - ${text(p.away)} ${text(p.awayName)}${p.auto ? '. Taken from the scoreboard, as nobody confirmed it. The host can correct it.' : ''}`,
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    case 'game_venue_booked':
      return {
        title: 'Your venue is booked',
        body: [text(p.title), text(p.venue), text(p.spaceName)].filter(Boolean).join(' - '),
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    case 'space_booking_requested':
      return {
        title: p.instant ? 'New booking, waiting for payment' : 'New booking request',
        body: [text(p.title), text(p.spaceName), when(p.startsAt)].filter(Boolean).join(' - '),
        href: '/venues/dashboard',
      };
    case 'space_booking_accepted':
      return { title: 'The venue accepted your booking', body: [text(p.title), text(p.spaceName)].filter(Boolean).join(' - '), href: '/venues/dashboard' };
    case 'space_booking_paid':
      return { title: 'Your booking is confirmed', body: [text(p.title), text(p.spaceName), when(p.startsAt)].filter(Boolean).join(' - '), href: '/venues/dashboard' };
    case 'space_booking_cancelled':
      return { title: 'Your booking was cancelled', body: [text(p.title), text(p.spaceName)].filter(Boolean).join(' - '), href: '/venues/dashboard' };
    case 'space_booking_paid_owner':
      return { title: 'A booking was paid', body: [text(p.title), text(p.spaceName), when(p.startsAt)].filter(Boolean).join(' - '), href: '/venues/dashboard' };
    case 'booking_requested': {
      const weeks = Number(p.weeks ?? 1);
      return {
        title: weeks > 1 ? `New booking request, every week for ${weeks} weeks` : 'New booking request',
        body: [text(p.who), text(p.spaceName), when(p.startsAt)].filter(Boolean).join(' - '),
        href: text(p.venueId) ? `/venues/${text(p.venueId)}/manage?tab=requests` : '/venues/dashboard',
      };
    }
    case 'venue_claim_pending':
      return { title: 'Someone claimed a venue', body: text(p.title), href: '/admin/venues' };
    case 'venue_claim_approved':
      return { title: 'Your venue claim was approved', body: text(p.title), href: '/venues/dashboard' };
    case 'venue_claim_rejected':
      return {
        title: 'Your venue claim was not approved',
        body: [text(p.title), text(p.note)].filter(Boolean).join(' - '),
        href: null,
      };
    case 'race_reminder':
      return { title: text(p.kind) === 'pack_eve' ? `Race pack tomorrow: ${text(p.title)}` : text(p.kind) === 'gates_soon' ? `Gates open soon: ${text(p.title)}` : `Race day tomorrow: ${text(p.title)}`, body: text(p.body), href: text(p.competitionId) ? `/races/${text(p.competitionId)}` : null };
    case 'circle_invite':
      return { title: `${text(p.from) || 'Someone'} invited you to a circle`, body: text(p.title), href: text(p.circleId) ? `/circles/${text(p.circleId)}` : '/circles' };
    case 'circle_join_request':
      return { title: `${text(p.from) || 'Someone'} asked to join ${text(p.title)}`, body: 'Let them in or decline from Manage.', href: text(p.circleId) ? `/circles/${text(p.circleId)}` : '/circles' };
    case 'circle_request_approved':
      return { title: `You're in ${text(p.title)}`, body: 'The admins let you in.', href: text(p.circleId) ? `/circles/${text(p.circleId)}` : '/circles' };
    case 'circle_moderator_added':
      return { title: `You are now a moderator of ${text(p.title)}`, body: 'You can remove posts and members and answer join requests.', href: text(p.circleId) ? `/circles/${text(p.circleId)}` : '/circles' };
    case 'pupil_waiting':
      return { title: 'A parent added their child', body: `Confirm they are a pupil of ${text(p.name)}.`, href: text(p.orgId) ? `/orgs/${text(p.orgId)}` : null };
    case 'pupil_answered':
      return p.confirmed === true
        ? { title: `${text(p.name)} confirmed your child`, body: 'See their teams and games under Family.', href: '/family' }
        : { title: `${text(p.name)} did not confirm your child`, body: 'Check with the school.', href: '/family' };
    case 'safeguarding_concern':
      return { title: 'Safeguarding concern: answer within 24 hours', body: 'Open the report.', href: '/admin/safeguarding' };
    case 'circle_team_invite':
      return { title: `${text(p.from) || 'Someone'} picked you for ${text(p.teamName) || 'a new team'}`, body: `From ${text(p.title) || 'your circle'}. Open it to join, or leave it.`, href: text(p.code) ? `/invite/${text(p.code)}` : null };
    case 'org_team_asked':
      return text(p.side) === 'team'
        ? { title: `${text(p.teamName)} wants to join ${text(p.name)}`, body: 'Accept or turn it down on the organisation page.', href: text(p.orgId) ? `/orgs/${text(p.orgId)}` : null }
        : { title: `${text(p.name)} invited ${text(p.teamName)} to join`, body: 'Accept or turn it down on the team page.', href: text(p.teamId) ? `/teams/${text(p.teamId)}` : null };
    case 'org_team_joined':
      return { title: `${text(p.teamName)} joined ${text(p.name)}`, body: 'The team keeps its own yearly fee and date.', href: text(p.teamId) ? `/teams/${text(p.teamId)}` : null };
    case 'org_team_left':
      return { title: `${text(p.teamName)} left ${text(p.name)}`, body: 'It has 30 days before its own yearly fee is due.', href: text(p.teamId) ? `/teams/${text(p.teamId)}` : null };
    case 'circle_team_joined':
      return { title: `${text(p.team) || 'Your team'} joined a circle`, body: text(p.title), href: text(p.circleId) ? `/circles/${text(p.circleId)}` : '/circles' };
    case 'sponsor_requested':
      return { title: 'A company wants to sponsor your event', body: [text(p.company), text(p.package), text(p.name)].filter(Boolean).join(' · '), href: text(p.competitionId) ? `/competitions/${text(p.competitionId)}?tab=manage` : null };
    case 'sponsor_paid':
      return { title: 'Sponsorship paid', body: [text(p.company), text(p.name)].filter(Boolean).join(' · '), href: text(p.competitionId) ? `/competitions/${text(p.competitionId)}?tab=manage` : null };
    case 'charity_submitted':
      return { title: 'A charity registration is waiting to be checked', body: text(p.title), href: '/admin/venues' };
    case 'charity_verified':
      return { title: 'Your charity registration was verified', body: text(p.title), href: text(p.orgId) ? `/orgs/${text(p.orgId)}` : '/orgs' };
    case 'charity_rejected':
      return { title: 'Your charity registration was not verified', body: [text(p.title), text(p.note)].filter(Boolean).join(' - '), href: text(p.orgId) ? `/orgs/${text(p.orgId)}` : '/orgs' };
    case 'club_member_joined':
      return { title: `${text(p.name) || 'Someone'} joined your club`, body: 'Through your join link.', href: text(p.orgId) ? `/orgs/${text(p.orgId)}?tab=players` : '/orgs' };
    case 'captain_claimed':
      return { title: `${text(p.name) || 'A captain'} took over ${text(p.teamName) || 'a team'}`, body: 'They captain it now: squad, line-ups and results.', href: text(p.competitionId) ? `/competitions/${text(p.competitionId)}` : text(p.teamId) ? `/teams/${text(p.teamId)}` : '/today' };
    case 'org_pending':
      return { title: 'A school or club is waiting for approval', body: text(p.title), href: '/admin/venues' };
    case 'org_approved':
      return { title: 'Your organisation was approved', body: text(p.title), href: text(p.orgId) ? `/orgs/${text(p.orgId)}` : '/orgs' };
    case 'org_rejected':
      return { title: 'Your organisation was not approved', body: [text(p.title), text(p.note)].filter(Boolean).join(' - '), href: text(p.orgId) ? `/orgs/${text(p.orgId)}` : '/orgs' };
    case 'org_join_request':
      return { title: `${text(p.name) || 'Someone'} asked to join ${text(p.title)}`, body: 'Answer on the Players tab.', href: text(p.orgId) ? `/orgs/${text(p.orgId)}?tab=players` : '/orgs' };
    case 'org_join_approved':
      return { title: `You are now a member of ${text(p.title)}`, body: 'Its official circles for your sports are in Circles.', href: text(p.orgId) ? `/o/${text(p.orgId)}` : '/circles' };
    case 'org_director':
      return { title: 'You are now the director', body: text(p.title), href: text(p.orgId) ? `/orgs/${text(p.orgId)}` : '/orgs' };
    case 'venue_pending':
      return { title: 'A venue is waiting for approval', body: text(p.title), href: '/admin/venues' };
    case 'venue_approved':
      return {
        title: 'Your venue was approved',
        body: text(p.title),
        href: text(p.venueId) ? `/venues/${text(p.venueId)}` : '/venues/dashboard',
      };
    case 'venue_rejected':
      return {
        title: 'Your venue was not approved',
        body: [text(p.title), text(p.note)].filter(Boolean).join(' - '),
        href: '/venues/dashboard',
      };
    case 'lineup_published': {
      const type = text(p.subjectType);
      const id = text(p.subjectId);
      return {
        title: text(p.teamName) ? `${text(p.teamName)} lineup is out` : 'The sides are picked',
        body: text(p.title),
        href: type === 'match' && id ? `/games/${id}` : type && id ? `/lineup/${type}/${id}` : null,
      };
    }
    case 'availability_requested':
      return {
        title: 'Are you available?',
        body: [text(p.title), when(p.startsAt)].filter(Boolean).join(' - '),
        href: text(p.subjectType) === 'match' && text(p.subjectId) ? `/games/${text(p.subjectId)}` : text(p.teamId) ? `/teams/${text(p.teamId)}` : null,
      };
    case 'team_join_request':
      return { title: `Someone wants to join ${text(p.teamName) || 'your team'}`, body: '', href: text(p.teamId) ? `/teams/${text(p.teamId)}?tab=admin` : null };
    case 'team_joined':
      return { title: `A new player joined ${text(p.teamName) || 'your team'}`, body: '', href: text(p.teamId) ? `/teams/${text(p.teamId)}?tab=squad` : null };
    case 'team_join_answered':
      return {
        title: text(p.decision) === 'accepted' ? `You are in ${text(p.teamName) || 'the team'}` : `${text(p.teamName) || 'The team'} said not this time`,
        body: '',
        href: text(p.decision) === 'accepted' && text(p.teamId) ? `/teams/${text(p.teamId)}` : null,
      };
    case 'team_ownership':
      return { title: `You now own ${text(p.teamName) || 'a team'}`, body: '', href: text(p.teamId) ? `/teams/${text(p.teamId)}` : null };
    case 'timekeeper_appointed':
      return { title: 'You are the timekeeper', body: text(p.title), href: text(p.boardId) ? `/scoreboard/${text(p.boardId)}/control` : null };
    case 'entry_received':
      return { title: `${text(p.teamName) || 'A team'} entered ${text(p.name)}`, body: text(p.status) === 'pending' ? 'Waiting for your approval.' : '', href: `/competitions/${text(p.competitionId)}?tab=manage` };
    case 'entry_reviewed':
      return {
        title: text(p.decision) === 'approved' ? `${text(p.teamName) || 'Your team'} is in ${text(p.name)}` : `${text(p.name)}: entry not accepted`,
        body: text(p.note),
        href: `/competitions/${text(p.competitionId)}`,
      };
    case 'entry_withdrawn':
      return { title: `${text(p.teamName) || 'A team'} withdrew from ${text(p.name)}`, body: '', href: `/competitions/${text(p.competitionId)}?tab=manage` };
    case 'competition_started':
      return { title: `${text(p.name)}: the fixtures are out`, body: '', href: `/competitions/${text(p.competitionId)}?tab=fixtures` };
    case 'knockout_drawn':
      return { title: `${text(p.name)}: the knockout is drawn`, body: '', href: `/competitions/${text(p.competitionId)}?tab=table` };
    case 'competition_cancelled':
      return { title: `${text(p.name)} was cancelled`, body: '', href: `/${text(p.kind) === 'pool' ? 'pool' : 'competitions'}/${text(p.competitionId)}` };
    case 'competition_won':
      return { title: `Champions of ${text(p.name)}`, body: 'Your team won it.', href: `/competitions/${text(p.competitionId)}?tab=table` };
    case 'fixture_scheduled':
    case 'fixture_postponed':
    case 'fixture_cancelled':
      return {
        title: n.type === 'fixture_cancelled' ? `${text(p.name)}: a game was cancelled` : n.type === 'fixture_postponed' ? `${text(p.name)}: a game was postponed` : `${text(p.name)}: game scheduled`,
        body: when(p.startsAt),
        href: `/competitions/${text(p.competitionId)}?tab=fixtures`,
      };
    case 'result_to_confirm':
      return { title: 'Confirm the result', body: `${text(p.name)}: reported ${String(p.home ?? '')}–${String(p.away ?? '')}`, href: `/competitions/${text(p.competitionId)}?tab=fixtures` };
    case 'result_disputed':
      return { title: 'A result is disputed', body: text(p.name), href: `/competitions/${text(p.competitionId)}?tab=manage` };
    case 'game_result_final':
      return { title: p.corrected ? 'Result corrected' : 'Result confirmed', body: `${text(p.name)}: ${String(p.home ?? '')}–${String(p.away ?? '')}`, href: `/competitions/${text(p.competitionId)}?tab=fixtures` };
    case 'series_game_added':
      return { title: `You’re in next week: ${text(p.title)}`, body: 'As a regular you’re added each time.', href: text(p.matchId) ? `/games/${text(p.matchId)}` : null };
    case 'org_staff_requested':
      return { title: `${text(p.person) || 'Someone'} asks to help run ${text(p.name)}`, body: 'Check who they are, then add or decline.', href: `/orgs/${text(p.orgId)}?tab=home` };
    case 'shared_house_confirm':
      return { title: `Confirm your house for ${text(p.name)}`, body: 'It has been paired into a shared house. Only your school can say yes.', href: `/seasons/${text(p.seasonId)}` };
    case 'org_duty':
      return { title: `You are on duty: ${text(p.what)}`, body: text(p.date), href: `/orgs/${text(p.orgId)}?tab=calendar` };
    case 'org_award':
      return { title: `Award: ${text(p.award)}`, body: 'Well played.', href: null };
    case 'space_requested':
      return { title: `Someone asks to use ${text(p.name)}`, body: text(p.date), href: `/orgs/${text(p.orgId)}?tab=grounds` };
    case 'space_answered':
      return p.approved === true
        ? { title: `${text(p.name)} is yours on ${text(p.date)}`, body: 'The school said yes.', href: `/o/${text(p.orgId)}` }
        : { title: `${text(p.name)} on ${text(p.date)}: not this time`, body: 'The school said no or cancelled it.', href: `/o/${text(p.orgId)}` };
    case 'alumni_requested':
      return { title: `${text(p.person) || 'Someone'} says they went to ${text(p.name)}`, body: 'Check them, then approve or decline.', href: `/orgs/${text(p.orgId)}?tab=former-students` };
    case 'alumni_answered':
      return p.approved === true
        ? { title: `${text(p.name)} added you as a former student`, body: '', href: `/o/${text(p.orgId)}` }
        : { title: `${text(p.name)} did not add you as a former student`, body: '', href: null };
    case 'org_staff_answered':
      return p.approved === true
        ? { title: `You're now staff at ${text(p.name)}`, body: 'It is in your workspace switcher.', href: `/orgs/${text(p.orgId)}` }
        : { title: `Your request to help run ${text(p.name)} was declined`, body: 'Ask its director for an invite link if this looks wrong.', href: null };
    case 'follow_kickoff':
      return { title: `${text(p.home)} v ${text(p.away)}`, body: `${text(p.name)}, ${when(p.startsAt)}`, href: `/competitions/${text(p.competitionId)}?tab=fixtures` };
    case 'league_weekly':
      return { title: `${text(p.name)}: this week`, body: text(p.summary), href: `/leagues/${text(p.leagueId)}` };
    case 'fee_due': {
      const days = Number(p.days);
      const what = p.free === true ? 'free period' : 'yearly fee';
      return {
        title: days > 0 ? `${text(p.title)}: ${what} ends in ${days} days` : `${text(p.title)}: ${what} ends today`,
        body: p.free === true
          ? 'Pay the yearly fee to keep managing squads, invites and challenges. Fixtures and the table carry on either way.'
          : 'Renew to keep managing squads, invites and challenges. Fixtures and the table carry on either way.',
        href: p.teamId ? `/teams/${text(p.teamId)}` : `/orgs/${text(p.orgId)}`,
      };
    }
    case 'fee_paid':
      return { title: `Yearly fee paid: ${text(p.title)}`, body: p.until ? `Paid until ${text(p.until)}.` : '', href: p.teamId ? `/teams/${text(p.teamId)}` : null };
    case 'league_listed_team':
      return { title: `${text(p.teamName)} is in ${text(p.name)}`, body: 'The organiser added your team. See its fixtures and table.', href: `/competitions/${text(p.competitionId)}` };
    case 'lineup_in':
      return p.both === true
        ? { title: `${text(p.name)}: both line-ups are in`, body: 'See who plays who.', href: `/match/fixture/${text(p.fixtureId)}` }
        : { title: `${text(p.team)} handed in their line-up`, body: `${text(p.name)}. Hand in yours.`, href: `/match/fixture/${text(p.fixtureId)}` };
    case 'move_asked':
      return { title: `${text(p.home)} v ${text(p.away)}: can it move?`, body: `The other captain asks for ${when(p.startsAt)}.`, href: `/match/fixture/${text(p.fixtureId)}` };
    case 'move_declined':
      return { title: `${text(p.home)} v ${text(p.away)} stays where it is`, body: `The other captain said no to ${when(p.startsAt)}.`, href: `/match/fixture/${text(p.fixtureId)}` };
    case 'move_agreed':
      return { title: `${text(p.home)} v ${text(p.away)} has a new date`, body: `Both captains agreed ${when(p.startsAt)}. ${text(p.name)}.`, href: `/match/fixture/${text(p.fixtureId)}` };
    case 'points_adjusted':
      return { title: `${text(p.teamName)}: ${Number(p.points) > 0 ? '+' : ''}${text(p.points)} points`, body: `${text(p.name)}. ${text(p.reason)}`, href: `/competitions/${text(p.competitionId)}` };
    case 'team_left_league':
      return { title: `${text(p.teamName)} left ${text(p.name)}`, body: p.mode === 'walkover' ? 'Their remaining games are walkovers.' : 'Their games are cancelled and their results no longer count.', href: `/competitions/${text(p.competitionId)}` };
    case 'team_claim_requested':
      return { title: `${text(p.person) || 'Someone'} says they run ${text(p.teamName)}`, body: 'Check who they are, then approve or decline.', href: text(p.leagueId) ? `/leagues/${text(p.leagueId)}?tab=teams` : `/teams/${text(p.teamId)}` };
    case 'team_claim_answered':
      return p.approved === true
        ? { title: `${text(p.teamName)} is yours`, body: 'You are its captain. Invite your players.', href: `/teams/${text(p.teamId)}` }
        : { title: `Your claim on ${text(p.teamName)} was declined`, body: 'Ask the league organiser if this looks wrong.', href: `/teams/${text(p.teamId)}` };
    case 'team_claim_reversed':
      return { title: `${text(p.teamName)} was taken back`, body: 'The league organiser says the claim was a mistake. Contact them if you disagree.', href: `/teams/${text(p.teamId)}` };
    case 'team_merge_requested':
      return { title: `Merge ${text(p.dropName)} into ${text(p.keepName)}?`, body: 'A captain says these are the same team.', href: '/admin/venues' };
    case 'team_merge_answered':
      return { title: p.approved === true ? `${text(p.keepName)} is now one team` : 'The merge was declined', body: p.approved === true ? 'Both histories are together.' : `${text(p.dropName)} and ${text(p.keepName)} stay separate.`, href: text(p.teamId) ? `/teams/${text(p.teamId)}` : '/teams' };
    case 'result_posted':
      return { title: text(p.home) && text(p.away) ? `${text(p.home)} ${text(p.homeScore)}–${text(p.awayScore)} ${text(p.away)}` : 'New result in a competition you follow', body: text(p.name), href: text(p.competitionId) ? `/competitions/${text(p.competitionId)}?tab=fixtures` : '/competitions' };
    case 'pool_challenge':
      return { title: 'Pool challenge', body: `Someone challenged you: ${text(p.game)}, race to ${text(p.raceTo)}.`, href: '/pool' };
    case 'pool_challenge_accepted':
      return { title: 'Challenge accepted', body: 'Play, then report the frames.', href: '/pool' };
    case 'pool_challenge_declined':
      return { title: 'Challenge declined', body: 'They said no this time.', href: '/pool' };
    case 'pool_challenge_cancelled':
      return { title: 'Pool match called off', body: 'The other player cancelled it.', href: '/pool' };
    case 'pool_result_to_confirm':
      return { title: 'Confirm a pool result', body: `Reported score ${text(p.score)}. Confirm or dispute it.`, href: text(p.competitionId) ? `/pool/${text(p.competitionId)}` : '/pool' };
    case 'pool_result_disputed':
      return { title: 'Pool result disputed', body: 'Settle the score with the other player or the organiser.', href: text(p.competitionId) ? `/pool/${text(p.competitionId)}` : '/pool' };
    case 'pool_entry_confirmed':
      return { title: `${text(p.player)} is in`, body: text(p.title), href: text(p.competitionId) ? `/pool/${text(p.competitionId)}` : '/pool' };
    case 'pool_entry_refunded':
      return { title: 'Pool entry refunded', body: `${text(p.player)}, ${text(p.title)}`, href: text(p.competitionId) ? `/pool/${text(p.competitionId)}` : '/pool' };
    case 'pool_entry_cancelled':
      return { title: 'Pool entry cancelled', body: `${text(p.player)}, ${text(p.title)}. The organiser cancelled it.`, href: text(p.competitionId) ? `/pool/${text(p.competitionId)}` : '/pool' };
    case 'pool_name_claim':
      return { title: `Is ${text(p.who)} the ${text(p.player)} you added?`, body: text(p.title), href: `/pool/${text(p.competitionId)}` };
    case 'pool_late_opponent':
      return { title: `You now play ${text(p.player)} first`, body: `They came late to ${text(p.title)}.`, href: `/pool/${text(p.competitionId)}` };
    case 'pool_moved':
      return { title: `${text(p.title)} has a new date`, body: text(p.startsAt) ? when(text(p.startsAt)) : '', href: `/pool/${text(p.competitionId)}` };
    case 'pool_again':
      return { title: `${text(p.title)} is on again`, body: `${text(p.startsAt) ? `${when(text(p.startsAt))}. ` : ''}Tap to enter.`, href: `/pool/${text(p.competitionId)}` };
    case 'pool_went_by':
      return { title: `The date of ${text(p.title)} has passed`, body: 'Run it, move it or close it.', href: `/pool/${text(p.competitionId)}` };
    case 'next_opponent':
      return {
        title: 'Your next match is set',
        body: [text(p.a) && text(p.b) ? `${text(p.a)} v ${text(p.b)}` : '', p.matchNo ? `Match #${text(p.matchNo)}` : ''].filter(Boolean).join(' · '),
        href: text(p.matchId) ? `/match/${p.pool ? 'pool' : 'fixture'}/${text(p.matchId)}` : null,
      };
    case 'match_called':
      return {
        title: `Your match is on ${text(p.court)} now`,
        body: [p.matchNo ? `Match #${text(p.matchNo)}` : '', text(p.a) && text(p.b) ? `${text(p.a)} v ${text(p.b)}` : '', text(p.name)].filter(Boolean).join(' · '),
        href: text(p.matchId) ? `/match/${p.pool ? 'pool' : 'fixture'}/${text(p.matchId)}?called=1` : text(p.competitionId) ? (p.pool ? `/pool/${text(p.competitionId)}` : `/competitions/${text(p.competitionId)}?tab=table`) : null,
      };
    case 'pool_draw_made':
      return { title: 'The draw is out', body: text(p.title), href: text(p.competitionId) ? `/pool/${text(p.competitionId)}` : '/pool' };
    case 'pool_tournament_won':
      return { title: `${text(p.winner)} won`, body: text(p.title), href: text(p.competitionId) ? `/pool/${text(p.competitionId)}` : '/pool' };
    case 'season_registration':
      return {
        title: text(p.status) === 'approved' ? `${text(p.org)} joined your season` : text(p.status) === 'withdrawn' ? `${text(p.org)} withdrew from your season` : `${text(p.org)} asks to join your season`,
        body: text(p.season),
        href: text(p.seasonId) ? `/seasons/${text(p.seasonId)}` : '/seasons',
      };
    case 'season_decision':
      return {
        title: text(p.decision) === 'approve' ? 'You are in the season' : 'Season entry not accepted',
        body: text(p.season),
        href: text(p.seasonId) ? `/seasons/${text(p.seasonId)}` : '/seasons',
      };
    case 'season_fee_paid':
      return { title: 'Season fee paid', body: text(p.season), href: text(p.seasonId) ? `/seasons/${text(p.seasonId)}` : '/seasons' };
    case 'team_fee_paid':
      return { title: 'Team fee paid', body: text(p.name), href: text(p.competitionId) ? `/competitions/${text(p.competitionId)}` : '/competitions' };
    case 'sale_cancelled':
    case 'sale_moved':
    case 'fee_paid_twice': {
      const href = text(p.competitionId) ? `/competitions/${text(p.competitionId)}` : text(p.seasonId) ? `/seasons/${text(p.seasonId)}` : null;
      const title = n.type === 'sale_cancelled' ? 'A sale was cancelled on WaitApp' : n.type === 'sale_moved' ? 'A date was changed on WaitApp' : 'Paid twice: refund one payment on WaitApp';
      return { title, body: text(p.name), href };
    }
    case 'qualified':
      return {
        title: `You qualified for ${text(p.name)}`,
        body: text(p.from) ? `From ${text(p.from)}` : '',
        href: text(p.competitionId) ? `/competitions/${text(p.competitionId)}` : '/competitions',
      };
    default:
      return { title: 'Update', body: text(p.title), href: null };
  }
}

/**
 * One row for a group of notes (see groupNotes): joins to one listing read "Mutale and 3 others joined you";
 * other repeats keep the newest note's words and carry a count.
 */
export function describeGroup(notes: Note[]): { title: string; body: string; href: string | null; count: number } {
  const face = describeNote(notes[0]!);
  if (notes.length > 1 && notes[0]!.type === 'player_joined') {
    const who = peopleLabel(notes.map((n) => text(n.payload['playerName'])), notes.length);
    return { ...face, title: `${who} joined you`, count: 1 };
  }
  return { ...face, count: notes.length };
}

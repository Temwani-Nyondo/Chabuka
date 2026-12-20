import { useCallback, useEffect, useState } from 'react';
import { peopleLabel } from '@chabuka/shared';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { supabase } from './supabase';

export interface Note {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  created_at: string;
  read_at: string | null;
}

const READ_EVENT = 'chabuka:notifications-read';

function text(value: unknown): string {
  // Numbers too (a bib, a position, a count): they used to vanish, leaving "is in: bib".
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' ? value : '';
}

/** "Sat 22 Nov, 08:00" rather than the browser's raw "22/11/2026, 08:00:00". */
function when(value: unknown): string {
  const d = new Date(text(value));
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

// One place that turns a stored notification into words and a destination.
// Every type the server writes (see notifyUsers in apps/api/src/actions.ts)
// is covered; anything new still renders as a generic update.
export function describeNote(n: Note): { title: string; body: string; href: string | null } {
  const d = describeOwn(n);
  // A copy sent to a guardian about their child: say which child, and open Family for the details.
  const child = text(n.payload.childName);
  return child && text(n.payload.childId) ? { ...d, title: `${child}: ${d.title}`, href: d.href ?? '/family' } : d;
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
        title: `${text(p.from) || 'A player'} invited ${text(p.via) || 'you'} to a game`,
        body: text(p.title),
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    case 'invite_joined':
      return {
        title: `${text(p.name) || 'A friend'} joined Chabuka from your link`,
        body: 'Invite them to your next game.',
        href: '/today',
      };
    case 'player_joined':
      return {
        title: `${text(p.playerName) || 'A player'} joined your game`,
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
    case 'race_entry_refunded':
      return { title: 'Your race entry was refunded', body: [text(p.title), text(p.runner)].filter(Boolean).join(' - '), href: text(p.competitionId) ? `/races/${text(p.competitionId)}` : '/competitions' };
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
        body: [text(p.title), text(p.teeTime) ? new Date(text(p.teeTime)).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''].filter(Boolean).join(' - '),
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
        title: `New game at ${text(p.title)}`,
        body: [text(p.game), text(p.startsAt) ? new Date(text(p.startsAt)).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''].filter(Boolean).join(' - '),
        href: text(p.matchId) ? `/games/${text(p.matchId)}` : '/explore',
      };
    case 'free_tonight_game':
      return {
        title: 'A game near you tonight',
        body: [text(p.title), text(p.startsAt) ? new Date(text(p.startsAt)).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : ''].filter(Boolean).join(' - '),
        href: text(p.matchId) ? `/games/${text(p.matchId)}` : '/explore',
      };
    case 'circle_post':
      return {
        title: `${p.important ? 'Important: ' : ''}${text(p.title)}`,
        body: text(p.excerpt) || (text(p.kind) === 'poll' ? 'New poll' : text(p.kind) === 'game' ? 'New game' : 'New post'),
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
        href: text(p.handle) ? (text(p.kind) === 'article' && text(p.postId) ? `/c/${text(p.handle)}/${text(p.postId)}` : `/c/${text(p.handle)}`) : '/circles?tab=following',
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
        title: 'A game you joined was cancelled',
        body: [text(p.title), text(p.reason)].filter(Boolean).join(' - '),
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : null,
      };
    case 'game_postponed': {
      const newTime = when(p.newDate);
      return {
        title: text(p.newDate) ? 'A game you joined has a new time' : 'A game you joined was postponed',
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
    case 'game_result':
      return {
        title: 'Final score',
        body: `${text(p.homeName)} ${text(p.home)} - ${text(p.away)} ${text(p.awayName)}`,
        href: text(p.matchId) ? `/games/${encodeURIComponent(text(p.matchId))}` : '/explore',
      };
    case 'game_venue_booked':
      return {
        title: 'The venue is booked for your game',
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
      return { title: `A team withdrew from ${text(p.name)}`, body: '', href: `/competitions/${text(p.competitionId)}?tab=manage` };
    case 'competition_started':
      return { title: `${text(p.name)}: the fixtures are out`, body: '', href: `/competitions/${text(p.competitionId)}?tab=fixtures` };
    case 'knockout_drawn':
      return { title: `${text(p.name)}: the knockout is drawn`, body: '', href: `/competitions/${text(p.competitionId)}?tab=table` };
    case 'competition_cancelled':
      return { title: `${text(p.name)} was cancelled`, body: '', href: `/competitions/${text(p.competitionId)}` };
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
      return { title: 'Result confirmed', body: `${text(p.name)}: ${String(p.home ?? '')}–${String(p.away ?? '')}`, href: `/competitions/${text(p.competitionId)}?tab=fixtures` };
    case 'series_game_added':
      return { title: `You’re in next week: ${text(p.title)}`, body: 'As a regular you’re added to each new game.', href: text(p.matchId) ? `/games/${text(p.matchId)}` : null };
    case 'result_posted':
      return { title: 'New result in a competition you follow', body: '', href: text(p.competitionId) ? `/competitions/${text(p.competitionId)}?tab=fixtures` : '/competitions' };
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
    default:
      return { title: 'Update', body: text(p.title), href: null };
  }
}

// Unread count for the nav badge. Refreshes on every route change and when
// the notifications page marks things read.
export function useUnreadCount(): number {
  const { user } = useAuth();
  const location = useLocation();
  const [count, setCount] = useState(0);

  const refresh = useCallback(async () => {
    if (!user || !supabase) {
      setCount(0);
      return;
    }
    const { count: n } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .is('read_at', null);
    setCount(n ?? 0);
  }, [user]);

  useEffect(() => {
    void refresh();
  }, [refresh, location.pathname]);

  useEffect(() => {
    const onRead = () => void refresh();
    window.addEventListener(READ_EVENT, onRead);
    return () => window.removeEventListener(READ_EVENT, onRead);
  }, [refresh]);

  return count;
}

export async function markAllRead(userId: string): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase
    .from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('user_id', userId)
    .is('read_at', null);
  if (!error) window.dispatchEvent(new Event(READ_EVENT));
}

/**
 * One row for a group of notes (see groupNotes): joins to one game read "Mutale and 3 others joined your game";
 * other repeats keep the newest note's words and carry a count.
 */
export function describeGroup(notes: Note[]): { title: string; body: string; href: string | null; count: number } {
  const face = describeNote(notes[0]!);
  if (notes.length > 1 && notes[0]!.type === 'player_joined') {
    const who = peopleLabel(notes.map((n) => text(n.payload['playerName'])), notes.length);
    return { ...face, title: `${who} joined your game`, count: 1 };
  }
  return { ...face, count: notes.length };
}

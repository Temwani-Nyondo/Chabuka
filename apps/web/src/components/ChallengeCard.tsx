import { useState } from 'react';
import { CTA_LABELS, LEVEL_LABELS } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { TeamBadge } from './ui/sport';
import { sportLabel } from './GameCard';
import { acceptChallengeAction, declineChallengeAction, proposeTimeAction } from '../lib/api';
import type { ChallengeListing } from '../lib/teams';

function when(iso: string): string {
  return new Date(iso).toLocaleString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function ChallengeCard({
  listing,
  onChanged,
}: {
  listing: ChallengeListing;
  onChanged: () => Promise<void> | void;
}) {
  const { session } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [proposeAt, setProposeAt] = useState('');
  const { challenge, team, opponent, sport } = listing;

  const isMine = listing.myTeamIds.includes(challenge.team_id);
  // Sent to one team, only that team answers it.
  const myOpponentTeamId = listing.myCaptainTeamIds.find((id) => id !== challenge.team_id && (!challenge.target_team_id || id === challenge.target_team_id)) ?? null;
  const canRespond =
    challenge.status === 'open' && !isMine && myOpponentTeamId !== null;
  // Only a team this was sent to can turn it down; an open challenge is simply left alone.
  const sentTo = challenge.opponent_team_id ?? challenge.target_team_id;
  const canDecline = canRespond && !!sentTo && listing.myCaptainTeamIds.includes(sentTo);
  const canCallOff = challenge.status === 'open' && listing.myCaptainTeamIds.includes(challenge.team_id);
  const canAcceptProposal =
    challenge.status === 'reschedule_proposed' &&
    listing.myCaptainTeamIds.includes(challenge.team_id);

  const act = async (fn: () => Promise<unknown>, label: string) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(null);
    }
  };

  const token = session?.access_token ?? '';

  return (
    <div className="card">
      <div className="row">
        {team ? <TeamBadge team={team} sportName={sport?.name} /> : null}
        <strong style={{ flex: 1, minWidth: 0 }}>{challenge.target_team_id ? `${team?.name ?? 'A team'} sent a challenge` : `${team?.name ?? 'A team'} is looking for an opponent`}</strong>
        <span className="tag">{challenge.status === 'open' ? 'Open' : 'New time proposed'}</span>
      </div>
      <p className="muted">
        {sport ? sportLabel(sport.name) : 'Sport'}
        {challenge.format ? ` · ${challenge.format}` : ''}
        {challenge.level ? ` · ${LEVEL_LABELS[challenge.level]}` : ''}
        {challenge.area ? ` · ${challenge.area}` : ''}
      </p>
      <p className="muted">
        {when(challenge.window_start)} – {when(challenge.window_end)}
        {challenge.radius_km ? ` · within ${challenge.radius_km} km` : ''}
      </p>
      {challenge.status === 'reschedule_proposed' && challenge.proposed_starts_at ? (
        <p>
          {opponent?.name ?? 'An opponent'} proposed {when(challenge.proposed_starts_at)}
        </p>
      ) : null}
      {challenge.target_team_id && challenge.match_id ? <p className="hint">The pitch is booked for this time.</p> : null}
      {isMine ? <p className="hint">Your team posted this.</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {canRespond ? (
        <div className="actions-row">
          <button
            className="btn btn-primary"
            type="button"
            disabled={busy !== null}
            onClick={() => {
              void act(
                () =>
                  acceptChallengeAction(
                    { challengeId: challenge.id, opponentTeamId: myOpponentTeamId },
                    token,
                  ),
                'accept',
              );
            }}
          >
            {busy === 'accept' ? 'Accepting…' : CTA_LABELS['accept_challenge']}
          </button>
          {canDecline ? (
            <button
              className="btn"
              type="button"
              disabled={busy !== null}
              onClick={() => {
                void act(() => declineChallengeAction(challenge.id, token), 'decline');
              }}
            >
              {CTA_LABELS['decline_challenge']}
            </button>
          ) : null}
          {challenge.target_team_id && challenge.match_id ? null : (
          <>
          <input
            className="input"
            type="datetime-local"
            value={proposeAt}
            onChange={(e) => setProposeAt(e.target.value)}
            aria-label="Propose another time"
          />
          <button
            className="btn"
            type="button"
            disabled={busy !== null || !proposeAt}
            onClick={() => {
              void act(
                () =>
                  proposeTimeAction(
                    {
                      challengeId: challenge.id,
                      opponentTeamId: myOpponentTeamId,
                      proposedStartsAt: new Date(proposeAt).toISOString(),
                    },
                    token,
                  ),
                'propose',
              );
            }}
          >
            {CTA_LABELS['propose_time']}
          </button>
          </>
          )}
        </div>
      ) : null}
      {canCallOff ? (
        <div className="actions-row">
          <button className="btn btn-ghost" type="button" disabled={busy !== null} onClick={() => void act(() => declineChallengeAction(challenge.id, token), 'decline')}>
            {busy === 'decline' ? 'Calling off…' : 'Call off this challenge'}
          </button>
        </div>
      ) : null}
      {canAcceptProposal ? (
        <div className="actions-row">
          <button
            className="btn btn-primary"
            type="button"
            disabled={busy !== null}
            onClick={() => {
              void act(
                () =>
                  acceptChallengeAction(
                    { challengeId: challenge.id, opponentTeamId: challenge.team_id },
                    token,
                  ),
                'accept',
              );
            }}
          >
            {busy === 'accept' ? 'Accepting…' : 'Accept new time'}
          </button>
          <button
            className="btn"
            type="button"
            disabled={busy !== null}
            onClick={() => {
              void act(() => declineChallengeAction(challenge.id, token), 'decline');
            }}
          >
            {CTA_LABELS['decline_challenge']}
          </button>
        </div>
      ) : null}
    </div>
  );
}

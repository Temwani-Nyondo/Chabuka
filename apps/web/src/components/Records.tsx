import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, CalendarDays, Swords } from 'lucide-react';
import type { Band } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { runAction } from '../lib/api';
import { fetchFreeNearby, fetchOpponents } from '../lib/records';
import type { BandView, MyRecordView, OpponentSuggestion } from '../lib/records';
import { sportLabel } from './GameCard';
import { Badge, Button, Card, Crest, ErrorNote, FormGuide, ListRow, StatTile, cx } from './ui';

// Records (games and races only), team bands, suggested opponents and who usually plays nearby.

const BAND_TONE: Record<Band, 'muted' | 'neutral' | 'brand' | 'hl'> = { new: 'muted', starter: 'neutral', club: 'neutral', strong: 'brand', elite: 'hl' };

export function BandBadge({ band, className }: { band: BandView | undefined | null; className?: string }) {
  if (!band) return null;
  return (
    <Badge tone={BAND_TONE[band.band]} className={className}>
      {band.label}
      {band.band !== 'new' && band.trend > 0 ? <ArrowUp size={12} aria-label="rising" /> : null}
      {band.band !== 'new' && band.trend < 0 ? <ArrowDown size={12} aria-label="falling" /> : null}
    </Badge>
  );
}

export function ActivityGrid({ grid }: { grid: { week: string; count: number }[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid gap-[3px]" style={{ gridTemplateColumns: `repeat(${Math.ceil(grid.length / 2)}, minmax(0, 1fr))`, gridAutoFlow: 'row' }} role="img" aria-label={`Activity over the last ${grid.length} weeks`}>
        {grid.map((g) => (
          <span
            key={g.week}
            title={`Week of ${new Date(`${g.week}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}: ${g.count}`}
            className={cx('aspect-square rounded-[3px]', g.count === 0 ? 'bg-surface-2' : g.count === 1 ? 'bg-brand/45' : g.count === 2 ? 'bg-brand/70' : 'bg-brand')}
          />
        ))}
      </div>
      <span className="text-[11px] text-muted">Last {grid.length} weeks of games and races</span>
    </div>
  );
}

export function RecordCard({ data }: { data: MyRecordView }) {
  const r = data.record;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-4 gap-2">
        <StatTile value={r.played} label="Played" />
        <StatTile value={`${r.won}-${r.drawn}-${r.lost}`} label="W-D-L" />
        <StatTile value={r.winRate == null ? '–' : `${r.winRate}%`} label="Win rate" />
        <StatTile value={data.streak} label="Wk streak" />
      </div>
      <div className="grid grid-cols-4 gap-2">
        <StatTile value={r.goals} label="Goals" />
        <StatTile value={r.assists} label="Assists" />
        <StatTile value={r.mvps} label="Best player" />
        <StatTile value={r.longestUnbeaten} label="Unbeaten run" />
      </div>
      {r.form.length ? (
        <div className="flex items-center gap-2 text-[13px] text-muted">
          Form <FormGuide results={r.form} />
        </div>
      ) : null}
      <ActivityGrid grid={data.grid} />
      {r.bySport.length > 1 ? (
        <div className="flex flex-wrap gap-1.5">
          {r.bySport.map((s) => (
            <Badge key={s.sport}>
              {sportLabel(s.sport)} {s.played}
              {s.won ? `, ${s.won} W` : ''}
              {s.goals ? `, ${s.goals} goals` : ''}
            </Badge>
          ))}
        </div>
      ) : null}
      {data.season.games ? (
        <p className="m-0 rounded-xl bg-brand-soft px-3 py-2 text-[13px] text-brand-text">
          This year: {data.season.games} game{data.season.games === 1 ? '' : 's'}
          {data.season.opponents ? `, ${data.season.opponents} ${data.season.opponents === 1 ? 'team' : 'teams'} faced` : ''}
          {data.season.goals ? `, ${data.season.goals} goals` : ''}
          {data.season.bestMonth ? `. Busiest month: ${data.season.bestMonth}` : ''}.
        </p>
      ) : null}
    </div>
  );
}

export function OpponentSuggestions({ teamId, onChallenge }: { teamId: string; onChallenge: (s: OpponentSuggestion) => void }) {
  const { session } = useAuth();
  const [list, setList] = useState<OpponentSuggestion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!session) return;
    fetchOpponents(session.access_token, teamId)
      .then(setList)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load suggestions.'));
  }, [session, teamId]);
  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!list) return null;
  if (list.length === 0) return <p className="m-0 text-[14px] text-muted">No other teams in this sport yet. Post an open challenge and anyone can take it.</p>;
  return (
    <Card>
      {list.slice(0, 5).map((s) => (
        <ListRow
          key={s.team.id}
          to={`/teams/${s.team.id}`}
          leading={<Crest id={s.team.id} name={s.team.name} src={s.team.logo_url} />}
          title={
            <span className="inline-flex items-center gap-1.5">
              {s.team.name} <BandBadge band={s.band} />
            </span>
          }
          sub={s.reasons.join(' · ') || s.team.area || ''}
          trailing={
            <Button size="sm" icon={<Swords size={14} />} onClick={(e) => { e.preventDefault(); onChallenge(s); }}>
              Challenge
            </Button>
          }
          chevron={false}
        />
      ))}
    </Card>
  );
}

/** For an organiser's game in the next week: how many nearby players usually play then, and a button to tell them. */
export function FreeNearbyPanel({ matchId }: { matchId: string }) {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchFreeNearby>> | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!token) return;
    fetchFreeNearby(token, matchId).then(setData).catch(() => setData(null));
  }, [token, matchId]);
  if (!data || !data.eligible || (data.count === 0 && !data.alreadyTold)) return null;
  return (
    <Card className="flex items-center gap-3 p-3.5">
      <CalendarDays size={20} className="shrink-0 text-brand-text" />
      <span className="flex-1 text-[14px]">
        {data.alreadyTold ? 'Nearby players have been told about this.' : <><strong>{data.count}</strong> nearby player{data.count === 1 ? '' : 's'} usually play{data.count === 1 ? 's' : ''} then.</>}
      </span>
      {data.alreadyTold ? (
        <Badge tone="muted">Told</Badge>
      ) : (
        <Button
          size="sm"
          variant="primary"
          onClick={() =>
            void runAction<{ count: number }>('notify_free_players', { matchId }, token)
              .then((r) => {
                setMsg(`Told ${r.count}.`);
                setData({ ...data, alreadyTold: true });
              })
              .catch((e: unknown) => setMsg(e instanceof Error ? e.message : 'Could not send.'))
          }
        >
          Tell them about this game
        </Button>
      )}
      {msg ? <span className="text-[12px] text-muted">{msg}</span> : null}
    </Card>
  );
}

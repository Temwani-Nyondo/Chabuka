import { useEffect, useState } from 'react';
import { POOL_GAME_LABELS } from '@chabuka/shared';
import { fetchClubPool, fetchPlayerPool } from '../../lib/pool';
import type { ClubPool, PlayerPoolView } from '../../lib/pool';
import { Button, Card, FormGuide, ListRow, Section, StatTile } from '../ui';

const gameName = (g: string) => POOL_GAME_LABELS[g as keyof typeof POOL_GAME_LABELS] ?? g;
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/** A player's pool: a rating for each game, form, who they have played, and results. Nothing when they have not played. */
export default function PlayerPool({ token, playerId, myId }: { token: string; playerId: string; myId: string | null }) {
  const [v, setV] = useState<PlayerPoolView | null>(null);
  const [all, setAll] = useState(false);
  const [everyone, setEveryone] = useState(false);
  useEffect(() => {
    let stop = false;
    setV(null);
    fetchPlayerPool(token, playerId).then((r) => !stop && setV(r)).catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [token, playerId]);
  if (!v?.visible || !v.record.played) return null;
  const r = v.record;
  const me = myId && myId !== playerId ? r.opponents.find((o) => o.id === myId) : undefined;
  return (
    <>
      <Section title="Pool" action={<FormGuide results={[...r.form].reverse().map((x) => (x === 'w' ? 'W' : 'L'))} />}>
        <div className="grid grid-cols-4 gap-2">
          <StatTile value={r.played} label="Played" />
          <StatTile value={r.won} label="Won" />
          <StatTile value={`${Math.round((100 * r.won) / r.played)}%`} label="Win rate" />
          <StatTile value={r.runouts} label="Run-outs" />
        </div>
        {me ? <p className="m-0 text-[14px]">Against you: <strong>{me.won} won, {me.lost} lost</strong></p> : null}
        {v.ratings.length ? <Card>{v.ratings.map((x) => <ListRow key={x.game} title={gameName(x.game)} sub={`${x.won} of ${x.played} rated matches won`} trailing={<strong className="tnum">{x.rating}</strong>} chevron={false} />)}</Card> : null}
      </Section>
      {r.opponents.length ? (
        <Section title="Head to head">
          <Card>
            {(everyone ? r.opponents : r.opponents.slice(0, 5)).map((o) => (
              <ListRow key={o.id ?? o.name} {...(o.id ? { to: `/players/${o.id}` } : { chevron: false })} title={o.name} trailing={<span className="tnum font-semibold">{o.won}-{o.lost}</span>} sub={`${o.played} played`} />
            ))}
          </Card>
          {!everyone && r.opponents.length > 5 ? <Button className="self-start" onClick={() => setEveryone(true)}>Show all {r.opponents.length}</Button> : null}
        </Section>
      ) : null}
      <Section title="Pool results">
        <Card>
          {(all ? v.results : v.results.slice(0, 8)).map((x) => (
            <ListRow
              key={x.id}
              {...(x.event ? { to: x.event.to } : { chevron: false })}
              title={`${x.won ? 'Beat' : 'Lost to'} ${x.opponent.name}`}
              sub={[x.event?.name, gameName(x.game), day(x.when)].filter(Boolean).join(' · ')}
              trailing={<span className="tnum font-bold">{x.mine}-{x.theirs}</span>}
            />
          ))}
        </Card>
        {!all && v.results.length > 8 ? <Button className="self-start" onClick={() => setAll(true)}>Show more</Button> : null}
      </Section>
    </>
  );
}

/** A club's players across its leagues and cups. Nothing unless those competitions show player records. */
export function ClubPlayers({ token, teamId }: { token: string; teamId: string }) {
  const [v, setV] = useState<ClubPool | null>(null);
  useEffect(() => {
    let stop = false;
    setV(null);
    fetchClubPool(token, teamId).then((r) => !stop && setV(r)).catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [token, teamId]);
  if (!v?.players.length) return null;
  return (
    <Section title="Player records">
      <Card>
        {v.players.map((p) => (
          <ListRow key={p.id} {...(p.userId ? { to: `/players/${p.userId}` } : { chevron: false })} title={p.name} sub={`${p.played} played: ${p.won} won, ${p.lost} lost${p.runouts ? ` · ${p.runouts} run-outs` : ''}`} trailing={<strong className="tnum">{p.rate}%</strong>} />
        ))}
      </Card>
    </Section>
  );
}

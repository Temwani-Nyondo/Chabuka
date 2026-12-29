// The running order for races, golf days and school athletics days, and how they look on a phone and in a panel.
import type { ReactNode } from 'react';
import { formatDuration } from '@chabuka/shared';
import type { TvView } from '../../lib/tv';
import { runningFor } from '../SelfStart';
import { EventPodiums, Finishers, GolfRows, GolfSide, HouseTable, OnCourse, RaceClock, toPar } from './events';
import { Winner } from './scenes';
import { CourseMap, Splits, pace } from './air';

export interface Scene {
  key: string;
  kind: string;
  title: string;
  seconds: number;
  body: ReactNode;
}

export function boardScenes(v: TvView): Scene[] {
  const b = v.board!;
  const list: Scene[] = [];
  const add = (key: string, kind: string, title: string, seconds: number, body: ReactNode) => list.push({ key, kind, title, seconds, body });
  if (b.type === 'race') {
    add('clock', 'now', 'The clock', 20, <RaceClock race={b} />);
    if (b.distances.some((d) => d.onCourse.length)) add('course', 'course', 'Still running', 20, <OnCourse race={b} />);
    for (const d of b.distances) {
      if (d.course) add(`map-${d.id}`, 'map', `${d.name} course`, 20, <CourseMap d={d} height={Math.round(window.innerHeight * 0.68)} />);
      if (d.checkpoints.length) add(`split-${d.id}`, 'splits', `${d.name} on the course`, 20, <Splits d={d} sport={v.sport} />);
      if (!d.finishers.length) continue;
      const first = d.finishers[0]!;
      // Once it is official, the winner gets the screen.
      if (d.published) add(`win-${d.id}`, 'champion', `${d.name} winner`, 18, <Winner v={v} title={`${d.name} winner`} name={first.name} line={[formatDuration(first.seconds), pace(first.seconds, d.km, v.sport)].filter(Boolean).join(' · ')} />);
      add(`fin-${d.id}`, 'results', d.published ? `${d.name} results` : `${d.name} finishers`, 20, <Finishers d={d} sport={v.sport} />);
    }
  } else if (b.type === 'golf') {
    if (b.rows.length) add('board', 'table', 'Leaderboard', 22, <GolfRows golf={b} />);
    if (b.rows.length > 8) add('board-2', 'table', 'Leaderboard', 18, <GolfRows golf={b} from={8} />);
    if (b.side.some((s) => s.winner)) add('side', 'side', 'Side contests', 16, <GolfSide golf={b} />);
  } else {
    if (b.table.length) add('houses', 'table', 'The points race', 20, <HouseTable day={b} />);
    for (let i = 0; i < b.events.length; i += 3) add(`ev-${i}`, 'results', 'Podiums', 18, <EventPodiums events={b.events.slice(i, i + 3)} />);
  }
  if (!list.length) add('idle', 'now', 'Starting soon', 22, <p className="tvx-empty">Nothing to show yet. It appears here as soon as play starts.</p>);
  return list;
}

/** Rows for one panel of the side-by-side view. */
export function boardLines(v: TvView, rows: number): { title: string; lines: { key: string; rank: string; name: string; value: string }[] } {
  const b = v.board!;
  if (b.type === 'race') {
    const d = b.distances.find((x) => x.finishers.length) ?? b.distances[0];
    if (d?.finishers.length) return { title: `${d.name} finishers`, lines: d.finishers.slice(0, rows).map((r, i) => ({ key: `${i}`, rank: `${i + 1}`, name: r.name, value: formatDuration(r.seconds) })) };
    const out = b.distances.flatMap((x) => x.onCourse);
    if (out.length) return { title: 'Still running', lines: out.slice(0, rows).map((r, i) => ({ key: `${i}`, rank: `${r.bib ?? ''}`, name: r.name, value: runningFor(r.startedAt) })) };
    return { title: 'Starting soon', lines: b.distances.slice(0, rows).map((x) => ({ key: x.id, rank: '', name: x.name, value: `${x.starters} entered` })) };
  }
  if (b.type === 'golf') return { title: b.rows.length ? 'Leaderboard' : 'Starting soon', lines: b.rows.slice(0, rows).map((r) => ({ key: r.id, rank: r.position, name: r.name, value: `${toPar(r.toPar)} (${r.thru})` })) };
  return { title: 'Points', lines: b.table.slice(0, rows).map((r, i) => ({ key: r.name, rank: `${i + 1}`, name: r.name, value: `${r.points}` })) };
}

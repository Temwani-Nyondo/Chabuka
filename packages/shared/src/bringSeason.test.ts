import { describe, expect, it } from 'vitest';
import { cuescoreId, parseSeason, parseSquads } from './leagues.js';

const here = [{ id: 'a', name: 'Matero Cue Club' }];

describe('bringing a season over', () => {
  it('reads games, keeps teams already here, and lists each new team once', () => {
    const r = parseSeason('Date, Home, Score, Away\n02/11/2026 Matero Cue Club 14 - 9 Kabwata Breakers\nkabwata breakers vs Chongwe Kings\nMatero Cue Club, 13, 13, Chongwe Kings', here);
    expect(r.problems).toEqual([]);
    expect(r.fresh).toEqual(['Kabwata Breakers', 'Chongwe Kings']);
    expect(r.games.map((g) => [g.home, g.homeScore, g.awayScore, g.away, g.date])).toEqual([
      ['Matero Cue Club', 14, 9, 'Kabwata Breakers', '2026-11-02'],
      ['Kabwata Breakers', null, null, 'Chongwe Kings', null],
      ['Matero Cue Club', 13, 13, 'Chongwe Kings', null],
    ]);
  });
  it('gives back every line it cannot use, with its number', () => {
    const r = parseSeason('Matero Cue Club 14-2 Kabwata\n\nnothing here\nKabwata 3-1 Kabwata', here);
    expect(r.games).toHaveLength(1);
    expect(r.problems.map((p) => p.line)).toEqual([3, 4]);
  });
  it('keeps two new teams apart when their names only look alike', () => {
    expect(parseSeason('Kings A vs Kings B', []).fresh).toEqual(['Kings A', 'Kings B']);
  });
  it('reads players written after a colon, under a team, or one on each line', () => {
    const r = parseSquads('Matero: Joseph Banda, Mary Phiri\nKabwata\n1. Peter Zulu\n2) Grace Mwale\nChongwe, Isaac Tembo\nChongwe, isaac tembo', ['Matero', 'Kabwata', 'Chongwe']);
    expect(r.problems).toEqual([]);
    expect(r.squads).toEqual([
      { team: 'Matero', names: ['Joseph Banda', 'Mary Phiri'] },
      { team: 'Kabwata', names: ['Peter Zulu', 'Grace Mwale'] },
      { team: 'Chongwe', names: ['Isaac Tembo'] },
    ]);
  });
  it('does not put players under the wrong team when a team is not known', () => {
    const r = parseSquads('Matero: Joseph Banda\nLusaka Lions: Peter Zulu\nGrace Mwale', ['Matero']);
    expect(r.squads).toEqual([{ team: 'Matero', names: ['Joseph Banda'] }]);
    expect(r.problems.map((p) => p.line)).toEqual([2, 3]);
  });
  it('takes only CueScore links', () => {
    expect(cuescoreId('https://cuescore.com/tournament/Some+League/12345678')).toBe(12345678);
    expect(cuescoreId('cuescore.com/tournament/x/12345678?lang=en')).toBe(12345678);
    expect(cuescoreId('12345678')).toBe(12345678);
    for (const bad of ['https://cuescore.com.evil.test/tournament/x/12345678', 'https://evil.test/?u=cuescore.com/tournament/x/12345678', 'https://cuescore.com/player/x/12345678']) expect(cuescoreId(bad)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { derive } from './derive.ts';
import { matchups, unitStats, unitsFor } from './linestats.ts';
import { PRESETS } from './rules.ts';
import type { Game, GameEvent } from './types.ts';

const P = (id: string, number: string, pos: any) => ({ id, number, name: id, pos });
const game: Game = {
  id: 'g', viewToken: 't', date: '', venue: '', level: '', officials: '', scorekeeper: '',
  rules: { ...PRESETS.highschool, periodMinutes: 15 },
  home: { name: 'H', color: '#f00', players: [P('h1', '1', 'LW'), P('h2', '2', 'C'), P('h3', '3', 'RW'), P('h4', '4', 'D'), P('h5', '5', 'D'), P('h6', '6', 'LW'), P('h7', '7', 'C'), P('h8', '8', 'RW'), P('hg', '30', 'G')] },
  away: { name: 'A', color: '#00f', players: [P('a1', '11', 'LW'), P('a2', '12', 'C'), P('a3', '13', 'RW'), P('a4', '14', 'D'), P('a5', '15', 'D')] },
  lines: {
    home: { F: [['h1', 'h2', 'h3'], ['h6', 'h7', 'h8']], D: [['h4', 'h5']], PP: [], PK: [] },
    away: { F: [], D: [], PP: [], PK: [] },
  },
  status: 'live', notes: '', created: 0, updated: 0,
};
let n = 0;
const ev = (type: any, clock: number, data: any): GameEvent => ({ id: `e${++n}`, gameId: 'g', deviceId: 'd', type, period: 1, clock, wall: ++n, data });
const on = (team: string, player: string, clock = 900) => ev('shift', clock, { team, player, action: 'on' });
const off = (team: string, player: string, clock: number) => ev('shift', clock, { team, player, action: 'off' });

const events = [
  ...['h1', 'h2', 'h3', 'h4', 'h5'].map((p) => on('home', p)),
  ...['a1', 'a2', 'a3', 'a4', 'a5'].map((p) => on('away', p)),
  ev('faceoff', 900, { team: 'home', player: 'h2', loser: 'a2' }),
  ev('shot', 870, { team: 'home', player: 'h1', result: 'save' }),
  ...['h1', 'h2', 'h3'].map((p) => off('home', p, 840)),
  ...['h6', 'h7', 'h8'].map((p) => on('home', p, 840)),
  ev('goal', 810, { team: 'away', scorer: 'a2', assists: [], strength: 'EV' }),
  ev('note', 780, { text: 'end' }),
];

describe('line stats', () => {
  const d = derive(events, game, 0);

  it('names groups after saved lines, or by their numbers', () => {
    expect(unitsFor(game, 'home', ['h1', 'h2', 'h6', 'h4', 'h5'], 'ev').map((u) => u.label)).toEqual(['F1', 'D1']);
    expect(unitsFor(game, 'away', ['a3', 'a1', 'a2', 'a4', 'a5'], 'ev').map((u) => u.label)).toEqual(['11-12-13', '14-15']);
  });

  it('credits ice time, shots, goals and faceoffs to the unit on the ice', () => {
    const s = unitStats(d, game, 'home');
    const by = (l: string) => s.find((u) => u.label === l)!;
    expect(by('F1')).toMatchObject({ toi: 60, shifts: 1, sf: 1, sa: 0, ga: 0, fow: 1 });
    expect(by('F2')).toMatchObject({ toi: 60, shifts: 1, sf: 0, sa: 1, ga: 1 });
    expect(by('D1')).toMatchObject({ toi: 120, shifts: 1, sf: 1, sa: 1, ga: 1, fow: 1 });
  });

  it('pairs forward lines against the opponent line on at the same time', () => {
    const m = matchups(d, game, 'home');
    expect(m.map((x) => [x.mine.label, x.theirs.label, x.toi, x.sf, x.ga])).toEqual([
      ['F1', '11-12-13', 60, 1, 0],
      ['F2', '11-12-13', 60, 0, 1],
    ]);
  });

  it('limits to one period', () => {
    expect(unitStats(d, game, 'home', { period: 2 })).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import { buildReport, totalsOf, type GameLine } from './seasonstats.ts';

const row = (o: Partial<GameLine>): GameLine => ({ gameId: 'x', date: '', opponent: '', home: true, gf: 0, ga: 0, result: 'T', sf: 0, sa: 0, ppg: 0, ppo: 0, pkga: 0, pko: 0, fow: 0, fol: 0, pim: 0, pimAgainst: 0, late: 0, slotFor: 0, locatedFor: 0, slotAgainst: 0, locatedAgainst: 0, ...o });

describe('seasonstats', () => {
  it('computes percentages', () => {
    const t = totalsOf([row({ gf: 3, ga: 1, result: 'W', sf: 30, sa: 10, ppg: 1, ppo: 4, pkga: 1, pko: 2, fow: 20, fol: 10 }), row({ gf: 1, ga: 2, result: 'L', sf: 20, sa: 30, ppo: 1, pko: 2, fow: 10, fol: 20 })]);
    expect(t).toMatchObject({ gp: 2, w: 1, l: 1, ppPct: 20, pkPct: 75, foPct: 50, shotShare: 55.6, shPct: 8 });
    expect(t.svPct).toBe(92.5);
  });
  it('is empty-safe', () => {
    const r = buildReport([]);
    expect(r.totals.gp).toBe(0);
    expect(r.insights[0].title).toMatch(/more games/);
  });
});

import { PRESETS } from './rules.ts';
import type { GameEvent } from './types.ts';

describe('buildReport on real event logs', () => {
  const P = (id: string, number: string, pos: any) => ({ id, number, name: `P${number}`, pos });
  const mk = (id: string, date: string, goalsFor: number, goalsAgainst: number) => {
    const game: any = {
      id, viewToken: 't', date, venue: '', level: '', officials: '', scorekeeper: '', rules: { ...PRESETS.highschool }, status: 'final', notes: '', created: 0, updated: 0,
      home: { name: 'Mine', color: '#f00', players: [P('h1', '1', 'LW'), P('h2', '2', 'C'), P('h3', '3', 'RW'), P('hg', '30', 'G')] },
      away: { name: `Opp ${id}`, color: '#00f', players: [P('a1', '11', 'LW'), P('a2', '12', 'C')] },
    };
    let n = 0;
    const ev = (type: any, clock: number, data: any): GameEvent => ({ id: `${id}-e${++n}`, gameId: id, deviceId: 'd', type, period: 1, clock, wall: ++n, data });
    const events = [
      ...['h1', 'h2', 'h3'].map((p) => ev('shift', 900, { team: 'home', player: p, action: 'on' })),
      ev('faceoff', 900, { team: 'home', player: 'h2', loser: 'a2' }),
      ...Array.from({ length: goalsFor }, (_, i) => ev('goal', 800 - i * 10, { team: 'home', scorer: 'h1', assists: ['h2'], strength: 'EV' })),
      ...Array.from({ length: goalsAgainst }, (_, i) => ev('goal', 500 - i * 10, { team: 'away', scorer: 'a1', assists: [], strength: 'EV' })),
    ];
    return { game, events, mine: 'home' as const };
  };
  it('aggregates a season', () => {
    const r = buildReport([mk('b', '2026-12-12T19:00', 1, 2), mk('a', '2026-12-05T19:00', 3, 1), mk('c', '2026-12-19T19:00', 2, 2), mk('d', '2026-12-23T19:00', 4, 0), mk('e', '2027-01-02T19:00', 5, 1)]);
    expect(r.games.map((g) => g.gameId)).toEqual(['a', 'b', 'c', 'd', 'e']); // by date
    expect(r.totals).toMatchObject({ gp: 5, w: 3, l: 1, t: 1, gf: 15, ga: 6 });
    const p1 = r.players.find((p) => p.number === '1')!;
    expect(p1).toMatchObject({ gp: 5, g: 15 });
    expect(r.metrics.find((m) => m.id === 'gd')!.trend).toBe('up'); // last 3 games clearly better than the first 2
    expect(r.insights.some((i) => i.tone === 'good')).toBe(true);
    expect(r.pairs.length).toBeGreaterThan(0);
  });
  it('ignores games that are not final', () => {
    const live = mk('z', '2026-12-01T19:00', 1, 0);
    live.game.status = 'live';
    expect(buildReport([live]).totals.gp).toBe(0);
  });
});

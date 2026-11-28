import { describe, expect, it } from 'vitest';
import { PRESETS } from './rules.ts';
import { playerLog, playerSummary, totalsOfLog } from './playerstats.ts';
import type { Game, GameEvent } from './types.ts';

const mk = (id: string, date: string, status: Game['status'] = 'final'): Game => ({
  id, viewToken: 't', date, venue: '', level: '', officials: '', scorekeeper: '', rules: PRESETS.highschool, status, notes: '', created: 1, updated: 1,
  home: { name: 'Us', color: '#f00', players: [{ id: 'p1', number: '9', name: 'Ace', pos: 'C' }, { id: 'p2', number: '4', name: 'Bo', pos: 'D', scratched: true }] },
  away: { name: 'Them', color: '#00f', players: [{ id: 'q1', number: '1', name: 'Zed', pos: 'G' }] },
});
const goal = (gameId: string, i: number, scorer: string, team: 'home' | 'away' = 'home'): GameEvent => ({ id: `e${gameId}${i}`, gameId, deviceId: 'd', type: 'goal', period: 1, clock: 600 - i, wall: i, data: { team, scorer, assists: [], strength: 'EV' } });

describe('player log', () => {
  const games = [
    { game: mk('g2', '2026-11-10'), events: [goal('g2', 1, 'p1'), goal('g2', 2, 'p1')] },
    { game: mk('g1', '2026-11-01'), events: [goal('g1', 1, 'p1'), goal('g1', 2, 'q1', 'away')] },
    { game: mk('g3', '2026-11-20', 'live'), events: [goal('g3', 1, 'p1')] },
  ];
  it('lists final games the player dressed for, oldest first, and totals them', () => {
    const log = playerLog('p1', games);
    expect(log.map((r) => r.gameId)).toEqual(['g1', 'g2']);
    expect(log.map((r) => r.g)).toEqual([1, 2]);
    expect(log.map((r) => r.result)).toEqual(['T', 'W']);
    expect(totalsOfLog(log)).toMatchObject({ gp: 2, g: 3, pts: 3 });
    expect(playerSummary(log)[0]).toContain('3 G');
  });
  it('skips games where the player was scratched or absent', () => {
    expect(playerLog('p2', games)).toEqual([]);
    expect(playerLog('nobody', games)).toEqual([]);
  });
  it('includes online totals in the summary', () => {
    expect(playerSummary([], { gp: 10, g: 4, a: 6, pts: 10, at: 1 })[0]).toContain('10 pts in 10 GP');
  });
});

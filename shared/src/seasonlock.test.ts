import { describe, expect, it } from 'vitest';
import { lockState, rosterLocked, seasonEnd, seasonKey } from './seasonlock.ts';
import { planTeamSeasons, upgradeSource } from './teamseasons.ts';

const D = (s: string) => new Date(s).getTime();

describe('season lock', () => {
  it('finds the key and end', () => {
    expect(seasonKey('Fall 2026-27')).toBe('2026-27');
    expect(seasonKey('Spring')).toBeUndefined();
    expect(seasonEnd('2026-27')).toBe(Date.UTC(2027, 6, 31));
  });
  it('stays open in season, locks 30 days after the end', () => {
    const s = { name: '2026-27' };
    expect(lockState(s, { now: D('2027-02-01'), lastGame: '2027-01-30', newerSeasonExists: false }).locked).toBe(false);
    expect(lockState(s, { now: D('2027-08-15'), newerSeasonExists: false }).locked).toBe(false);
    expect(lockState(s, { now: D('2027-09-01'), newerSeasonExists: false })).toMatchObject({ locked: true, reason: 'ended' });
  });
  it('locks once superseded and quiet for 30 days — not before', () => {
    const s = { name: '2026-27' };
    expect(lockState(s, { now: D('2027-03-10'), lastGame: '2027-03-01', newerSeasonExists: true }).locked).toBe(false);
    expect(lockState(s, { now: D('2027-04-05'), lastGame: '2027-03-01', newerSeasonExists: true })).toMatchObject({ locked: true, reason: 'superseded' });
    // a newer season alone is not enough while games are still being played
    expect(lockState(s, { now: D('2027-03-05'), lastGame: '2027-03-01', newerSeasonExists: true }).locked).toBe(false);
  });
  it('manual choices win', () => {
    const late = { now: D('2030-01-01'), newerSeasonExists: true, lastGame: '2027-01-01' };
    expect(lockState({ name: '2026-27', locked: false }, late).locked).toBe(false);
    expect(lockState({ name: '2026-27', locked: true }, { now: 0, newerSeasonExists: false })).toMatchObject({ locked: true, reason: 'manual' });
    expect(rosterLocked({ locked: true }, false)).toBe(false);
    expect(rosterLocked({ locked: false }, true)).toBe(true);
    expect(rosterLocked({ locked: true })).toBe(true);
  });
});

const P = (id: string, n: string) => ({ id, number: n, name: `P${n}`, pos: 'F' as const });
const side = (teamId: string | undefined, players: any[]) => ({ teamId, name: teamId ?? 'x', color: '#000', players });
const game = (id: string, seasonId: string, date: string, home: any, away: any): any => ({ id, seasonId, date, home, away });

describe('planTeamSeasons', () => {
  const seasons: any[] = [{ id: 's25', name: '2025-26' }, { id: 's26', name: '2026-27' }];
  const teams: any[] = [
    { id: 'alg', name: 'Algonquin', color: '#000', updated: 0, players: [P('a1', '9'), P('a2', '10')], staff: [{ id: 'c', name: 'Coach', role: 'Head Coach' }], source: { provider: 'myhockeylive', name: 'Algonquin', ref: '4001-algonquin', season: '2026-27' } },
    { id: 'opp', name: 'Opp', color: '#000', updated: 0, players: [P('o1', '5')] },
  ];
  const games = [
    game('g1', 's25', '2025-12-01', side('alg', [{ ...P('a1', '9'), scratched: true }, P('a3', '12')]), side('opp', [P('o0', '4')])),
    game('g2', 's26', '2026-12-01', side('alg', [P('a1', '9'), P('a2', '10')]), side('opp', [P('o1', '5')])),
  ];
  it('gives each season the roster it actually used, and the latest roster to the latest season', () => {
    const r = planTeamSeasons(teams, games, seasons, 's26');
    const get = (s: string, t: string) => r.find((x) => x.id === `${s}:${t}`)!;
    expect(get('s25', 'alg').players.map((p) => p.id)).toEqual(['a1', 'a3']); // last year's roster, not this year's
    expect(get('s25', 'alg').players[0]).not.toHaveProperty('scratched');
    expect(get('s26', 'alg').players.map((p) => p.id)).toEqual(['a1', 'a2']);
    expect(get('s26', 'alg').staff).toHaveLength(1);
    expect(get('s26', 'alg').ref).toBe('4001-algonquin');
    expect(get('s25', 'alg').staff).toHaveLength(0);
    expect(get('s25', 'opp').players.map((p) => p.id)).toEqual(['o0']);
  });
  it('puts a never-played team in the newest season', () => {
    const r = planTeamSeasons([{ ...teams[1], id: 'lone' }], [], seasons, 's26');
    expect(r.map((x) => x.id)).toEqual(['s26:lone']);
    expect(planTeamSeasons(teams, [], [], undefined)).toEqual([]);
  });
  it('upgrades the legacy source to a season map', () => {
    expect(upgradeSource(teams[0])).toEqual({ provider: 'myhockeylive', name: 'Algonquin', refs: { '2026-27': '4001-algonquin' } });
    expect(upgradeSource({ ...teams[0], source: { provider: 'myhockeylive', name: 'A', refs: { '2025-26': '1-a' } } })!.refs).toEqual({ '2025-26': '1-a' });
  });
});

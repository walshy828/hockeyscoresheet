/**
 * Spotting the rare game that was scored twice.
 *  - Same game, two devices: both recorded goals/shots/penalties in the same period (offline, no lease).
 *  - Two game records for one real game: same season and same schedule id, or same day and same two teams.
 */
import { effectiveEvents } from './derive.ts';
import type { Game, GameEvent } from './types.ts';

export const SCORING_TYPES = new Set(['goal', 'shot', 'penalty', 'faceoff']);

export interface DeviceStream { deviceId: string; count: number; periods: number[] }

/** Devices that recorded scoring events in at least one shared period. Empty when it was one scorer. */
export function multiScorer(events: GameEvent[]): DeviceStream[] {
  const by = new Map<string, { count: number; periods: Set<number> }>();
  for (const e of effectiveEvents(events)) {
    if (!SCORING_TYPES.has(e.type)) continue;
    const s = by.get(e.deviceId) ?? { count: 0, periods: new Set<number>() };
    s.count++;
    s.periods.add(e.period);
    by.set(e.deviceId, s);
  }
  if (by.size < 2) return [];
  const list = [...by.entries()].map(([deviceId, s]) => ({ deviceId, count: s.count, periods: [...s.periods].sort() }));
  const overlap = list.some((a, i) => list.slice(i + 1).some((b) => a.periods.some((p) => b.periods.includes(p))));
  return overlap ? list.sort((a, b) => b.count - a.count) : [];
}

const teamKey = (g: Game) => [g.home.teamId ?? g.home.name.trim().toLowerCase(), g.away.teamId ?? g.away.name.trim().toLowerCase()].sort().join('|');

/** Groups of two or more live records for the same real game. */
export function findDuplicates(games: Game[]): Game[][] {
  const groups = new Map<string, Game[]>();
  for (const g of games) {
    if (g.deleted || g.mergedInto) continue;
    const key = g.extId && g.seasonId ? `ext:${g.seasonId}:${g.extId}` : `day:${g.seasonId ?? ''}:${g.date.slice(0, 10)}:${teamKey(g)}`;
    const l = groups.get(key) ?? [];
    l.push(g);
    groups.set(key, l);
  }
  return [...groups.values()].filter((l) => l.length > 1);
}

/** Per period, per side: goals / shots on goal / penalties, for a side-by-side comparison. */
export interface Tally { goals: number; shots: number; penalties: number }
export function tallyByPeriod(events: GameEvent[]): Map<number, Record<'home' | 'away', Tally>> {
  const out = new Map<number, Record<'home' | 'away', Tally>>();
  for (const e of effectiveEvents(events)) {
    if (!['goal', 'shot', 'penalty'].includes(e.type)) continue;
    const side = e.data.team as 'home' | 'away';
    if (side !== 'home' && side !== 'away') continue;
    const p = out.get(e.period) ?? { home: { goals: 0, shots: 0, penalties: 0 }, away: { goals: 0, shots: 0, penalties: 0 } };
    if (e.type === 'goal') { p[side].goals++; p[side].shots++; }
    else if (e.type === 'shot' && e.data.result === 'save') p[side].shots++;
    else if (e.type === 'penalty') p[side].penalties++;
    out.set(e.period, p);
  }
  return out;
}

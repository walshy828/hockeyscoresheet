import type { Game, Side } from './types.ts';
import { other, type Derived } from './derive.ts';
import { isForward, lineSetFor, type LineKind } from './lines.ts';
import { elapsed, periodLength } from './rules.ts';

/**
 * Line and unit performance from the shift log.
 *
 * Even-strength time is split into forward lines and defence pairs; power-play / penalty-kill time into PP / PK units.
 * A group on the ice is named after the saved line it mostly matches (F2, D1, PP1…) or, failing that, by its numbers.
 * Shots, goals and faceoffs are credited to the units on the ice when they were recorded.
 */

export type Situation = 'ev' | 'pp' | 'pk';
export interface Unit { key: string; kind: LineKind; label: string; ids: string[] }
export interface UnitStat extends Unit {
  side: Side;
  toi: number; shifts: number;
  gf: number; ga: number;
  /** shots on goal (goals included) for / against */
  sf: number; sa: number;
  /** all attempts (on net, missed, blocked, goals) for / against */
  cf: number; ca: number;
  fow: number; fol: number;
}
export interface MatchupStat {
  mine: Unit; theirs: Unit;
  toi: number; gf: number; ga: number; sf: number; sa: number; cf: number; ca: number;
}

/** Which special-teams state `side` was in at elapsed time t (penalties that don't shorten a team are ignored). */
export function situationAt(d: Derived, side: Side, t: number): Situation {
  const act = (s: Side) => d.penalties.filter((p) => p.d.team === s && !p.d.noPP && p.start <= t && t < p.end).length;
  const own = act(side), opp = act(other(side));
  return opp > own ? 'pp' : own > opp ? 'pk' : 'ev';
}

const posMap = (game: Game, side: Side) => new Map(game[side].players.map((p) => [p.id, p.pos]));
const numOf = (game: Game, side: Side, id: string) => game[side].players.find((p) => p.id === id)?.number ?? '?';

/** The units a group of skaters forms in a situation: F line + D pair at even strength, otherwise a PP / PK unit. */
export function unitsFor(game: Game, side: Side, skaters: string[], sit: Situation): Unit[] {
  const pos = posMap(game, side);
  const saved = lineSetFor(game.lines, side, game[side].players);
  const name = (kind: LineKind, ids: string[], need: number): Unit | null => {
    if (ids.length < Math.min(need, 2)) return null;
    let best = -1, overlap = 0;
    saved[kind].forEach((l, i) => {
      const n = l.filter((id) => id && ids.includes(id)).length;
      if (n > overlap) { overlap = n; best = i; }
    });
    if (best >= 0 && overlap >= need) {
      return { key: `${kind}${best + 1}`, kind, label: `${kind}${best + 1}`, ids: saved[kind][best].filter(Boolean) };
    }
    const sorted = [...ids].sort((a, b) => Number(numOf(game, side, a)) - Number(numOf(game, side, b)));
    return { key: `${kind}:${sorted.join(',')}`, kind, label: sorted.map((id) => numOf(game, side, id)).join('-'), ids: sorted };
  };
  if (sit === 'ev') {
    const f = skaters.filter((id) => isForward(pos.get(id)));
    const dm = skaters.filter((id) => pos.get(id) === 'D');
    return [name('F', f, 2), name('D', dm, 2)].filter((u): u is Unit => !!u);
  }
  const kind: LineKind = sit === 'pp' ? 'PP' : 'PK';
  const u = name(kind, skaters, Math.max(2, skaters.length - 1));
  return u ? [u] : [];
}

/** Elapsed-time range of a period. */
function periodRange(game: Game, period: number): [number, number] {
  const start = elapsed(period, periodLength(period, game.rules), game.rules);
  return [start, start + periodLength(period, game.rules)];
}

/** Stretches of time with the same skaters on the ice for `side`, clipped to [t0, t1). */
function segments(d: Derived, game: Game, side: Side, t0: number, t1: number) {
  const pos = posMap(game, side);
  const sh = d.shifts.filter((s) => s.side === side && pos.get(s.player) !== 'G' && s.end > t0 && s.start < t1);
  const cuts = new Set<number>([t0, t1]);
  for (const s of sh) for (const t of [s.start, s.end]) if (t > t0 && t < t1) cuts.add(t);
  for (const p of d.penalties) for (const t of [p.start, p.end]) if (t > t0 && t < t1) cuts.add(t);
  const pts = [...cuts].sort((a, b) => a - b);
  const out: { a: number; b: number; skaters: string[]; sit: Situation }[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], mid = (a + b) / 2;
    const skaters = sh.filter((s) => s.start <= mid && mid < s.end).map((s) => s.player);
    if (skaters.length) out.push({ a, b, skaters, sit: situationAt(d, side, mid) });
  }
  return out;
}

const blank = (u: Unit, side: Side): UnitStat => ({ ...u, side, toi: 0, shifts: 0, gf: 0, ga: 0, sf: 0, sa: 0, cf: 0, ca: 0, fow: 0, fol: 0 });

interface Scope { period?: number }

/** Shots, goals and faceoffs as (time, team, on-ice) records, optionally for one period. */
function plays(d: Derived, scope: Scope) {
  const inP = (p: number) => scope.period === undefined || p === scope.period;
  return {
    shots: [
      ...d.shots.filter((s) => inP(s.ev.period)).map((s) => ({ t: s.t, team: s.d.team, onIce: s.onIce, sog: s.d.result === 'save', goal: false })),
      ...d.goals.filter((g) => inP(g.ev.period)).map((g) => ({ t: g.t, team: g.d.team, onIce: g.onIce, sog: true, goal: true })),
    ],
    faceoffs: d.faceoffs.filter((f) => inP(f.ev.period)),
  };
}

/** Every unit `side` used, with ice time and what happened while it was out. */
export function unitStats(d: Derived, game: Game, side: Side, scope: Scope = {}): UnitStat[] {
  const [t0, t1] = scope.period ? periodRange(game, scope.period) : [0, Infinity];
  const out = new Map<string, UnitStat>();
  const get = (u: Unit) => { let s = out.get(u.key); if (!s) { s = blank(u, side); out.set(u.key, s); } return s; };
  let prev = new Set<string>();
  for (const seg of segments(d, game, side, t0, t1)) {
    const units = unitsFor(game, side, seg.skaters, seg.sit);
    const now = new Set(units.map((u) => u.key));
    for (const u of units) { const s = get(u); s.toi += seg.b - seg.a; if (!prev.has(u.key)) s.shifts++; }
    prev = now;
  }
  const { shots, faceoffs } = plays(d, scope);
  for (const x of shots) {
    const units = unitsFor(game, side, x.onIce[side], situationAt(d, side, x.t));
    for (const u of units) {
      const s = get(u);
      if (x.team === side) { s.cf++; if (x.sog) s.sf++; if (x.goal) s.gf++; }
      else { s.ca++; if (x.sog) s.sa++; if (x.goal) s.ga++; }
    }
  }
  for (const f of faceoffs) {
    for (const u of unitsFor(game, side, f.onIce[side], situationAt(d, side, f.t))) {
      const s = get(u);
      if (f.d.team === side) s.fow++; else s.fol++;
    }
  }
  const order: Record<LineKind, number> = { F: 0, D: 1, PP: 2, PK: 3 };
  return [...out.values()].sort((a, b) => order[a.kind] - order[b.kind] || b.toi - a.toi);
}

/** Even-strength forward-line matchups: `side`'s lines against the opponent's, by shared ice time. */
export function matchups(d: Derived, game: Game, side: Side, scope: Scope = {}): MatchupStat[] {
  const opp = other(side);
  const [t0, t1] = scope.period ? periodRange(game, scope.period) : [0, Infinity];
  const fLine = (s: Side, skaters: string[], sit: Situation) => (sit === 'ev' ? unitsFor(game, s, skaters, 'ev').find((u) => u.kind === 'F') : undefined);
  const out = new Map<string, MatchupStat>();
  const get = (m: Unit, t: Unit) => {
    const k = `${m.key}|${t.key}`;
    let s = out.get(k);
    if (!s) { s = { mine: m, theirs: t, toi: 0, gf: 0, ga: 0, sf: 0, sa: 0, cf: 0, ca: 0 }; out.set(k, s); }
    return s;
  };
  const a = segments(d, game, side, t0, t1), b = segments(d, game, opp, t0, t1);
  for (const x of a) for (const y of b) {
    const lo = Math.max(x.a, y.a), hi = Math.min(x.b, y.b);
    if (hi <= lo) continue;
    const m = fLine(side, x.skaters, x.sit), t = fLine(opp, y.skaters, y.sit);
    if (m && t) get(m, t).toi += hi - lo;
  }
  for (const x of plays(d, scope).shots) {
    if (situationAt(d, side, x.t) !== 'ev') continue;
    const m = fLine(side, x.onIce[side], 'ev'), t = fLine(opp, x.onIce[opp], 'ev');
    if (!m || !t) continue;
    const s = get(m, t);
    if (x.team === side) { s.cf++; if (x.sog) s.sf++; if (x.goal) s.gf++; }
    else { s.ca++; if (x.sog) s.sa++; if (x.goal) s.ga++; }
  }
  return [...out.values()].sort((p, q) => q.toi - p.toi);
}

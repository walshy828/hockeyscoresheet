/**
 * Season analytics for the team I follow: pure aggregation over that team's finished games.
 * Everything here is derived from the event logs, so it updates as games are scored.
 */
import { derive, other } from './derive.ts';
import { faceoffSummary, pct, shotZones, teamPeriods, totalLine, type ShotZone } from './insights.ts';
import { unitStats } from './linestats.ts';
import type { Game, GameEvent, Side } from './types.ts';

export interface SeasonInput { game: Game; events: GameEvent[]; mine: Side }

export interface GameLine {
  gameId: string; date: string; opponent: string; home: boolean;
  gf: number; ga: number; result: 'W' | 'L' | 'T';
  sf: number; sa: number; ppg: number; ppo: number; pkga: number; pko: number;
  fow: number; fol: number; pim: number; pimAgainst: number;
  /** goals scored in the 3rd period or later minus goals against (late-game strength) */
  late: number;
  /** own-goal shot quality: share of shots on goal from the slot (<= 25 ft), when located */
  slotFor: number; locatedFor: number; slotAgainst: number; locatedAgainst: number;
}

export interface Totals {
  gp: number; w: number; l: number; t: number; gf: number; ga: number; sf: number; sa: number;
  ppg: number; ppo: number; pkga: number; pko: number; fow: number; fol: number; pim: number; pimAgainst: number;
  /** shooting % and save % (null when nothing to measure) */
  shPct: number | null; svPct: number | null; ppPct: number | null; pkPct: number | null; foPct: number | null;
  shotShare: number | null;
}

export interface PlayerLine { key: string; number: string; name: string; gp: number; g: number; a: number; pts: number; pim: number; pm: number; toi: number; fow: number; fol: number; sog: number }
export interface PairLine { a: string; b: string; labelA: string; labelB: string; gf: number; ga: number; diff: number }
export interface UnitLine { label: string; kind: string; toi: number; gf: number; ga: number; sf: number; sa: number; cf: number; ca: number; fow: number; fol: number; games: number }

export type Trend = 'up' | 'down' | 'flat' | 'na';
export interface Metric { id: string; label: string; unit: '%' | '' ; season: number | null; recent: number | null; trend: Trend; /** higher is better? */ good: boolean; series: Array<number | null> }
export interface Insight { tone: 'good' | 'bad' | 'info'; title: string; detail: string }

export interface SeasonReport {
  games: GameLine[];
  totals: Totals;
  metrics: Metric[];
  players: PlayerLine[];
  pairs: PairLine[];
  units: UnitLine[];
  zones: { for: Record<ShotZone, number>; against: Record<ShotZone, number> };
  faceoffZones: Record<'OZ' | 'NZ' | 'DZ', { w: number; l: number }>;
  insights: Insight[];
}

const ratio = (a: number, b: number): number | null => (b > 0 ? (a / b) * 100 : null);
const round = (n: number | null, d = 1) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);

export function totalsOf(rows: GameLine[]): Totals {
  const s = (k: keyof GameLine) => rows.reduce((n, r) => n + (r[k] as number), 0);
  const t: Totals = {
    gp: rows.length, w: rows.filter((r) => r.result === 'W').length, l: rows.filter((r) => r.result === 'L').length, t: rows.filter((r) => r.result === 'T').length,
    gf: s('gf'), ga: s('ga'), sf: s('sf'), sa: s('sa'), ppg: s('ppg'), ppo: s('ppo'), pkga: s('pkga'), pko: s('pko'),
    fow: s('fow'), fol: s('fol'), pim: s('pim'), pimAgainst: s('pimAgainst'),
    shPct: null, svPct: null, ppPct: null, pkPct: null, foPct: null, shotShare: null,
  };
  t.shPct = round(ratio(t.gf, t.sf));
  t.svPct = round(t.sa ? ((t.sa - t.ga) / t.sa) * 100 : null);
  t.ppPct = round(ratio(t.ppg, t.ppo));
  t.pkPct = round(t.pko ? ((t.pko - t.pkga) / t.pko) * 100 : null);
  t.foPct = round(ratio(t.fow, t.fow + t.fol));
  t.shotShare = round(ratio(t.sf, t.sf + t.sa));
  return t;
}

const metricDefs: Array<{ id: string; label: string; unit: '%' | ''; good: boolean; pick: (r: GameLine[]) => number | null; perGame: (r: GameLine) => number | null; tol: number }> = [
  { id: 'gd', label: 'Goal differential / game', unit: '', good: true, pick: (r) => (r.length ? round(r.reduce((n, g) => n + g.gf - g.ga, 0) / r.length, 2) : null), perGame: (g) => g.gf - g.ga, tol: 0.4 },
  { id: 'shots', label: 'Shot share', unit: '%', good: true, pick: (r) => totalsOf(r).shotShare, perGame: (g) => ratio(g.sf, g.sf + g.sa), tol: 4 },
  { id: 'pp', label: 'Power play', unit: '%', good: true, pick: (r) => totalsOf(r).ppPct, perGame: (g) => ratio(g.ppg, g.ppo), tol: 8 },
  { id: 'pk', label: 'Penalty kill', unit: '%', good: true, pick: (r) => totalsOf(r).pkPct, perGame: (g) => (g.pko ? ((g.pko - g.pkga) / g.pko) * 100 : null), tol: 8 },
  { id: 'fo', label: 'Faceoffs won', unit: '%', good: true, pick: (r) => totalsOf(r).foPct, perGame: (g) => ratio(g.fow, g.fow + g.fol), tol: 5 },
  { id: 'pim', label: 'Penalty minutes / game', unit: '', good: false, pick: (r) => (r.length ? round(r.reduce((n, g) => n + g.pim, 0) / r.length) : null), perGame: (g) => g.pim, tol: 2 },
];

/** Last `n` games against everything before them: is the team getting better or worse at this? */
export const RECENT = 3;

export function buildReport(inputs: SeasonInput[]): SeasonReport {
  const done = inputs.filter((i) => i.game.status === 'final' && !i.game.deleted).sort((a, b) => a.game.date.localeCompare(b.game.date));
  const lines: GameLine[] = [];
  const players = new Map<string, PlayerLine>();
  const pairs = new Map<string, PairLine>();
  const units = new Map<string, UnitLine & { _g: Set<string> }>();
  const zFor: Record<ShotZone, number> = { slot: 0, mid: 0, outside: 0 };
  const zAg: Record<ShotZone, number> = { slot: 0, mid: 0, outside: 0 };
  const fz = { OZ: { w: 0, l: 0 }, NZ: { w: 0, l: 0 }, DZ: { w: 0, l: 0 } };

  for (const { game, events, mine } of done) {
    const opp = other(mine);
    const d = derive(events, game);
    const per = teamPeriods(d, game, mine), pe = teamPeriods(d, game, opp);
    const a = totalLine(per), b = totalLine(pe);
    const gf = d.score[mine], ga = d.score[opp];
    const zf = shotZones(d, game, mine), za = shotZones(d, game, opp);
    for (const k of ['slot', 'mid', 'outside'] as ShotZone[]) { zFor[k] += zf[k]; zAg[k] += za[k]; }
    const fs = faceoffSummary(d, game, mine);
    for (const z of ['OZ', 'NZ', 'DZ'] as const) { fz[z].w += fs.zones[z].w; fz[z].l += fs.zones[z].l; }
    lines.push({
      gameId: game.id, date: game.date, opponent: game[opp].name, home: mine === 'home', gf, ga, result: gf > ga ? 'W' : gf < ga ? 'L' : 'T',
      sf: a.sog, sa: b.sog, ppg: a.ppGoals, ppo: a.ppOpps, pkga: b.ppGoals, pko: b.ppOpps, fow: a.fow, fol: a.fol, pim: a.pim, pimAgainst: b.pim,
      late: per.slice(2).reduce((n, p) => n + p.goals, 0) - pe.slice(2).reduce((n, p) => n + p.goals, 0),
      slotFor: zf.slot, locatedFor: zf.located, slotAgainst: za.slot, locatedAgainst: za.located,
    });

    for (const p of game[mine].players) {
      const s = d.players.get(p.id);
      if (!s || p.scratched) continue;
      const key = p.id;
      const l = players.get(key) ?? { key, number: p.number, name: p.name, gp: 0, g: 0, a: 0, pts: 0, pim: 0, pm: 0, toi: 0, fow: 0, fol: 0, sog: 0 };
      l.number = p.number; l.name = p.name; l.gp++; l.g += s.g; l.a += s.a; l.pts += s.g + s.a; l.pim += s.pim; l.pm += s.pm; l.toi += s.toi; l.fow += s.fow; l.fol += s.fol; l.sog += s.sog;
      players.set(key, l);
    }
    const label = (id: string) => { const p = game[mine].players.find((x) => x.id === id); return p ? `#${p.number}${p.name ? ' ' + p.name.split(' ').slice(-1)[0] : ''}` : '#?'; };
    for (const g of d.goals) {
      const mineScored = g.d.team === mine;
      const sk = g.onIce[mine].filter((id) => game[mine].players.some((p) => p.id === id && p.pos !== 'G')).sort();
      for (let i = 0; i < sk.length; i++) for (let j = i + 1; j < sk.length; j++) {
        const k = `${sk[i]}|${sk[j]}`;
        const pl = pairs.get(k) ?? { a: sk[i], b: sk[j], labelA: label(sk[i]), labelB: label(sk[j]), gf: 0, ga: 0, diff: 0 };
        if (mineScored) pl.gf++; else pl.ga++;
        pl.diff = pl.gf - pl.ga;
        pairs.set(k, pl);
      }
    }
    for (const u of unitStats(d, game, mine)) {
      const k = `${u.kind}:${u.label}`;
      const cur = units.get(k) ?? { label: u.label, kind: u.kind, toi: 0, gf: 0, ga: 0, sf: 0, sa: 0, cf: 0, ca: 0, fow: 0, fol: 0, games: 0, _g: new Set<string>() };
      cur.toi += u.toi; cur.gf += u.gf; cur.ga += u.ga; cur.sf += u.sf; cur.sa += u.sa; cur.cf += u.cf; cur.ca += u.ca; cur.fow += u.fow; cur.fol += u.fol;
      cur._g.add(game.id); cur.games = cur._g.size;
      units.set(k, cur);
    }
  }

  const metrics: Metric[] = metricDefs.map((m) => {
    const season = m.pick(lines);
    const recent = lines.length > RECENT ? m.pick(lines.slice(-RECENT)) : null;
    const before = lines.length > RECENT ? m.pick(lines.slice(0, -RECENT)) : null;
    let trend: Trend = 'na';
    if (recent != null && before != null) {
      const delta = (recent - before) * (m.good ? 1 : -1);
      trend = Math.abs(recent - before) < m.tol ? 'flat' : delta > 0 ? 'up' : 'down';
    }
    return { id: m.id, label: m.label, unit: m.unit, season, recent, trend, good: m.good, series: lines.map((g) => round(m.perGame(g), 2)) };
  });

  const totals = totalsOf(lines);
  const pl = [...players.values()].sort((a, b) => b.pts - a.pts || b.g - a.g);
  const pr = [...pairs.values()].filter((p) => p.gf + p.ga >= 2).sort((a, b) => b.diff - a.diff || b.gf - a.gf);
  return {
    games: lines, totals, metrics, players: pl, pairs: pr,
    units: [...units.values()].map(({ _g, ...u }) => u).sort((a, b) => b.toi - a.toi),
    zones: { for: zFor, against: zAg }, faceoffZones: fz,
    insights: insightsFor(lines, totals, metrics, pr, fz),
  };
}

function insightsFor(rows: GameLine[], t: Totals, metrics: Metric[], pairs: PairLine[], fz: SeasonReport['faceoffZones']): Insight[] {
  const out: Insight[] = [];
  if (rows.length < 3) return [{ tone: 'info', title: 'Needs more games', detail: 'Insights start once 3 finished games are scored for your team in this season.' }];
  const m = (id: string) => metrics.find((x) => x.id === id)!;
  for (const x of metrics) {
    if (x.trend === 'up') out.push({ tone: 'good', title: `${x.label} is improving`, detail: `Last ${RECENT} games: ${x.recent}${x.unit} vs ${x.season}${x.unit} for the season.` });
    if (x.trend === 'down') out.push({ tone: 'bad', title: `${x.label} is slipping`, detail: `Last ${RECENT} games: ${x.recent}${x.unit} vs ${x.season}${x.unit} for the season.` });
  }
  if (t.ppo >= 5 && t.ppPct != null) out.push(t.ppPct >= 20 ? { tone: 'good', title: 'Power play is working', detail: `${t.ppg} for ${t.ppo} (${t.ppPct}%).` } : { tone: 'bad', title: 'Power play needs work', detail: `${t.ppg} for ${t.ppo} (${t.ppPct}%). Review the PP units.` });
  if (t.pko >= 5 && t.pkPct != null) out.push(t.pkPct >= 80 ? { tone: 'good', title: 'Penalty kill is solid', detail: `Killed ${t.pko - t.pkga} of ${t.pko} (${t.pkPct}%).` } : { tone: 'bad', title: 'Penalty kill is leaking', detail: `Allowed ${t.pkga} on ${t.pko} (${t.pkPct}%).` });
  if (t.foPct != null && t.fow + t.fol >= 30) {
    const dz = fz.DZ.w + fz.DZ.l >= 8 ? ratio(fz.DZ.w, fz.DZ.w + fz.DZ.l) : null;
    if (t.foPct < 45) out.push({ tone: 'bad', title: 'Losing the draw', detail: `${t.foPct}% on faceoffs${dz != null ? `; ${Math.round(dz)}% in the defensive zone` : ''}.` });
    else if (t.foPct > 55) out.push({ tone: 'good', title: 'Winning the draw', detail: `${t.foPct}% on faceoffs.` });
  }
  if (t.pim / t.gp > 12) out.push({ tone: 'bad', title: 'Too many penalty minutes', detail: `${round(t.pim / t.gp)} PIM per game vs ${round(t.pimAgainst / t.gp)} for opponents.` });
  const best = pairs[0], worst = pairs[pairs.length - 1];
  if (best && best.diff > 0) out.push({ tone: 'good', title: `${best.labelA} + ${best.labelB} click`, detail: `On the ice together: ${best.gf} for, ${best.ga} against.` });
  if (worst && worst.diff < 0) out.push({ tone: 'bad', title: `${worst.labelA} + ${worst.labelB} are getting hurt`, detail: `On the ice together: ${worst.gf} for, ${worst.ga} against.` });
  void m; void pct;
  return out.slice(0, 8);
}

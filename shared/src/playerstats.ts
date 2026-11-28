/**
 * One player's tracked history, game by game. A player keeps the same id from season to season (copying a roster
 * forward keeps ids), and a game keeps its own roster copy with those ids, so the log follows the person. Pure.
 */
import { derive } from './derive.ts';
import type { Game, GameEvent, OnlineStat, Side } from './types.ts';

export interface PlayerGame {
  gameId: string; date: string; seasonId?: string; opponent: string; home: boolean;
  result: 'W' | 'L' | 'T'; gf: number; ga: number;
  g: number; a: number; pts: number; pim: number; pm: number; sog: number; toi: number; fow: number; fol: number;
  /** goalies */
  sa: number; sv: number; gaa: number;
}
export interface PlayerTotals { gp: number; g: number; a: number; pts: number; pim: number; pm: number; sog: number; toi: number; fow: number; fol: number; sa: number; sv: number; ga: number }

export const emptyTotals = (): PlayerTotals => ({ gp: 0, g: 0, a: 0, pts: 0, pim: 0, pm: 0, sog: 0, toi: 0, fow: 0, fol: 0, sa: 0, sv: 0, ga: 0 });

/** Final games a player dressed for, oldest first. `inputs` = every game with its events. */
export function playerLog(playerId: string, inputs: Array<{ game: Game; events: GameEvent[] }>): PlayerGame[] {
  const out: PlayerGame[] = [];
  for (const { game, events } of inputs) {
    if (game.deleted || game.status !== 'final') continue;
    const side = (['home', 'away'] as Side[]).find((s) => game[s].players.some((p) => p.id === playerId && !p.scratched));
    if (!side) continue;
    const d = derive(events, game);
    const s = d.players.get(playerId);
    if (!s) continue;
    const opp: Side = side === 'home' ? 'away' : 'home';
    const gf = d.score[side], ga = d.score[opp];
    out.push({
      gameId: game.id, date: game.date, seasonId: game.seasonId, opponent: game[opp].name, home: side === 'home',
      result: gf > ga ? 'W' : gf < ga ? 'L' : 'T', gf, ga,
      g: s.g, a: s.a, pts: s.g + s.a, pim: s.pim, pm: s.pm, sog: s.sog, toi: s.toi, fow: s.fow, fol: s.fol,
      sa: s.sa, sv: s.sv, gaa: s.ga,
    });
  }
  return out.sort((x, y) => x.date.localeCompare(y.date));
}

export function totalsOfLog(log: PlayerGame[]): PlayerTotals {
  const t = emptyTotals();
  for (const r of log) { t.gp++; t.g += r.g; t.a += r.a; t.pts += r.pts; t.pim += r.pim; t.pm += r.pm; t.sog += r.sog; t.toi += r.toi; t.fow += r.fow; t.fol += r.fol; t.sa += r.sa; t.sv += r.sv; t.ga += r.gaa; }
  return t;
}

/** A short plain-language read on the player: what the numbers say, for the scouting card. */
export function playerSummary(log: PlayerGame[], online?: OnlineStat): string[] {
  const out: string[] = [];
  const t = totalsOfLog(log);
  if (t.gp >= 1) {
    const last = log.slice(-3), earlier = log.slice(0, -3);
    if (t.sa > 0) out.push(`Save % ${((t.sv / t.sa) * 100).toFixed(1)} over ${t.gp} tracked game${t.gp === 1 ? '' : 's'} (${t.ga} GA).`);
    if (t.pts > 0) out.push(`${t.g} G, ${t.a} A in ${t.gp} tracked game${t.gp === 1 ? '' : 's'} (${(t.pts / t.gp).toFixed(2)} pts/game).`);
    if (t.pim >= 4 && t.pim / t.gp >= 2) out.push(`Takes penalties: ${t.pim} PIM in ${t.gp} games.`);
    if (t.fow + t.fol >= 10) out.push(`Faceoffs ${t.fow}-${t.fol} (${Math.round((t.fow / (t.fow + t.fol)) * 100)}%).`);
    if (earlier.length >= 2 && last.length === 3) {
      const rate = (rows: PlayerGame[]) => rows.reduce((n, r) => n + r.pts, 0) / rows.length;
      const a = rate(last), b = rate(earlier);
      if (a - b >= 0.5) out.push('Heating up: scoring more over the last 3 games.');
      else if (b - a >= 0.5) out.push('Cooling off: scoring less over the last 3 games.');
    }
  }
  if (online?.gp && online.pts != null) out.push(`Online season: ${online.g ?? 0} G, ${online.a ?? 0} A, ${online.pts} pts in ${online.gp} GP.`);
  return out;
}

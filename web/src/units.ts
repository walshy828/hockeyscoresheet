import type { Side } from '../../shared/src/types.ts';
import { other, strengthNow } from '../../shared/src/derive.ts';
import { isForward, isSkater, lineSetFor, planSwap, unitSize, type LineKind } from '../../shared/src/lines.ts';
import { useGame } from './ctx.ts';
import { toast } from './components/ui.tsx';

/** Saved lines for one team and how to put them on the ice (shared by the On-ice screen and the quick line buttons). */
export function useUnits(team: Side) {
  const { game, d, actions } = useGame();
  const roster = game[team].players;
  const posOf = (id: string) => roster.find((p) => p.id === id)?.pos;
  const max = game.rules.skatersOnIce;
  const lines = lineSetFor(game.lines, team, roster);
  const onSk = roster.filter((p) => !p.scratched && p.pos !== 'G' && d.onIce[team].has(p.id));
  const t = d.nowElapsed;
  const active = (s: Side) => d.penalties.filter((p) => p.d.team === s && p.start <= t && t < p.end).length;
  const menDown = active(team) - active(other(team));
  const strength = strengthNow(d, team);
  /** the special-teams unit that fits the current strength */
  const hint: LineKind | null = strength === 'PP' ? 'PP' : strength === 'SH' ? 'PK' : null;
  const num = (id: string) => roster.find((p) => p.id === id)?.number ?? '?';

  /** players the unit would put out (PP/PK trimmed to the current strength) */
  const target = (kind: LineKind, i: number) => {
    const ids = lines[kind][i].filter(Boolean);
    return kind === 'PK' || kind === 'PP' ? ids.slice(0, unitSize(kind, max, menDown)) : ids;
  };
  const applyUnit = async (kind: LineKind, i: number) => {
    const ids = target(kind, i);
    if (!ids.length) return;
    const scope = kind === 'F' ? (id: string) => isForward(posOf(id)) : kind === 'D' ? (id: string) => posOf(id) === 'D' : (id: string) => isSkater(posOf(id));
    const { off, on } = planSwap(d.onIce[team], ids, scope);
    if (!off.length && !on.length) { toast('Already on the ice'); return; }
    const after = onSk.length - off.filter((id) => posOf(id) !== 'G').length + on.length;
    if (after > max + 1) { toast(`That would put ${after} skaters on the ice`); return; }
    await actions.lineChange(team, off, on, `${kind}${i + 1} on`);
  };
  const unitOn = (kind: LineKind, i: number) => { const ids = lines[kind][i].filter(Boolean); return ids.length > 0 && ids.every((id) => d.onIce[team].has(id)); };
  /** indexes of the saved (non-empty) lines of a kind */
  const saved = (kind: LineKind) => lines[kind].map((l, i) => [l, i] as const).filter(([l]) => l.some(Boolean)).map(([, i]) => i);
  /** the line after whichever one is mostly on the ice now (the first one if none is) */
  const nextUnit = (kind: LineKind): number | null => {
    const idx = saved(kind);
    if (!idx.length) return null;
    const overlap = idx.map((i) => target(kind, i).filter((id) => d.onIce[team].has(id)).length);
    const best = Math.max(...overlap);
    if (best === 0) return idx[0];
    return idx[(overlap.indexOf(best) + 1) % idx.length];
  };
  return { lines, max, menDown, strength, hint, onSk, num, target, applyUnit, unitOn, saved, nextUnit };
}

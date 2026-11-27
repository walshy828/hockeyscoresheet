import { useMemo, useState } from 'react';
import type { Side } from '../../../shared/src/types.ts';
import { fmtToi } from '../../../shared/src/derive.ts';
import { matchups, unitStats, type UnitStat } from '../../../shared/src/linestats.ts';
import { periodCount, unitName } from '../../../shared/src/insights.ts';
import { periodName } from '../../../shared/src/rules.ts';
import type { LineKind } from '../../../shared/src/lines.ts';
import type { Game } from '../../../shared/src/types.ts';
import { useGame } from '../ctx.ts';
import { sideName } from '../describe.ts';
import { Card, Seg, TeamToggle, useFocus } from './parts.tsx';

const GROUPS: [LineKind, string][] = [['F', 'Forward lines · even strength'], ['D', 'Defence pairs · even strength'], ['PP', 'Power play'], ['PK', 'Penalty kill']];

/** "+2" in green, "−1" in red */
function Diff({ a, b }: { a: number; b: number }) {
  const v = a - b;
  return <span style={{ color: v > 0 ? 'var(--ok)' : v < 0 ? 'var(--bad)' : undefined, fontWeight: 700 }}>{v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '0'}</span>;
}

export function UnitTable({ game, side, units, compact }: { game: Game; side: Side; units: UnitStat[]; compact?: boolean }) {
  if (!units.length) return <div className="muted">No shifts recorded yet — put lines on the ice from the scoring screen to see this.</div>;
  return (
    <table className="t">
      <thead>
        <tr>
          <th className="l">Unit</th><th>TOI</th>{!compact && <th>Shifts</th>}<th title="Goals for–against">Goals</th><th title="Shots on goal for–against">SOG</th>
          {!compact && <th title="All shot attempts for–against">Attempts</th>}<th>Faceoffs</th>
        </tr>
      </thead>
      <tbody>
        {GROUPS.map(([k, title]) => {
          const rows = units.filter((u) => u.kind === k);
          if (!rows.length) return null;
          return [
            <tr key={k}><td colSpan={compact ? 5 : 7} className="muted small" style={{ textAlign: 'left', fontWeight: 700 }}>{title}</td></tr>,
            ...rows.map((u) => (
              <tr key={u.key}>
                <td className="l">{unitName(game, side, u)}</td>
                <td>{fmtToi(u.toi)}</td>
                {!compact && <td>{u.shifts}</td>}
                <td>{u.gf}–{u.ga} <Diff a={u.gf} b={u.ga} /></td>
                <td>{u.sf}–{u.sa} <Diff a={u.sf} b={u.sa} /></td>
                {!compact && <td>{u.cf}–{u.ca}</td>}
                <td>{u.fow + u.fol ? `${u.fow}-${u.fol}` : '–'}</td>
              </tr>
            )),
          ];
        })}
      </tbody>
    </table>
  );
}

/** How each line, pair and special-teams unit is doing, and which forward matchups are working. */
export function LinesSection() {
  const { game, d } = useGame();
  const { focus } = useFocus();
  const opp: Side = focus === 'home' ? 'away' : 'home';
  const np = periodCount(d, game);
  const [period, setPeriod] = useState<number>(0);
  const scope = period ? { period } : {};
  const units = useMemo(() => unitStats(d, game, focus, scope), [d, game, focus, period]);
  const theirs = useMemo(() => unitStats(d, game, opp, scope), [d, game, opp, period]);
  const ms = useMemo(() => matchups(d, game, focus, scope).filter((m) => m.toi >= 20), [d, game, focus, period]);
  const periods: [number, string][] = [[0, 'Game'], ...Array.from({ length: np }, (_, i) => [i + 1, periodName(i + 1, game.rules)] as [number, string])];

  return (
    <div className="vw-grid">
      <Card title="Lines & units" sub={`${sideName(game, focus)} — what happened while each group was on the ice`} right={<TeamToggle />} wide className="tablewrap">
        <div style={{ marginBottom: 8 }}><Seg items={periods} value={period} onChange={setPeriod} label="Period" /></div>
        <UnitTable game={game} side={focus} units={units} />
      </Card>
      <Card title="Forward matchups" sub={`${sideName(game, focus)} lines against ${sideName(game, opp)} lines at even strength`} wide className="tablewrap">
        {!ms.length ? <div className="muted">Matchups appear once both teams' lines are tracked.</div> : (
          <table className="t">
            <thead><tr><th className="l">Ours</th><th className="l">Theirs</th><th>Together</th><th>SOG</th><th>Goals</th></tr></thead>
            <tbody>
              {ms.map((m) => (
                <tr key={`${m.mine.key}|${m.theirs.key}`}>
                  <td className="l">{unitName(game, focus, m.mine)}</td>
                  <td className="l">{unitName(game, opp, m.theirs)}</td>
                  <td>{fmtToi(m.toi)}</td>
                  <td>{m.sf}–{m.sa} <Diff a={m.sf} b={m.sa} /></td>
                  <td>{m.gf}–{m.ga} <Diff a={m.gf} b={m.ga} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Card title={`${sideName(game, opp)} units`} sub="Know who's dangerous" wide className="tablewrap">
        <UnitTable game={game} side={opp} units={theirs} compact />
      </Card>
      <div className="muted small span" style={{ gridColumn: '1 / -1', textAlign: 'center' }}>
        Groups are named after your saved lines when most of the line is out; otherwise by player numbers. Shots and goals count for whoever was on the ice when they were recorded.
      </div>
    </div>
  );
}

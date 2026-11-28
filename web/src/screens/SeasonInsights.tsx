import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../db.ts';
import { buildReport, type Metric, type SeasonInput, type SeasonReport } from '../../../shared/src/seasonstats.ts';
import { fmtToi } from '../../../shared/src/derive.ts';
import { useCurrentSeason } from '../seasons.ts';
import { useMyTeamId } from '../teamsearch.ts';
import { TeamBadge } from '../components/TeamBadge.tsx';
import { useMyTeam } from '../teamsearch.ts';

function useReport(): SeasonReport | null | undefined {
  const season = useCurrentSeason();
  const myId = useMyTeamId();
  return useLiveQuery(async () => {
    if (!season || !myId) return null;
    const games = (await db.games.toArray()).filter((g) => !g.deleted && g.seasonId === season.id && g.status === 'final' && (g.home.teamId === myId || g.away.teamId === myId));
    const inputs: SeasonInput[] = [];
    for (const game of games) inputs.push({ game, events: await db.events.where('gameId').equals(game.id).toArray(), mine: game.home.teamId === myId ? 'home' : 'away' });
    return buildReport(inputs);
  }, [season?.id, myId]);
}

function Spark({ data, good }: { data: Array<number | null>; good: boolean }) {
  const pts = data.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v != null);
  if (pts.length < 2) return <svg className="spark" viewBox="0 0 100 28" aria-hidden />;
  const lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v)), span = hi - lo || 1;
  const x = (i: number) => (i / Math.max(1, data.length - 1)) * 96 + 2;
  const y = (v: number) => 24 - ((v - lo) / span) * 20;
  const last = pts[pts.length - 1];
  return (
    <svg className="spark" viewBox="0 0 100 28" role="img" aria-label={`Trend over ${pts.length} games`} data-good={good}>
      <polyline fill="none" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" points={pts.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} />
      <circle cx={x(last.i)} cy={y(last.v)} r="2.6" />
    </svg>
  );
}

const ARROW = { up: '▲', down: '▼', flat: '▬', na: '' } as const;
function MetricRow({ m }: { m: Metric }) {
  const better = m.trend === 'flat' || m.trend === 'na' ? 'flat' : m.trend === 'up' ? 'good' : 'bad';
  return (
    <div className="metric">
      <div className="grow"><b>{m.label}</b><div className="muted small">Season {m.season ?? '–'}{m.unit}{m.recent != null && <> · last 3 {m.recent}{m.unit}</>}</div></div>
      <Spark data={m.series} good={better !== 'bad'} />
      <span className={`trend ${better}`} aria-label={`trend ${m.trend}`}>{ARROW[m.trend]}</span>
    </div>
  );
}

function Bar({ a, b, la, lb }: { a: number; b: number; la: string; lb: string }) {
  const t = a + b;
  return (
    <div>
      <div className="bar" style={t ? undefined : { background: 'var(--surface2)' }}><i style={{ width: `${t ? (a / t) * 100 : 0}%` }} /></div>
      <div className="row small muted" style={{ justifyContent: 'space-between' }}><span>{la} {a}</span><span>{lb} {b}</span></div>
    </div>
  );
}

export function SeasonInsights() {
  const nav = useNavigate();
  const season = useCurrentSeason();
  const me = useMyTeam();
  const r = useReport();
  const [sortBy, setSortBy] = useState<'pts' | 'g' | 'pm' | 'pim'>('pts');
  const head = (
    <div className="topbar">
      <button className="btn icon ghost" aria-label="Back" onClick={() => nav('/season')}>‹</button>
      <h1>Insights</h1>
      {me && <TeamBadge team={me} size={32} />}
    </div>
  );
  if (r === undefined) return <div className="page muted">Loading…</div>;
  if (r === null || r.totals.gp === 0) {
    return (
      <div className="page">{head}
        <div className="card col empty"><b>No finished games yet</b><span className="muted">{r === null ? 'Choose your team for this season first.' : `Mark games final as you score them and ${season?.name ?? 'the season'} analytics fill in here: results, trends, special teams, faceoffs, who plays well together and where to improve.`}</span>
          <button className="btn" onClick={() => nav('/season')}>Back to season</button></div>
      </div>
    );
  }
  const t = r.totals;
  const players = [...r.players].sort((a, b) => b[sortBy] - a[sortBy] || b.pts - a.pts).slice(0, 15);
  const tile = (label: string, v: string | number | null, sub?: string) => <div className="tile"><b>{v ?? '–'}</b><span>{label}</span>{sub && <small>{sub}</small>}</div>;
  return (
    <div className="page">{head}
      <div className="col">
        <div className="tiles">
          {tile('Record', `${t.w}-${t.l}-${t.t}`, `${t.gp} games`)}
          {tile('Goals', `${t.gf}–${t.ga}`, `${t.gp ? (t.gf / t.gp).toFixed(1) : 0} / ${t.gp ? (t.ga / t.gp).toFixed(1) : 0} per game`)}
          {tile('Power play', t.ppPct == null ? null : `${t.ppPct}%`, `${t.ppg}/${t.ppo}`)}
          {tile('Penalty kill', t.pkPct == null ? null : `${t.pkPct}%`, `${t.pko - t.pkga}/${t.pko}`)}
          {tile('Faceoffs', t.foPct == null ? null : `${t.foPct}%`, `${t.fow}-${t.fol}`)}
          {tile('Shot share', t.shotShare == null ? null : `${t.shotShare}%`, `${t.sf}–${t.sa}`)}
          {tile('Shooting', t.shPct == null ? null : `${t.shPct}%`)}
          {tile('Save %', t.svPct == null ? null : `${t.svPct}%`)}
        </div>

        <div className="card col">
          <h3>What to focus on</h3>
          {r.insights.map((i, k) => <div key={k} className={`insight ${i.tone}`}><span aria-hidden>{i.tone === 'good' ? '✓' : i.tone === 'bad' ? '!' : 'i'}</span><div><b>{i.title}</b><div className="muted small">{i.detail}</div></div></div>)}
        </div>

        <div className="card col">
          <h3>Trends <span className="muted small" style={{ fontWeight: 500 }}>last 3 games vs earlier</span></h3>
          {r.metrics.map((m) => <MetricRow key={m.id} m={m} />)}
          {t.gp <= 3 && <span className="muted small">Trend arrows appear after 4 finished games.</span>}
        </div>

        <div className="card col">
          <h3>Where shots come from</h3>
          {(['slot', 'mid', 'outside'] as const).map((z) => <div key={z}><div className="small"><b>{z === 'slot' ? 'Slot (≤ 25 ft)' : z === 'mid' ? 'Mid-range' : 'Outside'}</b></div><Bar a={r.zones.for[z]} b={r.zones.against[z]} la="For" lb="Against" /></div>)}
          <h3 style={{ marginTop: 8 }}>Faceoffs by zone</h3>
          {(['OZ', 'NZ', 'DZ'] as const).map((z) => <div key={z}><div className="small"><b>{z === 'OZ' ? 'Offensive' : z === 'NZ' ? 'Neutral' : 'Defensive'}</b></div><Bar a={r.faceoffZones[z].w} b={r.faceoffZones[z].l} la="Won" lb="Lost" /></div>)}
        </div>

        <div className="card col">
          <div className="row"><h3 className="grow">Players</h3>
            <div className="seg compact">{(['pts', 'g', 'pm', 'pim'] as const).map((k) => <button key={k} className={sortBy === k ? 'on' : ''} onClick={() => setSortBy(k)}>{k === 'pts' ? 'PTS' : k === 'pm' ? '+/-' : k.toUpperCase()}</button>)}</div></div>
          <div style={{ overflowX: 'auto' }}>
            <table className="stbl"><thead><tr><th>#</th><th>Player</th><th>GP</th><th>G</th><th>A</th><th>PTS</th><th>+/-</th><th>PIM</th><th>TOI/g</th></tr></thead>
              <tbody>{players.map((p) => <tr key={p.key}><td>{p.number}</td><td>{p.name}</td><td>{p.gp}</td><td>{p.g}</td><td>{p.a}</td><td><b>{p.pts}</b></td><td className={p.pm > 0 ? 'pos' : p.pm < 0 ? 'neg' : ''}>{p.pm > 0 ? '+' : ''}{p.pm}</td><td>{p.pim}</td><td>{p.toi && p.gp ? fmtToi(p.toi / p.gp) : '–'}</td></tr>)}</tbody></table>
          </div>
        </div>

        {r.pairs.length > 0 && (
          <div className="card col">
            <h3>Who plays well together</h3>
            <span className="muted small">Goals for and against while both were on the ice (pairs with 2+ goals).</span>
            {[...r.pairs.slice(0, 4), ...r.pairs.slice(-3).filter((p) => p.diff < 0 && !r.pairs.slice(0, 4).includes(p))].map((p) => (
              <div className="row" key={p.a + p.b}><span className="grow">{p.labelA} <span className="muted">+</span> {p.labelB}</span><span className="small">{p.gf}–{p.ga}</span><b className={p.diff > 0 ? 'pos' : p.diff < 0 ? 'neg' : ''} style={{ width: 36, textAlign: 'right' }}>{p.diff > 0 ? '+' : ''}{p.diff}</b></div>
            ))}
          </div>
        )}

        {r.units.length > 0 && (
          <div className="card col">
            <h3>Lines &amp; special teams</h3>
            <div style={{ overflowX: 'auto' }}>
              <table className="stbl"><thead><tr><th>Unit</th><th>TOI</th><th>GF</th><th>GA</th><th>SF</th><th>SA</th><th>FO</th></tr></thead>
                <tbody>{r.units.map((u) => <tr key={u.kind + u.label}><td>{u.label}</td><td>{fmtToi(u.toi)}</td><td>{u.gf}</td><td>{u.ga}</td><td>{u.sf}</td><td>{u.sa}</td><td>{u.fow}-{u.fol}</td></tr>)}</tbody></table>
            </div>
            <span className="muted small">Power-play (PP) and penalty-kill (PK) units show how each is doing across the season. Names come from the lines saved on each game.</span>
          </div>
        )}

        <div className="card col">
          <h3>Game log</h3>
          {r.games.map((g) => <div className="row small" key={g.gameId}><span className={`res ${g.result}`}>{g.result}</span><span className="grow ellip">{g.home ? 'vs' : '@'} {g.opponent}</span><span>{g.gf}–{g.ga}</span><span className="muted">SOG {g.sf}-{g.sa}</span></div>)}
        </div>
      </div>
    </div>
  );
}

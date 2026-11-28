import { useEffect, useMemo, useState } from 'react';
import { derive } from '../../../shared/src/derive.ts';
import { compareStats, type CompareRow, type ExtLeague, type ExtTeam, type ExtTeamRef, type LocalLine } from '../../../shared/src/mhl.ts';
import { lockReasonText, seasonKey } from '../../../shared/src/seasonlock.ts';
import type { Season, Team } from '../../../shared/src/types.ts';
import { db } from '../db.ts';
import { get, linkProgram, LockedError, loadExt, refFor, syncTeamSeason } from '../mhlclient.ts';
import { setRosterLock, useSeasonLock, useTeamSeason } from '../seasons.ts';
import { Sheet, toast } from './ui.tsx';

/** Season totals from this app's finals for one team in one season, keyed by jersey number. */
async function appStats(team: Team, seasonId: string): Promise<LocalLine[]> {
  const games = (await db.games.toArray()).filter((g) => !g.deleted && g.status === 'final' && g.seasonId === seasonId && (g.home.teamId === team.id || g.away.teamId === team.id));
  const lines = new Map<string, LocalLine>();
  for (const g of games) {
    const side = g.home.teamId === team.id ? 'home' : 'away';
    const d = derive(await db.events.where('gameId').equals(g.id).toArray(), g);
    for (const p of g[side].players) {
      if (p.scratched) continue;
      const s = d.players.get(p.id);
      const l = lines.get(p.number) ?? { number: p.number, name: p.name, gp: 0, g: 0, a: 0, pim: 0 };
      l.gp++;
      if (s) { l.g += s.g; l.a += s.a; l.pim += s.pim; }
      lines.set(p.number, l);
    }
  }
  return [...lines.values()];
}

const mhlUrl = (ref: string) => `https://www.myhockeylive.com/miaa/teams/${ref}`;

/**
 * The program's MyHockeyLive link and, for each season, its own page, last sync and lock.
 * MyHockeyLive issues a new team id every season, so a roster is only ever synced from that season's page.
 */
export function OnlineLink({ team, onChange, season, seasons }: { team: Team; onChange: (t: Team) => void; season?: Season; seasons: Season[] }) {
  const [picking, setPicking] = useState(false);
  const [rows, setRows] = useState<CompareRow[] | null>(null);
  const [cmpSeason, setCmpSeason] = useState<ExtTeam | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const src = team.source;
  const ts = useTeamSeason(team.id, season?.id);

  const link = async (r: ExtTeamRef) => {
    setPicking(false); setBusy(true); setErr('');
    try {
      const ext = await loadExt(r.ref);
      const linked = linkProgram(team, ext);
      onChange(linked);
      const target = seasons.find((x) => seasonKey(x.name) === ext.season);
      if (target) {
        const out = await syncTeamSeason(linked, target, { ref: r.ref, ext }).catch((e) => { if (e instanceof LockedError) { toast(e.message); return null; } throw e; });
        if (out) { onChange(out.team); toast(`${ext.season}: ${out.added} players added, ${out.updated} updated${out.ext.staff.length ? `, ${out.ext.staff.length} coaches` : ''}`); }
      } else toast(`Linked. ${ext.seasons.length} seasons found online — no ${ext.season} season here yet.`);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  /** Re-read the program's season list (a team linked before seasons existed only knows the current year). */
  const findSeasons = async () => {
    const ref = Object.entries(src?.refs ?? {}).sort((a, b) => b[0].localeCompare(a[0]))[0]?.[1];
    if (!ref) return;
    setBusy(true); setErr('');
    try { const ext = await loadExt(ref); const next = linkProgram(team, ext); onChange(next); toast(`${Object.keys(next.source!.refs).length} seasons found online`); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const compare = async () => {
    if (!season) return;
    const ref = refFor(team, season, ts);
    if (!ref) { setErr(`No online page is known for ${season.name}.`); return; }
    setBusy(true); setErr('');
    try { const ext = await loadExt(ref); setCmpSeason(ext); setRows(compareStats(await appStats(team, season.id), ext.players)); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const keys = new Set(seasons.map((x) => seasonKey(x.name)));
  const otherOnline = Object.entries(src?.refs ?? {}).filter(([k]) => !keys.has(k)).sort((a, b) => b[0].localeCompare(a[0]));
  const summary = useMemo(() => rows && {
    diff: rows.filter((r) => r.kind === 'diff').length, match: rows.filter((r) => r.kind === 'match').length,
    onlyApp: rows.filter((r) => r.kind === 'onlyApp').length, onlyOnline: rows.filter((r) => r.kind === 'onlyOnline').length,
  }, [rows]);

  return (
    <div className="card col">
      <div className="row"><h3 className="grow" style={{ margin: 0 }}>MyHockeyLive (MIAA)</h3>{src && <button className="btn sm" onClick={() => setPicking(true)}>Change</button>}</div>
      {!src ? (<>
        <p className="muted small" style={{ margin: 0 }}>Link this program once. MyHockeyLive keeps a separate page for every season (with that year's roster, coaches, record and schedule), and linking finds them all so each season syncs from its own page.</p>
        <button className="btn primary" disabled={busy} onClick={() => setPicking(true)}>{busy ? 'Linking…' : 'Find team online'}</button>
      </>) : (<>
        <div className="small"><b>{src.name}</b> <span className="muted">· {Object.keys(src.refs).length} seasons online</span></div>
        {seasons.length === 0 && <div className="muted small">Create a season to sync a roster into it.</div>}
        {seasons.map((x) => <SeasonRow key={x.id} team={team} season={x} onChange={onChange} />)}
        {otherOnline.length > 0 && (
          <details><summary className="muted small" style={{ minHeight: 36, display: 'flex', alignItems: 'center' }}>{otherOnline.length} earlier season{otherOnline.length === 1 ? '' : 's'} online that you haven't added</summary>
            <div className="col">{otherOnline.map(([k, ref]) => <a key={k} className="small" href={mhlUrl(ref)} target="_blank" rel="noreferrer">{k} ↗</a>)}</div>
            <p className="muted small">Add a season for that year (Season tab → New) to pull its roster in; it will be locked automatically once it's old.</p>
          </details>
        )}
        {season && <button className="btn" disabled={busy} onClick={() => void compare()}>{busy ? 'Loading…' : `Compare ${season.name} stats with online`}</button>}
        <div className="row wrap">
          <button className="btn ghost sm" disabled={busy} onClick={() => void findSeasons()}>↻ Find all seasons</button>
          <button className="btn ghost sm" onClick={() => { onChange({ ...team, source: undefined }); setRows(null); }}>Unlink (keeps rosters already imported)</button>
        </div>
      </>)}
      {err && <div className="muted small" role="alert">{err}</div>}
      {rows && summary && <Compare rows={rows} summary={summary} season={cmpSeason?.season} />}
      {picking && <Picker onPick={(r) => void link(r)} onClose={() => setPicking(false)} />}
    </div>
  );
}

function SeasonRow({ team, season, onChange }: { team: Team; season: Season; onChange: (t: Team) => void }) {
  const lock = useSeasonLock(season);
  const ts = useTeamSeason(team.id, season.id);
  const [busy, setBusy] = useState(false);
  const ref = refFor(team, season, ts);
  const locked = ts?.locked ?? lock.locked;
  const why = ts?.locked != null ? (ts.locked ? 'locked by hand' : 'kept open') : lock.locked ? lockReasonText(lock.reason) : '';
  const sync = async () => {
    setBusy(true);
    try { const r = await syncTeamSeason(team, season); onChange(r.team); toast(`${season.name}: ${r.added} added, ${r.updated} updated`); }
    catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="seasonrow">
      <div className="grow" style={{ minWidth: 0 }}>
        <b>{season.name}</b> {locked ? <span className="badge">🔒 locked</span> : <span className="badge final">open</span>}
        <div className="muted small">
          {ref ? <a href={mhlUrl(ref)} target="_blank" rel="noreferrer">{ref} ↗</a> : 'no online page known'}
          {ts?.syncedAt ? ` · synced ${new Date(ts.syncedAt).toLocaleDateString()}` : ' · never synced'}
          {locked && why ? ` · ${why}` : ''}
        </div>
      </div>
      <button className="btn sm" disabled={busy || locked || !ref} title={locked ? 'Unlock to sync' : undefined} onClick={() => void sync()}>{busy ? '…' : 'Sync'}</button>
      <button className="btn sm ghost" aria-label={locked ? `Unlock ${season.name}` : `Lock ${season.name}`} onClick={() => void setRosterLock(team.id, season.id, locked ? false : true)}>{locked ? 'Unlock' : 'Lock'}</button>
    </div>
  );
}

function Compare({ rows, summary, season }: { rows: CompareRow[]; summary: Record<string, number>; season?: string }) {
  const online = rows.some((r) => r.online?.gp !== undefined);
  const cell = (r: CompareRow, k: 'gp' | 'g' | 'a' | 'pim') => {
    const a = r.app?.[k], o = r.online?.[k];
    const bad = r.diffs.includes(k);
    return <td key={k} style={{ textAlign: 'center', color: bad ? 'var(--danger, #d6322e)' : undefined, fontWeight: bad ? 700 : undefined }}>{a ?? '–'} / {o ?? '–'}</td>;
  };
  return (
    <div className="col">
      <div className="muted small">
        {season && `${season} · `}{summary.match} match · {summary.diff} differ · {summary.onlyApp} only here · {summary.onlyOnline} only online.
        {!online && ' Online stats are blank, which is normal before the season starts or until games are reported.'}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="small" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr><th>#</th><th style={{ textAlign: 'left' }}>Player</th><th>GP</th><th>G</th><th>A</th><th>PIM</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.number} style={{ opacity: r.kind === 'match' ? 0.6 : 1 }}>
                <td>{r.number}</td>
                <td>{r.name}{r.nameOnline && <span className="muted"> (online: {r.nameOnline})</span>}{r.kind === 'onlyApp' && <span className="muted"> · not online</span>}{r.kind === 'onlyOnline' && <span className="muted"> · not in app</span>}</td>
                {(['gp', 'g', 'a', 'pim'] as const).map((k) => cell(r, k))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="muted small">Each cell shows this app / online. Players match by jersey number. Online totals only include games the school or league has reported.</div>
    </div>
  );
}

export function Picker({ onPick, onClose }: { onPick: (t: ExtTeamRef) => void; onClose: () => void }) {
  const [teams, setTeams] = useState<ExtTeamRef[]>([]);
  const [leagues, setLeagues] = useState<ExtLeague[]>([]);
  const [league, setLeague] = useState('');
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true); setErr('');
    get<{ teams: ExtTeamRef[]; leagues: ExtLeague[] }>(`/api/ext/directory${league ? `?league=${league}` : ''}`)
      .then((d) => { if (!live) return; setTeams(d.teams); if (!league) setLeagues(d.leagues); })
      .catch((e) => live && setErr(e.message))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [league]);
  const shown = teams.filter((t) => t.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Sheet title="Find team on MyHockeyLive" onClose={onClose}>
        <div className="col">
          <input type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="School or team name" aria-label="School or team name" />
          <select value={league} onChange={(e) => setLeague(e.target.value)} aria-label="League">
            <option value="">All MIAA leagues</option>
            {leagues.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
          {loading && <div className="muted small">Loading teams… the first load can take a few seconds.</div>}
          {err && <div className="muted small" role="alert">Couldn't reach MyHockeyLive: {err}</div>}
          <div style={{ maxHeight: '50vh', overflowY: 'auto' }} className="col">
            {shown.slice(0, 80).map((t) => (
              <button key={t.ref} className="btn pickrow" onClick={() => onPick(t)}>{t.name}{t.gender && <span className="muted"> – {t.gender}</span>}</button>
            ))}
            {!loading && !err && shown.length === 0 && <div className="muted small">No match.</div>}
          </div>
        </div>
    </Sheet>
  );
}

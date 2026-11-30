import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db, deleteGame, restoreGame, saveGame, type LocalGame } from '../db.ts';
import { derive } from '../../../shared/src/derive.ts';
import { uid } from '../ids.ts';
import { useAuth, useCan } from '../auth.ts';
import { findDuplicates, multiScorer } from '../../../shared/src/conflicts.ts';
import { viewerSettings } from '../../../shared/src/permissions.ts';
import { sideName } from '../describe.ts';
import { Confirm, Sheet, toast } from '../components/ui.tsx';
import { ShareSheet } from '../components/ShareSheet.tsx';
import { useSyncStatus } from '../sync.ts';
import { teamMatches, useMyTeam, useMyTeamId } from '../teamsearch.ts';
import { useCurrentSeason, useSeasons, setCurrentSeason } from '../seasons.ts';
import { TeamBadge } from '../components/TeamBadge.tsx';
import { dateLabel } from './Season.tsx';

export function Games() {
  const nav = useNavigate();
  const games = useLiveQuery(() => db.games.toArray(), []);
  const events = useLiveQuery(() => db.events.toArray(), []);
  const [menu, setMenu] = useState<LocalGame | null>(null);
  const [del, setDel] = useState<LocalGame | null>(null);
  const [share, setShare] = useState<LocalGame | null>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const st = useSyncStatus();
  const myId = useMyTeamId();
  const [q, setQ] = useState('');
  const season = useCurrentSeason();
  const seasons = useSeasons();
  const me = useMyTeam();
  const [allSeasons, setAllSeasons] = useState(false);
  const auth = useAuth();
  const canCreate = useCan('doc.create'), canEdit = useCan('doc.edit'), canDelete = useCan('doc.delete'), canScore = useCan('game.score'), canMerge = useCan('game.merge');
  const org = auth.status === 'signedIn' ? auth.org : null;
  const showScores = org?.role !== 'viewer' || viewerSettings(org.settings).scores;
  // games that may have been scored twice (two devices, or two records of one game)
  const review = useMemo(() => {
    const ids = new Set<string>();
    if (!games || !canMerge) return ids;
    for (const grp of findDuplicates(games)) for (const g of grp) ids.add(g.id);
    for (const g of games) if (!g.deleted && multiScorer((events ?? []).filter((e) => e.gameId === g.id)).length) ids.add(g.id);
    return ids;
  }, [games, events, canMerge]);

  const rows = useMemo(() => {
    if (!games) return [];
    const hit = (g: LocalGame) => ['home', 'away'].some((s) => { const r = g[s as 'home' | 'away']; return teamMatches({ id: '', name: r.name, color: '', updated: 0 }, q, r.players); }) || `${g.venue} ${g.level}`.toLowerCase().includes(q.trim().toLowerCase());
    const mine = (g: LocalGame) => (myId && (g.home.teamId === myId || g.away.teamId === myId) ? 0 : 1);
    return games.filter((g) => !!(g.deleted || g.mergedInto) === showDeleted && hit(g) && (allSeasons || q.trim() || !season || g.seasonId === season.id || !g.seasonId)).sort((a, b) => mine(a) - mine(b) || b.date.localeCompare(a.date)).map((g) => {
      const evs = (events ?? []).filter((e) => e.gameId === g.id);
      return { g, evs, d: derive(evs, g) };
    });
  }, [games, events, showDeleted, q, myId, season?.id, allSeasons]);

  const dup = async (g: LocalGame) => {
    const id = uid();
    const { rev: _r, dirty: _d, ...rest } = g;
    const copy: LocalGame = { ...rest, id, status: 'scheduled', created: Date.now(), updated: Date.now() };
    await saveGame(copy);
    toast('Game duplicated (without events)');
  };

  const live = rows.filter((r) => r.g.status === 'live');
  const upcoming = rows.filter((r) => r.g.status === 'scheduled').sort((a, b) => a.g.date.localeCompare(b.g.date));
  const done = rows.filter((r) => r.g.status === 'final');
  const rec = done.reduce((o, { g, d }) => {
    const mine = myId ? (g.home.teamId === myId ? 'home' : g.away.teamId === myId ? 'away' : null) : null;
    if (!mine) return o;
    const f = d.score[mine], a = d.score[mine === 'home' ? 'away' : 'home'];
    return { w: o.w + (f > a ? 1 : 0), l: o.l + (f < a ? 1 : 0), t: o.t + (f === a ? 1 : 0) };
  }, { w: 0, l: 0, t: 0 });

  const card = ({ g, d }: (typeof rows)[number]) => {
    const started = g.status !== 'scheduled';
    const mine = myId && (g.home.teamId === myId || g.away.teamId === myId);
    return (
      <div className={`card gamecard ${g.status}`} key={g.id}>
        <button className="gc-main" onClick={() => !g.deleted && nav(canScore ? `/game/${g.id}` : `/game/${g.id}?mode=view`)}>
          <div className="row small muted gc-meta">
            <span className={`badge ${g.status}`}>{g.status === 'live' ? '● live' : g.status}</span>
            <span>{dateLabel(g.date)}</span>
            {g.gameNo ? <span>· Game {g.gameNo}</span> : null}
            {mine ? <span title="My team">★</span> : null}
            {g.dirty ? <span title="Not yet synced">⟳</span> : null}
            {review.has(g.id) ? <span className="badge warn" title="Scored on two devices or recorded twice">needs review</span> : null}
          </div>
          {(['home', 'away'] as const).map((s) => {
            const won = g.status === 'final' && d.score[s] > d.score[s === 'home' ? 'away' : 'home'];
            return (
              <div className={`row gc-team ${won ? 'won' : ''}`} key={s}>
                <TeamBadge team={g[s]} size={34} />
                <b className="grow ellip">{sideName(g, s)}</b>
                <span className="gc-tag muted small">{s === 'home' ? 'Home' : 'Away'}</span>
                {started && showScores && <b className="gc-score">{d.score[s]}</b>}
              </div>
            );
          })}
          {g.venue && <div className="muted small" style={{ marginTop: 4 }}>{g.venue}</div>}
        </button>
        <button className="btn ghost icon gc-more" aria-label="Game options" onClick={() => setMenu(g)}>⋯</button>
      </div>
    );
  };

  return (
    <div className="page">
      <div className="topbar">
        <h1>Games</h1>
        {canDelete && <button className="btn sm ghost" onClick={() => setShowDeleted(!showDeleted)}>{showDeleted ? 'Show games' : 'Deleted'}</button>}
      </div>
      <div className="col">
        {!showDeleted && (
          <div className="card seasonbar" style={me ? ({ '--tc': me.color, '--tc2': me.color2 ?? me.color } as React.CSSProperties) : undefined}>
            <button className="sb-main" onClick={() => nav('/season')}>
              {me ? <TeamBadge team={me} size={44} /> : <span className="tbadge" style={{ width: 44, height: 44 }}>?</span>}
              <span className="grow" style={{ minWidth: 0 }}>
                <b className="ellip" style={{ display: 'block' }}>{me ? me.name : canEdit ? 'Set up your season' : 'Season'}</b>
                <span className="muted small">{season ? season.name : 'No season yet'}{me && done.length ? ` · ${rec.w}-${rec.l}-${rec.t}` : ''}{upcoming.length ? ` · ${upcoming.length} to play` : ''}</span>
              </span>
              <span className="muted" aria-hidden>›</span>
            </button>
            {seasons.length > 1 && (
              <div className="row" style={{ marginTop: 8 }}>
                <select aria-label="Season" className="grow" value={allSeasons ? 'all' : season?.id} onChange={(e) => { if (e.target.value === 'all') setAllSeasons(true); else { setAllSeasons(false); void setCurrentSeason(e.target.value); } }}>
                  {seasons.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}<option value="all">All seasons</option>
                </select>
              </div>
            )}
          </div>
        )}
        {(games?.length ?? 0) > 0 && <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search teams or players" aria-label="Search games by team or player" />}
        {games && rows.length === 0 && q.trim() && <div className="card muted">No games match “{q}”.</div>}
        {games && rows.length === 0 && !q.trim() && (
          <div className="card col empty">
            <b>{showDeleted ? 'No deleted games' : 'No games yet'}</b>
            {!showDeleted && canCreate && <span className="muted">Add your team, import the season schedule, then score each game. Everything works without internet.</span>}
            {!showDeleted && !canCreate && <span className="muted">Games appear here once your team's staff add them.</span>}
            {!showDeleted && canCreate && <div className="row"><button className="btn grow" onClick={() => nav('/teams')}>Set up teams</button><button className="btn grow" onClick={() => nav('/season')}>Import schedule</button></div>}
            {!showDeleted && canCreate && <button className="btn primary" onClick={() => nav('/game/new')}>New game</button>}
          </div>
        )}
        {live.length > 0 && <h3 className="section-h">Live now</h3>}{live.map(card)}
        {upcoming.length > 0 && <h3 className="section-h">Upcoming</h3>}{upcoming.map(card)}
        {done.length > 0 && <h3 className="section-h">Results</h3>}{done.map(card)}
        <div className="muted small" style={{ textAlign: 'center' }}>{st.online ? '' : 'Offline — everything is saved on this device and will sync later.'}</div>
      </div>
      {!showDeleted && canCreate && <button className="btn primary fab" onClick={() => nav('/game/new')}>＋ New game</button>}

      {menu && (
        <Sheet title={`${sideName(menu, 'away')} @ ${sideName(menu, 'home')}`} onClose={() => setMenu(null)}>
          <div className="col">
            {menu.deleted || menu.mergedInto ? (
              canDelete && !menu.mergedInto ? <button className="btn primary" onClick={async () => { await restoreGame(menu.id); setMenu(null); toast('Game restored'); }}>Restore game</button>
                : menu.mergedInto ? <span className="muted">Merged into another game. Undo it from that game's review screen.</span> : null
            ) : (<>
              {review.has(menu.id) && <button className="btn primary" onClick={() => nav(`/game/${menu.id}/review`)}>Review & merge</button>}
              {canScore && <button className={`btn ${review.has(menu.id) ? '' : 'primary'}`} onClick={() => nav(`/game/${menu.id}`)}>Score game</button>}
              <button className="btn" onClick={() => nav(`/game/${menu.id}?mode=view`)}>View mode</button>
              <button className="btn" onClick={() => { setShare(menu); setMenu(null); }}>Share / export / email</button>
              {canEdit && <button className="btn" onClick={() => nav(`/game/${menu.id}/edit`)}>Edit details</button>}
              {canCreate && <button className="btn" onClick={async () => { await dup(menu); setMenu(null); }}>Duplicate</button>}
              {canDelete && <button className="btn danger" onClick={() => { setDel(menu); setMenu(null); }}>Delete</button>}
            </>)}
          </div>
        </Sheet>
      )}
      {del && <Confirm danger title="Delete this game?" body="Its share link stops working. You can restore it from the Deleted list." confirm="Delete" onNo={() => setDel(null)} onYes={async () => { await deleteGame(del.id); setDel(null); toast('Game deleted', { label: 'Undo', fn: () => void restoreGame(del.id) }); }} />}
      {share && <ShareSheet game={share} events={(events ?? []).filter((e) => e.gameId === share.id)} onClose={() => setShare(null)} />}
    </div>
  );
}

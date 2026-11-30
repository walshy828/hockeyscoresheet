import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { Game, GameEvent } from '../../../shared/src/types.ts';
import { activePenalties, derive, fmtToi } from '../../../shared/src/derive.ts';
import { db, saveGame } from '../db.ts';
import { setActiveGame, useSyncStatus } from '../sync.ts';
import { Ctx } from '../ctx.ts';
import { useActions } from '../actions.ts';
import { ClockDisplay } from '../components/Clock.tsx';
import { ScratchButton } from '../components/ScratchPad.tsx';
import { ShareSheet } from '../components/ShareSheet.tsx';
import { Sheet, useNow } from '../components/ui.tsx';
import { useCan } from '../auth.ts';
import { useScorerLease } from '../lease.ts';
import { pLabel, sideName } from '../describe.ts';
import { ScoreTab } from '../tabs/Score.tsx';
import { ViewMode } from '../view/ViewMode.tsx';
import { LandscapeScore } from '../tabs/Landscape.tsx';
import { useScoreLayout } from '../layout.ts';
import { GameSettings } from './GameSettings.tsx';
import { TeamBadge } from '../components/TeamBadge.tsx';
import { GoalieSheet, goalieLabel } from '../components/GoalieSheet.tsx';

export function LocalGame() {
  const { id } = useParams();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const game = useLiveQuery(() => db.games.get(id!).then((g) => g ?? null), [id, db]);
  const events = useLiveQuery(() => db.events.where('gameId').equals(id!).toArray(), [id]);
  const canScore = useCan('game.score'), canEditDoc = useCan('doc.edit');
  useEffect(() => { setActiveGame(id); return () => setActiveGame(undefined); }, [id]);
  const scoring = !!game && !!events && canScore && sp.get('mode') !== 'view' && game.status !== 'final';
  const lease = useScorerLease(id!, scoring);
  if (game === undefined || !events) return <div className="page muted">Loading game…</div>;
  if (!game) return <div className="page"><div className="card col"><b>Game not found</b><span className="muted">It may not have synced to this device yet, or it isn't shared with you.</span><button className="btn" onClick={() => nav('/')}>All games</button></div></div>;
  const toView = () => setSp({ mode: 'view' }, { replace: true });
  return (
    <>
      <GameScreen
        game={game} events={events} canEdit={scoring} anchor="wall"
        saveGame={canEditDoc ? async (g) => { await saveGame(g); } : undefined}
        toggleMode={canScore ? () => setSp(scoring ? { mode: 'view' } : {}, { replace: true }) : undefined}
        reopen={canEditDoc ? async () => { await saveGame({ ...game, status: 'live' }); } : undefined}
      />
      {scoring && lease.holder && (
        <Sheet title="Someone else is scoring" onClose={toView}>
          <div className="col">
            <p style={{ margin: 0 }}><b>{lease.holder.sameUser ? 'You' : lease.holder.name}</b> {lease.holder.sameUser ? 'are' : 'is'} scoring this game on another device right now. Two scorers would record everything twice.</p>
            <button className="btn primary" onClick={toView}>Watch instead</button>
            <button className="btn danger" onClick={() => void lease.take()}>Take over scoring</button>
            <span className="muted small">Taking over tells the other device to stop. If both keep scoring, a coach can merge the two records afterwards.</span>
          </div>
        </Sheet>
      )}
    </>
  );
}

interface Props {
  game: Game; events: GameEvent[]; canEdit: boolean; anchor: 'wall' | 'recv';
  saveGame?: (g: Game) => Promise<void>;
  toggleMode?: () => void;
  reopen?: () => Promise<void>;
  live?: 'live' | 'reconnecting' | 'cached';
}

export function GameScreen({ game, events, canEdit, anchor, saveGame, toggleMode, reopen, live }: Props) {
  const nav = useNavigate();
  const now = useNow(1000);
  const d = useMemo(() => derive(events, game, anchor === 'recv' ? now + serverSkew() : now, anchor), [events, game, now, anchor]);
  const actions = useActions(game, events, d);
  const [settings, setSettings] = useState(false);
  const [share, setShare] = useState(false);
  const [goalieSide, setGoalieSide] = useState<'home' | 'away' | null>(null);
  const st = useSyncStatus();
  const { landscape } = useScoreLayout();
  useEffect(() => { setSettings(false); }, [canEdit]);
  useEffect(() => { document.title = `${sideName(game, 'away')} @ ${sideName(game, 'home')}`; return () => { document.title = 'Hockey Scoresheet'; }; }, [game]);

  const pens = activePenalties(d);
  const sog = (s: 'home' | 'away') => d.byPeriod.sog[s].reduce((a, b) => a + b, 0);

  const goalieCell = (s: 'home' | 'away') => {
    const g = d.goalie[s];
    const txt = <>🥅 {goalieLabel(game, g)}</>;
    const cls = `sub goalie ${g === null ? 'empty' : ''}`;
    return canEdit
      ? <button className={`${cls} tap`} aria-label={`${sideName(game, s)} goalie`} onClick={() => setGoalieSide(s)}>{txt}</button>
      : <div className={cls}>{txt}</div>;
  };

  const wide = landscape;

  return (
    <Ctx.Provider value={{ game, events, d, canEdit, actions, now, anchor, saveGame }}>
      {!canEdit && (
        <ViewMode
          live={live}
          toggleMode={toggleMode}
          onGames={live === undefined ? () => nav('/') : undefined}
          onEdit={live === undefined && saveGame ? () => nav(`/game/${game.id}/edit`) : undefined}
          onReopen={game.status === 'final' ? reopen : undefined}
          publicView={live !== undefined}
        />
      )}
      {canEdit && !settings && wide && (
        <LandscapeScore
          onSettings={() => setSettings(true)}
          onHome={() => nav('/')}
          onShare={() => setShare(true)}
          toggleMode={toggleMode}
        />
      )}
      {canEdit && !settings && !wide && <div className="app">
        <header className="ghead">
          <div className="row" style={{ marginBottom: 4 }}>
            <button className="btn sm icon ghost" aria-label="Back to games" onClick={() => nav('/')}>‹</button>
            <span className={`syncchip ${!st.online ? 'off' : st.pending ? 'pend' : 'ok'}`}>
              {!st.online ? `Offline · ${st.pending} saved locally` : st.pending ? `⟳ ${st.pending} syncing` : '✓ Synced'}
            </span>
            <span className={`badge ${game.status}`}>{game.status}</span>
            <span className="grow" />
            {toggleMode && (
              <div className="seg" style={{ width: 150 }}>
                <button className="on">Score</button>
                <button onClick={toggleMode}>View</button>
              </div>
            )}
            <ScratchButton />
            <button className="btn sm icon" aria-label="Share and export" onClick={() => setShare(true)}>⤴</button>
            <button className="btn sm icon" aria-label="Game settings" onClick={() => setSettings(true)}>⚙</button>
          </div>
          <div className="teams">
            <div className="team-cell home"><TeamBadge team={game.home} size={30} className="tc-badge" /><div className="nm" style={{ color: game.home.color }}>{sideName(game, 'home')}</div><div className="sc">{d.score.home}</div><div className="sub">SOG {sog('home')}</div>{goalieCell('home')}</div>
            <ClockDisplay />
            <div className="team-cell away"><TeamBadge team={game.away} size={30} className="tc-badge" /><div className="nm" style={{ color: game.away.color }}>{sideName(game, 'away')}</div><div className="sc">{d.score.away}</div><div className="sub">SOG {sog('away')}</div>{goalieCell('away')}</div>
          </div>
          {pens.length > 0 && (
            <div className="pens">
              {pens.map((p) => <span key={p.ev.id} className={`pen ${p.d.team}`}>{p.d.player ? pLabel(game, p.d.player, true) : sideName(game, p.d.team).slice(0, 4)} {p.d.minutes}′ {fmtToi(p.remaining)}</span>)}
            </div>
          )}
        </header>
        <main className="page" style={{ paddingTop: 12 }}>
          <div className="print-only"><h2>{sideName(game, 'away')} @ {sideName(game, 'home')} — {game.date.replace('T', ' ')} {game.venue}</h2></div>
          <ScoreTab />
        </main>
        <nav className="nav" aria-label="Game sections">
          <button className="active"><span className="ico">🏒</span>Score</button>
          <button onClick={() => setSettings(true)}><span className="ico">⚙</span>Game settings</button>
        </nav>
      </div>}
      {canEdit && settings && (
        <GameSettings
          onClose={() => setSettings(false)}
          onShare={() => setShare(true)}
          onGames={() => nav('/')}
          onEdit={() => nav(`/game/${game.id}/edit`)}
          onEnded={toggleMode}
          onView={toggleMode}
        />
      )}
      {goalieSide && <GoalieSheet side={goalieSide} onClose={() => setGoalieSide(null)} />}
      {share && <ShareSheet game={game} events={events} onClose={() => setShare(false)} onPrint={toggleMode} />}
    </Ctx.Provider>
  );
}

let skew = 0;
export const setSkew = (n: number) => { skew = n; };
const serverSkew = () => skew;

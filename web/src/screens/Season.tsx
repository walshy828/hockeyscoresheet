import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth, useCan } from '../auth.ts';
import { viewerSettings } from '../../../shared/src/permissions.ts';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../db.ts';
import type { Game, Season as SeasonT, Side, Team } from '../../../shared/src/types.ts';
import { derive } from '../../../shared/src/derive.ts';
import { get } from '../mhlclient.ts';
import type { ExtGame } from '../../../shared/src/mhl.ts';
import { addScheduled, type SchedItem } from '../schedule.ts';
import { carryText, copyRosterForward, createSeason, previousSeason, seasonNameFor, setCurrentSeason, setSeasonLock, useCurrentSeason, useSeasonLock, useSeasons, useTeamSeason } from '../seasons.ts';
import { lockReasonText } from '../../../shared/src/seasonlock.ts';
import { refFor, syncTeamSeason } from '../mhlclient.ts';
import { setMyTeamId, useMyTeamId } from '../teamsearch.ts';
import { ImportSheet } from '../components/ImportSheet.tsx';
import { TeamBadge } from '../components/TeamBadge.tsx';
import { Sheet, toast } from '../components/ui.tsx';
import { sideName } from '../describe.ts';

export const dateLabel = (d: string) => { const dt = new Date(d); return Number.isNaN(+dt) ? d : dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) + (d.includes('T') ? ' · ' + dt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''); };

export function useSeasonGames(season?: SeasonT, myId?: string) {
  const games = useLiveQuery(() => db.games.toArray(), []);
  const events = useLiveQuery(() => db.events.toArray(), []);
  if (!games || !events || !season) return [];
  return games
    .filter((g) => !g.deleted && g.seasonId === season.id)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((g) => {
      const evs = events.filter((e) => e.gameId === g.id);
      const d = derive(evs, g);
      const mine: Side | null = myId ? (g.home.teamId === myId ? 'home' : g.away.teamId === myId ? 'away' : null) : null;
      let res: 'W' | 'L' | 'T' | null = null;
      if (mine && g.status === 'final') { const f = d.score[mine], a = d.score[mine === 'home' ? 'away' : 'home']; res = f > a ? 'W' : f < a ? 'L' : 'T'; }
      return { g, d, mine, res };
    });
}

export function Season() {
  const nav = useNavigate();
  const seasons = useSeasons();
  const season = useCurrentSeason();
  const myId = useMyTeamId();
  const teams = (useLiveQuery(() => db.teams.toArray(), []) ?? []).filter((t) => !t.deleted);
  const me = teams.find((t) => t.id === myId);
  const rows = useSeasonGames(season, myId);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState<false | 'menu' | 'paste'>(false);
  const [busy, setBusy] = useState('');
  const [settings, setSettings] = useState(false);
  const lock = useSeasonLock(season);
  const myTs = useTeamSeason(me?.id, season?.id);
  const prev = season ? previousSeason(seasons, season) : undefined;
  const prevTs = useTeamSeason(me?.id, prev?.id);
  const myRef = me && season ? refFor(me, season, myTs) : undefined;
  const canCreate = useCan('doc.create'), canEdit = useCan('doc.edit'), canScore = useCan('game.score'), canPeople = useCan('season.access');
  const auth = useAuth();
  const org = auth.status === 'signedIn' ? auth.org : null;
  const showStats = org?.role !== 'viewer' || viewerSettings(org.settings).stats;
  const openGame = (id: string) => nav(canScore ? `/game/${id}` : `/game/${id}?mode=view`);

  const rec = { w: 0, l: 0, t: 0, gf: 0, ga: 0 };
  for (const x of rows) {
    if (!x.res || !x.mine) continue;
    rec[x.res === 'W' ? 'w' : x.res === 'L' ? 'l' : 't']++;
    rec.gf += x.d.score[x.mine]; rec.ga += x.d.score[x.mine === 'home' ? 'away' : 'home'];
  }
  const played = rec.w + rec.l + rec.t;
  const upcoming = rows.filter((x) => x.g.status !== 'final');
  const results = rows.filter((x) => x.g.status === 'final').reverse();
  const next = upcoming.find((x) => x.g.status === 'live') ?? upcoming[0];

  const addItems = async (items: SchedItem[]) => {
    if (!season || !me) return;
    setBusy('Adding games…');
    try {
      const r = await addScheduled(season, me, items, setBusy);
      toast(`${r.added} game${r.added === 1 ? '' : 's'} added${r.skipped ? `, ${r.skipped} already there` : ''}${r.created ? `, ${r.created} new team${r.created === 1 ? '' : 's'}` : ''}`);
    } catch (e) { toast(`Import failed: ${(e as Error).message}`); } finally { setBusy(''); }
  };

  const fromMhl = async () => {
    if (!me || !myRef) return;
    setImporting(false); setBusy('Reading MyHockeyLive schedule…');
    try {
      const s = await get<{ games: ExtGame[] }>(`/api/ext/schedule/${myRef}`);
      const mine = myRef;
      const items: SchedItem[] = s.games.filter((g) => g.when).map((g) => {
        const home = g.home.ref === mine;
        const o = home ? g.away : g.home;
        return { date: g.when.slice(0, 10), time: g.when.slice(11), opponent: o.name, oppRef: o.ref, home, venue: g.venue, extId: `mhl:${g.id}` };
      });
      if (!items.length) { toast('No games published yet for this team'); setBusy(''); return; }
      await addItems(items);
    } catch (e) { toast(`Couldn't reach MyHockeyLive: ${(e as Error).message}`); setBusy(''); }
  };

  if (!season) {
    return (
      <div className="page">
        <div className="topbar"><h1>Season</h1></div>
        {canCreate ? <NewSeason teams={teams} myId={myId} first onDone={() => undefined} /> : <div className="card muted">No season has been shared with you yet.</div>}
      </div>
    );
  }

  return (
    <div className="page">
      <div className="topbar">
        <h1>Season</h1>
        <select className="seasonpick" aria-label="Season" value={season.id} onChange={(e) => void setCurrentSeason(e.target.value)}>{seasons.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        {canCreate && <button className="btn sm" onClick={() => setCreating(true)}>＋ New</button>}
      </div>
      <div className="col">
        <div className="card hero col" style={me ? ({ '--tc': me.color, '--tc2': me.color2 ?? me.color } as React.CSSProperties) : undefined}>
          {me ? (
            <div className="row">
              <TeamBadge team={me} size={64} />
              <div className="grow" style={{ minWidth: 0 }}><b style={{ fontSize: 20 }}>{me.name}</b><div className="muted small">{season.name}{me.league ? ` · ${me.league}` : ''}</div></div>
              <button className="btn sm" onClick={() => nav(`/teams/${me.id}`)}>Team ›</button>
            </div>
          ) : (
            !canEdit ? <b>{season.name}</b> : <div className="col"><b>Which team is yours this season?</b>
              {teams.length ? <select aria-label="My team" value="" onChange={(e) => e.target.value && void setMyTeamId(e.target.value)}><option value="">Choose…</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select> : <button className="btn primary" onClick={() => nav('/teams')}>Add a team</button>}
            </div>
          )}
          <div className="stats3">
            <div><b>{rec.w}-{rec.l}-{rec.t}</b><span>Record</span></div>
            <div><b>{rec.gf}–{rec.ga}</b><span>Goals for–against</span></div>
            <div><b>{upcoming.length}</b><span>To play</span></div>
          </div>
          {myTs?.record && myTs.record.gp > 0 && <span className="muted small">Official ({myTs.record.label}): {myTs.record.w}-{myTs.record.l}-{myTs.record.t}</span>}
          {canPeople && <button className="seasonchip" onClick={() => nav(`/org/season/${season.id}`)}>👪 Players &amp; families for {season.name} ›</button>}
          {canEdit && <button className="seasonchip" onClick={() => setSettings(true)}>{lock.locked ? `🔒 Locked — ${lockReasonText(lock.reason)}` : '🔓 Open for online sync'} · settings</button>}
        </div>

        {canEdit && me && myTs && myTs.players.length === 0 && (
          <div className="card col">
            <b>{me.name} has no {season.name} roster yet</b>
            <span className="muted small">Rosters change every year, so each season keeps its own. Games you create will use this one.</span>
            {prev && prevTs && prevTs.players.length > 0 && <button className="btn" onClick={async () => { toast(carryText(await copyRosterForward(me.id, prev.id, season.id), prev.name)); }}>Copy {prev.name} roster ({prevTs.players.length}) as a starting point</button>}
            {myRef && !lock.locked && <button className="btn" onClick={async () => { try { const o = await syncTeamSeason(me, season); toast(`${o.ts.players.length} players synced`); } catch (e) { toast((e as Error).message); } }}>Sync {season.name} roster from MyHockeyLive</button>}
            <button className="btn" onClick={() => nav(`/teams/${me.id}`)}>Open team to add players</button>
          </div>
        )}

        {next && (
          <button className="card nextgame" onClick={() => openGame(next.g.id)}>
            <span className="muted small">{next.g.status === 'live' ? '● Live now' : 'Next game'} · {dateLabel(next.g.date)}</span>
            <MatchRow g={next.g} d={next.d.score} />
            {next.g.venue && <span className="muted small">{next.g.venue}</span>}
          </button>
        )}

        {showStats && <button className="card choice-card" onClick={() => nav('/season/insights')}>
          <span className="ico">📈</span><span className="grow"><b>Season insights</b><span className="muted small" style={{ display: 'block' }}>{played ? `Trends, special teams, faceoffs and line pairs across ${played} game${played === 1 ? '' : 's'}` : 'Unlocks as you score games'}</span></span><span aria-hidden>›</span>
        </button>}

        <div className="row"><h3 className="grow section-h" style={{ margin: 0 }}>Schedule</h3>{canCreate && <button className="btn sm primary" disabled={!me || !!busy} onClick={() => setImporting('menu')}>{busy || '⤓ Import schedule'}</button>}</div>
        {!me && canEdit && <div className="card muted small">Choose your team above to import a schedule.</div>}
        {rows.length === 0 && me && canCreate && <div className="card muted small">No games yet. Import the schedule from MyHockeyLive, a photo or pasted text, or add games one at a time.</div>}
        {upcoming.map((x) => <GameRow key={x.g.id} {...x} onOpen={() => openGame(x.g.id)} />)}
        {results.length > 0 && <h3 className="section-h">Results</h3>}
        {results.map((x) => <GameRow key={x.g.id} {...x} onOpen={() => openGame(x.g.id)} />)}
        {canCreate && <button className="btn" onClick={() => nav('/game/new')}>＋ Add a single game</button>}
        {canCreate && <button className="btn ghost" onClick={() => nav('/schedule')}>Enter by hand (grid)</button>}
      </div>

      {importing === 'menu' && me && (
        <Sheet title="Import schedule" onClose={() => setImporting(false)}>
          <div className="col">
            {myRef ? <button className="choice" onClick={() => void fromMhl()}><span className="ico">🏒</span><span><b>From MyHockeyLive</b><small>Every {season.name} game for {me.name}, plus each opponent’s logo, colours and {season.name} roster</small></span></button>
              : <button className="choice" onClick={() => { setImporting(false); nav(`/teams/${me.id}`); }}><span className="ico">🔗</span><span><b>Link {me.name || 'your team'} to MyHockeyLive</b><small>MIAA schools only — link it once and every season’s schedule imports in one tap</small></span></button>}
            <button className="choice" onClick={() => setImporting('paste')}><span className="ico">📷</span><span><b>Photo, screenshot or pasted text</b><small>Arbiter Live, an emailed PDF, a rink calendar… AI reads it, you review it</small></span></button>
          </div>
        </Sheet>
      )}
      {importing === 'paste' && <ImportSheet kind="schedule" season={season.name} hint={`This is the schedule for ${me?.name}. The season is ${season.name}.`} onClose={() => setImporting(false)} onSchedule={(g) => void addItems(g.map((x) => ({ date: x.date, time: x.time, opponent: x.opponent, home: x.home ?? true, venue: x.venue })))} />}
      {settings && (
        <Sheet title={`${season.name} settings`} onClose={() => setSettings(false)}>
          <div className="col">
            <b>Lock for online sync</b>
            <div className="seg" role="radiogroup" aria-label="Season lock">
              {([[undefined, 'Automatic'], [true, 'Locked'], [false, 'Open']] as const).map(([v, l]) => <button key={l} role="radio" aria-checked={season.locked === v} className={season.locked === v ? 'on' : ''} onClick={() => void setSeasonLock(season.id, v)}>{l}</button>)}
            </div>
            <span className="small">{lock.locked ? `Locked now: ${lockReasonText(lock.reason)}.` : 'Open now.'}</span>
            <span className="muted small"><b>Automatic</b> locks a season 30 days after its last game once a newer season exists, or 30 days after it nominally ends (31 July). <b>Locked</b> freezes it now. <b>Open</b> keeps it syncing no matter what.</span>
            <span className="muted small">A locked season's rosters, coaches, records and logos are never changed by an online sync or schedule import. Scored games always keep their own copy of the roster, so they are never affected either way.</span>
          </div>
        </Sheet>
      )}
      {creating && <Sheet title="New season" onClose={() => setCreating(false)}><NewSeason teams={teams} myId={myId} onDone={() => setCreating(false)} /></Sheet>}
    </div>
  );
}

function MatchRow({ g, d }: { g: Game; d: { home: number; away: number } }) {
  const started = g.status !== 'scheduled';
  return (
    <div className="matchrow">
      {(['away', 'home'] as const).map((s) => (
        <div className="row" key={s}><TeamBadge team={g[s]} size={28} /><b className="grow ellip">{sideName(g, s)}</b>{started && <b className="score">{d[s]}</b>}</div>
      ))}
    </div>
  );
}

function GameRow({ g, d, res, onOpen }: { g: Game; d: { score: { home: number; away: number } }; res: 'W' | 'L' | 'T' | null; mine: Side | null; onOpen: () => void }) {
  return (
    <button className="card gamerow" onClick={onOpen}>
      <div className="row small muted"><span className={`badge ${g.status}`}>{g.status === 'live' ? '● live' : g.status}</span><span className="grow">{dateLabel(g.date)}</span>{res && <span className={`res ${res}`}>{res}</span>}</div>
      <MatchRow g={g} d={d.score} />
    </button>
  );
}

function NewSeason({ teams, myId, first, onDone }: { teams: Team[]; myId?: string; first?: boolean; onDone: () => void }) {
  const seasons = useSeasons();
  const [name, setName] = useState(seasonNameFor());
  const [team, setTeam] = useState(myId ?? teams[0]?.id ?? '');
  const [carry, setCarry] = useState(true);
  // carry-forward comes from the newest season OLDER than the one being created (never from a later year)
  const prev = seasons.filter((x) => x.name < name.trim()).sort((a, b) => b.name.localeCompare(a.name))[0];
  const prevRoster = useTeamSeason(team || undefined, prev?.id);
  const canCarry = !!(prev && prevRoster && prevRoster.players.length);
  return (
    <div className="card col">
      {first && <><b>Start your season</b><span className="muted small">A season holds your schedule, results, analytics and each team’s roster for that year. Games you’ve already scored move into it automatically.</span></>}
      <label className="field"><span>Season</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="2026-27" /></label>
      <label className="field"><span>My team this season</span>
        <select value={team} onChange={(e) => setTeam(e.target.value)}><option value="">Choose later</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
      </label>
      {canCarry && <label className="row" style={{ minHeight: 44, gap: 10 }}><input type="checkbox" style={{ width: 24, minHeight: 24, flex: 'none' }} checked={carry} onChange={(e) => setCarry(e.target.checked)} /><span>Start with last season’s roster and coaches ({prevRoster!.players.length} players from {prev!.name}) <span className="muted small">— everyone moves up a grade; graduates are left behind</span></span></label>}
      {prev && <span className="muted small">{prev.name} keeps its own roster and locks for online sync 30 days after its last game, so it won’t change when you sync this year.</span>}
      <button className="btn primary" disabled={!name.trim()} onClick={async () => {
        const s = await createSeason(name, team || undefined);
        if (canCarry && carry && team) await copyRosterForward(team, prev!.id, s.id);
        onDone();
      }}>Create season</button>
    </div>
  );
}

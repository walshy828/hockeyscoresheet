import type { Game, Season, Team } from '../../shared/src/types.ts';
import { PRESETS, DEFAULT_PRESET } from '../../shared/src/rules.ts';
import { db, kvGet, saveGame } from './db.ts';
import { token, uid } from './ids.ts';
import { LockedError, syncTeamSeason } from './mhlclient.ts';
import { ensureTeamSeason } from './seasons.ts';
import { rosterOf } from './teamsearch.ts';

export interface SchedItem { date: string; time: string; opponent: string; home: boolean; venue: string; extId?: string; oppRef?: string }

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const PALETTE = ['#2f6df6', '#d6322e', '#16803c', '#7c5cff', '#f97316', '#0e9aa7', '#c026d3', '#ca8a04'];

/** Find the library team for an opponent: online ref first, then exact / containing name. */
function findTeam(teams: Team[], name: string, ref?: string) {
  if (ref) { const r = teams.find((t) => Object.values(t.source?.refs ?? {}).includes(ref)); if (r) return r; }
  const n = norm(name);
  return teams.find((t) => norm(t.name) === n) ?? teams.find((t) => n.length > 3 && (norm(t.name).includes(n) || n.includes(norm(t.name))));
}

/**
 * Turn schedule rows into scheduled games for my team in `season`. Opponents that aren't in the library are created
 * (with their online roster, logo and colours when we know their MyHockeyLive page). Rows already in the season are skipped.
 */
export async function addScheduled(season: Season, me: Team, items: SchedItem[], onProgress?: (msg: string) => void) {
  const teams = (await db.teams.toArray()).filter((t) => !t.deleted);
  const have = (await db.games.toArray()).filter((g) => !g.deleted && g.seasonId === season.id);
  const preset = PRESETS[season.preset ?? (await kvGet('defaultPreset', DEFAULT_PRESET))] ?? PRESETS[DEFAULT_PRESET];
  let n = have.reduce((m, g) => Math.max(m, g.gameNo ?? 0), 0);
  let added = 0, skipped = 0, created = 0;
  const sorted = [...items].sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));
  for (const it of sorted) {
    const dup = have.some((g) => (it.extId && g.extId === it.extId) || (g.date.slice(0, 10) === it.date && [g.home, g.away].some((r) => r.teamId !== me.id && norm(r.name) === norm(it.opponent))));
    if (dup) { skipped++; continue; }
    let opp = findTeam(teams, it.opponent, it.oppRef);
    if (!opp) {
      opp = { id: uid(), name: it.opponent, color: PALETTE[created % PALETTE.length], league: me.league, updated: Date.now() };
      await db.teams.put(opp);
      teams.push(opp);
      created++;
    }
    // A program's page is per season, so an opponent seen again next year is a different online page. Each season
    // gets its own roster; a locked season is left exactly as it was.
    let oppTs = await ensureTeamSeason(opp.id, season.id);
    if (it.oppRef && !oppTs.players.length) {
      onProgress?.(`Loading ${it.opponent}…`);
      try {
        const r = await syncTeamSeason(opp, season, { ref: it.oppRef });
        opp = r.team; oppTs = r.ts;
        teams[teams.findIndex((t) => t.id === opp!.id)] = opp;
      } catch (e) {
        if (!(e instanceof LockedError)) {
          // keep the link so it can be synced later
          const known = { ...opp, source: opp.source ?? { provider: 'myhockeylive' as const, name: it.opponent, refs: {} } };
          known.source!.refs[season.name.match(/\d{4}-\d{2}/)?.[0] ?? season.name] = it.oppRef;
          opp = known; await db.teams.put(opp);
        }
      }
    }
    const mine = rosterOf(me, (await ensureTeamSeason(me.id, season.id)).players), theirs = rosterOf(opp, oppTs.players);
    const id = uid();
    const g: Game = {
      id, viewToken: token(), date: `${it.date}T${it.time || '19:00'}`, venue: it.venue, level: me.league ?? season.league ?? '', officials: '', scorekeeper: '',
      rules: { ...preset }, home: it.home ? mine : theirs, away: it.home ? theirs : mine,
      season: season.name, seasonId: season.id, gameNo: ++n, extId: it.extId, status: 'scheduled', notes: '', created: Date.now(), updated: Date.now(),
    };
    await db.secrets.put({ gameId: id, pin: String(Math.floor(1000 + Math.random() * 9000)) });
    await saveGame(g);
    have.push({ ...g, dirty: 1 });
    added++;
  }
  return { added, skipped, created };
}

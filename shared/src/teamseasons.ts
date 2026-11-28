import type { Game, Player, Season, Team, TeamSeason } from './types.ts';

export const teamSeasonId = (seasonId: string, teamId: string) => `${seasonId}:${teamId}`;

const strip = (p: Player): Player => { const { scratched: _s, ...rest } = p; return { ...rest }; };

/**
 * Build per-season rosters from pre-seasons data (used by the v4 migration, kept pure so it can be tested).
 *  - For every (season, team) seen in games, the roster is the team's copy in its most recent game that season,
 *    so older seasons get the roster that was actually used then.
 *  - A team's legacy library roster / coaches / record are "the latest known" and attach to the season of that
 *    team's most recent game (or `newestSeasonId` when it never played), replacing the game-derived roster there.
 */
export function planTeamSeasons(teams: Team[], games: Game[], seasons: Season[], newestSeasonId?: string, now = Date.now()): TeamSeason[] {
  const out = new Map<string, TeamSeason>();
  const names = new Map(seasons.map((s) => [s.id, s.name]));
  const lastGame = new Map<string, Game>(); // `${seasonId}:${teamId}` -> latest game
  const lastEver = new Map<string, Game>(); // teamId -> latest game overall
  for (const g of games) {
    if (g.deleted) continue;
    for (const side of ['home', 'away'] as const) {
      const tid = g[side].teamId;
      if (!tid) continue;
      if (g.seasonId) { const k = teamSeasonId(g.seasonId, tid); const cur = lastGame.get(k); if (!cur || g.date >= cur.date) lastGame.set(k, g); }
      const e = lastEver.get(tid); if (!e || g.date >= e.date) lastEver.set(tid, g);
    }
  }
  const ensure = (seasonId: string, teamId: string) => {
    const id = teamSeasonId(seasonId, teamId);
    let ts = out.get(id);
    if (!ts) { ts = { id, seasonId, teamId, players: [], staff: [], updated: now }; out.set(id, ts); }
    return ts;
  };
  for (const [k, g] of lastGame) {
    const [seasonId, teamId] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
    const side = g.home.teamId === teamId ? 'home' : 'away';
    ensure(seasonId, teamId).players = g[side].players.map(strip);
  }
  for (const t of teams) {
    if (t.deleted || !(t.players?.length || t.staff?.length || t.record || t.source)) continue;
    const seasonId = lastEver.get(t.id)?.seasonId ?? newestSeasonId;
    if (!seasonId) continue;
    const ts = ensure(seasonId, t.id);
    if (t.players?.length) ts.players = t.players.map(strip);
    if (t.staff?.length) ts.staff = t.staff;
    if (t.record) ts.record = t.record;
    const legacyRef = (t.source as { ref?: string } | undefined)?.ref;
    if (legacyRef) ts.ref = legacyRef;
    if (t.source && (t.source as { syncedAt?: number }).syncedAt) ts.syncedAt = (t.source as { syncedAt?: number }).syncedAt;
  }
  void names;
  return [...out.values()];
}

/** v3 teams stored `source: { ref, season, … }`; v4 stores `refs` keyed by season. */
export function upgradeSource(t: Team, seasonNameForRef?: string): Team['source'] {
  const s = t.source as ({ ref?: string; season?: string; name: string; provider: 'myhockeylive'; refs?: Record<string, string> }) | undefined;
  if (!s) return undefined;
  if (s.refs) return { provider: s.provider, name: s.name, refs: s.refs };
  const season = /\d{4}-\d{2}/.exec(s.season ?? '')?.[0] ?? (seasonNameForRef ? /\d{4}-\d{2}/.exec(seasonNameForRef)?.[0] : undefined);
  return { provider: s.provider, name: s.name, refs: s.ref && season ? { [season]: s.ref } : {} };
}

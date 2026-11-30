import { useLiveQuery } from 'dexie-react-hooks';
import type { Player, Roster, Team } from '../../shared/src/types.ts';
import { db, kvGet, kvSet } from './db.ts';
import { setSeasonMyTeam } from './seasons.ts';

const MY_TEAM = 'myTeamId';

/** The team the scorekeeper follows; every tracked game should include it. */
export function useMyTeamId(): string | undefined {
  return useLiveQuery(() => kvGet<string>(MY_TEAM, ''), [])?.valueOf() || undefined;
}
/** My team is per season: this sets it for the season being viewed. */
export const setMyTeamId = (id: string | undefined) => setSeasonMyTeam(id);

/** Does the team's name, league, or any player's name/number (on `players`, its roster for the season in view) match the query? */
export function teamMatches(t: Team, q: string, players: Player[] = []): boolean {
  const n = q.trim().toLowerCase();
  if (!n) return true;
  return `${t.name} ${t.league ?? ''}`.toLowerCase().includes(n)
    || players.some((p) => p.name.toLowerCase().includes(n) || p.number === n.replace(/^#/, ''));
}

/** My team first, then favorites, then A–Z. */
export function sortTeams(teams: Team[], myId?: string): Team[] {
  const rank = (t: Team) => (t.id === myId ? 0 : t.favorite ? 1 : 2);
  return [...teams].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

export function useMyTeam(): Team | undefined {
  return useLiveQuery(async () => { const id = await kvGet<string>(MY_TEAM, ''); return id ? db.teams.get(id) : undefined; }, []);
}

/** A game's own copy of a library team (players are cloned so later team edits don't rewrite history). */
export const rosterOf = (t: Team, players: Player[] = []): Roster => ({ teamId: t.id, name: t.name, color: t.color, color2: t.color2, logo: t.logo, players: players.map((p) => { const { scratched: _s, notes: _n, link: _l, contacts: _c, ...r } = p; return { ...r }; }) });

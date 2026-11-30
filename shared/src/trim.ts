/**
 * What leaves the server for people who are not staff.
 *  - viewer (signed-in player / family): everything about their seasons except private coaching data.
 *  - public (anyone with a game's share link): a parent's view of one game — score, box score, goals,
 *    penalties, shots, goalies, rosters. No shot locations, lines, ice time, faceoff detail or notes.
 */
import type { Game, GameEvent, Player, Roster, TeamSeason } from './types.ts';

const publicPlayer = ({ id, number, name, pos, captain, scratched }: Player): Player =>
  ({ id, number, name, pos, ...(captain ? { captain } : {}), ...(scratched ? { scratched } : {}) });

const viewerPlayer = (p: Player): Player => {
  const { notes: _n, contacts: _c, ...rest } = p;
  return rest;
};

const roster = (r: Roster, fn: (p: Player) => Player): Roster => ({ ...r, players: r.players.map(fn) });

export function viewerTeamSeason(ts: TeamSeason): TeamSeason {
  return { ...ts, players: ts.players.map(viewerPlayer), staff: ts.staff.map(({ email: _e, phone: _p, ...s }) => s) };
}

export function viewerGame(g: Game): Game {
  return { ...g, notes: '', home: roster(g.home, viewerPlayer), away: roster(g.away, viewerPlayer) };
}

/** Voice and written notes are coaching notes; viewers don't get them. */
export const viewerEvents = (es: GameEvent[]) => es.filter((e) => e.type !== 'note');

export function publicGame(g: Game): Game {
  return {
    id: g.id, date: g.date, venue: g.venue, level: g.level, officials: '', scorekeeper: '',
    rules: g.rules, home: roster(g.home, publicPlayer), away: roster(g.away, publicPlayer),
    homeOnLeft: g.homeOnLeft, season: g.season, gameNo: g.gameNo,
    status: g.status, notes: '', created: g.created, updated: g.updated,
  } as Game;
}

const PUBLIC_TYPES = new Set(['clock', 'goal', 'shot', 'penalty', 'penaltyEnd', 'goalie', 'timeout', 'void', 'edit']);
const PRIVATE_KEYS = ['x', 'y', 'tags', 'notes', 'blocker', 'dot'];

const strip = (d: Record<string, any>) => {
  const o = { ...d };
  for (const k of PRIVATE_KEYS) delete o[k];
  return o;
};

export function publicEvents(es: GameEvent[]): GameEvent[] {
  return es.filter((e) => PUBLIC_TYPES.has(e.type)).map((e) => {
    const data = e.type === 'edit' ? { ...e.data, patch: strip(e.data.patch ?? {}) } : strip(e.data);
    return { id: e.id, gameId: e.gameId, deviceId: '', type: e.type, period: e.period, clock: e.clock, wall: e.wall, ...(e.recv ? { recv: e.recv } : {}), data };
  });
}

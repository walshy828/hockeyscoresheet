import type { Lines } from './lines.ts';
export type Side = 'home' | 'away';
export type Position = 'C' | 'LW' | 'RW' | 'D' | 'G' | 'F';
export type Strength = 'EV' | 'PP' | 'SH' | 'EN' | 'PS';

export interface Player {
  id: string;
  number: string; // string so "00" and "7" differ
  name: string;
  pos: Position;
  captain?: 'C' | 'A';
  scratched?: boolean;
  /** graduation year ("class of"), e.g. 2027. The grade for any season is derived from it (see grade.ts). */
  gradYear?: number;
  /** private scouting / coaching notes. Kept on the team roster only: never copied into a game (games are shared by link). */
  notes?: string;
  /** the player's page on the online source */
  link?: string;
  /**
   * Player / parent emails and phones. They give these people read-only access to the season ("Invite roster").
   * Private like `notes`: never copied into a game, never sent to players, families or share links.
   */
  contacts?: Contact[];
}

export interface Contact { email?: string; phone?: string; label: string }

/** Season totals read from the online source (e.g. MyHockeyLive), last synced `at`. */
export interface OnlineStat { gp?: number; g?: number; a?: number; pts?: number; pim?: number; at: number }

export interface Roster {
  teamId?: string;
  name: string;
  color: string;
  /** secondary colour: borders and accents that tell two similar teams apart */
  color2?: string;
  /** small data-URL logo copied from the team library */
  logo?: string;
  players: Player[];
}

export interface PenaltyType {
  code: string;
  label: string;
  minutes: number;
  /** usually called with an automatic game misconduct / ejection */
  gm?: boolean;
}

export interface Rules {
  preset: string;
  periods: number;
  periodMinutes: number;
  otMinutes: number;
  otEnabled: boolean;
  shootout: boolean;
  runningClock: boolean; // informational: stop time vs running clock
  minorMinutes: number;
  majorMinutes: number;
  timeouts: number;
  skatersOnIce: number; // 5 (+G)
}

export interface TeamRecord { gp: number; w: number; l: number; t: number; gf: number; ga: number; label?: string; at: number }

/**
 * A team is a *program* (Algonquin High School): identity that lasts across years — name, logo, colours, links.
 * Who is on it changes every year, so rosters, coaches and the online record live in a `TeamSeason`, one per season.
 */
export interface Team {
  id: string;
  name: string;
  color: string;
  color2?: string;
  /** small (<= 256px) data-URL logo, shown on the rink, game cards and team screens */
  logo?: string;
  /** league / division this team plays in */
  league?: string;
  favorite?: boolean;
  /** useful pages: league site, Arbiter Live, stats, social */
  links?: TeamLink[];
  /**
   * The program's online presence. MyHockeyLive gives a team a NEW id every season, so `refs` maps a season
   * ("2026-27") to that season's id. Linking once discovers all of them.
   */
  source?: { provider: 'myhockeylive'; name: string; refs: Record<string, string> };
  updated: number;
  deleted?: boolean;
  /** @deprecated pre-seasons data, kept only so old backups and the v4 migration can read it */
  players?: Player[];
  /** @deprecated see `players` */
  staff?: StaffMember[];
  /** @deprecated see `players` */
  record?: TeamRecord;
}

/** One team's roster, staff and online record for one season. Id is `${seasonId}:${teamId}`. */
export interface TeamSeason {
  id: string;
  seasonId: string;
  teamId: string;
  players: Player[];
  staff: StaffMember[];
  record?: TeamRecord;
  /** online season stats by player id */
  stats?: Record<string, OnlineStat>;
  /** this season's online id (MyHockeyLive) */
  ref?: string;
  syncedAt?: number;
  /** manual override of the season lock for this roster: true = frozen, false = allow sync, undefined = follow the season */
  locked?: boolean;
  updated: number;
}

export interface StaffMember { id: string; name: string; role: string; email?: string; phone?: string }
export interface TeamLink { id: string; kind: 'league' | 'schedule' | 'stats' | 'roster' | 'social' | 'other'; label: string; url: string }

/**
 * A season groups a schedule of games for the team I follow ("my team"), plus the opponents I've set up.
 * Games reference it by `seasonId`; the free-text `Game.season` label is kept for older data.
 */
export interface Season {
  id: string;
  name: string; // "2026-27"
  myTeamId?: string;
  /** league / division label shown in headers */
  league?: string;
  /** default rules preset for games created in this season */
  preset?: string;
  archived?: boolean;
  /** true = frozen (no online sync touches its rosters), false = kept open on purpose, undefined = automatic (see seasonlock.ts) */
  locked?: boolean;
  updated: number;
  deleted?: boolean;
}

export interface Game {
  id: string;
  /** @deprecated pre-accounts share token. Public links now live on the server (see the Share sheet). */
  viewToken?: string;
  /** this game was merged into another one (duplicate); kept for history and undo */
  mergedInto?: string;
  /** the merge that hid this record (so it can be undone) */
  mergeId?: string;
  date: string; // ISO date + time (local) e.g. 2026-10-26T19:00
  venue: string;
  level: string;
  officials: string;
  scorekeeper: string;
  rules: Rules;
  home: Roster;
  away: Roster;
  /** which end of the rink is home's defensive zone, for every period. Defaults to true (home on the left). */
  homeOnLeft?: boolean;
  /** saved forward/defense/PP/PK line combinations per side */
  lines?: Lines;
  /** season label (e.g. "2026-27") and 1-based position in that season's schedule, for season stats */
  season?: string;
  seasonId?: string;
  gameNo?: number;
  /** schedule-import metadata: where this game came from, so re-imports don't duplicate it */
  extId?: string;
  status: 'scheduled' | 'live' | 'final';
  notes: string;
  created: number;
  updated: number;
  deleted?: boolean;
}

export type EventType =
  | 'clock'
  | 'goal'
  | 'shot'
  | 'faceoff'
  | 'penalty'
  | 'shift'
  | 'goalie'
  | 'timeout'
  | 'note'
  | 'penaltyEnd'
  | 'void'
  | 'edit';

export interface GameEvent {
  id: string; // uuid, client-generated => idempotent sync
  gameId: string;
  deviceId: string;
  type: EventType;
  period: number;
  clock: number; // seconds remaining in period when it happened
  wall: number; // ms, scorer device clock
  recv?: number; // ms, server receive time (viewer only)
  data: Record<string, any>;
}

/* Typed payloads (documentation / helpers) */
export interface ClockData { running: boolean; remaining: number; period: number }
/** `keepPenalty` = a power-play goal that does NOT release the opponent's penalty. `tags` = how it happened (GOAL_TAGS ids). */
export interface GoalData { team: Side; scorer?: string; assists: string[]; strength: Strength; keepPenalty?: boolean; x?: number; y?: number; tags?: string[]; notes?: string }
/** `blocker` is the defending player who blocked it; `strength` is the shooting team's strength when taken. */
export interface ShotData { team: Side; player?: string; result: 'save' | 'miss' | 'block'; blocker?: string; strength?: Strength; x?: number; y?: number }
/** `team` is the winning side; `player`/`loser` are the winner's and loser's player ids (either may be unknown). `dot` is a FACEOFF_DOTS id. */
export interface FaceoffData { team: Side; player?: string; loser?: string; dot?: string; x?: number; y?: number }
export type PenaltyCategory = 'minor' | 'double' | 'major' | 'misconduct' | 'game' | 'custom';
/** `noPP` = the team is not left short-handed (misconducts); absent means it does. */
export interface PenaltyData { team: Side; player?: string; code: string; label: string; minutes: number; servedBy?: string; category?: PenaltyCategory; noPP?: boolean; notes?: string }
/** Takes a penalty off the board early (manual removal). The PIM stay on the record. */
export interface PenaltyEndData { target: string; team: Side }
export interface ShiftData { team: Side; player: string; action: 'on' | 'off' }
export interface TimeoutData { team: Side }
export interface NoteData { text: string; audioId?: string }
export interface VoidData { target: string }
export interface EditData { target: string; patch: Record<string, any>; period?: number; clock?: number }
/** Goalie in net changed. `player: null` = net empty (goalie pulled). */
export interface GoalieData { team: Side; player: string | null }

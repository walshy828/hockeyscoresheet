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
}

export interface Roster {
  teamId?: string;
  name: string;
  color: string;
  /** secondary colour: borders and accents that tell two similar teams apart */
  color2?: string;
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

/** Team library entry (reusable between games). */
export interface Team {
  id: string;
  name: string;
  color: string;
  color2?: string;
  players: Player[];
  /** league / division this team plays in */
  league?: string;
  favorite?: boolean;
  /** link to an online record (MyHockeyLive MIAA) used to import rosters and compare stats */
  source?: { provider: 'myhockeylive'; ref: string; name: string; season: string; syncedAt?: number };
  updated: number;
  deleted?: boolean;
}

export interface Game {
  id: string;
  viewToken: string;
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
  gameNo?: number;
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

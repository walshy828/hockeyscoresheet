/** Wire format between the app's outbox and the server (`/api/sync/*`). */
import type { GameEvent } from './types.ts';

export type DocKind = 'season' | 'team' | 'teamSeason' | 'game';
export const DOC_KINDS: DocKind[] = ['season', 'team', 'teamSeason', 'game'];

export interface PushDoc { kind: DocKind; id: string; baseRev: number; doc: Record<string, any> }
export interface PushBody { orgId: string; deviceId: string; docs: PushDoc[]; events: GameEvent[] }

export interface DocResult {
  kind: DocKind; id: string; ok: boolean;
  /** the server's revision after this push */
  rev?: number;
  /** the server copy, sent when it differs from what was pushed (merged with someone else's change, or rejected) */
  doc?: Record<string, any>;
  deleted?: boolean;
  error?: string;
  /** fields where someone else's change won or lost (see conflicts inbox) */
  conflicts?: string[];
}
export interface PushResult { docs: DocResult[]; events: { ok: string[]; rejected: Array<{ id: string; error: string }> }; now: number }

export interface PullDoc { kind: DocKind; id: string; rev: number; doc: Record<string, any>; deleted: boolean }
export interface PullResult {
  docs: PullDoc[];
  events: GameEvent[];
  /** pass back as `since` */
  cursor: number;
  more: boolean;
  /** fingerprint of what this user may see; when it changes, the app starts over from 0 */
  access: string;
  reset: boolean;
  now: number;
}

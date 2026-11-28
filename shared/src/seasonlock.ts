/**
 * When is a season's data frozen?
 *
 * Online sources (MyHockeyLive) keep a page per team per season, and coaches fix old pages or reuse them, so a
 * sync run next year must never rewrite last year's roster, coaches, logo or record. A season therefore locks:
 *   - 'ended'       30 days after the season's nominal end (31 July of its second year), or
 *   - 'superseded'  once a newer season exists and 30 days have passed since this season's last game, or
 *   - 'manual'      when the user freezes it.
 * `locked: false` is the user's explicit "keep this one open" and beats the automatic rules.
 * Games always keep their own roster copy, so locking never affects a scored game.
 */
export const LOCK_GRACE_DAYS = 30;
const DAY = 86_400_000;

/** "2026-27" → "2026-27"; "Fall 2026-27 (varsity)" → "2026-27"; anything without a year range → undefined. */
export const seasonKey = (name: string): string | undefined => /\d{4}-\d{2}/.exec(name)?.[0];

/** Nominal end of a season: 31 July of its second year (null when the name has no year range). */
export function seasonEnd(name: string): number | null {
  const k = seasonKey(name);
  return k ? Date.UTC(Number(k.slice(0, 4)) + 1, 6, 31) : null;
}

export type LockReason = 'manual' | 'ended' | 'superseded';
export interface LockState { locked: boolean; reason?: LockReason; /** when an automatic lock took (or takes) effect */ at?: number }

export function lockState(season: { name: string; locked?: boolean }, ctx: { now: number; lastGame?: string; newerSeasonExists: boolean }): LockState {
  if (season.locked === true) return { locked: true, reason: 'manual' };
  if (season.locked === false) return { locked: false };
  const end = seasonEnd(season.name);
  if (end != null && ctx.now > end + LOCK_GRACE_DAYS * DAY) return { locked: true, reason: 'ended', at: end + LOCK_GRACE_DAYS * DAY };
  if (ctx.newerSeasonExists && ctx.lastGame) {
    const t = new Date(ctx.lastGame).getTime() + LOCK_GRACE_DAYS * DAY;
    if (Number.isFinite(t) && ctx.now > t) return { locked: true, reason: 'superseded', at: t };
  }
  return { locked: false };
}

/** A roster's own override wins over the season's state. */
export function rosterLocked(season: LockState, rosterOverride?: boolean): boolean {
  return rosterOverride ?? season.locked;
}

export const lockReasonText = (r?: LockReason) =>
  r === 'ended' ? 'this season has ended' : r === 'superseded' ? 'a newer season has started' : r === 'manual' ? 'it was locked by hand' : '';

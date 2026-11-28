import { useLiveQuery } from 'dexie-react-hooks';
import { rollForward } from '../../shared/src/grade.ts';
import type { Season } from '../../shared/src/types.ts';
import { db, kvGet, kvSet } from './db.ts';
import { uid } from './ids.ts';

const CUR = 'currentSeasonId';
const MY_TEAM = 'myTeamId';

/** "2026-27" for dates from August onward, "2025-26" before. */
export function seasonNameFor(d = new Date()): string {
  const y = d.getMonth() >= 7 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-${String(y + 1).slice(2)}`;
}

export function useSeasons(): Season[] {
  return (useLiveQuery(() => db.seasons.toArray(), []) ?? []).filter((s) => !s.deleted).sort((a, b) => b.name.localeCompare(a.name));
}

/** The season being viewed: the one picked last, else the newest. */
export function useCurrentSeason(): Season | undefined {
  return useLiveQuery(async () => {
    const all = (await db.seasons.toArray()).filter((s) => !s.deleted);
    const id = await kvGet<string>(CUR, '');
    return all.find((s) => s.id === id) ?? all.sort((a, b) => b.name.localeCompare(a.name))[0];
  }, []);
}

/** Switching season also switches which team is "mine", so the rest of the app follows. */
export async function setCurrentSeason(id: string) {
  const s = await db.seasons.get(id);
  if (!s) return;
  await kvSet(CUR, id);
  await kvSet(MY_TEAM, s.myTeamId ?? '');
}

export async function createSeason(name: string, myTeamId?: string, extra: Partial<Season> = {}): Promise<Season> {
  const s: Season = { id: uid(), name: name.trim() || seasonNameFor(), myTeamId, updated: Date.now(), ...extra };
  const newest = !(await db.seasons.toArray()).some((x) => !x.deleted && x.name > s.name);
  await db.seasons.put(s);
  await adoptLegacyRosters(s.id);
  // backfilling an earlier year must not switch the app away from the current season
  if (newest) await setCurrentSeason(s.id);
  return s;
}

/** Pick my team for the current season (creating the season if there isn't one yet). */
export async function setSeasonMyTeam(teamId: string | undefined) {
  let s = await db.seasons.get(await kvGet<string>(CUR, ''));
  if (!s) s = (await db.seasons.toArray()).filter((x) => !x.deleted).sort((a, b) => b.name.localeCompare(a.name))[0];
  if (!s) { await createSeason(seasonNameFor(), teamId); return; }
  await db.seasons.put({ ...s, myTeamId: teamId, updated: Date.now() });
  await kvSet(CUR, s.id);
  await kvSet(MY_TEAM, teamId ?? '');
}

/* ---------------- rosters per season ---------------- */

import { useLiveQuery as useLQ } from 'dexie-react-hooks';
import type { Player, Team, TeamSeason } from '../../shared/src/types.ts';
import { lockState, rosterLocked, type LockState } from '../../shared/src/seasonlock.ts';
import { planTeamSeasons, teamSeasonId } from '../../shared/src/teamseasons.ts';

export const emptyTeamSeason = (seasonId: string, teamId: string): TeamSeason => ({ id: teamSeasonId(seasonId, teamId), seasonId, teamId, players: [], staff: [], updated: Date.now() });

export const getTeamSeason = (teamId: string, seasonId: string) => db.teamSeasons.get(teamSeasonId(seasonId, teamId));
export const saveTeamSeason = (ts: TeamSeason) => db.teamSeasons.put({ ...ts, updated: Date.now() });

export async function ensureTeamSeason(teamId: string, seasonId: string): Promise<TeamSeason> {
  const cur = await getTeamSeason(teamId, seasonId);
  if (cur) return cur;
  const ts = emptyTeamSeason(seasonId, teamId);
  await db.teamSeasons.put(ts);
  return ts;
}

/** The roster record for one team in one season (undefined until something is saved for it). */
export function useTeamSeason(teamId?: string, seasonId?: string): TeamSeason | undefined {
  return useLQ(() => (teamId && seasonId ? getTeamSeason(teamId, seasonId) : undefined), [teamId, seasonId]);
}

/** Every team's roster for one season, by team id. */
export function useRosterMap(seasonId?: string): Map<string, TeamSeason> {
  const rows = useLQ(() => (seasonId ? db.teamSeasons.where('seasonId').equals(seasonId).toArray() : []), [seasonId]) ?? [];
  return new Map(rows.map((r) => [r.teamId, r]));
}

/** Copy a roster (and coaches) from one season to another. Player ids are kept, so a player stays the same person year to year. */
export async function copyRosterForward(teamId: string, fromSeasonId: string, toSeasonId: string): Promise<{ copied: number; graduated: number; unknown: number }> {
  const from = await getTeamSeason(teamId, fromSeasonId);
  const to = await ensureTeamSeason(teamId, toSeasonId);
  if (!from) return { copied: 0, graduated: 0, unknown: 0 };
  const target = (await db.seasons.get(toSeasonId))?.name ?? '';
  // Everyone moves up a grade for free (class year is fixed); anyone whose class has passed has graduated and stays behind.
  const { keep } = rollForward(from.players, target);
  const strip = (p: Player): Player => { const { scratched: _s, ...r } = p; return { ...r }; };
  await saveTeamSeason({ ...to, players: keep.map(strip), staff: from.staff.map((s) => ({ ...s })) });
  return { copied: keep.length, graduated: from.players.length - keep.length, unknown: keep.filter((p) => !p.gradYear).length };
}

/** "Copied 18 players from 2025-26 (6 graduated, left behind)". */
export const carryText = (r: { copied: number; graduated: number; unknown: number }, from: string) =>
  `Copied ${r.copied} players from ${from}${r.graduated ? `; ${r.graduated} graduated and stayed behind` : ''}${r.unknown ? `. ${r.unknown} have no class year, so check them` : ''}.`;

export const previousSeason = (seasons: Season[], s: Season) => seasons.filter((x) => x.name < s.name).sort((a, b) => b.name.localeCompare(a.name))[0];

/** Lock state of a season, computed from its last game and whether a newer season exists. */
export async function getLockState(seasonId: string, now = Date.now()): Promise<LockState> {
  const s = await db.seasons.get(seasonId);
  if (!s) return { locked: false };
  const all = (await db.seasons.toArray()).filter((x) => !x.deleted);
  const games = (await db.games.toArray()).filter((g) => !g.deleted && g.seasonId === seasonId);
  const lastGame = games.map((g) => g.date).sort().pop();
  return lockState(s, { now, lastGame, newerSeasonExists: all.some((x) => x.name > s.name) });
}

export function useSeasonLock(season?: Season): LockState {
  return useLQ(async () => (season ? getLockState(season.id) : { locked: false }), [season?.id, season?.locked, season?.updated]) ?? { locked: false };
}

/** Is this team's roster in this season frozen against online sync? */
export async function isRosterLocked(teamId: string, seasonId: string): Promise<LockState & { effective: boolean }> {
  const st = await getLockState(seasonId);
  const ts = await getTeamSeason(teamId, seasonId);
  return { ...st, effective: rosterLocked(st, ts?.locked) };
}

export async function setSeasonLock(id: string, locked: boolean | undefined) {
  const s = await db.seasons.get(id);
  if (s) await db.seasons.put({ ...s, locked, updated: Date.now() });
}

/** A fresh install that had team rosters before seasons existed: attach them to the first season created. */
export async function adoptLegacyRosters(seasonId: string) {
  if ((await db.teamSeasons.count()) > 0) return;
  const teams = (await db.teams.toArray()).filter((t) => !t.deleted);
  const plan = planTeamSeasons(teams, [], await db.seasons.toArray(), seasonId);
  if (plan.length) await db.teamSeasons.bulkPut(plan);
}

export type { Team };

/** Freeze / unfreeze one team's roster in one season against online sync (overrides the season's own state). */
export async function setRosterLock(teamId: string, seasonId: string, locked: boolean | undefined) {
  const ts = await ensureTeamSeason(teamId, seasonId);
  await db.teamSeasons.put({ ...ts, locked, updated: Date.now() });
}

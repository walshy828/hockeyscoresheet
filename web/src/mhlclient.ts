import type { ExtPlayer, ExtTeam } from '../../shared/src/mhl.ts';
import type { OnlineStat, Player, Season, StaffMember, Team, TeamSeason } from '../../shared/src/types.ts';
import { gradYearFromText } from '../../shared/src/grade.ts';
import { lockReasonText, rosterLocked, seasonKey } from '../../shared/src/seasonlock.ts';
import { db } from './db.ts';
import { ensureTeamSeason, getLockState, saveTeamSeason } from './seasons.ts';
import { uid } from './ids.ts';
import { toLogo } from './image.ts';

export const DEFAULT_COLOR = '#d6322e';

export const get = async <T,>(path: string): Promise<T> => {
  const r = await fetch(path);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
  return r.json();
};

export const loadExt = async (ref: string) => (await get<{ team: ExtTeam }>(`/api/ext/team/${ref}`)).team;

/** Fetch an online logo through the server (CORS) and shrink it. Never throws: a missing logo isn't an error. */
export async function fetchLogo(url?: string): Promise<string | undefined> {
  if (!url) return undefined;
  try { return await toLogo((await get<{ dataUrl: string }>(`/api/logo/fetch?url=${encodeURIComponent(url)}`)).dataUrl); } catch { return undefined; }
}

/** Merge online players into the team roster by jersey number; existing ids are kept so past games stay linked. */
type OnlinePlayer = Pick<ExtPlayer, 'number' | 'name' | 'pos'> & { captain?: 'C' | 'A'; year?: string; gradYear?: number; link?: string };
/**
 * Class year is fill-only: online "SR" becomes a graduation year for `season` when the player has none, and never
 * overwrites one you typed. `byNumber` lets the caller attach online stats to the merged player ids.
 */
export function mergeRoster(mine: Player[], online: OnlinePlayer[], season = '') {
  const out = mine.map((p) => ({ ...p }));
  let added = 0, updated = 0;
  const byNumber = new Map<string, string>();
  for (const o of online) {
    const gradYear = o.gradYear ?? (season ? gradYearFromText(o.year, season) : undefined);
    const cur = o.number ? out.find((p) => p.number === o.number) : undefined;
    if (!cur) { const id = uid(); out.push({ id, number: o.number, name: o.name, pos: o.pos, captain: o.captain, gradYear, link: o.link }); if (o.number) byNumber.set(o.number, id); added++; continue; }
    if (o.number) byNumber.set(o.number, cur.id);
    let changed = false;
    if (cur.name !== o.name || (cur.pos !== o.pos && cur.pos === 'F')) { cur.name = o.name || cur.name; if (cur.pos === 'F') cur.pos = o.pos; changed = true; }
    if (gradYear && !cur.gradYear) { cur.gradYear = gradYear; changed = true; }
    if (o.link && cur.link !== o.link) cur.link = o.link;
    if (changed) updated++;
  }
  return { players: out, added, updated, byNumber };
}

/** Online season totals keyed by the merged player's id. */
export function statsFor(online: ExtPlayer[], byNumber: Map<string, string>, at = Date.now()): Record<string, OnlineStat> {
  const out: Record<string, OnlineStat> = {};
  for (const o of online) {
    const id = byNumber.get(o.number);
    if (id && [o.gp, o.g, o.a, o.pts, o.pim].some((v) => typeof v === 'number')) out[id] = { gp: o.gp, g: o.g, a: o.a, pts: o.pts, pim: o.pim, at };
  }
  return out;
}

export function mergeStaff(mine: StaffMember[] = [], incoming: Array<Omit<StaffMember, 'id'>>): StaffMember[] {
  const out = [...mine];
  for (const s of incoming) {
    const cur = out.find((x) => x.name.trim().toLowerCase() === s.name.trim().toLowerCase());
    if (cur) Object.assign(cur, { role: s.role || cur.role, email: s.email ?? cur.email, phone: s.phone ?? cur.phone });
    else out.push({ id: uid(), ...s });
  }
  return out;
}

export class LockedError extends Error {
  season: string;
  constructor(season: string, why: string) { super(`${season} is locked${why ? ` (${why})` : ''}, so online sync won't change it.`); this.season = season; }
}

/** The online id for this team in this season: the roster's own, else the program's season map. */
export const refFor = (team: Team, season: Season, ts?: TeamSeason) => ts?.ref ?? (seasonKey(season.name) ? team.source?.refs[seasonKey(season.name)!] : undefined);

/** Record an online program on a team: remember every season's id so each year can be synced on its own. */
export function linkProgram(team: Team, ext: ExtTeam): Team {
  const refs = { ...(team.source?.refs ?? {}) };
  for (const s of ext.seasons) refs[s.season] = s.ref;
  if (ext.season) refs[ext.season] = ext.ref;
  return { ...team, source: { provider: 'myhockeylive', name: ext.name.replace(/\s*\d{4}-\d{2}\s*$/, ''), refs } };
}

/**
 * Sync one team's roster, coaches and online record for ONE season from its online page.
 *  - Refuses (LockedError) when that season / roster is locked, unless `override`. This is the single choke point
 *    for online writes, so nothing else can touch a frozen season.
 *  - Never touches any other season, and never touches scored games (they keep their own roster copy).
 *  - Logo and colours belong to the program, so only the newest season may change them; older seasons only fill gaps.
 */
export async function syncTeamSeason(team: Team, season: Season, opts: { ref?: string; override?: boolean; ext?: ExtTeam } = {}) {
  const lock = await getLockState(season.id);
  const cur = await ensureTeamSeason(team.id, season.id);
  if (!opts.override && rosterLocked(lock, cur.locked)) throw new LockedError(season.name, lockReasonText(lock.reason));
  const ref = opts.ref ?? refFor(team, season, cur);
  if (!ref) throw new Error(`No online page is known for ${season.name}.`);
  const ext = opts.ext ?? (await loadExt(ref));
  const key = seasonKey(season.name);
  if (key && ext.season && ext.season !== key) throw new Error(`That page is for ${ext.season}, not ${key}.`);

  const roster = mergeRoster(cur.players, ext.players, season.name);
  const newest = !(await db.seasons.toArray()).some((x) => !x.deleted && x.name > season.name);
  let next = linkProgram(team, ext);
  if (!next.logo || newest) next = { ...next, logo: (await fetchLogo(ext.logo)) ?? next.logo };
  if (newest && ext.color && next.color === DEFAULT_COLOR) next = { ...next, color: ext.color };
  if (!next.name.trim()) next = { ...next, name: ext.name.replace(/\s*\d{4}-\d{2}\s*$/, '') };
  const ts: TeamSeason = { ...cur, players: roster.players, staff: mergeStaff(cur.staff, ext.staff), record: ext.record ? { ...ext.record, at: Date.now() } : cur.record, stats: { ...cur.stats, ...statsFor(ext.players, roster.byNumber) }, ref, syncedAt: Date.now() };
  await saveTeamSeason(ts);
  await db.teams.put({ ...next, updated: Date.now() });
  return { team: next, ts, added: roster.added, updated: roster.updated, ext };
}

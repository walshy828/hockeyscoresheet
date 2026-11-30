import Dexie, { type Table, type Transaction } from 'dexie';
import type { Game, GameEvent, Season, Team, TeamSeason } from '../../shared/src/types.ts';
import { planTeamSeasons, upgradeSource } from '../../shared/src/teamseasons.ts';
import { setDataOpener } from './auth.ts';
import { uid } from './ids.ts';

/**
 * Each signed-in person has their own local database per organization (`hs:<user>:<org>`), so a shared rink
 * tablet can switch people without mixing data, and nobody's unsynced work is lost by signing out.
 *
 * Synced documents (seasons, teams, rosters, games) carry two local fields:
 *  - `dirty` 1 = changed here, waiting to upload. Set automatically on every local write (see hooks below).
 *  - `rev`   the server revision this copy is based on (for merging).
 */
export interface LocalMeta { dirty?: 0 | 1; rev?: number }
export type LocalEvent = GameEvent & { synced: 0 | 1 };
export type LocalGame = Game & LocalMeta;
export interface Blob { id: string; gameId: string; mime: string; data: Blob_; synced: 0 | 1 }
type Blob_ = globalThis.Blob;
/** Scorekeeper's scratch pad: quick captures to be filed into the scoresheet later. Local to this device. */
export interface ScratchItem {
  id: string; gameId: string; kind: 'text' | 'voice' | 'draw';
  text?: string; blob?: Blob_; period: number; clock: number; created: number;
}
export interface Kv { key: string; value: unknown }
/** A change the server refused (e.g. your role can't delete). Kept so nothing is lost silently. */
export interface Rejected { id: string; kind: string; docId: string; error: string; doc: unknown; at: number }

export const SYNCED_TABLES = ['seasons', 'teams', 'teamSeasons', 'games'] as const;

/** Transactions writing what came from the server: their writes don't count as local changes. */
const remoteTx = new WeakSet<Transaction>();
export function asRemote<T>(d: AppDb, tables: string[], fn: () => Promise<T>): Promise<T> {
  return d.transaction('rw', tables, async () => {
    remoteTx.add(Dexie.currentTransaction);
    return fn();
  });
}

export class AppDb extends Dexie {
  games!: Table<LocalGame, string>;
  events!: Table<LocalEvent, string>;
  teams!: Table<Team & LocalMeta, string>;
  blobs!: Table<Blob, string>;
  scratch!: Table<ScratchItem, string>;
  kv!: Table<Kv, string>;
  seasons!: Table<Season & LocalMeta, string>;
  teamSeasons!: Table<TeamSeason & LocalMeta, string>;
  rejected!: Table<Rejected, string>;
  constructor(name: string) {
    super(name);
    this.version(1).stores({
      games: 'id, updated, dirty, seasonId',
      events: 'id, gameId, synced, [gameId+wall]',
      teams: 'id, updated, dirty',
      blobs: 'id, gameId, synced',
      scratch: 'id, gameId, created',
      kv: 'key',
      seasons: 'id, updated, dirty',
      teamSeasons: 'id, seasonId, teamId, dirty',
      rejected: 'id, at',
    });
    for (const t of SYNCED_TABLES) {
      const table = this.table(t);
      table.hook('creating', (_k, obj, tx) => { if (!remoteTx.has(tx)) obj.dirty = 1; });
      table.hook('updating', (_mods, _k, _obj, tx) => (remoteTx.has(tx) ? undefined : { dirty: 1 }));
    }
  }
}

/** The current person's data. Reassigned on sign-in / org switch (ES module live binding). */
export let db = new AppDb('hs:none');
export let dbKey = '';
const listeners = new Set<() => void>();
export const onDbChange = (f: () => void) => { listeners.add(f); return () => listeners.delete(f); };

async function openData(userId: string, orgId: string | null) {
  const key = userId && orgId ? `${userId}:${orgId}` : '';
  if (key === dbKey) return;
  db = new AppDb(key ? `hs:${key}` : 'hs:none');
  dbKey = key;
  if (key) await db.open();
  listeners.forEach((f) => f());
  kick();
}
setDataOpener(openData);

/** The pre-accounts database held test data only: removed once. */
export async function dropLegacyData() {
  if (localStorage.getItem('hs:legacyDropped')) return;
  try { await Dexie.delete('hockeyscoresheet'); } catch { /* not there */ }
  localStorage.setItem('hs:legacyDropped', '1');
}

export async function kvGet<T>(key: string, fallback: T): Promise<T> {
  const r = await db.kv.get(key);
  return (r ? (r.value as T) : fallback);
}
export const kvSet = (key: string, value: unknown) => db.kv.put({ key, value });

/** This device (for scorer leases and event attribution). Shared by everyone who signs in here. */
export async function deviceId(): Promise<string> {
  let id = localStorage.getItem('hs:deviceId');
  if (!id) { id = uid(); localStorage.setItem('hs:deviceId', id); }
  return id;
}

export async function saveGame(g: Game) {
  await db.games.put({ ...g, updated: Date.now() } as LocalGame);
  kick();
}

export async function addEvent(e: GameEvent) {
  await db.events.add({ ...e, synced: 0 }); // write-ahead: persisted before UI reflects it
  kick();
}

export async function addEvents(es: GameEvent[]) {
  await db.events.bulkAdd(es.map((e) => ({ ...e, synced: 0 as const })));
  kick();
}

// late-bound to avoid circular import
let kickFn: () => void = () => {};
export const setKick = (f: () => void) => { kickFn = f; };
const kick = () => kickFn();

const strip = <T extends object>(x: T) => { const { dirty: _d, rev: _r, ...rest } = x as T & LocalMeta; return rest; };

/** Everything in this organization on this device, for backup. */
export async function exportAll() {
  const [games, events, teams, seasons, teamSeasons] = await Promise.all([db.games.toArray(), db.events.toArray(), db.teams.toArray(), db.seasons.toArray(), db.teamSeasons.toArray()]);
  return {
    app: 'hockeyscoresheet', version: 4, exported: new Date().toISOString(),
    games: games.map(strip), events: events.map(({ synced: _s, ...e }) => e), teams: teams.map(strip), seasons: seasons.map(strip), teamSeasons: teamSeasons.map(strip),
  };
}

/** Merge a backup into this organization. Newer copies win; everything restored is uploaded. */
export async function importAll(data: any) {
  if (data?.app !== 'hockeyscoresheet') throw new Error('Not a scoresheet backup file');
  await db.transaction('rw', [db.games, db.events, db.teams, db.seasons, db.teamSeasons], async () => {
    for (const se of data.seasons ?? []) {
      const cur = await db.seasons.get(se.id);
      if (!cur || se.updated > cur.updated) await db.seasons.put({ ...se, rev: cur?.rev });
    }
    for (const g of data.games ?? []) {
      const cur = await db.games.get(g.id);
      if (!cur || g.updated > cur.updated) await db.games.put({ ...g, rev: cur?.rev });
    }
    for (const t of data.teams ?? []) {
      const cur = await db.teams.get(t.id);
      if (!cur || t.updated > cur.updated) await db.teams.put({ ...t, source: upgradeSource(t), rev: cur?.rev });
    }
    // per-season rosters; a pre-seasons backup carries rosters on the teams, so split them out
    const rosters: TeamSeason[] = data.teamSeasons ?? planTeamSeasons(data.teams ?? [], data.games ?? [], data.seasons ?? [], [...(data.seasons ?? [])].sort((a: Season, b: Season) => b.name.localeCompare(a.name))[0]?.id);
    for (const r of rosters) {
      const cur = await db.teamSeasons.get(r.id);
      if (!cur || r.updated > cur.updated) await db.teamSeasons.put({ ...r, rev: cur?.rev });
    }
    const have = new Set(await db.events.toCollection().primaryKeys());
    await db.events.bulkAdd((data.events ?? []).filter((e: GameEvent) => !have.has(e.id)).map((e: GameEvent) => ({ ...e, synced: 0 })));
  });
  kick();
}

/** Soft delete: the tombstone syncs, so share links stop working; events are kept and it can be restored. */
export async function deleteGame(id: string) {
  const g = await db.games.get(id);
  if (!g) return;
  await db.games.put({ ...g, deleted: true, updated: Date.now() });
  kick();
}

export async function restoreGame(id: string) {
  const g = await db.games.get(id);
  if (g) { await db.games.put({ ...g, deleted: false, updated: Date.now() }); kick(); }
}

export { uid };

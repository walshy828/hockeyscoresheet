/**
 * Outbox + pull for the signed-in person's current organization.
 *
 * Push: every local change (documents marked `dirty`, events with `synced: 0`, voice notes) goes to
 * /api/sync/push with the server revision it was based on. The server merges, checks the person's role and
 * answers per item. Accepted items are marked synced; refused ones are restored from the server copy and kept in
 * the "Not synced" list (`db.rejected`) so nothing disappears silently.
 * Pull: /api/sync/pull returns everything changed since our cursor (scoped to what the role may see).
 *
 * Runs on start, on reconnect, when the app comes to the foreground, every 15s (every 4s while a live game is
 * open), and shortly after each local write. Failures back off.
 */
import { useSyncExternalStore } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { asRemote, db, deviceId, onDbChange, setKick, type AppDb, type LocalEvent, type Rejected } from './db.ts';
import { api, canNow, getAuth, onAuthChange, OfflineError, ApiError, refreshMe } from './auth.ts';
import type { DocKind, PullResult, PushResult } from '../../shared/src/syncproto.ts';
import type { GameEvent } from '../../shared/src/types.ts';

export interface SyncStatus { online: boolean; syncing: boolean; pending: number; lastOk: number; error?: string; rejected: number }
let status: SyncStatus = { online: typeof navigator === 'undefined' ? true : navigator.onLine, syncing: false, pending: 0, lastOk: 0, rejected: 0 };
const subs = new Set<() => void>();
const set = (p: Partial<SyncStatus>) => { status = { ...status, ...p }; subs.forEach((f) => f()); };
export const useSyncStatus = (): SyncStatus => {
  const s = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => status);
  const pending = useLiveQuery(() => pendingCount(), [db], 0); // reactive: reflects every local write immediately
  const rejected = useLiveQuery(() => db.rejected.count(), [db], 0);
  return { ...s, pending, rejected };
};

const TABLE: Record<DocKind, 'seasons' | 'teams' | 'teamSeasons' | 'games'> = { season: 'seasons', team: 'teams', teamSeason: 'teamSeasons', game: 'games' };
const KINDS = Object.keys(TABLE) as DocKind[];

let activeGame: string | undefined;
export const setActiveGame = (id?: string) => { activeGame = id; kick(); };

let timer: ReturnType<typeof setTimeout> | undefined;
let again = false;
let failures = 0;

export function kick() {
  if (timer) return;
  timer = setTimeout(() => { timer = undefined; void syncNow(); }, 300);
}

export async function pendingCount(d: AppDb = db) {
  if (!d.isOpen() && d.name === 'hs:none') return 0;
  const counts = await Promise.all([
    d.events.where('synced').equals(0).count(),
    d.blobs.where('synced').equals(0).count(),
    ...KINDS.map((k) => d.table(TABLE[k]).where('dirty').equals(1).count()),
  ]);
  return counts.reduce((a, b) => a + b, 0);
}

const stripLocal = (o: Record<string, any>) => { const { dirty: _d, rev: _r, cursor: _c, ...rest } = o; return rest; };
const cursorKey = 'sync:cursor', accessKey = 'sync:access';

/** Upload local changes. */
async function push(d: AppDb, orgId: string) {
  const docs: Array<{ kind: DocKind; id: string; baseRev: number; doc: Record<string, any>; updated: number }> = [];
  for (const kind of KINDS) {
    for (const x of await d.table(TABLE[kind]).where('dirty').equals(1).limit(200).toArray()) {
      docs.push({ kind, id: x.id, baseRev: x.rev ?? 0, doc: stripLocal(x), updated: x.updated });
    }
  }
  const events: LocalEvent[] = await d.events.where('synced').equals(0).limit(2000).toArray();
  if (!docs.length && !events.length) return;
  // a viewer (read-only) has nothing it may upload: park it so it can be exported, rather than retrying forever
  const res = await api<PushResult>('POST', '/api/sync/push', {
    orgId, deviceId: await deviceId(),
    docs: docs.map(({ updated: _u, ...p }) => p),
    events: events.map(({ synced: _s, ...e }) => e),
  });
  await asRemote(d, ['seasons', 'teams', 'teamSeasons', 'games', 'events', 'rejected'], async () => {
    for (const r of res.docs) {
      const table = d.table(TABLE[r.kind]);
      const sent = docs.find((x) => x.kind === r.kind && x.id === r.id)!;
      const cur = await table.get(r.id);
      const untouched = cur && cur.updated === sent.updated; // not edited again while we were uploading
      if (!r.ok) {
        await d.rejected.put({ id: `${r.kind}:${r.id}:${Date.now()}`, kind: r.kind, docId: r.id, error: r.error ?? 'refused', doc: sent.doc, at: Date.now() } satisfies Rejected);
        if (r.doc) await table.put({ ...r.doc, rev: r.rev, dirty: 0 });
        else if (untouched) await table.update(r.id, { dirty: 0 });
        continue;
      }
      if (!cur) continue;
      if (untouched) await table.put({ ...(r.doc ?? cur), rev: r.rev, dirty: 0 });
      else await table.update(r.id, { rev: r.rev, dirty: 1 }); // newer local edit: send again, based on the new rev
    }
    if (res.events.ok.length) await d.events.bulkUpdate(res.events.ok.map((id) => ({ key: id, changes: { synced: 1 as const } })));
    for (const x of res.events.rejected) {
      const e = events.find((y) => y.id === x.id);
      if (!e) continue;
      await d.rejected.put({ id: `event:${x.id}`, kind: 'event', docId: x.id, error: x.error, doc: e, at: Date.now() });
      await d.events.update(x.id, { synced: 1 }); // parked in "Not synced"; it stays in the local game
    }
  });
  const conflicted = res.docs.filter((r) => r.conflicts?.length);
  if (conflicted.length) set({ error: `Merged with someone else's changes (${conflicted.length}). See Organization → Conflicts.` });
  if (docs.length >= 200 * KINDS.length || events.length >= 2000) again = true;
}

async function pushBlobs(d: AppDb, orgId: string) {
  if (!canNow('game.score')) return;
  for (const b of await d.blobs.where('synced').equals(0).toArray()) {
    const r = await fetch(`/api/audio/${b.id}?org=${encodeURIComponent(orgId)}&game=${encodeURIComponent(b.gameId)}`, { method: 'PUT', headers: { 'Content-Type': b.mime || 'audio/webm' }, body: b.data });
    if (r.ok) await d.blobs.update(b.id, { synced: 1 });
  }
}

/** Download what changed since our cursor. Local unsynced edits are never overwritten. */
async function pull(d: AppDb, orgId: string) {
  for (let page = 0; page < 50; page++) {
    const since = ((await d.kv.get(cursorKey))?.value as number) ?? 0;
    const access = ((await d.kv.get(accessKey))?.value as string) ?? '';
    const r = await api<PullResult>('GET', `/api/sync/pull?org=${encodeURIComponent(orgId)}&since=${since}&access=${access}`);
    await asRemote(d, ['seasons', 'teams', 'teamSeasons', 'games', 'events', 'kv'], async () => {
      if (r.reset && getAuth().status === 'signedIn') {
        // what this person may see changed: drop server copies we no longer get (keep anything unsynced)
        for (const kind of KINDS) await d.table(TABLE[kind]).where('dirty').notEqual(1).delete();
        await d.events.where('synced').equals(1).delete();
      }
      for (const x of r.docs) {
        const table = d.table(TABLE[x.kind]);
        const cur = await table.get(x.id);
        if (cur?.dirty) continue; // ours is pending: the server merges it on push and sends back the result
        if (cur && (cur.rev ?? 0) >= x.rev) continue;
        await table.put({ ...x.doc, rev: x.rev, dirty: 0 });
      }
      if (r.events.length) {
        const have = new Set(await d.events.where('id').anyOf(r.events.map((e) => e.id)).primaryKeys());
        const fresh = r.events.filter((e) => !have.has(e.id)).map(({ recv: _r, ...e }: GameEvent) => ({ ...e, synced: 1 as const }));
        if (fresh.length) await d.events.bulkAdd(fresh);
      }
      await d.kv.put({ key: cursorKey, value: r.cursor });
      await d.kv.put({ key: accessKey, value: r.access });
    });
    if (!r.more) break;
  }
}

export async function syncNow(): Promise<void> {
  const a = getAuth();
  if (a.status !== 'signedIn' || !a.org) return;
  if (status.syncing) { again = true; return; }
  const d = db;
  const orgId = a.org.orgId;
  set({ syncing: true });
  try {
    // offline sign-in: confirm the session belongs to this person before sending anything
    if (!a.sessionOk || a.offline) {
      const me = await refreshMe();
      const now = getAuth();
      if (!me || now.status !== 'signedIn' || !now.sessionOk) {
        set({ online: !(now.status === 'signedIn' && now.offline), error: now.status === 'signedIn' && !now.offline ? 'Sign in again to sync. Your changes are saved on this device.' : undefined });
        return;
      }
    }
    if (d !== db) return; // switched person/org meanwhile
    await push(d, orgId);
    await pushBlobs(d, orgId);
    await pull(d, orgId);
    failures = 0;
    set({ online: true, lastOk: Date.now(), error: status.error?.startsWith('Merged') ? status.error : undefined });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) { set({ online: true, error: 'Sign in again to sync. Your changes are saved on this device.' }); return; }
    if (e instanceof ApiError && e.status === 403) { await refreshMe(); set({ online: true, error: e.message }); return; }
    failures++;
    set({ online: !(e instanceof OfflineError), error: e instanceof OfflineError ? undefined : (e as Error).message });
    timer = setTimeout(() => { timer = undefined; void syncNow(); }, Math.min(60_000, 2000 * 2 ** Math.min(failures, 5)));
  } finally {
    set({ syncing: false, pending: await pendingCount().catch(() => 0) });
    if (again) { again = false; kick(); }
  }
}

let started = false;
export function startSync() {
  if (started) return;
  started = true;
  setKick(kick);
  onDbChange(() => { set({ error: undefined }); kick(); });
  // signing in (or a session coming back) uploads whatever was saved while signed out / offline
  let wasReady = false;
  onAuthChange(() => {
    const a = getAuth();
    const ready = a.status === 'signedIn' && a.sessionOk && !a.offline;
    if (ready && !wasReady) { set({ error: undefined }); kick(); }
    wasReady = ready;
  });
  window.addEventListener('online', () => { set({ online: true }); void refreshMe().then(() => syncNow()); });
  window.addEventListener('offline', () => set({ online: false }));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void syncNow(); });
  let tick = 0;
  setInterval(() => { tick++; if (activeGame || tick % 4 === 0) void syncNow(); }, 4_000);
  void navigator.storage?.persist?.(); // ask the browser not to evict our database
}

/** Everything not uploaded yet in this organization (shown before signing out). */
export const unsyncedCount = () => pendingCount();

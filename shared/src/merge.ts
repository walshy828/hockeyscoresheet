/**
 * Three-way merge of a synced document (season, team, roster, game).
 *
 * `base` is the server revision the client last saw, `server` is the current server copy and `client`
 * is what the device pushes. Merged field by field (top-level keys):
 *  - only the client changed it  -> take the client's value
 *  - only the server changed it  -> keep the server's value
 *  - both changed it differently -> the newer `updated` wins; the loser is reported as a conflict so it can be
 *    reviewed and restored. Nothing is thrown away.
 */
export interface FieldConflict { field: string; won: unknown; lost: unknown; winner: 'client' | 'server' }
export interface MergeResult<T> { doc: T; conflicts: FieldConflict[] }

/** Fields that never conflict: bookkeeping. */
const META = new Set(['updated', 'rev', 'dirty', 'cursor']);

export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return false;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  return stable(a) === stable(b);
}

function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
}

type Doc = Record<string, unknown> & { updated?: number };

export function mergeDoc<T extends Doc>(base: T | undefined, server: T, client: T): MergeResult<T> {
  const out: Doc = { ...server };
  const conflicts: FieldConflict[] = [];
  const clientNewer = (client.updated ?? 0) >= (server.updated ?? 0);
  const keys = new Set([...Object.keys(server), ...Object.keys(client), ...Object.keys(base ?? {})]);
  for (const k of keys) {
    if (META.has(k)) continue;
    const b = base?.[k], s = server[k], c = client[k];
    if (same(c, s)) continue;
    const clientChanged = !base || !same(c, b);
    const serverChanged = base ? !same(s, b) : true;
    if (clientChanged && !serverChanged) { setField(out, k, c); continue; }
    if (!clientChanged) continue; // server's change stands
    // both changed
    if (clientNewer) { setField(out, k, c); conflicts.push({ field: k, won: c, lost: s, winner: 'client' }); }
    else conflicts.push({ field: k, won: s, lost: c, winner: 'server' });
  }
  out.updated = Math.max(server.updated ?? 0, client.updated ?? 0);
  return { doc: out as T, conflicts };
}

function setField(o: Doc, k: string, v: unknown) {
  if (v === undefined) delete o[k]; else o[k] = v;
}

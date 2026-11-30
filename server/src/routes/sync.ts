import type { FastifyInstance } from 'fastify';
import { HttpError, audit, newId, randomToken, requireOrg, requireUser, roleIn, sha256, type Ctx } from '../auth.ts';
import { can, viewerSettings, type Role } from '../../../shared/src/permissions.ts';
import { mergeDoc, same } from '../../../shared/src/merge.ts';
import { publicEvents, publicGame, viewerEvents, viewerGame, viewerTeamSeason } from '../../../shared/src/trim.ts';
import { DOC_KINDS, type DocKind, type DocResult, type PullDoc, type PushBody, type PushDoc } from '../../../shared/src/syncproto.ts';
import type { Game, GameEvent, TeamSeason } from '../../../shared/src/types.ts';
import type { Sql } from '../pg.ts';

const EVENT_TYPES = new Set(['clock', 'goal', 'shot', 'faceoff', 'penalty', 'shift', 'goalie', 'timeout', 'note', 'penaltyEnd', 'void', 'edit']);
const LOCAL_FIELDS = ['dirty', 'rev', 'cursor', 'orgId'];
const LEASE_MS = 60_000;
const DOC_LIMIT = 1000, EVENT_LIMIT = 5000;

export function validEvent(e: any): e is GameEvent {
  return e && typeof e.id === 'string' && e.id.length > 8 && e.id.length < 80 && typeof e.gameId === 'string'
    && EVENT_TYPES.has(e.type) && Number.isFinite(e.period) && Number.isFinite(e.clock)
    && Number.isFinite(e.wall) && e.data && typeof e.data === 'object';
}

const clean = (doc: Record<string, any>) => {
  const o = { ...doc };
  for (const k of LOCAL_FIELDS) delete o[k];
  delete o.recv;
  return o;
};

/** Live updates for public share links, by game id. */
export class Hub {
  private l = new Map<string, Set<(m: unknown) => void>>();
  on(gameId: string, f: (m: unknown) => void) {
    let s = this.l.get(gameId);
    if (!s) this.l.set(gameId, (s = new Set()));
    s.add(f);
    return () => { s!.delete(f); if (!s!.size) this.l.delete(gameId); };
  }
  has(gameId: string) { return this.l.has(gameId); }
  emit(gameId: string, m: unknown) { this.l.get(gameId)?.forEach((f) => f(m)); }
}

/** Which seasons a player / family member may see in an org. */
async function viewerScope(sql: Sql, userId: string, orgId: string) {
  const [org] = await sql`SELECT settings FROM orgs WHERE id = ${orgId}`;
  const settings = viewerSettings(org?.settings);
  const rows = await sql`
    SELECT a.season_id, d.doc->>'name' AS name FROM season_access a
    LEFT JOIN docs d ON d.kind = 'season' AND d.id = a.season_id
    WHERE a.org_id = ${orgId} AND a.user_id = ${userId} AND a.active`;
  let seasons = rows.map((r) => ({ id: r.season_id as string, name: (r.name as string) ?? '' }));
  if (!settings.pastSeasons && seasons.length > 1) seasons = [seasons.sort((a, b) => b.name.localeCompare(a.name))[0]];
  return { seasons: new Set(seasons.map((s) => s.id)), settings };
}

export function syncRoutes(app: FastifyInstance, ctx: Ctx, hub: Hub) {
  const { sql } = ctx;

  // ---------------- push ----------------
  app.post('/api/sync/push', async (req) => {
    const b = (req.body ?? {}) as Partial<PushBody>;
    const { user, role } = await requireOrg(ctx, req, b.orgId, 'view');
    const orgId = b.orgId!;
    const docs = Array.isArray(b.docs) ? b.docs.slice(0, 500) : [];
    const events = Array.isArray(b.events) ? b.events.slice(0, 5000) : [];
    const deviceId = String(b.deviceId ?? '').slice(0, 80);
    const docResults: DocResult[] = [];
    const evOk: string[] = [];
    const evRejected: Array<{ id: string; error: string }> = [];
    const publicNews = new Map<string, { game?: Game; events: GameEvent[] }>();
    const news = (gid: string) => { let n = publicNews.get(gid); if (!n) publicNews.set(gid, (n = { events: [] })); return n; };

    await sql.begin(async (tx) => {
      // one writer per org at a time: sequence numbers then commit in order, so a pull cursor never skips a change
      await tx`SELECT pg_advisory_xact_lock(hashtext(${orgId}))`;

      for (const p of docs) docResults.push(await pushDoc(tx as unknown as Sql, orgId, user.id, role, p, (g) => { news(g.id).game = g; }));

      if (events.length) {
        if (!can(role, 'game.score')) {
          for (const e of events) evRejected.push({ id: String((e as any)?.id), error: 'Your role cannot score games' });
        } else {
          const gameIds = [...new Set(events.map((e) => e?.gameId).filter((x) => typeof x === 'string'))];
          const owned = new Set((await tx`SELECT id FROM docs WHERE kind = 'game' AND org_id = ${orgId} AND id IN ${tx(gameIds.length ? gameIds : [''])}`).map((r) => r.id));
          const recv = Date.now();
          for (const e of events) {
            if (!validEvent(e)) { evRejected.push({ id: String((e as any)?.id), error: 'invalid event' }); continue; }
            if (!owned.has(e.gameId)) { evRejected.push({ id: e.id, error: 'unknown game' }); continue; }
            const json = clean(e as any);
            const r = await tx`INSERT INTO events (id, org_id, game_id, json, seq, recv, device_id, user_id)
              VALUES (${e.id}, ${orgId}, ${e.gameId}, ${tx.json(json as any)}, nextval('change_seq'), ${recv}, ${String(e.deviceId ?? deviceId).slice(0, 80)}, ${user.id})
              ON CONFLICT (id) DO NOTHING RETURNING id`;
            if (r.length) news(e.gameId).events.push({ ...(json as GameEvent), recv });
            else {
              const [ex] = await tx`SELECT org_id FROM events WHERE id = ${e.id}`;
              if (ex.org_id !== orgId) { evRejected.push({ id: e.id, error: 'conflict' }); continue; }
            }
            evOk.push(e.id);
          }
        }
      }
    });

    // live public viewers
    for (const [gid, n] of publicNews) {
      if (!hub.has(gid)) continue;
      const [d] = await sql`SELECT deleted FROM docs WHERE kind = 'game' AND id = ${gid}`;
      if (d?.deleted) { hub.emit(gid, { gone: true }); continue; }
      hub.emit(gid, { game: n.game ? publicGame(n.game) : undefined, events: publicEvents(n.events) });
    }
    return { docs: docResults, events: { ok: evOk, rejected: evRejected }, now: Date.now() };
  });

  // ---------------- pull ----------------
  app.get('/api/sync/pull', async (req) => {
    const q = req.query as { org?: string; since?: string; access?: string };
    const { user, role } = await requireOrg(ctx, req, q.org, 'view');
    const orgId = q.org!;
    let since = Math.max(0, Number(q.since) || 0);
    const scope = role === 'viewer' ? await viewerScope(sql, user.id, orgId) : null;
    const access = sha256(JSON.stringify([role, scope ? [...scope.seasons].sort() : null, scope?.settings ?? null])).slice(0, 16);
    const reset = !!q.access && q.access !== access;
    if (reset) since = 0;

    const docRows = await sql`SELECT kind, id, rev, seq, doc, deleted FROM docs WHERE org_id = ${orgId} AND seq > ${since} ORDER BY seq LIMIT ${DOC_LIMIT}`;
    const evRows = await sql`SELECT json, seq, recv FROM events WHERE org_id = ${orgId} AND seq > ${since} ORDER BY seq LIMIT ${EVENT_LIMIT}`;
    // a single cursor over both tables: stop at the earlier of the two pages when either is full
    const caps: number[] = [];
    if (docRows.length === DOC_LIMIT) caps.push(docRows[docRows.length - 1].seq);
    if (evRows.length === EVENT_LIMIT) caps.push(evRows[evRows.length - 1].seq);
    const cap = caps.length ? Math.min(...caps) : Infinity;
    const top = Math.max(since, ...docRows.map((r) => r.seq), ...evRows.map((r) => r.seq));
    const cursor = cap === Infinity ? top : cap;

    let outDocs: PullDoc[] = docRows.filter((r) => r.seq <= cursor).map((r) => ({ kind: r.kind, id: r.id, rev: r.rev, doc: r.doc, deleted: r.deleted }));
    let outEvents: GameEvent[] = evRows.filter((r) => r.seq <= cursor).map((r) => ({ ...r.json, recv: r.recv }));

    if (scope) {
      const S = scope.seasons;
      const games = new Set((await sql`SELECT id FROM docs WHERE kind = 'game' AND org_id = ${orgId} AND NOT deleted AND doc->>'seasonId' IN ${sql(S.size ? [...S] : [''])}`).map((r) => r.id));
      outDocs = outDocs.filter((d) => {
        if (d.kind === 'season') return S.has(d.id);
        if (d.kind === 'team') return true;
        return S.has(d.doc.seasonId);
      }).map((d) => d.kind === 'game' ? { ...d, doc: viewerGame(d.doc as Game) } : d.kind === 'teamSeason' ? { ...d, doc: viewerTeamSeason(d.doc as TeamSeason) } : d);
      outEvents = scope.settings.scores ? viewerEvents(outEvents.filter((e) => games.has(e.gameId))) : [];
    }
    return { docs: outDocs, events: outEvents, cursor, more: cap !== Infinity, access, reset, now: Date.now() };
  });

  // ---------------- voice notes ----------------
  app.put('/api/audio/:id', async (req) => {
    const q = req.query as { org?: string; game?: string };
    await requireOrg(ctx, req, q.org, 'game.score');
    const id = (req.params as any).id as string;
    if (!/^[\w-]{8,80}$/.test(id) || !Buffer.isBuffer(req.body)) throw new HttpError(400, 'bad request');
    const [g] = await sql`SELECT 1 FROM docs WHERE kind = 'game' AND id = ${q.game ?? ''} AND org_id = ${q.org!}`;
    if (!g) throw new HttpError(404, 'unknown game');
    await sql`INSERT INTO audio (id, org_id, game_id, mime, data) VALUES (${id}, ${q.org!}, ${q.game!}, ${String(req.headers['content-type'] ?? 'audio/webm').split(';')[0]}, ${req.body})
      ON CONFLICT (id) DO NOTHING`;
    return { ok: true };
  });

  app.get('/api/audio/:id', async (req, reply) => {
    const user = requireUser(req);
    const [a] = await sql`SELECT org_id, mime, data FROM audio WHERE id = ${(req.params as any).id}`;
    if (!a) throw new HttpError(404, 'not found');
    if (!can(await roleIn(ctx, user.id, a.org_id), 'view.private')) throw new HttpError(403, 'forbidden');
    return reply.header('Content-Type', a.mime).header('Cache-Control', 'private, max-age=31536000, immutable').send(Buffer.from(a.data));
  });

  // ---------------- scorer lease: one scoring device at a time ----------------
  app.post('/api/orgs/:org/games/:gid/lease', async (req) => {
    const { org: orgId, gid } = req.params as { org: string; gid: string };
    const { user } = await requireOrg(ctx, req, orgId, 'game.score');
    const b = (req.body ?? {}) as { deviceId?: string; take?: boolean; release?: boolean };
    const deviceId = String(b.deviceId ?? '').slice(0, 80);
    if (!deviceId) throw new HttpError(400, 'deviceId required');
    return sql.begin(async (tx) => {
      const [cur] = await tx`SELECT l.user_id, l.device_id, l.heartbeat, u.name, u.email FROM scorer_leases l JOIN users u ON u.id = l.user_id WHERE l.game_id = ${gid} FOR UPDATE`;
      const mine = cur && cur.device_id === deviceId && cur.user_id === user.id;
      if (b.release) {
        if (mine) await tx`DELETE FROM scorer_leases WHERE game_id = ${gid}`;
        return { ok: true, holder: null };
      }
      const live = cur && Date.now() - new Date(cur.heartbeat).getTime() < LEASE_MS;
      if (live && !mine && !b.take) return { ok: false, holder: { name: cur.name || cur.email, since: cur.heartbeat, sameUser: cur.user_id === user.id } };
      await tx`INSERT INTO scorer_leases (game_id, org_id, user_id, device_id, heartbeat) VALUES (${gid}, ${orgId}, ${user.id}, ${deviceId}, now())
        ON CONFLICT (game_id) DO UPDATE SET user_id = EXCLUDED.user_id, device_id = EXCLUDED.device_id, heartbeat = now()`;
      if (live && !mine) await audit({ sql: tx as any }, { orgId, userId: user.id, action: 'game.takeover', kind: 'game', target: gid, detail: { from: cur.email } });
      return { ok: true, holder: null };
    });
  });

  // ---------------- public share link ----------------
  app.get('/api/orgs/:org/games/:gid/public', async (req) => {
    const { org: orgId, gid } = req.params as { org: string; gid: string };
    await requireOrg(ctx, req, orgId, 'view.private');
    const [l] = await sql`SELECT token, enabled FROM public_links WHERE game_id = ${gid} AND org_id = ${orgId}`;
    return { enabled: !!l?.enabled, token: l?.enabled ? l.token : null };
  });

  app.post('/api/orgs/:org/games/:gid/public', async (req) => {
    const { org: orgId, gid } = req.params as { org: string; gid: string };
    const { user } = await requireOrg(ctx, req, orgId, 'game.share');
    const b = (req.body ?? {}) as { enabled?: boolean; regenerate?: boolean };
    const [g] = await sql`SELECT deleted FROM docs WHERE kind = 'game' AND id = ${gid} AND org_id = ${orgId}`;
    if (!g) throw new HttpError(404, 'This game has not synced yet. Connect and try again.');
    const [cur] = await sql`SELECT token, enabled FROM public_links WHERE game_id = ${gid}`;
    const enabled = b.enabled ?? cur?.enabled ?? false;
    const token = !cur || b.regenerate ? randomToken(32) : cur.token;
    await sql`INSERT INTO public_links (game_id, org_id, token, enabled) VALUES (${gid}, ${orgId}, ${token}, ${enabled})
      ON CONFLICT (game_id) DO UPDATE SET token = EXCLUDED.token, enabled = EXCLUDED.enabled`;
    if (cur && (!enabled || b.regenerate)) hub.emit(gid, { gone: true });
    await audit(ctx, { orgId, userId: user.id, action: b.regenerate ? 'share.regenerate' : enabled ? 'share.on' : 'share.off', kind: 'game', target: gid });
    return { enabled, token: enabled ? token : null };
  });

  // ---------------- field conflicts inbox ----------------
  app.get('/api/orgs/:org/conflicts', async (req) => {
    const orgId = (req.params as any).org;
    await requireOrg(ctx, req, orgId, 'game.merge');
    const conflicts = await sql`
      SELECT c.id, c.kind, c.doc_id, c.field, c.lost, c.won, c.at, lu.name AS lost_by, lu.email AS lost_by_email, wu.name AS won_by, wu.email AS won_by_email
      FROM conflicts c LEFT JOIN users lu ON lu.id = c.lost_by LEFT JOIN users wu ON wu.id = c.won_by
      WHERE c.org_id = ${orgId} AND c.resolved IS NULL ORDER BY c.at DESC LIMIT 200`;
    return { conflicts };
  });

  app.post('/api/orgs/:org/conflicts/:id/resolve', async (req) => {
    const { org: orgId, id } = req.params as { org: string; id: string };
    const { user } = await requireOrg(ctx, req, orgId, 'game.merge');
    await sql`UPDATE conflicts SET resolved = now(), resolved_by = ${user.id} WHERE id = ${id} AND org_id = ${orgId}`;
    return { ok: true };
  });

  async function pushDoc(tx: Sql, orgId: string, userId: string, role: Role, p: PushDoc, onGame: (g: Game) => void): Promise<DocResult> {
    const kind = p?.kind as DocKind, id = p?.id;
    const base = { kind, id, ok: false } as DocResult;
    if (!DOC_KINDS.includes(kind) || typeof id !== 'string' || !id || id.length > 120 || !p.doc || typeof p.doc !== 'object' || p.doc.id !== id) return { ...base, error: 'invalid document' };
    if (!can(role, 'doc.edit')) return { ...base, error: 'Your role is read-only' };
    const client = clean(p.doc);
    const [row] = await tx`SELECT org_id, rev, doc, deleted FROM docs WHERE kind = ${kind} AND id = ${id} FOR UPDATE`;
    if (row && row.org_id !== orgId) return { ...base, error: 'conflict' };

    if (!row) {
      if (!can(role, 'doc.create')) return { ...base, error: 'Your role cannot create this' };
      if (client.deleted && !can(role, 'doc.delete')) return { ...base, error: 'Only coaches and Team Admins can delete' };
      await tx`INSERT INTO docs (org_id, kind, id, rev, seq, doc, deleted, updated_by) VALUES (${orgId}, ${kind}, ${id}, 1, nextval('change_seq'), ${tx.json(client as any)}, ${!!client.deleted}, ${userId})`;
      await tx`INSERT INTO doc_history (kind, id, rev, doc, updated_by) VALUES (${kind}, ${id}, 1, ${tx.json(client as any)}, ${userId})`;
      await audit({ sql: tx }, { orgId, userId, action: 'create', kind, target: id, detail: label(kind, client) });
      if (kind === 'game') onGame(client as Game);
      return { kind, id, ok: true, rev: 1 };
    }

    const server = row.doc as Record<string, any>;
    let merged = client;
    let conflicts: ReturnType<typeof mergeDoc>['conflicts'] = [];
    if (p.baseRev !== row.rev) {
      const [h] = p.baseRev ? await tx`SELECT doc FROM doc_history WHERE kind = ${kind} AND id = ${id} AND rev = ${p.baseRev}` : [];
      ({ doc: merged, conflicts } = mergeDoc(h?.doc, server, client));
    }
    const wasDeleted = !!server.deleted, nowDeleted = !!merged.deleted;
    if (wasDeleted !== nowDeleted && !can(role, 'doc.delete')) {
      return { ...base, rev: row.rev, doc: server, deleted: row.deleted, error: wasDeleted ? 'Only coaches and Team Admins can restore' : 'Only coaches and Team Admins can delete' };
    }
    if (conflicts.length) {
      const [prev] = await tx`SELECT updated_by FROM doc_history WHERE kind = ${kind} AND id = ${id} AND rev = ${row.rev}`;
      for (const c of conflicts) {
        await tx`INSERT INTO conflicts (id, org_id, kind, doc_id, field, lost, won, lost_by, won_by)
          VALUES (${newId()}, ${orgId}, ${kind}, ${id}, ${c.field}, ${tx.json((c.lost ?? null) as any)}, ${tx.json((c.won ?? null) as any)},
            ${c.winner === 'client' ? prev?.updated_by ?? null : userId}, ${c.winner === 'client' ? userId : prev?.updated_by ?? null})`;
      }
    }
    const conflictFields = conflicts.length ? { conflicts: conflicts.map((c) => c.field) } : {};
    if (same(merged, server)) return { kind, id, ok: true, rev: row.rev, ...(same(merged, client) ? {} : { doc: server }), ...conflictFields };

    const rev = row.rev + 1;
    await tx`UPDATE docs SET rev = ${rev}, seq = nextval('change_seq'), doc = ${tx.json(merged as any)}, deleted = ${nowDeleted}, updated_by = ${userId}, updated_at = now()
      WHERE kind = ${kind} AND id = ${id}`;
    await tx`INSERT INTO doc_history (kind, id, rev, doc, updated_by) VALUES (${kind}, ${id}, ${rev}, ${tx.json(merged as any)}, ${userId})`;
    if (wasDeleted !== nowDeleted) await audit({ sql: tx }, { orgId, userId, action: nowDeleted ? 'delete' : 'restore', kind, target: id, detail: label(kind, merged) });
    if (kind === 'game' && merged.mergedInto && !server.mergedInto) await audit({ sql: tx }, { orgId, userId, action: 'merge', kind, target: id, detail: { into: merged.mergedInto } });
    if (kind === 'game') onGame(merged as Game);
    return { kind, id, ok: true, rev, ...(same(merged, client) ? {} : { doc: merged }), ...conflictFields };
  }
}

function label(kind: DocKind, d: Record<string, any>) {
  if (kind === 'game') return { name: `${d.away?.name ?? '?'} at ${d.home?.name ?? '?'}`, date: d.date };
  if (kind === 'teamSeason') return { season: d.seasonId, team: d.teamId };
  return { name: d.name };
}

/** Anyone with the link: a parent's view of one game. */
export function publicRoutes(app: FastifyInstance, ctx: Ctx, hub: Hub) {
  const { sql } = ctx;
  const find = async (token: string) => {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const [r] = await sql`SELECT d.doc, d.deleted FROM public_links l JOIN docs d ON d.kind = 'game' AND d.id = l.game_id
      JOIN orgs o ON o.id = l.org_id WHERE l.token = ${token} AND l.enabled AND NOT o.disabled`;
    if (!r || r.deleted || r.doc.mergedInto) return null;
    return r.doc as Game;
  };

  app.get('/api/public/:token', async (req) => {
    const g = await find((req.params as any).token);
    if (!g) throw new HttpError(404, 'This game is not available. The link may have been turned off.');
    const rows = await sql`SELECT json, recv FROM events WHERE game_id = ${g.id} ORDER BY seq`;
    return { game: publicGame(g), events: publicEvents(rows.map((r) => ({ ...r.json, recv: r.recv }))), now: Date.now() };
  });

  app.get('/api/public/:token/stream', async (req, reply) => {
    const g = await find((req.params as any).token);
    if (!g) throw new HttpError(404, 'not found');
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    const off = hub.on(g.id, (m) => {
      res.write(`data: ${JSON.stringify({ ...(m as object), now: Date.now() })}\n\n`);
      if ((m as { gone?: boolean }).gone) stop(); // link turned off / regenerated / game deleted
    });
    const hb = setInterval(() => res.write(': hb\n\n'), 20_000);
    const stop = () => { clearInterval(hb); off(); res.end(); };
    req.raw.on('close', () => { clearInterval(hb); off(); });
  });
}

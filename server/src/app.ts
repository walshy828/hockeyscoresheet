import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import { existsSync } from 'node:fs';
import { HttpError, Limiter, loadSession, requireUser, type Ctx } from './auth.ts';
import type { Mailer } from './mail.ts';
import type { Sql } from './pg.ts';
import { aiEnabled, aiParse, fetchLogo, searchLogos } from './imports.ts';
import { authRoutes } from './routes/auth.ts';
import { orgRoutes } from './routes/orgs.ts';
import { Hub, publicRoutes, syncRoutes } from './routes/sync.ts';
import { LEAGUE_RE, MHL_BASE, REF_RE, SEASON_RE, parseDirectory, parseLeagues, parseSchedule, parseTeamPage, type ExtTeamRef } from '../../shared/src/mhl.ts';

const TTL = { team: 15 * 60_000, directory: 24 * 3600_000 };
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

export interface AppOpts { sql: Sql; mail: Mailer; appUrl: string; staticDir?: string; logger?: boolean; cookieSecure?: boolean; trustProxy?: boolean }

export function buildApp(opts: AppOpts): { app: FastifyInstance; ctx: Ctx } {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 12 * 1024 * 1024, trustProxy: opts.trustProxy ?? false });
  const ctx: Ctx = { sql: opts.sql, mail: opts.mail, appUrl: opts.appUrl.replace(/\/$/, ''), cookieSecure: opts.cookieSecure ?? opts.appUrl.startsWith('https:'), limiter: new Limiter() };
  const hub = new Hub();

  app.register(fastifyCookie);
  app.addContentTypeParser(/^(audio|application\/octet-stream)/, { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  app.decorateRequest('user', null);
  app.addHook('preHandler', async (req) => { if (req.url.startsWith('/api/')) await loadSession(ctx, req); });
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    const status = (err as any).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ error: 'Server error' });
  });

  app.get('/api/health', async () => ({ ok: true, now: Date.now() }));
  authRoutes(app, ctx);
  orgRoutes(app, ctx);
  syncRoutes(app, ctx, hub);
  publicRoutes(app, ctx, hub);

  // ---- MyHockeyLive (MIAA) proxy: browsers can't call it directly (CORS), and we cache to be polite ----
  const cache = new Map<string, { at: number; val: unknown }>();
  const cached = async <T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.val as T;
    const val = await load();
    cache.set(key, { at: Date.now(), val });
    return val;
  };
  const fetchPage = async (path: string) => {
    const r = await fetch(MHL_BASE + path, { headers: { 'User-Agent': 'hockeyscoresheet/1.0 (roster import)' }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`upstream ${r.status}`);
    return r.text();
  };
  const seasonQ = (season?: string) => (season ? `season=${season}` : '');

  /** Leagues + (when league given) its teams, or the whole directory (26 letter pages, cached a day). */
  app.get('/api/ext/directory', async (req, reply) => {
    requireUser(req);
    const { season, league } = req.query as { season?: string; league?: string };
    if ((season && !SEASON_RE.test(season)) || (league && !LEAGUE_RE.test(league))) return reply.code(400).send({ error: 'bad request' });
    try {
      const qs = [seasonQ(season), league ? `league=${league}` : ''].filter(Boolean).join('&');
      const first = await cached(`dir-first:${qs}`, TTL.directory, () => fetchPage(`/miaa/teams${qs ? `?${qs}` : ''}`));
      const leagues = parseLeagues(first);
      if (league) return { leagues, teams: parseDirectory(first) };
      const teams = await cached(`dir:${season ?? ''}`, TTL.directory, async () => {
        const seen = new Map<string, ExtTeamRef>();
        for (let i = 0; i < LETTERS.length; i += 6) {
          const pages = await Promise.all(LETTERS.slice(i, i + 6).map((l) => fetchPage(`/miaa/teams?${[seasonQ(season), `letter=${l}`].filter(Boolean).join('&')}`)));
          for (const h of pages) for (const t of parseDirectory(h)) seen.set(t.ref, t);
        }
        return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
      });
      return { leagues, teams };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: 'MyHockeyLive unavailable' });
    }
  });

  app.get('/api/ext/team/:ref', async (req, reply) => {
    requireUser(req);
    const ref = (req.params as any).ref as string;
    if (!REF_RE.test(ref)) return reply.code(400).send({ error: 'bad request' });
    try {
      const html = await cached(`team:${ref}`, TTL.team, () => fetchPage(`/miaa/teams/${ref}`));
      const team = parseTeamPage(html, ref);
      if (!team.players.length && !team.name) return reply.code(404).send({ error: 'not found' });
      return { team, fetched: Date.now() };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: 'MyHockeyLive unavailable' });
    }
  });

  app.get('/api/ext/schedule/:ref', async (req, reply) => {
    requireUser(req);
    const ref = (req.params as any).ref as string;
    if (!REF_RE.test(ref)) return reply.code(400).send({ error: 'bad request' });
    try {
      const [teamHtml, html] = await Promise.all([
        cached(`team:${ref}`, TTL.team, () => fetchPage(`/miaa/teams/${ref}`)),
        cached(`sched:${ref}`, TTL.team, () => fetchPage(`/miaa/schedules/${ref}`)),
      ]);
      const team = parseTeamPage(teamHtml, ref);
      return { season: team.season, name: team.name, games: parseSchedule(html, team.season), fetched: Date.now() };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ error: 'MyHockeyLive unavailable' });
    }
  });

  // ---- imports: AI parsing of photos / pasted text, and logo lookup ----
  app.get('/api/ai/status', async () => ({ enabled: aiEnabled() }));

  app.post('/api/ai/parse', async (req, reply) => {
    requireUser(req);
    if (!aiEnabled()) return reply.code(501).send({ error: 'AI import is not configured on this server (set ANTHROPIC_API_KEY)' });
    const b = (req.body ?? {}) as { kind?: string; text?: string; image?: string; hint?: string };
    if ((b.kind !== 'roster' && b.kind !== 'schedule') || (!b.text && !b.image) || (b.image && b.image.length > 9_000_000)) return reply.code(400).send({ error: 'bad request' });
    try { return await aiParse(b.kind, { text: b.text, image: b.image, hint: b.hint }); }
    catch (err) { req.log.error(err); return reply.code(502).send({ error: (err as Error).message || 'AI import failed' }); }
  });

  app.get('/api/logo/search', async (req, reply) => {
    requireUser(req);
    const q = String((req.query as any).q ?? '').trim().slice(0, 80);
    if (q.length < 2) return reply.code(400).send({ error: 'bad request' });
    try { return { results: await cached(`logo:${q.toLowerCase()}`, TTL.team, () => searchLogos(q)) }; }
    catch (err) { req.log.error(err); return reply.code(502).send({ error: 'logo search unavailable' }); }
  });

  app.get('/api/logo/fetch', async (req, reply) => {
    requireUser(req);
    const url = String((req.query as any).url ?? '');
    try { return await fetchLogo(url); }
    catch (err) { return reply.code(400).send({ error: (err as Error).message || 'could not load image' }); }
  });

  if (opts.staticDir && existsSync(opts.staticDir)) {
    app.register(fastifyStatic, { root: opts.staticDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
      return reply.sendFile('index.html');
    });
  }
  return { app, ctx };
}


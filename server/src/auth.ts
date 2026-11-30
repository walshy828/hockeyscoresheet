import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Sql } from './pg.ts';
import type { Mailer } from './mail.ts';
import { linkMail } from './mail.ts';
import { can, type Action, type Me, type Membership, type Role, type StaffRole } from '../../shared/src/permissions.ts';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export interface Ctx {
  sql: Sql;
  mail: Mailer;
  /** public origin used in emailed links, e.g. https://scores.example.com */
  appUrl: string;
  cookieSecure: boolean;
  limiter: Limiter;
}

export interface SessionUser { id: string; email: string; name: string; sysadmin: boolean }

declare module 'fastify' {
  interface FastifyRequest { user: SessionUser | null; sessionHash?: string }
}

export const COOKIE = 'hs_sid';
export const SESSION_DAYS = 60;
export const TOKEN_TTL = { reset: 30 * 60_000, magic: 15 * 60_000, invite: 7 * 24 * 3600_000 } as const;

export const newId = () => randomUUID();
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const normEmail = (e: unknown) => (typeof e === 'string' ? e.trim().toLowerCase() : '');
export const validEmail = (e: string) => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(pw, salt, 32);
  return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`;
}

export async function checkPassword(pw: string, stored: string | null | undefined): Promise<boolean> {
  const [alg, s, h] = (stored ?? '').split('$');
  if (alg !== 'scrypt' || !s || !h) return false;
  const a = await scrypt(String(pw), Buffer.from(s, 'hex'), 32);
  const b = Buffer.from(h, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export const passwordProblem = (pw: unknown): string | null =>
  typeof pw !== 'string' || pw.length < 8 ? 'Password must be at least 8 characters'
    : pw.length > 200 ? 'Password is too long' : null;

/** Fixed-window counter per key: login, magic link and reset are limited per IP and per email. */
export class Limiter {
  private hits = new Map<string, { n: number; reset: number }>();
  /** true when allowed */
  hit(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || h.reset < now) { this.hits.set(key, { n: 1, reset: now + windowMs }); this.sweep(now); return true; }
    h.n++;
    return h.n <= limit;
  }
  private sweep(now: number) {
    if (this.hits.size < 5000) return;
    for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
  }
}

// ---------- sessions ----------

export async function createSession(ctx: Ctx, reply: FastifyReply, userId: string, device = '') {
  const token = randomToken();
  await ctx.sql`INSERT INTO sessions (token_hash, user_id, device, expires)
    VALUES (${sha256(token)}, ${userId}, ${device.slice(0, 120)}, now() + ${`${SESSION_DAYS} days`}::interval)`;
  await ctx.sql`UPDATE users SET last_login = now() WHERE id = ${userId}`;
  setCookie(ctx, reply, token);
}

export function setCookie(ctx: Ctx, reply: FastifyReply, token: string) {
  reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: ctx.cookieSecure, maxAge: SESSION_DAYS * 86400 });
}

/** Loads req.user from the session cookie; slides the expiry at most once an hour. */
export async function loadSession(ctx: Ctx, req: FastifyRequest) {
  req.user = null;
  const token = req.cookies?.[COOKIE];
  if (!token || token.length > 100) return;
  const hash = sha256(token);
  const [row] = await ctx.sql`
    SELECT u.id, u.email, u.name, u.is_sysadmin, s.last_seen < now() - interval '1 hour' AS stale
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${hash} AND s.expires > now() AND NOT u.disabled`;
  if (!row) return;
  req.user = { id: row.id, email: row.email, name: row.name, sysadmin: row.is_sysadmin };
  req.sessionHash = hash;
  if (row.stale) await ctx.sql`UPDATE sessions SET last_seen = now(), expires = now() + ${`${SESSION_DAYS} days`}::interval WHERE token_hash = ${hash}`;
}

// ---------- one-time emailed tokens ----------

export async function issueToken(ctx: Ctx, kind: keyof typeof TOKEN_TTL, email: string, userId: string | null): Promise<string> {
  const token = randomToken();
  await ctx.sql`INSERT INTO auth_tokens (token_hash, kind, user_id, email, expires)
    VALUES (${sha256(token)}, ${kind}, ${userId}, ${email}, ${new Date(Date.now() + TOKEN_TTL[kind])})`;
  return token;
}

/** Marks the token used and returns it; null when unknown, used, expired or the wrong kind. */
export async function consumeToken(ctx: Ctx, token: unknown, kinds: Array<keyof typeof TOKEN_TTL>) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const [row] = await ctx.sql`
    UPDATE auth_tokens SET used = now()
    WHERE token_hash = ${sha256(token)} AND used IS NULL AND expires > now() AND kind IN ${ctx.sql(kinds)}
    RETURNING kind, user_id, email`;
  return (row as { kind: string; user_id: string | null; email: string } | undefined) ?? null;
}

// ---------- users ----------

export interface UserRow { id: string; email: string; name: string; password_hash: string | null; is_sysadmin: boolean; disabled: boolean; last_login: Date | null; phone: string | null }

export async function userByEmail(ctx: Ctx, email: string): Promise<UserRow | undefined> {
  const [u] = await ctx.sql<UserRow[]>`SELECT * FROM users WHERE email = ${email}`;
  return u;
}

/** Find or create the account for an email (accounts are only created by invitation). */
export async function ensureUser(ctx: Ctx, email: string, name = ''): Promise<{ user: UserRow; created: boolean }> {
  const existing = await userByEmail(ctx, email);
  if (existing) {
    if (name && !existing.name) await ctx.sql`UPDATE users SET name = ${name} WHERE id = ${existing.id}`;
    return { user: existing, created: false };
  }
  const [user] = await ctx.sql<UserRow[]>`
    INSERT INTO users (id, email, name) VALUES (${newId()}, ${email}, ${name.slice(0, 120)})
    ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING *`;
  return { user, created: true };
}

/** Everything the app needs to know about the signed-in person: profile and each organization with their role. */
export async function loadMe(ctx: Ctx, userId: string): Promise<Me | null> {
  const [u] = await ctx.sql<UserRow[]>`SELECT * FROM users WHERE id = ${userId} AND NOT disabled`;
  if (!u) return null;
  const staff = await ctx.sql`
    SELECT m.org_id, o.name, o.settings, m.role, m.title FROM org_members m JOIN orgs o ON o.id = m.org_id
    WHERE m.user_id = ${userId} AND m.active AND NOT o.disabled ORDER BY o.name`;
  const seasons = await ctx.sql`
    SELECT a.org_id, o.name, o.settings, array_agg(a.season_id ORDER BY a.season_id) AS seasons
    FROM season_access a JOIN orgs o ON o.id = a.org_id
    WHERE a.user_id = ${userId} AND a.active AND NOT o.disabled GROUP BY a.org_id, o.name, o.settings ORDER BY o.name`;
  const orgs: Membership[] = staff.map((r) => ({ orgId: r.org_id, orgName: r.name, role: r.role as Role, title: r.title || undefined, settings: r.settings ?? {} }));
  for (const r of seasons) {
    if (orgs.some((o) => o.orgId === r.org_id)) continue;
    orgs.push({ orgId: r.org_id, orgName: r.name, role: 'viewer', seasons: r.seasons, settings: r.settings ?? {} });
  }
  return { id: u.id, email: u.email, name: u.name, phone: u.phone ?? undefined, sysadmin: u.is_sysadmin, hasPassword: !!u.password_hash, orgs };
}

/** The caller's role in an org, or null. Staff membership wins over season access. */
export async function roleIn(ctx: Ctx, userId: string, orgId: string): Promise<Role | null> {
  const [m] = await ctx.sql`
    SELECT m.role FROM org_members m JOIN orgs o ON o.id = m.org_id
    WHERE m.org_id = ${orgId} AND m.user_id = ${userId} AND m.active AND NOT o.disabled`;
  if (m) return m.role as StaffRole;
  const [a] = await ctx.sql`
    SELECT 1 FROM season_access a JOIN orgs o ON o.id = a.org_id
    WHERE a.org_id = ${orgId} AND a.user_id = ${userId} AND a.active AND NOT o.disabled LIMIT 1`;
  return a ? 'viewer' : null;
}

// ---------- guards ----------

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new HttpError(401, 'Please sign in');
  return req.user;
}

export function requireSysadmin(req: FastifyRequest): SessionUser {
  const u = requireUser(req);
  if (!u.sysadmin) throw new HttpError(403, 'System admins only');
  return u;
}

/** Signed in, member of the org, and allowed to do `action` there. Returns the user and role. */
export async function requireOrg(ctx: Ctx, req: FastifyRequest, orgId: unknown, action: Action) {
  const user = requireUser(req);
  if (typeof orgId !== 'string' || !orgId) throw new HttpError(400, 'organization required');
  const role = await roleIn(ctx, user.id, orgId);
  if (!role) throw new HttpError(403, 'You are not a member of this organization');
  if (!can(role, action)) throw new HttpError(403, 'Your role does not allow this');
  return { user, role };
}

export async function audit(ctx: Ctx | { sql: Sql }, e: { orgId?: string | null; userId?: string | null; action: string; kind?: string; target?: string; detail?: unknown }) {
  await ctx.sql`INSERT INTO audit (org_id, user_id, action, kind, target, detail)
    VALUES (${e.orgId ?? null}, ${e.userId ?? null}, ${e.action}, ${e.kind ?? null}, ${e.target ?? null}, ${e.detail === undefined ? null : ctx.sql.json(e.detail as any)})`;
}

// ---------- emails ----------

export async function sendInvite(ctx: Ctx, user: { id: string; email: string }, orgName: string, roleLabel: string, by: string) {
  const token = await issueToken(ctx, 'invite', user.email, user.id);
  await ctx.mail.send(linkMail(user.email, `You've been added to ${orgName}`,
    `${by || 'Someone'} added you to ${orgName} on Hockey Scoresheet as ${roleLabel}.`,
    'Open Hockey Scoresheet', `${ctx.appUrl}/auth/link/${token}`,
    'This link signs you in and works for 7 days. After that, use "Email me a sign-in link" on the sign-in page.'));
}

export async function sendAddedNotice(ctx: Ctx, email: string, orgName: string, roleLabel: string) {
  await ctx.mail.send(linkMail(email, `You now have access to ${orgName}`,
    `You were added to ${orgName} on Hockey Scoresheet as ${roleLabel}. Sign in with your usual account.`,
    'Open Hockey Scoresheet', `${ctx.appUrl}/login`));
}

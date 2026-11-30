import type { FastifyInstance } from 'fastify';
import {
  COOKIE, HttpError, audit, checkPassword, consumeToken, createSession, hashPassword, issueToken, loadMe,
  normEmail, passwordProblem, requireUser, userByEmail, validEmail, type Ctx,
} from '../auth.ts';
import { linkMail } from '../mail.ts';

const GENERIC = { ok: true, message: 'If that email has an account, a link is on its way.' };

export function authRoutes(app: FastifyInstance, ctx: Ctx) {
  const { sql } = ctx;
  const limit = (key: string, n: number, ms: number) => {
    if (!ctx.limiter.hit(key, n, ms)) throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
  };

  app.get('/api/auth/me', async (req) => {
    const u = requireUser(req);
    const me = await loadMe(ctx, u.id);
    if (!me) throw new HttpError(401, 'Please sign in');
    return { me };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const b = (req.body ?? {}) as { email?: string; password?: string; device?: string };
    const email = normEmail(b.email);
    limit(`login-ip:${req.ip}`, 20, 10 * 60_000);
    limit(`login:${email}`, 8, 10 * 60_000);
    const u = email ? await userByEmail(ctx, email) : undefined;
    const ok = !!u && !u.disabled && typeof b.password === 'string' && await checkPassword(b.password, u.password_hash);
    if (!ok) {
      if (u && !u.password_hash && !u.disabled) throw new HttpError(401, 'This account has no password yet. Use "Email me a sign-in link".');
      throw new HttpError(401, 'Email or password is wrong');
    }
    await createSession(ctx, reply, u!.id, String(b.device ?? ''));
    await audit(ctx, { userId: u!.id, action: 'login' });
    return { me: await loadMe(ctx, u!.id) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.sessionHash) await sql`DELETE FROM sessions WHERE token_hash = ${req.sessionHash}`;
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.post('/api/auth/logout-all', async (req, reply) => {
    const u = requireUser(req);
    await sql`DELETE FROM sessions WHERE user_id = ${u.id}`;
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  /** Email a one-time sign-in link. Same answer whether or not the account exists. */
  app.post('/api/auth/magic', async (req) => {
    const email = normEmail((req.body as any)?.email);
    if (!validEmail(email)) throw new HttpError(400, 'Enter a valid email address');
    limit(`magic-ip:${req.ip}`, 10, 15 * 60_000);
    if (!ctx.limiter.hit(`magic:${email}`, 3, 15 * 60_000)) return GENERIC;
    const u = await userByEmail(ctx, email);
    if (u && !u.disabled) {
      const token = await issueToken(ctx, 'magic', email, u.id);
      await ctx.mail.send(linkMail(email, 'Your Hockey Scoresheet sign-in link', 'Tap the button to sign in to Hockey Scoresheet.',
        'Sign in', `${ctx.appUrl}/auth/link/${token}`, 'The link works once, for 15 minutes. If you did not ask for it, ignore this email.'));
    }
    return GENERIC;
  });

  /**
   * Sign in with an emailed link (magic link or invite). POST, not GET, so mail scanners that
   * open links can't use up the token.
   */
  app.post('/api/auth/link', async (req, reply) => {
    limit(`link-ip:${req.ip}`, 30, 10 * 60_000);
    const t = await consumeToken(ctx, (req.body as any)?.token, ['magic', 'invite']);
    if (!t?.user_id) throw new HttpError(400, 'This link has expired or was already used. Ask for a new sign-in link.');
    const [u] = await sql`SELECT id, disabled, password_hash FROM users WHERE id = ${t.user_id}`;
    if (!u || u.disabled) throw new HttpError(403, 'This account is disabled');
    await createSession(ctx, reply, u.id, String((req.body as any)?.device ?? ''));
    await audit(ctx, { userId: u.id, action: `login.${t.kind}` });
    return { me: await loadMe(ctx, u.id), needsPassword: !u.password_hash };
  });

  app.post('/api/auth/forgot', async (req) => {
    const email = normEmail((req.body as any)?.email);
    if (!validEmail(email)) throw new HttpError(400, 'Enter a valid email address');
    limit(`forgot-ip:${req.ip}`, 10, 15 * 60_000);
    if (!ctx.limiter.hit(`forgot:${email}`, 3, 15 * 60_000)) return GENERIC;
    const u = await userByEmail(ctx, email);
    if (u && !u.disabled) {
      const token = await issueToken(ctx, 'reset', email, u.id);
      await ctx.mail.send(linkMail(email, 'Reset your Hockey Scoresheet password', 'Someone (hopefully you) asked to reset your password.',
        'Choose a new password', `${ctx.appUrl}/reset/${token}`, 'The link works once, for 30 minutes. If you did not ask for it, ignore this email.'));
    }
    return GENERIC;
  });

  app.post('/api/auth/reset', async (req, reply) => {
    const b = (req.body ?? {}) as { token?: string; password?: string; device?: string };
    const problem = passwordProblem(b.password);
    if (problem) throw new HttpError(400, problem);
    limit(`reset-ip:${req.ip}`, 20, 10 * 60_000);
    const t = await consumeToken(ctx, b.token, ['reset']);
    if (!t?.user_id) throw new HttpError(400, 'This link has expired or was already used. Ask for a new one.');
    await sql`UPDATE users SET password_hash = ${await hashPassword(b.password!)} WHERE id = ${t.user_id}`;
    await sql`DELETE FROM sessions WHERE user_id = ${t.user_id}`; // sign out everywhere else
    await createSession(ctx, reply, t.user_id, String(b.device ?? ''));
    await audit(ctx, { userId: t.user_id, action: 'password.reset' });
    return { me: await loadMe(ctx, t.user_id) };
  });

  /** Set or change your password. Changing needs the current one. */
  app.post('/api/auth/password', async (req) => {
    const u = requireUser(req);
    const b = (req.body ?? {}) as { current?: string; password?: string };
    const problem = passwordProblem(b.password);
    if (problem) throw new HttpError(400, problem);
    limit(`pw:${u.id}`, 10, 10 * 60_000);
    const [row] = await sql`SELECT password_hash FROM users WHERE id = ${u.id}`;
    if (row.password_hash && !(await checkPassword(String(b.current ?? ''), row.password_hash))) throw new HttpError(400, 'Current password is wrong');
    await sql`UPDATE users SET password_hash = ${await hashPassword(b.password!)} WHERE id = ${u.id}`;
    await sql`DELETE FROM sessions WHERE user_id = ${u.id} AND token_hash <> ${req.sessionHash ?? ''}`;
    await audit(ctx, { userId: u.id, action: 'password.change' });
    return { me: await loadMe(ctx, u.id) };
  });

  app.patch('/api/auth/profile', async (req) => {
    const u = requireUser(req);
    const b = (req.body ?? {}) as { name?: string; phone?: string };
    if (typeof b.name === 'string') await sql`UPDATE users SET name = ${b.name.trim().slice(0, 120)} WHERE id = ${u.id}`;
    if (typeof b.phone === 'string') await sql`UPDATE users SET phone = ${b.phone.replace(/[^\d+]/g, '').slice(0, 20) || null} WHERE id = ${u.id}`;
    return { me: await loadMe(ctx, u.id) };
  });
}

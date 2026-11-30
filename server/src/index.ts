import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildApp } from './app.ts';
import { connect, migrate } from './pg.ts';
import { createMailer, linkMail } from './mail.ts';
import { issueToken, newId, normEmail, validEmail } from './auth.ts';

const here = dirname(fileURLToPath(import.meta.url));
const staticDir = process.env.STATIC_DIR ?? join(here, '../../web/dist');
const port = Number(process.env.PORT ?? 8080);
const appUrl = process.env.APP_URL ?? `http://localhost:${process.env.HOST_PORT ?? port}`;
const dbUrl = process.env.DATABASE_URL ?? 'postgres://scoresheet:scoresheet@localhost:5432/scoresheet';

const sql = connect(dbUrl);
for (let i = 0; ; i++) { // the database container may still be starting
  try { await sql`SELECT 1`; break; } catch (e) {
    if (i >= 30) throw e;
    console.log('waiting for database…');
    await new Promise((r) => setTimeout(r, 2000));
  }
}
const applied = await migrate(sql);
if (applied.length) console.log(`migrations applied: ${applied.join(', ')}`);

const mail = createMailer();
const { app, ctx } = buildApp({
  sql, mail, appUrl, staticDir, logger: true,
  trustProxy: process.env.TRUST_PROXY === 'true',
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : undefined,
});

// First boot: create the System Admin from ADMIN_EMAIL and send (or log) a link to set a password.
const [{ n }] = await sql`SELECT count(*)::int AS n FROM users`;
const adminEmail = normEmail(process.env.ADMIN_EMAIL);
if (n === 0) {
  if (!validEmail(adminEmail)) {
    app.log.warn('No accounts yet. Set ADMIN_EMAIL and restart to create the System Admin.');
  } else {
    const id = newId();
    await sql`INSERT INTO users (id, email, name, is_sysadmin) VALUES (${id}, ${adminEmail}, 'System Admin', true)`;
    const token = await issueToken(ctx, 'invite', adminEmail, id);
    const url = `${ctx.appUrl}/auth/link/${token}`;
    await mail.send(linkMail(adminEmail, 'Set up Hockey Scoresheet', 'Your Hockey Scoresheet server is running. You are its System Admin.', 'Sign in and set a password', url, 'This link works once, for 7 days.'));
    app.log.info(`System Admin created for ${adminEmail}. First sign-in link (valid 7 days): ${url}`);
  }
}
if (!mail.configured) app.log.warn('SMTP is not configured: emails (sign-in links, resets, invites) are written to this log instead.');

const shutdown = async () => { await app.close(); await sql.end({ timeout: 5 }); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port, host: '0.0.0.0' });

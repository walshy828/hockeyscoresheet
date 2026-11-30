import type { FastifyInstance } from 'fastify';
import {
  HttpError, audit, ensureUser, issueToken, newId, normEmail, requireOrg, requireSysadmin,
  sendAddedNotice, sendInvite, validEmail, type Ctx, type SessionUser,
} from '../auth.ts';
import { linkMail } from '../mail.ts';
import { ROLE_LABEL, STAFF_ROLES, type OrgSettings, type StaffRole } from '../../../shared/src/permissions.ts';
import type { Sql } from '../pg.ts';

const isStaffRole = (r: unknown): r is StaffRole => STAFF_ROLES.includes(r as StaffRole);
const str = (v: unknown, max = 120) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Throws unless the org would still have an active Team Admin. Run inside the transaction that changes members. */
async function assertAdminRemains(tx: Sql, orgId: string) {
  const [r] = await tx`SELECT count(*)::int AS n FROM org_members m JOIN users u ON u.id = m.user_id
    WHERE m.org_id = ${orgId} AND m.role = 'admin' AND m.active AND NOT u.disabled`;
  if (r.n < 1) throw new HttpError(409, 'An organization needs at least one active Team Admin. Make someone else Team Admin first.');
}

/** Add (or re-activate) a staff member; new accounts get an invite email, existing ones a notice. */
export async function addStaff(ctx: Ctx, orgId: string, by: SessionUser, p: { email: string; name?: string; role: StaffRole; title?: string }) {
  const [org] = await ctx.sql`SELECT name FROM orgs WHERE id = ${orgId}`;
  const { user } = await ensureUser(ctx, p.email, p.name ?? '');
  await ctx.sql`INSERT INTO org_members (org_id, user_id, role, title) VALUES (${orgId}, ${user.id}, ${p.role}, ${p.title ?? ''})
    ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role, title = EXCLUDED.title, active = true`;
  if (user.last_login) await sendAddedNotice(ctx, user.email, org.name, ROLE_LABEL[p.role]);
  else await sendInvite(ctx, user, org.name, ROLE_LABEL[p.role], by.name || by.email);
  await audit(ctx, { orgId, userId: by.id, action: 'member.add', target: user.id, detail: { email: user.email, role: p.role } });
  return user;
}

export function orgRoutes(app: FastifyInstance, ctx: Ctx) {
  const { sql } = ctx;

  // ================= System Admin =================

  app.get('/api/admin/orgs', async (req) => {
    requireSysadmin(req);
    const orgs = await sql`
      SELECT o.id, o.name, o.disabled, o.created,
        (SELECT count(*)::int FROM org_members m WHERE m.org_id = o.id AND m.active) AS staff,
        (SELECT count(DISTINCT a.user_id)::int FROM season_access a WHERE a.org_id = o.id AND a.active) AS viewers,
        (SELECT coalesce(json_agg(json_build_object('id', u.id, 'email', u.email, 'name', u.name, 'pending', u.last_login IS NULL)), '[]')
           FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = o.id AND m.role = 'admin' AND m.active) AS admins
      FROM orgs o ORDER BY o.name`;
    return { orgs };
  });

  /** Create an organization with its first Team Admin(s). An org never exists without one. */
  app.post('/api/admin/orgs', async (req) => {
    const by = requireSysadmin(req);
    const b = (req.body ?? {}) as { name?: string; admins?: Array<{ email?: string; name?: string; title?: string }> };
    const name = str(b.name);
    const admins = (b.admins ?? []).map((a) => ({ email: normEmail(a.email), name: str(a.name), title: str(a.title) })).filter((a) => a.email);
    if (!name) throw new HttpError(400, 'Organization name is required');
    if (!admins.length) throw new HttpError(400, 'Add at least one Team Admin');
    const bad = admins.find((a) => !validEmail(a.email));
    if (bad) throw new HttpError(400, `Not a valid email: ${bad.email}`);
    const id = newId();
    await sql`INSERT INTO orgs (id, name) VALUES (${id}, ${name})`;
    for (const a of admins) await addStaff(ctx, id, by, { ...a, role: 'admin' });
    await audit(ctx, { orgId: id, userId: by.id, action: 'org.create', detail: { name } });
    return { id };
  });

  app.patch('/api/admin/orgs/:org', async (req) => {
    const by = requireSysadmin(req);
    const orgId = (req.params as any).org as string;
    const b = (req.body ?? {}) as { name?: string; disabled?: boolean };
    if (typeof b.name === 'string' && str(b.name)) await sql`UPDATE orgs SET name = ${str(b.name)} WHERE id = ${orgId}`;
    if (typeof b.disabled === 'boolean') await sql`UPDATE orgs SET disabled = ${b.disabled} WHERE id = ${orgId}`;
    await audit(ctx, { orgId, userId: by.id, action: 'org.update', detail: b });
    return { ok: true };
  });

  /** System Admin adds or replaces a Team Admin (e.g. the only admin left). */
  app.post('/api/admin/orgs/:org/admins', async (req) => {
    const by = requireSysadmin(req);
    const orgId = (req.params as any).org as string;
    const b = (req.body ?? {}) as { email?: string; name?: string; title?: string };
    const email = normEmail(b.email);
    if (!validEmail(email)) throw new HttpError(400, 'Enter a valid email address');
    const [org] = await sql`SELECT 1 FROM orgs WHERE id = ${orgId}`;
    if (!org) throw new HttpError(404, 'not found');
    await addStaff(ctx, orgId, by, { email, name: str(b.name), title: str(b.title), role: 'admin' });
    return { ok: true };
  });

  app.get('/api/admin/users', async (req) => {
    requireSysadmin(req);
    const q = str((req.query as any).q, 80);
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const users = await sql`
      SELECT u.id, u.email, u.name, u.is_sysadmin AS sysadmin, u.disabled, u.last_login, u.created,
        (SELECT coalesce(json_agg(json_build_object('org', o.name, 'role', m.role)), '[]') FROM org_members m JOIN orgs o ON o.id = m.org_id
          WHERE m.user_id = u.id AND m.active) AS orgs
      FROM users u WHERE ${q ? sql`u.email ILIKE ${like} OR u.name ILIKE ${like}` : sql`true`}
      ORDER BY u.email LIMIT 200`;
    return { users };
  });

  app.patch('/api/admin/users/:id', async (req) => {
    const by = requireSysadmin(req);
    const id = (req.params as any).id as string;
    const b = (req.body ?? {}) as { disabled?: boolean; sysadmin?: boolean };
    if (id === by.id && (b.disabled === true || b.sysadmin === false)) throw new HttpError(400, "You can't disable or demote yourself");
    await sql.begin(async (tx) => {
      if (typeof b.sysadmin === 'boolean') await tx`UPDATE users SET is_sysadmin = ${b.sysadmin} WHERE id = ${id}`;
      if (typeof b.disabled === 'boolean') {
        await tx`UPDATE users SET disabled = ${b.disabled} WHERE id = ${id}`;
        if (b.disabled) {
          await tx`DELETE FROM sessions WHERE user_id = ${id}`;
          // disabling a Team Admin must not leave any org without one
          for (const r of await tx`SELECT org_id FROM org_members WHERE user_id = ${id} AND role = 'admin' AND active`) await assertAdminRemains(tx as any, r.org_id);
        }
      }
    });
    await audit(ctx, { userId: by.id, action: 'user.update', target: id, detail: b });
    return { ok: true };
  });

  app.post('/api/admin/users/:id/reset', async (req) => {
    const by = requireSysadmin(req);
    const [u] = await sql`SELECT id, email FROM users WHERE id = ${(req.params as any).id}`;
    if (!u) throw new HttpError(404, 'not found');
    const token = await issueToken(ctx, 'reset', u.email, u.id);
    await ctx.mail.send(linkMail(u.email, 'Reset your Hockey Scoresheet password', 'An administrator sent you a password reset link.',
      'Choose a new password', `${ctx.appUrl}/reset/${token}`, 'The link works once, for 30 minutes.'));
    await audit(ctx, { userId: by.id, action: 'user.reset', target: u.id });
    return { ok: true };
  });

  app.get('/api/admin/audit', async (req) => {
    requireSysadmin(req);
    const org = str((req.query as any).org, 80);
    return { entries: await auditList(sql, org || null) };
  });

  // ================= Organization (members) =================

  app.get('/api/orgs/:org', async (req) => {
    const orgId = (req.params as any).org;
    const { role } = await requireOrg(ctx, req, orgId, 'view');
    const [o] = await sql`SELECT id, name, settings FROM orgs WHERE id = ${orgId}`;
    return { org: o, role };
  });

  app.patch('/api/orgs/:org', async (req) => {
    const orgId = (req.params as any).org;
    const { user } = await requireOrg(ctx, req, orgId, 'org.settings');
    const b = (req.body ?? {}) as { name?: string; settings?: OrgSettings };
    if (str(b.name)) await sql`UPDATE orgs SET name = ${str(b.name)} WHERE id = ${orgId}`;
    if (b.settings && typeof b.settings === 'object') {
      const v = b.settings.viewer ?? {};
      const viewer = Object.fromEntries(Object.entries(v).filter(([k, x]) => ['scores', 'stats', 'pastSeasons'].includes(k) && typeof x === 'boolean'));
      await sql`UPDATE orgs SET settings = jsonb_set(settings, '{viewer}', ${sql.json(viewer)}) WHERE id = ${orgId}`;
    }
    await audit(ctx, { orgId, userId: user.id, action: 'org.settings', detail: b });
    return { ok: true };
  });

  app.get('/api/orgs/:org/members', async (req) => {
    const orgId = (req.params as any).org;
    await requireOrg(ctx, req, orgId, 'season.access');
    const members = await sql`
      SELECT u.id, u.email, u.name, m.role, m.title, m.active, u.last_login IS NULL AS pending, u.disabled
      FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ${orgId}
      ORDER BY m.active DESC, array_position(ARRAY['admin','coach','manager'], m.role), u.name, u.email`;
    return { members };
  });

  app.post('/api/orgs/:org/members', async (req) => {
    const orgId = (req.params as any).org;
    const { user } = await requireOrg(ctx, req, orgId, 'org.members');
    const b = (req.body ?? {}) as { email?: string; name?: string; role?: string; title?: string };
    const email = normEmail(b.email);
    if (!validEmail(email)) throw new HttpError(400, 'Enter a valid email address');
    if (!isStaffRole(b.role)) throw new HttpError(400, 'Pick a role');
    const u = await addStaff(ctx, orgId, user, { email, name: str(b.name), title: str(b.title), role: b.role });
    return { id: u.id };
  });

  app.patch('/api/orgs/:org/members/:uid', async (req) => {
    const { org: orgId, uid } = req.params as { org: string; uid: string };
    const { user } = await requireOrg(ctx, req, orgId, 'org.members');
    const b = (req.body ?? {}) as { role?: string; title?: string; active?: boolean };
    if (b.role !== undefined && !isStaffRole(b.role)) throw new HttpError(400, 'Pick a role');
    await sql.begin(async (tx) => {
      const [m] = await tx`SELECT 1 FROM org_members WHERE org_id = ${orgId} AND user_id = ${uid} FOR UPDATE`;
      if (!m) throw new HttpError(404, 'not found');
      if (b.role) await tx`UPDATE org_members SET role = ${b.role} WHERE org_id = ${orgId} AND user_id = ${uid}`;
      if (typeof b.title === 'string') await tx`UPDATE org_members SET title = ${str(b.title, 60)} WHERE org_id = ${orgId} AND user_id = ${uid}`;
      if (typeof b.active === 'boolean') await tx`UPDATE org_members SET active = ${b.active} WHERE org_id = ${orgId} AND user_id = ${uid}`;
      await assertAdminRemains(tx as any, orgId);
    });
    await audit(ctx, { orgId, userId: user.id, action: 'member.update', target: uid, detail: b });
    return { ok: true };
  });

  app.delete('/api/orgs/:org/members/:uid', async (req) => {
    const { org: orgId, uid } = req.params as { org: string; uid: string };
    const { user } = await requireOrg(ctx, req, orgId, 'org.members');
    await sql.begin(async (tx) => {
      await tx`DELETE FROM org_members WHERE org_id = ${orgId} AND user_id = ${uid}`;
      await assertAdminRemains(tx as any, orgId);
    });
    await audit(ctx, { orgId, userId: user.id, action: 'member.remove', target: uid });
    return { ok: true };
  });

  app.post('/api/orgs/:org/members/:uid/resend', async (req) => {
    const { org: orgId, uid } = req.params as { org: string; uid: string };
    const { user } = await requireOrg(ctx, req, orgId, 'season.access');
    const [row] = await sql`
      SELECT u.id, u.email, o.name AS org, coalesce(m.role, 'viewer') AS role FROM users u JOIN orgs o ON o.id = ${orgId}
      LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = u.id
      WHERE u.id = ${uid} AND (m.user_id IS NOT NULL OR EXISTS (SELECT 1 FROM season_access a WHERE a.org_id = o.id AND a.user_id = u.id))`;
    if (!row) throw new HttpError(404, 'not found');
    await sendInvite(ctx, row as any, row.org, ROLE_LABEL[row.role as StaffRole], user.name || user.email);
    return { ok: true };
  });

  // ================= Season access (players & families) =================

  app.get('/api/orgs/:org/seasons/:sid/access', async (req) => {
    const { org: orgId, sid } = req.params as { org: string; sid: string };
    await requireOrg(ctx, req, orgId, 'season.access');
    const people = await sql`
      SELECT u.id, u.email, u.name, a.label, a.active, u.last_login IS NULL AS pending
      FROM season_access a JOIN users u ON u.id = a.user_id WHERE a.org_id = ${orgId} AND a.season_id = ${sid}
      ORDER BY a.active DESC, a.label, u.email`;
    return { people };
  });

  /**
   * Give players / families read-only access to a season ("Invite roster", "Carry forward").
   * Accounts are created for new emails and invited; existing accounts are told they were added.
   */
  app.post('/api/orgs/:org/seasons/:sid/access', async (req) => {
    const { org: orgId, sid } = req.params as { org: string; sid: string };
    const { user } = await requireOrg(ctx, req, orgId, 'season.access');
    const b = (req.body ?? {}) as { people?: Array<{ email?: string; name?: string; label?: string }>; notify?: boolean };
    const people = (b.people ?? []).slice(0, 500).map((p) => ({ email: normEmail(p.email), name: str(p.name), label: str(p.label, 80) })).filter((p) => validEmail(p.email));
    const [season] = await sql`SELECT doc->>'name' AS name FROM docs WHERE kind = 'season' AND id = ${sid} AND org_id = ${orgId}`;
    if (!season) throw new HttpError(404, 'Season not found. Let it sync first.');
    const [org] = await sql`SELECT name FROM orgs WHERE id = ${orgId}`;
    let added = 0, invited = 0, already = 0;
    for (const p of people) {
      const { user: u } = await ensureUser(ctx, p.email, p.name);
      const [prev] = await sql`SELECT active FROM season_access WHERE org_id = ${orgId} AND season_id = ${sid} AND user_id = ${u.id}`;
      await sql`INSERT INTO season_access (org_id, season_id, user_id, label) VALUES (${orgId}, ${sid}, ${u.id}, ${p.label})
        ON CONFLICT (org_id, season_id, user_id) DO UPDATE SET active = true, label = CASE WHEN EXCLUDED.label = '' THEN season_access.label ELSE EXCLUDED.label END`;
      if (prev?.active) { already++; continue; }
      added++;
      if (b.notify === false) continue;
      const what = `${ROLE_LABEL.viewer} for ${season.name}`;
      if (u.last_login) await sendAddedNotice(ctx, u.email, org.name, what);
      else { await sendInvite(ctx, u, org.name, what, user.name || user.email); invited++; }
    }
    await audit(ctx, { orgId, userId: user.id, action: 'access.add', target: sid, detail: { added, already } });
    return { added, invited, already, skipped: (b.people?.length ?? 0) - people.length };
  });

  app.patch('/api/orgs/:org/seasons/:sid/access/:uid', async (req) => {
    const { org: orgId, sid, uid } = req.params as { org: string; sid: string; uid: string };
    const { user } = await requireOrg(ctx, req, orgId, 'season.access');
    const b = (req.body ?? {}) as { active?: boolean; label?: string };
    if (typeof b.active === 'boolean') await sql`UPDATE season_access SET active = ${b.active} WHERE org_id = ${orgId} AND season_id = ${sid} AND user_id = ${uid}`;
    if (typeof b.label === 'string') await sql`UPDATE season_access SET label = ${str(b.label, 80)} WHERE org_id = ${orgId} AND season_id = ${sid} AND user_id = ${uid}`;
    await audit(ctx, { orgId, userId: user.id, action: 'access.update', target: uid, detail: { season: sid, ...b } });
    return { ok: true };
  });

  // ================= Activity log =================

  app.get('/api/orgs/:org/audit', async (req) => {
    const orgId = (req.params as any).org;
    await requireOrg(ctx, req, orgId, 'audit.view');
    return { entries: await auditList(sql, orgId) };
  });
}

async function auditList(sql: Sql, orgId: string | null) {
  return sql`
    SELECT a.id, a.action, a.kind, a.target, a.detail, a.at, u.email, u.name, o.name AS org
    FROM audit a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN orgs o ON o.id = a.org_id
    WHERE ${orgId ? sql`a.org_id = ${orgId}` : sql`true`} ORDER BY a.id DESC LIMIT 300`;
}

/**
 * API tests against a real Postgres. Each run creates a throwaway database.
 *   docker run -d --name hs-pg-test -p 55432:5432 -e POSTGRES_PASSWORD=test postgres:17-alpine
 *   TEST_DATABASE_URL=postgres://postgres:test@localhost:55432/postgres npm -w server test
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';
import { buildApp } from './app.ts';
import { connect, migrate, type Sql } from './pg.ts';
import { memoryMailer } from './mail.ts';
import { newId } from './auth.ts';
import { PRESETS } from '../../shared/src/rules.ts';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:test@localhost:55432/postgres';
const dbName = `hs_t_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
let sql: Sql, admin: postgres.Sql;
const mail = memoryMailer();
let app: ReturnType<typeof buildApp>['app'];

before(async () => {
  admin = postgres(ADMIN_URL, { onnotice: () => {} });
  await admin.unsafe(`CREATE DATABASE ${dbName}`);
  sql = connect(ADMIN_URL.replace(/\/[^/]*$/, `/${dbName}`), { max: 5 });
  await migrate(sql);
  app = buildApp({ sql, mail, appUrl: 'http://test.local' }).app;
});

after(async () => {
  await app.close();
  await sql.end();
  await admin.unsafe(`DROP DATABASE ${dbName} WITH (FORCE)`);
  await admin.end();
});

/** A signed-in browser: keeps the session cookie. */
class Client {
  cookie = '';
  async req(method: string, url: string, payload?: unknown) {
    const r = await app.inject({ method: method as any, url, payload: payload as any, headers: this.cookie ? { cookie: this.cookie } : {} });
    const set = r.headers['set-cookie'];
    const c = (Array.isArray(set) ? set : set ? [set] : []).find((x) => x.startsWith('hs_sid='));
    if (c) this.cookie = c.split(';')[0];
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  }
  get = (u: string) => this.req('GET', u);
  post = (u: string, b: unknown = {}) => this.req('POST', u, b);
  patch = (u: string, b: unknown) => this.req('PATCH', u, b);
  del = (u: string) => this.req('DELETE', u);
}

const lastLink = (to: string) => {
  const m = [...mail.outbox].reverse().find((x) => x.to === to);
  const t = m?.text.match(/\/(?:auth\/link|reset)\/([\w-]+)/)?.[1];
  assert.ok(t, `no link mailed to ${to}`);
  return t!;
};

/** Sign in through the emailed link (invite or magic). */
async function signIn(email: string) {
  const c = new Client();
  const r = await c.post('/api/auth/link', { token: lastLink(email) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return c;
}

async function makeSysadmin() {
  const id = newId();
  await sql`INSERT INTO users (id, email, name, is_sysadmin, password_hash) VALUES (${id}, 'root@x.test', 'Root', true, null)`;
  await sql`INSERT INTO auth_tokens (token_hash, kind, user_id, email, expires) VALUES (encode(sha256('roottoken-0123456789abcdef'::bytea), 'hex'), 'invite', ${id}, 'root@x.test', now() + interval '1 day')`;
  const c = new Client();
  assert.equal((await c.post('/api/auth/link', { token: 'roottoken-0123456789abcdef' })).status, 200);
  return c;
}

const game = (id: string, seasonId: string, extra: Record<string, unknown> = {}) => ({
  id, date: '2026-12-01T19:00', venue: 'Rink', level: '', officials: '', scorekeeper: '', rules: PRESETS.highschool,
  home: { name: 'Home', color: '#f00', players: [{ id: 'p1', number: '9', name: 'Ann', pos: 'C', notes: 'secret scouting', contacts: [{ email: 'mom@x.test', label: 'Parent' }] }] },
  away: { name: 'Away', color: '#00f', players: [] }, seasonId, status: 'live', notes: 'coach notes', created: 1, updated: 1, ...extra,
});
const ev = (id: string, gameId: string, type = 'goal', data: Record<string, unknown> = { team: 'home', scorer: 'p1', assists: [], strength: 'EV', x: 10, y: 20 }) =>
  ({ id: `ev-${id}-xxxxxxxx`, gameId, deviceId: 'dev1', type, period: 1, clock: 600, wall: Date.now(), data });

let root: Client, coachA: Client, manager: Client, coachB: Client;
let orgId = '';

test('sysadmin creates an org with a Team Admin, who signs in from the invite', async () => {
  root = await makeSysadmin();
  assert.equal((await root.post('/api/admin/orgs', { name: 'No admins', admins: [] })).status, 400);
  const r = await root.post('/api/admin/orgs', { name: 'Algonquin Hockey', admins: [{ email: 'Coach@X.test', name: 'Head Coach' }] });
  assert.equal(r.status, 200);
  orgId = r.body.id;
  coachA = await signIn('coach@x.test');
  const me = (await coachA.get('/api/auth/me')).body.me;
  assert.equal(me.orgs[0].role, 'admin');
  assert.equal(me.hasPassword, false);
  // a used link can't be reused
  assert.equal((await new Client().post('/api/auth/link', { token: lastLink('coach@x.test') })).status, 400);
});

test('passwords: set, sign in, wrong password, reset is single-use', async () => {
  assert.equal((await coachA.post('/api/auth/password', { password: 'short' })).status, 400);
  assert.equal((await coachA.post('/api/auth/password', { password: 'correct horse' })).status, 200);
  const c = new Client();
  assert.equal((await c.post('/api/auth/login', { email: 'coach@x.test', password: 'nope nope' })).status, 401);
  assert.equal((await c.post('/api/auth/login', { email: 'COACH@x.test', password: 'correct horse' })).status, 200);
  // forgot: same answer for unknown emails, no mail sent
  const before = mail.outbox.length;
  assert.equal((await c.post('/api/auth/forgot', { email: 'nobody@x.test' })).status, 200);
  assert.equal(mail.outbox.length, before);
  await c.post('/api/auth/forgot', { email: 'coach@x.test' });
  const t = lastLink('coach@x.test');
  assert.equal((await new Client().post('/api/auth/reset', { token: t, password: 'new password 1' })).status, 200);
  assert.equal((await new Client().post('/api/auth/reset', { token: t, password: 'new password 2' })).status, 400);
  // the reset signed out the old session
  assert.equal((await coachA.get('/api/auth/me')).status, 401);
  coachA = new Client();
  assert.equal((await coachA.post('/api/auth/login', { email: 'coach@x.test', password: 'new password 1' })).status, 200);
  // expired tokens are refused
  await c.post('/api/auth/magic', { email: 'coach@x.test' });
  const m = lastLink('coach@x.test');
  await sql`UPDATE auth_tokens SET expires = now() - interval '1 minute' WHERE kind = 'magic'`;
  assert.equal((await new Client().post('/api/auth/link', { token: m })).status, 400);
});

test('an org always keeps at least one active Team Admin', async () => {
  const me = (await coachA.get('/api/auth/me')).body.me;
  assert.equal((await coachA.patch(`/api/orgs/${orgId}/members/${me.id}`, { role: 'coach' })).status, 409);
  assert.equal((await coachA.patch(`/api/orgs/${orgId}/members/${me.id}`, { active: false })).status, 409);
  assert.equal((await coachA.del(`/api/orgs/${orgId}/members/${me.id}`)).status, 409);
  assert.equal((await root.patch(`/api/admin/users/${me.id}`, { disabled: true })).status, 409);
  // add staff
  assert.equal((await coachA.post(`/api/orgs/${orgId}/members`, { email: 'mgr@x.test', role: 'manager' })).status, 200);
  assert.equal((await coachA.post(`/api/orgs/${orgId}/members`, { email: 'asst@x.test', role: 'coach' })).status, 200);
  manager = await signIn('mgr@x.test');
  coachB = await signIn('asst@x.test');
  // a manager can't manage people
  assert.equal((await manager.post(`/api/orgs/${orgId}/members`, { email: 'z@x.test', role: 'admin' })).status, 403);
  // with a second admin, the first can step down
  const asst = (await coachB.get('/api/auth/me')).body.me;
  assert.equal((await coachA.patch(`/api/orgs/${orgId}/members/${asst.id}`, { role: 'admin' })).status, 200);
  assert.equal((await coachA.patch(`/api/orgs/${orgId}/members/${asst.id}`, { role: 'coach' })).status, 200);
});

const push = (c: Client, docs: unknown[], events: unknown[] = []) => c.post('/api/sync/push', { orgId, deviceId: 'dev1', docs, events });

test('sync: managers create, edit and score but never delete; events are idempotent', async () => {
  const season = { id: 's1', name: '2026-27', updated: 1 };
  let r = await push(manager, [{ kind: 'season', id: 's1', baseRev: 0, doc: season }, { kind: 'game', id: 'g1', baseRev: 0, doc: game('g1', 's1') }], [ev('1', 'g1'), ev('2', 'g1')]);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.docs.map((d: any) => [d.ok, d.rev]), [[true, 1], [true, 1]]);
  assert.equal(r.body.events.ok.length, 2);
  r = await push(manager, [], [ev('2', 'g1'), ev('1', 'g1'), ev('3', 'g1')]);
  assert.equal(r.body.events.ok.length, 3);
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM events WHERE game_id = 'g1'`;
  assert.equal(n, 3);
  // delete refused for a manager, server copy returned
  r = await push(manager, [{ kind: 'game', id: 'g1', baseRev: 1, doc: { ...game('g1', 's1'), deleted: true, updated: 2 } }]);
  assert.equal(r.body.docs[0].ok, false);
  assert.match(r.body.docs[0].error, /delete/);
  assert.equal(r.body.docs[0].doc.deleted, undefined);
  // a coach can
  r = await push(coachB, [{ kind: 'game', id: 'g1', baseRev: 1, doc: { ...game('g1', 's1'), deleted: true, updated: 2 } }]);
  assert.equal(r.body.docs[0].ok, true);
  r = await push(coachB, [{ kind: 'game', id: 'g1', baseRev: 2, doc: { ...game('g1', 's1'), updated: 3 } }]);
  assert.equal(r.body.docs[0].rev, 3);
  // events for a game in another org are refused
  r = await push(manager, [], [ev('9', 'not-a-game')]);
  assert.equal(r.body.events.rejected.length, 1);
});

test('sync: concurrent edits merge by field; same-field clash is kept as a conflict', async () => {
  const base = game('g2', 's1', { venue: 'A', level: 'Varsity' });
  await push(coachA, [{ kind: 'game', id: 'g2', baseRev: 0, doc: base }]);
  // both devices start from rev 1
  await push(coachA, [{ kind: 'game', id: 'g2', baseRev: 1, doc: { ...base, venue: 'B', updated: 10 } }]);
  let r = await push(manager, [{ kind: 'game', id: 'g2', baseRev: 1, doc: { ...base, level: 'JV', updated: 11 } }]);
  assert.equal(r.body.docs[0].doc.venue, 'B');
  assert.equal(r.body.docs[0].doc.level, 'JV');
  assert.equal(r.body.docs[0].conflicts, undefined);
  // both change venue from rev 3
  await push(coachA, [{ kind: 'game', id: 'g2', baseRev: 3, doc: { ...r.body.docs[0].doc, venue: 'C', updated: 20 } }]);
  r = await push(manager, [{ kind: 'game', id: 'g2', baseRev: 3, doc: { ...r.body.docs[0].doc, venue: 'D', updated: 15 } }]);
  assert.equal(r.body.docs[0].doc.venue, 'C'); // newer edit wins
  assert.deepEqual(r.body.docs[0].conflicts, ['venue']);
  const c = await coachA.get(`/api/orgs/${orgId}/conflicts`);
  assert.equal(c.body.conflicts[0].lost, 'D');
  assert.equal((await coachA.post(`/api/orgs/${orgId}/conflicts/${c.body.conflicts[0].id}/resolve`)).status, 200);
  assert.equal((await coachA.get(`/api/orgs/${orgId}/conflicts`)).body.conflicts.length, 0);
});

test('viewers see only their seasons, without private data, and cannot write', async () => {
  await push(coachA, [
    { kind: 'season', id: 's0', baseRev: 0, doc: { id: 's0', name: '2025-26', updated: 1 } },
    { kind: 'game', id: 'g0', baseRev: 0, doc: game('g0', 's0') },
    { kind: 'teamSeason', id: 's1:t1', baseRev: 0, doc: { id: 's1:t1', seasonId: 's1', teamId: 't1', players: game('x', 's1').home.players, staff: [{ id: 'c', name: 'Coach', role: 'Head', email: 'coach@x.test' }], updated: 1 } },
  ], [ev('n1', 'g2', 'note', { text: 'bench talk' }), ev('g5', 'g2')]);
  const r = await coachA.post(`/api/orgs/${orgId}/seasons/s1/access`, { people: [{ email: 'mom@x.test', label: 'Ann (Parent)' }, { email: 'bad' }] });
  assert.deepEqual([r.body.added, r.body.invited, r.body.skipped], [1, 1, 1]);
  assert.equal((await manager.post(`/api/orgs/${orgId}/seasons/s1/access`, { people: [{ email: 'x@x.test' }] })).status, 403);
  const mom = await signIn('mom@x.test');
  const me = (await mom.get('/api/auth/me')).body.me;
  assert.deepEqual([me.orgs[0].role, me.orgs[0].seasons], ['viewer', ['s1']]);
  const p = (await mom.get(`/api/sync/pull?org=${orgId}&since=0`)).body;
  assert.deepEqual(p.docs.filter((d: any) => d.kind === 'season').map((d: any) => d.id), ['s1']);
  assert.ok(!p.docs.some((d: any) => d.id === 'g0'));
  const g2 = p.docs.find((d: any) => d.id === 'g2').doc;
  assert.equal(g2.notes, '');
  assert.equal(g2.home.players[0].notes, undefined);
  assert.equal(g2.home.players[0].contacts, undefined);
  assert.equal(p.docs.find((d: any) => d.kind === 'teamSeason').doc.staff[0].email, undefined);
  assert.ok(!p.events.some((e: any) => e.type === 'note'));
  assert.ok(p.events.some((e: any) => e.id === 'ev-g5-xxxxxxxx'));
  // can't write
  const w = await push(mom, [{ kind: 'game', id: 'g2', baseRev: 1, doc: game('g2', 's1') }], [ev('m1', 'g2')]);
  assert.equal(w.body.docs[0].ok, false);
  assert.equal(w.body.events.rejected.length, 1);
  // scores hidden by org setting -> no events; access fingerprint changes so the app resyncs
  assert.equal((await coachA.patch(`/api/orgs/${orgId}`, { settings: { viewer: { scores: false } } })).status, 200);
  const p2 = (await mom.get(`/api/sync/pull?org=${orgId}&since=${p.cursor}&access=${p.access}`)).body;
  assert.equal(p2.reset, true);
  assert.equal(p2.events.length, 0);
  // deactivated for the season -> no access at all
  await coachA.patch(`/api/orgs/${orgId}/seasons/s1/access/${me.id}`, { active: false });
  assert.equal((await mom.get(`/api/sync/pull?org=${orgId}&since=0`)).status, 403);
  // staff private notes still there for coaches
  const staff = (await coachA.get(`/api/sync/pull?org=${orgId}&since=0`)).body;
  assert.equal(staff.docs.find((d: any) => d.id === 'g2').doc.home.players[0].notes, 'secret scouting');
});

test('public link: off by default, trimmed, revocable', async () => {
  const anon = new Client();
  let s = await coachA.get(`/api/orgs/${orgId}/games/g2/public`);
  assert.equal(s.body.enabled, false);
  assert.equal((await manager.post(`/api/orgs/${orgId}/games/g2/public`, { enabled: true })).status, 403);
  s = await coachA.post(`/api/orgs/${orgId}/games/g2/public`, { enabled: true });
  const token = s.body.token;
  assert.ok(token.length >= 40);
  await push(coachA, [], [ev('sh', 'g2', 'shift', { team: 'home', player: 'p1', action: 'on' })]);
  const v = await anon.get(`/api/public/${token}`);
  assert.equal(v.status, 200);
  const types = new Set(v.body.events.map((e: any) => e.type));
  assert.ok(!types.has('shift') && !types.has('note'));
  const goal = v.body.events.find((e: any) => e.type === 'goal');
  assert.equal(goal.data.x, undefined);
  assert.equal(goal.data.scorer, 'p1');
  assert.equal(v.body.game.notes, '');
  assert.equal(v.body.game.home.players[0].notes, undefined);
  assert.equal(v.body.game.home.players[0].contacts, undefined);
  const s2 = await coachA.post(`/api/orgs/${orgId}/games/g2/public`, { regenerate: true });
  assert.equal((await anon.get(`/api/public/${token}`)).status, 404);
  assert.equal((await anon.get(`/api/public/${s2.body.token}`)).status, 200);
  await coachA.post(`/api/orgs/${orgId}/games/g2/public`, { enabled: false });
  assert.equal((await anon.get(`/api/public/${s2.body.token}`)).status, 404);
});

test('scorer lease: second device is told who is scoring and can take over', async () => {
  let r = await manager.post(`/api/orgs/${orgId}/games/g2/lease`, { deviceId: 'tablet' });
  assert.equal(r.body.ok, true);
  r = await coachA.post(`/api/orgs/${orgId}/games/g2/lease`, { deviceId: 'phone' });
  assert.equal(r.body.ok, false);
  assert.ok(r.body.holder.name);
  r = await coachA.post(`/api/orgs/${orgId}/games/g2/lease`, { deviceId: 'phone', take: true });
  assert.equal(r.body.ok, true);
});

test('logged-out requests are refused; disabled users lose their sessions', async () => {
  const anon = new Client();
  assert.equal((await anon.get(`/api/sync/pull?org=${orgId}`)).status, 401);
  assert.equal((await anon.get('/api/ext/team/4181-waltham')).status, 401);
  assert.equal((await anon.get('/api/admin/orgs')).status, 401);
  assert.equal((await coachA.get('/api/admin/orgs')).status, 403);
  const mgr = (await manager.get('/api/auth/me')).body.me;
  assert.equal((await root.patch(`/api/admin/users/${mgr.id}`, { disabled: true })).status, 200);
  assert.equal((await manager.get('/api/auth/me')).status, 401);
  assert.equal((await push(manager, [], [ev('late', 'g2')])).status, 401);
});

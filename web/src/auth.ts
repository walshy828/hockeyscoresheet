/**
 * Accounts on this device.
 *
 * Signing in online gets a session cookie from the server and the person's profile, organizations and roles.
 * We keep a copy of that, plus a PBKDF2 verifier of their password, in a small device-wide database. That lets
 * the same person sign in again with no connection (at a rink with bad Wi-Fi) for up to 30 days since the last
 * online check. Everything they do offline is kept in their own local database and synced when the network
 * is back, under their session.
 */
import Dexie, { type Table } from 'dexie';
import { useSyncExternalStore } from 'react';
import { can, type Action, type Me, type Membership } from '../../shared/src/permissions.ts';

export interface Account {
  id: string;
  email: string;
  name: string;
  me: Me;
  verifier?: { salt: string; hash: string; iter: number };
  /** last time the server confirmed this account (ms) */
  lastOnline: number;
  lastUsed: number;
}
interface Kv { key: string; value: unknown }

class AuthDb extends Dexie {
  accounts!: Table<Account, string>;
  kv!: Table<Kv, string>;
  constructor() {
    super('hs-auth');
    this.version(1).stores({ accounts: 'id, email, lastUsed', kv: 'key' });
  }
}
export const authDb = new AuthDb();

export const OFFLINE_DAYS = 30;
const ITER = 210_000;

export type AuthState =
  | { status: 'loading' }
  | { status: 'signedOut' }
  | { status: 'signedIn'; me: Me; org: Membership | null; offline: boolean; sessionOk: boolean };

let state: AuthState = { status: 'loading' };
const subs = new Set<() => void>();
const set = (s: AuthState) => { state = s; subs.forEach((f) => f()); };
export const getAuth = () => state;
export const onAuthChange = (f: () => void) => { subs.add(f); return () => subs.delete(f); };
export const useAuth = (): AuthState => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state);

/** The signed-in person's role in the current organization. */
export function useRole() {
  const a = useAuth();
  return a.status === 'signedIn' ? a.org?.role ?? null : null;
}
export function useCan(action: Action) { return can(useRole(), action); }
export const canNow = (action: Action) => state.status === 'signedIn' && can(state.org?.role, action);

// ---------- API ----------

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
/** Network failure (offline), as opposed to the server saying no. */
export class OfflineError extends Error {}

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, { method, credentials: 'same-origin', headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new OfflineError('No connection'); }
  // a proxy in front of a server that is down (or a captive rink Wi-Fi) is the same as no connection
  if (r.status === 502 || r.status === 503 || r.status === 504) throw new OfflineError('Server unreachable');
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && state.status === 'signedIn') set({ ...state, sessionOk: false });
    throw new ApiError(r.status, j.error || `HTTP ${r.status}`);
  }
  return j as T;
}

// ---------- password verifier for offline sign-in ----------

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(password: string, salt: Uint8Array, iter: number) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: iter }, key, 256);
}

export async function makeVerifier(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: b64(salt), hash: b64(await derive(password, salt, ITER)), iter: ITER };
}

export async function checkVerifier(password: string, v: NonNullable<Account['verifier']>) {
  const h = new Uint8Array(await derive(password, unb64(v.salt), v.iter));
  const want = unb64(v.hash);
  if (h.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < h.length; i++) diff |= h[i] ^ want[i];
  return diff === 0;
}

// ---------- session lifecycle ----------

type Opener = (userId: string, orgId: string | null) => Promise<void>;
let openData: Opener = async () => {};
/** db.ts registers how to open a person's local data (avoids an import cycle). */
export const setDataOpener = (f: Opener) => { openData = f; };

async function remember(me: Me, password?: string) {
  const prev = await authDb.accounts.get(me.id);
  const verifier = password ? await makeVerifier(password) : prev?.verifier;
  await authDb.accounts.put({ id: me.id, email: me.email, name: me.name, me, verifier, lastOnline: Date.now(), lastUsed: Date.now() });
  // keep the 5 most recent people on this device
  const all = await authDb.accounts.orderBy('lastUsed').reverse().toArray();
  for (const a of all.slice(5)) await authDb.accounts.delete(a.id);
}

async function pickOrg(me: Me, wanted?: string | null): Promise<Membership | null> {
  const saved = wanted ?? ((await authDb.kv.get(`org:${me.id}`))?.value as string | undefined);
  return me.orgs.find((o) => o.orgId === saved) ?? me.orgs[0] ?? null;
}

async function enter(me: Me, offline: boolean, sessionOk: boolean, orgId?: string | null) {
  const org = await pickOrg(me, orgId);
  await authDb.kv.put({ key: 'current', value: me.id });
  if (org) await authDb.kv.put({ key: `org:${me.id}`, value: org.orgId });
  await openData(me.id, org?.orgId ?? null);
  set({ status: 'signedIn', me, org, offline, sessionOk });
}

/** On app start: resume the last person on this device, checking with the server when online. */
export async function restore() {
  const cur = (await authDb.kv.get('current'))?.value as string | undefined;
  const acct = cur ? await authDb.accounts.get(cur) : undefined;
  try {
    const { me } = await api<{ me: Me }>('GET', '/api/auth/me');
    if (acct && acct.id !== me.id) { /* another person's cookie: theirs wins */ }
    await remember(me);
    await enter(me, false, true);
  } catch (e) {
    if (e instanceof OfflineError && acct && Date.now() - acct.lastOnline < OFFLINE_DAYS * 86400_000) {
      await enter(acct.me, true, true); // still signed in on this device; the cookie is checked when the network returns
      return;
    }
    set({ status: 'signedOut' });
  }
}

/** Re-check the session and refresh roles (after reconnecting, or after an admin change). */
export async function refreshMe(): Promise<Me | null> {
  if (state.status !== 'signedIn') return null;
  try {
    const { me } = await api<{ me: Me }>('GET', '/api/auth/me');
    if (me.id !== state.me.id) { set({ ...state, sessionOk: false }); return null; }
    await remember(me);
    const org = me.orgs.find((o) => o.orgId === (state.status === 'signedIn' ? state.org?.orgId : '')) ?? me.orgs[0] ?? null;
    const orgChanged = org?.orgId !== (state.status === 'signedIn' ? state.org?.orgId : undefined);
    if (orgChanged) await openData(me.id, org?.orgId ?? null);
    set({ status: 'signedIn', me, org, offline: false, sessionOk: true });
    return me;
  } catch (e) {
    if (e instanceof OfflineError) { if (state.status === 'signedIn') set({ ...state, offline: true }); return null; }
    if (e instanceof ApiError && e.status === 401 && state.status === 'signedIn') set({ ...state, offline: false, sessionOk: false });
    return null;
  }
}

/** Email + password. Works offline for anyone who signed in here before. */
export async function login(email: string, password: string): Promise<void> {
  try {
    const { me } = await api<{ me: Me }>('POST', '/api/auth/login', { email, password, device: navigator.userAgent.slice(0, 120) });
    await remember(me, password);
    await enter(me, false, true);
  } catch (e) {
    if (!(e instanceof OfflineError)) throw e;
    const acct = await authDb.accounts.where('email').equals(email.trim().toLowerCase()).first();
    if (!acct) throw new Error("You're offline, and this account hasn't signed in on this device before. Connect to sign in.");
    await offlineLogin(acct, password);
  }
}

export async function offlineLogin(acct: Account, password: string) {
  if (!acct.verifier) throw new Error('This account has no password on this device. Connect and use an emailed sign-in link, then set a password.');
  if (Date.now() - acct.lastOnline > OFFLINE_DAYS * 86400_000) throw new Error(`Offline sign-in works for ${OFFLINE_DAYS} days after the last online sign-in. Connect to sign in.`);
  if (!(await checkVerifier(password, acct.verifier))) throw new Error('Password is wrong');
  await authDb.accounts.update(acct.id, { lastUsed: Date.now() });
  await enter(acct.me, true, false);
}

/** Emailed link (magic link or invite). */
export async function linkSignIn(token: string): Promise<{ needsPassword: boolean }> {
  const r = await api<{ me: Me; needsPassword: boolean }>('POST', '/api/auth/link', { token, device: navigator.userAgent.slice(0, 120) });
  await remember(r.me);
  await enter(r.me, false, true);
  return { needsPassword: r.needsPassword };
}

export async function resetPassword(token: string, password: string) {
  const { me } = await api<{ me: Me }>('POST', '/api/auth/reset', { token, password, device: navigator.userAgent.slice(0, 120) });
  await remember(me, password);
  await enter(me, false, true);
}

export async function setPassword(password: string, current?: string) {
  const { me } = await api<{ me: Me }>('POST', '/api/auth/password', { password, current });
  await remember(me, password);
  if (state.status === 'signedIn') set({ ...state, me });
}

export async function updateProfile(p: { name?: string; phone?: string }) {
  const { me } = await api<{ me: Me }>('PATCH', '/api/auth/profile', p);
  await remember(me);
  if (state.status === 'signedIn') set({ ...state, me });
}

export async function switchOrg(orgId: string) {
  if (state.status !== 'signedIn') return;
  await enter(state.me, state.offline, state.sessionOk, orgId);
}

/**
 * Sign out. Unsynced work stays in this person's local database and is sent next time they sign in here.
 * `forget` also removes the offline sign-in for this device.
 */
export async function logout(forget = false) {
  const id = state.status === 'signedIn' ? state.me.id : undefined;
  await api('POST', '/api/auth/logout').catch(() => {});
  await authDb.kv.delete('current');
  if (forget && id) await authDb.accounts.delete(id);
  await openData('', null);
  set({ status: 'signedOut' });
}

export const recentAccounts = () => authDb.accounts.orderBy('lastUsed').reverse().toArray();

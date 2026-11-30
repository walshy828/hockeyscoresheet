import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate, useParams } from 'react-router-dom';
import { api, refreshMe, switchOrg, useAuth, useCan } from '../auth.ts';
import { db } from '../db.ts';
import { Confirm, toast } from '../components/ui.tsx';
import { ROLE_HELP, ROLE_LABEL, STAFF_ROLES, viewerSettings, type StaffRole, type ViewerSettings } from '../../../shared/src/permissions.ts';
import type { Contact } from '../../../shared/src/types.ts';
import { useSeasons } from '../seasons.ts';

interface Member { id: string; email: string; name: string; role: StaffRole; title: string; active: boolean; pending: boolean; disabled: boolean }
interface Conflict { id: string; kind: string; doc_id: string; field: string; lost: unknown; won: unknown; at: string; lost_by: string | null; lost_by_email: string | null; won_by: string | null; won_by_email: string | null }
interface AuditEntry { id: number; action: string; kind: string | null; target: string | null; detail: any; at: string; email: string | null; name: string | null; org?: string | null }

function useLoad<T>(url: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    if (!url) return;
    try { setData(await api<T>('GET', url)); setErr(''); } catch (e) { setErr((e as Error).message); }
  }, [url, ...deps]);
  useEffect(() => { void load(); }, [load]);
  return { data, err, reload: load };
}

const when = (s: string) => new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Settings → Organization: staff and roles, player/family settings, sync conflicts and the activity log. */
export function Organization() {
  const nav = useNavigate();
  const auth = useAuth();
  const org = auth.status === 'signedIn' ? auth.org : null;
  const canMembers = useCan('org.members'), canSettings = useCan('org.settings'), canAccess = useCan('season.access'), canMerge = useCan('game.merge'), canAudit = useCan('audit.view');
  if (!org || auth.status !== 'signedIn') return null;
  const orgs = auth.me.orgs;
  return (
    <div className="page">
      <div className="topbar"><button className="btn icon ghost" aria-label="Back" onClick={() => nav('/settings')}>‹</button><h1>{org.orgName}</h1></div>
      <div className="col">
        {orgs.length > 1 && (
          <label className="field"><span>Organization</span>
            <select value={org.orgId} onChange={(e) => void switchOrg(e.target.value).then(() => nav('/'))}>
              {orgs.map((o) => <option key={o.orgId} value={o.orgId}>{o.orgName} · {ROLE_LABEL[o.role]}</option>)}
            </select>
          </label>
        )}
        <div className="card col">
          <span className="muted small">Your role</span>
          <b>{org.title ? `${org.title} · ` : ''}{ROLE_LABEL[org.role]}</b>
          <span className="muted small">{ROLE_HELP[org.role]}</span>
        </div>
        {canAccess && <Staff orgId={org.orgId} canEdit={canMembers} />}
        {canAccess && <SeasonsAccess />}
        {canSettings && <ViewerSettingsCard orgId={org.orgId} current={viewerSettings(org.settings)} />}
        {canMerge && <Conflicts orgId={org.orgId} />}
        {canAudit && <Activity url={`/api/orgs/${org.orgId}/audit`} />}
      </div>
    </div>
  );
}

function Staff({ orgId, canEdit }: { orgId: string; canEdit: boolean }) {
  const auth = useAuth();
  const { data, err, reload } = useLoad<{ members: Member[] }>(`/api/orgs/${orgId}/members`);
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState(''); const [name, setName] = useState(''); const [role, setRole] = useState<StaffRole>('manager'); const [title, setTitle] = useState('');
  const [removing, setRemoving] = useState<Member | null>(null);
  const myId = auth.status === 'signedIn' ? auth.me.id : '';
  const act = async (f: () => Promise<unknown>, ok?: string) => {
    try { await f(); if (ok) toast(ok); await reload(); await refreshMe(); } catch (e) { toast((e as Error).message); }
  };
  const members = data?.members ?? [];
  const admins = members.filter((m) => m.role === 'admin' && m.active && !m.disabled).length;
  return (
    <div className="card col">
      <div className="row"><h3 className="grow">Staff</h3>{canEdit && <button className="btn sm primary" onClick={() => setAdding(!adding)}>＋ Add</button>}</div>
      <span className="muted small">Team Admins manage everything, including people. Every organization keeps at least one.</span>
      {err && <div className="banner">{err}</div>}
      {adding && (
        <form className="col subcard" onSubmit={(e) => { e.preventDefault(); void act(() => api('POST', `/api/orgs/${orgId}/members`, { email, name, role, title }), `Invite sent to ${email}`).then(() => { setAdding(false); setEmail(''); setName(''); setTitle(''); }); }}>
          <label className="field"><span>Email</span><input type="email" required autoCapitalize="off" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <div className="row wrap">
            <label className="field grow"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label className="field grow"><span>Title (optional)</span><input value={title} placeholder="Head Coach" onChange={(e) => setTitle(e.target.value)} /></label>
          </div>
          <label className="field"><span>Role</span>
            <select value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>{STAFF_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>
          </label>
          <span className="muted small">{ROLE_HELP[role]}</span>
          <button className="btn primary" type="submit">Send invite</button>
        </form>
      )}
      {members.map((m) => (
        <div key={m.id} className={`personrow ${m.active ? '' : 'off'}`}>
          <div className="grow" style={{ minWidth: 0 }}>
            <b className="ellip" style={{ display: 'block' }}>{m.name || m.email}{m.id === myId ? ' (you)' : ''}</b>
            <span className="muted small ellip" style={{ display: 'block' }}>{m.email}{m.pending ? ' · invited, not signed in yet' : ''}{!m.active ? ' · inactive' : ''}{m.disabled ? ' · account disabled' : ''}</span>
          </div>
          {canEdit ? (
            <div className="row wrap" style={{ justifyContent: 'flex-end' }}>
              <input aria-label={`Title for ${m.email}`} placeholder="Title" style={{ width: 120 }} defaultValue={m.title} onBlur={(e) => e.target.value !== m.title && void act(() => api('PATCH', `/api/orgs/${orgId}/members/${m.id}`, { title: e.target.value }))} />
              <select aria-label={`Role for ${m.email}`} value={m.role} onChange={(e) => void act(() => api('PATCH', `/api/orgs/${orgId}/members/${m.id}`, { role: e.target.value }), 'Role changed')}
                disabled={m.role === 'admin' && admins <= 1 && m.active}>
                {STAFF_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
              {m.pending && <button className="btn sm" onClick={() => void act(() => api('POST', `/api/orgs/${orgId}/members/${m.id}/resend`), 'Invite re-sent')}>Resend</button>}
              <button className="btn sm" disabled={m.role === 'admin' && admins <= 1 && m.active} onClick={() => void act(() => api('PATCH', `/api/orgs/${orgId}/members/${m.id}`, { active: !m.active }), m.active ? 'Deactivated' : 'Reactivated')}>{m.active ? 'Deactivate' : 'Reactivate'}</button>
              <button className="btn sm icon danger" aria-label={`Remove ${m.email}`} disabled={m.role === 'admin' && admins <= 1 && m.active} onClick={() => setRemoving(m)}>✕</button>
            </div>
          ) : <span className="badge">{m.title || ROLE_LABEL[m.role]}</span>}
        </div>
      ))}
      {canEdit && admins <= 1 && <span className="muted small">To change the only Team Admin, first make someone else Team Admin.</span>}
      {removing && <Confirm danger title={`Remove ${removing.name || removing.email}?`} body="They lose access to this organization. Their account and anything they recorded stay." confirm="Remove"
        onNo={() => setRemoving(null)} onYes={() => { const m = removing; setRemoving(null); void act(() => api('DELETE', `/api/orgs/${orgId}/members/${m.id}`), 'Removed'); }} />}
    </div>
  );
}

function SeasonsAccess() {
  const nav = useNavigate();
  const seasons = useSeasons();
  return (
    <div className="card col">
      <h3>Players &amp; families</h3>
      <span className="muted small">Read-only access, given per season. Each new season starts empty, so last year's players don't carry over unless you add them.</span>
      {seasons.length === 0 && <span className="muted small">Create a season first.</span>}
      {seasons.map((s) => <button key={s.id} className="choice" onClick={() => nav(`/org/season/${s.id}`)}><span className="ico">👪</span><span><b>{s.name}</b><small>Who can see this season</small></span></button>)}
    </div>
  );
}

function ViewerSettingsCard({ orgId, current }: { orgId: string; current: ViewerSettings }) {
  const [v, setV] = useState(current);
  const save = async (next: ViewerSettings) => {
    setV(next);
    try { await api('PATCH', `/api/orgs/${orgId}`, { settings: { viewer: next } }); await refreshMe(); toast('Saved'); } catch (e) { toast((e as Error).message); setV(current); }
  };
  const row = (k: keyof ViewerSettings, label: string, help: string) => (
    <label className="row" key={k}><input type="checkbox" style={{ width: 24, minHeight: 24 }} checked={v[k]} onChange={(e) => void save({ ...v, [k]: e.target.checked })} />
      <span className="grow"><b>{label}</b><span className="muted small" style={{ display: 'block' }}>{help}</span></span></label>
  );
  return (
    <div className="card col">
      <h3>What players &amp; families see</h3>
      <span className="muted small">They always see the schedule, rosters (names and numbers) and teams. Coaching notes, scouting and contact details are never shown.</span>
      {row('scores', 'Scores & live games', 'Box scores, goals, penalties, and games as they happen.')}
      {row('stats', 'Season stats & insights', 'Player stats and the season insights page.')}
      {row('pastSeasons', 'Earlier seasons', "Seasons before their latest one, for players who've been with you a few years.")}
    </div>
  );
}

const show = (v: unknown) => (v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v).slice(0, 120) : String(v));

function Conflicts({ orgId }: { orgId: string }) {
  const { data, reload } = useLoad<{ conflicts: Conflict[] }>(`/api/orgs/${orgId}/conflicts`);
  const list = data?.conflicts ?? [];
  const table = (k: string) => ({ season: db.seasons, team: db.teams, teamSeason: db.teamSeasons, game: db.games } as Record<string, any>)[k];
  const restore = async (c: Conflict) => {
    const t = table(c.kind);
    const cur = await t?.get(c.doc_id);
    if (!cur) { toast('That item is not on this device yet'); return; }
    await t.put({ ...cur, [c.field]: c.lost, updated: Date.now() });
    await api('POST', `/api/orgs/${orgId}/conflicts/${c.id}/resolve`);
    toast('Restored. It syncs like any other change.');
    await reload();
  };
  return (
    <div className="card col">
      <h3>Sync conflicts {list.length ? <span className="badge warn">{list.length}</span> : null}</h3>
      <span className="muted small">When two people change the same thing while offline, the newer change is kept and the other is saved here so you can put it back.</span>
      {list.length === 0 && <span className="muted small">Nothing to review.</span>}
      {list.map((c) => (
        <div key={c.id} className="subcard col">
          <b>{c.kind} · {c.field}</b>
          <span className="small">Kept: <code>{show(c.won)}</code>{c.won_by || c.won_by_email ? ` (${c.won_by || c.won_by_email})` : ''}</span>
          <span className="small">Replaced: <code>{show(c.lost)}</code>{c.lost_by || c.lost_by_email ? ` (${c.lost_by || c.lost_by_email})` : ''}</span>
          <span className="muted small">{when(c.at)}</span>
          <div className="row">
            <button className="btn sm grow" onClick={() => void restore(c)}>Use the replaced value</button>
            <button className="btn sm grow" onClick={async () => { await api('POST', `/api/orgs/${orgId}/conflicts/${c.id}/resolve`); await reload(); }}>Keep as is</button>
          </div>
        </div>
      ))}
    </div>
  );
}

const ACTION_TEXT: Record<string, string> = {
  'login': 'signed in', 'login.magic': 'signed in with an email link', 'login.invite': 'accepted an invite', 'password.reset': 'reset their password', 'password.change': 'changed their password',
  'create': 'created', 'delete': 'deleted', 'restore': 'restored', 'merge': 'merged a duplicate game', 'game.takeover': 'took over scoring',
  'member.add': 'added a staff member', 'member.update': 'changed a staff member', 'member.remove': 'removed a staff member',
  'access.add': 'gave players/families access', 'access.update': 'changed player/family access',
  'share.on': 'turned on a public link', 'share.off': 'turned off a public link', 'share.regenerate': 'made a new public link',
  'org.create': 'created the organization', 'org.update': 'changed the organization', 'org.settings': 'changed viewer settings',
  'user.update': 'changed an account', 'user.reset': 'sent a password reset',
};

export function Activity({ url }: { url: string }) {
  const { data } = useLoad<{ entries: AuditEntry[] }>(url);
  const [n, setN] = useState(30);
  const list = data?.entries ?? [];
  return (
    <div className="card col">
      <h3>Activity</h3>
      {list.length === 0 && <span className="muted small">Nothing yet.</span>}
      {list.slice(0, n).map((e) => (
        <div key={e.id} className="small auditrow">
          <span className="muted">{when(e.at)}</span>{' '}
          <b>{e.name || e.email || 'system'}</b> {ACTION_TEXT[e.action] ?? e.action}
          {e.kind ? ` ${e.kind === 'teamSeason' ? 'roster' : e.kind}` : ''}{e.detail?.name ? ` “${e.detail.name}”` : ''}{e.detail?.email ? ` ${e.detail.email}` : ''}{e.org ? ` · ${e.org}` : ''}
        </div>
      ))}
      {list.length > n && <button className="btn sm" onClick={() => setN(n + 50)}>Show more</button>}
    </div>
  );
}

// ================= Season people =================

interface Person { id: string; email: string; name: string; label: string; active: boolean; pending: boolean }

/** /org/season/:sid — who (players & families) can see this season. */
export function SeasonPeople() {
  const { sid } = useParams();
  const nav = useNavigate();
  const auth = useAuth();
  const orgId = auth.status === 'signedIn' ? auth.org?.orgId : undefined;
  const season = useLiveQuery(() => db.seasons.get(sid!), [sid]);
  const rosters = useLiveQuery(() => db.teamSeasons.where('seasonId').equals(sid!).toArray(), [sid]) ?? [];
  const { data, err, reload } = useLoad<{ people: Person[] }>(orgId && sid ? `/api/orgs/${orgId}/seasons/${sid}/access` : null);
  const [email, setEmail] = useState(''); const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const people = data?.people ?? [];

  // everyone with an email on my team's roster this season
  const fromRoster = useMemo(() => {
    const ts = rosters.find((r) => r.teamId === season?.myTeamId);
    const out: Array<{ email: string; name: string; label: string }> = [];
    for (const p of ts?.players ?? []) for (const c of (p.contacts ?? []) as Contact[]) {
      if (c.email) out.push({ email: c.email.trim().toLowerCase(), name: c.label === 'Player' ? p.name : '', label: `${p.name || `#${p.number}`} (${c.label})` });
    }
    return out;
  }, [rosters, season?.myTeamId]);
  const active = new Set(people.filter((p) => p.active).map((p) => p.email.toLowerCase()));
  const newFromRoster = fromRoster.filter((p) => !active.has(p.email));

  const add = async (list: Array<{ email: string; name?: string; label?: string }>) => {
    setBusy(true);
    try {
      const r = await api<{ added: number; invited: number; already: number; skipped: number }>('POST', `/api/orgs/${orgId}/seasons/${sid}/access`, { people: list });
      toast(`${r.added} added${r.invited ? ` (${r.invited} invited by email)` : ''}${r.already ? `, ${r.already} already had access` : ''}${r.skipped ? `, ${r.skipped} skipped (not an email)` : ''}`);
      await reload();
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const patch = async (p: Person, body: Record<string, unknown>) => {
    try { await api('PATCH', `/api/orgs/${orgId}/seasons/${sid}/access/${p.id}`, body); await reload(); } catch (e) { toast((e as Error).message); }
  };

  if (!season) return <div className="page muted">Loading…</div>;
  return (
    <div className="page">
      <div className="topbar"><button className="btn icon ghost" aria-label="Back" onClick={() => nav(-1)}>‹</button><h1>{season.name}: players &amp; families</h1></div>
      <div className="col">
        {err && <div className="banner">{err}{season.dirty ? ' This season has not synced yet; connect and try again.' : ''}</div>}
        <div className="card col">
          <h3>From the roster</h3>
          <span className="muted small">Add player and parent emails on each player's card (ⓘ on the team roster). Everyone listed gets read-only access to {season.name} and an email to sign in.</span>
          {fromRoster.length === 0 ? <span className="muted small">No emails on {season.name}'s roster yet.</span>
            : <button className="btn primary" disabled={busy || !newFromRoster.length} onClick={() => void add(newFromRoster)}>{newFromRoster.length ? `Invite roster (${newFromRoster.length} new)` : 'Everyone on the roster has access'}</button>}
          <span className="muted small">New season? Copy last season's roster forward on the Season page (graduates are left off), then invite the roster here. Players from last year only see this season once you invite them.</span>
        </div>
        <form className="card col" onSubmit={(e) => { e.preventDefault(); void add([{ email, label }]).then(() => { setEmail(''); setLabel(''); }); }}>
          <h3>Add someone</h3>
          <div className="row wrap">
            <input className="grow" type="email" required placeholder="email@example.com" aria-label="Email" autoCapitalize="off" value={email} onChange={(e) => setEmail(e.target.value)} />
            <input className="grow" placeholder="Who (e.g. Ann Smith, parent)" aria-label="Label" value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <button className="btn" type="submit" disabled={busy || !email}>Add</button>
        </form>
        <div className="card col">
          <h3>Who has access ({people.filter((p) => p.active).length})</h3>
          {people.length === 0 && <span className="muted small">Nobody yet.</span>}
          {people.map((p) => (
            <div key={p.id} className={`personrow ${p.active ? '' : 'off'}`}>
              <div className="grow" style={{ minWidth: 0 }}>
                <b className="ellip" style={{ display: 'block' }}>{p.label || p.name || p.email}</b>
                <span className="muted small ellip" style={{ display: 'block' }}>{p.email}{p.pending ? ' · invited' : ''}{p.active ? '' : ' · no access'}</span>
              </div>
              {p.pending && p.active && <button className="btn sm" onClick={async () => { try { await api('POST', `/api/orgs/${orgId}/members/${p.id}/resend`); toast('Invite re-sent'); } catch (e) { toast((e as Error).message); } }}>Resend</button>}
              <button className="btn sm" onClick={() => void patch(p, { active: !p.active })}>{p.active ? 'Remove access' : 'Give access'}</button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

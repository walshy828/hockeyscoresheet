import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, refreshMe, useAuth } from '../auth.ts';
import { toast } from '../components/ui.tsx';
import { Activity } from './Organization.tsx';

interface OrgRow { id: string; name: string; disabled: boolean; staff: number; viewers: number; admins: Array<{ id: string; email: string; name: string; pending: boolean }> }
interface UserRow { id: string; email: string; name: string; sysadmin: boolean; disabled: boolean; last_login: string | null; orgs: Array<{ org: string; role: string }> }

/** System Admin: organizations and their Team Admins, accounts, and the activity log across the install. */
export function Admin() {
  const nav = useNavigate();
  const auth = useAuth();
  const [tab, setTab] = useState<'orgs' | 'users' | 'activity'>('orgs');
  if (auth.status !== 'signedIn' || !auth.me.sysadmin) return <div className="page"><div className="card">System admins only.</div></div>;
  return (
    <div className="page">
      <div className="topbar"><button className="btn icon ghost" aria-label="Back" onClick={() => nav(auth.org ? '/settings' : '/')}>‹</button><h1>System admin</h1></div>
      <div className="col">
        <div className="seg" role="tablist">
          {([['orgs', 'Organizations'], ['users', 'Accounts'], ['activity', 'Activity']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
        </div>
        {tab === 'orgs' && <Orgs />}
        {tab === 'users' && <Users myId={auth.me.id} />}
        {tab === 'activity' && <Activity url="/api/admin/audit" />}
      </div>
    </div>
  );
}

function Orgs() {
  const [orgs, setOrgs] = useState<OrgRow[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [admins, setAdmins] = useState([{ email: '', name: '', title: 'Head Coach' }]);
  const [addFor, setAddFor] = useState<string | null>(null);
  const [addEmail, setAddEmail] = useState('');
  const load = useCallback(async () => { try { setOrgs((await api<{ orgs: OrgRow[] }>('GET', '/api/admin/orgs')).orgs); } catch (e) { toast((e as Error).message); } }, []);
  useEffect(() => { void load(); }, [load]);
  const act = async (f: () => Promise<unknown>, ok: string) => { try { await f(); toast(ok); await load(); await refreshMe(); } catch (e) { toast((e as Error).message); } };

  return (<>
    <button className="btn primary" onClick={() => setCreating(!creating)}>＋ New organization</button>
    {creating && (
      <form className="card col" onSubmit={(e) => { e.preventDefault(); void act(() => api('POST', '/api/admin/orgs', { name, admins }), `${name} created; invites sent`).then(() => { setCreating(false); setName(''); setAdmins([{ email: '', name: '', title: 'Head Coach' }]); }); }}>
        <label className="field"><span>Organization name</span><input required value={name} placeholder="Algonquin Hockey" onChange={(e) => setName(e.target.value)} /></label>
        <b>Team Admin{admins.length > 1 ? 's' : ''}</b>
        <span className="muted small">Every organization needs at least one. They get an email to sign in, then manage their own staff, players and families.</span>
        {admins.map((a, i) => (
          <div className="row wrap" key={i}>
            <input className="grow" type="email" required={i === 0} placeholder="email" aria-label="Team Admin email" autoCapitalize="off" value={a.email} onChange={(e) => setAdmins(admins.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)))} />
            <input className="grow" placeholder="Name" aria-label="Team Admin name" value={a.name} onChange={(e) => setAdmins(admins.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <input style={{ width: 130 }} placeholder="Title" aria-label="Title" value={a.title} onChange={(e) => setAdmins(admins.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
          </div>
        ))}
        <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setAdmins([...admins, { email: '', name: '', title: '' }])}>＋ Another Team Admin</button>
        <button className="btn primary" type="submit">Create and send invites</button>
      </form>
    )}
    {orgs?.length === 0 && <div className="card muted">No organizations yet.</div>}
    {orgs?.map((o) => (
      <div key={o.id} className={`card col ${o.disabled ? 'off' : ''}`}>
        <div className="row"><b className="grow">{o.name}</b>{o.disabled && <span className="badge">disabled</span>}</div>
        <span className="muted small">{o.staff} staff · {o.viewers} players/families</span>
        <span className="small">Team Admin: {o.admins.map((a) => `${a.name || a.email}${a.pending ? ' (invited)' : ''}`).join(', ') || <b style={{ color: 'var(--bad)' }}>none</b>}</span>
        {addFor === o.id ? (
          <form className="row" onSubmit={(e) => { e.preventDefault(); void act(() => api('POST', `/api/admin/orgs/${o.id}/admins`, { email: addEmail }), 'Team Admin added').then(() => { setAddFor(null); setAddEmail(''); }); }}>
            <input className="grow" type="email" required placeholder="email" aria-label="New Team Admin email" value={addEmail} onChange={(e) => setAddEmail(e.target.value)} />
            <button className="btn sm primary" type="submit">Add</button>
          </form>
        ) : (
          <div className="row wrap">
            <button className="btn sm" onClick={() => setAddFor(o.id)}>＋ Team Admin</button>
            <button className="btn sm" onClick={() => { const n = prompt('Rename organization', o.name); if (n?.trim()) void act(() => api('PATCH', `/api/admin/orgs/${o.id}`, { name: n.trim() }), 'Renamed'); }}>Rename</button>
            <button className={`btn sm ${o.disabled ? '' : 'danger'}`} onClick={() => void act(() => api('PATCH', `/api/admin/orgs/${o.id}`, { disabled: !o.disabled }), o.disabled ? 'Enabled' : 'Disabled')}>{o.disabled ? 'Enable' : 'Disable'}</button>
          </div>
        )}
      </div>
    ))}
  </>);
}

function Users({ myId }: { myId: string }) {
  const [q, setQ] = useState('');
  const [users, setUsers] = useState<UserRow[]>([]);
  const load = useCallback(async () => { try { setUsers((await api<{ users: UserRow[] }>('GET', `/api/admin/users?q=${encodeURIComponent(q)}`)).users); } catch (e) { toast((e as Error).message); } }, [q]);
  useEffect(() => { const t = setTimeout(() => void load(), 250); return () => clearTimeout(t); }, [load]);
  const act = async (f: () => Promise<unknown>, ok: string) => { try { await f(); toast(ok); await load(); } catch (e) { toast((e as Error).message); } };
  return (<>
    <input type="search" placeholder="Search name or email" aria-label="Search accounts" value={q} onChange={(e) => setQ(e.target.value)} />
    {users.map((u) => (
      <div key={u.id} className={`card col ${u.disabled ? 'off' : ''}`}>
        <div className="row"><b className="grow ellip">{u.name || u.email}</b>{u.sysadmin && <span className="badge">system admin</span>}{u.disabled && <span className="badge">disabled</span>}</div>
        <span className="muted small">{u.email} · {u.last_login ? `last sign-in ${new Date(u.last_login).toLocaleDateString()}` : 'never signed in'}</span>
        {u.orgs.length > 0 && <span className="small">{u.orgs.map((o) => `${o.org} (${o.role})`).join(', ')}</span>}
        {u.id !== myId && (
          <div className="row wrap">
            <button className="btn sm" onClick={() => void act(() => api('POST', `/api/admin/users/${u.id}/reset`), `Reset link sent to ${u.email}`)}>Send password reset</button>
            <button className={`btn sm ${u.disabled ? '' : 'danger'}`} onClick={() => void act(() => api('PATCH', `/api/admin/users/${u.id}`, { disabled: !u.disabled }), u.disabled ? 'Enabled' : 'Disabled and signed out')}>{u.disabled ? 'Enable' : 'Disable'}</button>
            <button className="btn sm" onClick={() => void act(() => api('PATCH', `/api/admin/users/${u.id}`, { sysadmin: !u.sysadmin }), 'Updated')}>{u.sysadmin ? 'Remove system admin' : 'Make system admin'}</button>
          </div>
        )}
      </div>
    ))}
  </>);
}

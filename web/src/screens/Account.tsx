import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate } from 'react-router-dom';
import { logout, switchOrg, updateProfile, useAuth } from '../auth.ts';
import { db } from '../db.ts';
import { pendingCount } from '../sync.ts';
import { Confirm, Sheet, download, toast } from '../components/ui.tsx';
import { ROLE_LABEL } from '../../../shared/src/permissions.ts';
import { SetPassword } from './Auth.tsx';

/** Settings → who you are, where you are, and signing out. */
export function AccountCard() {
  const nav = useNavigate();
  const auth = useAuth();
  const [pw, setPw] = useState(false);
  const [out, setOut] = useState<null | { pending: number; forget: boolean }>(null);
  const [editName, setEditName] = useState(false);
  const rejected = useLiveQuery(() => db.rejected.orderBy('at').reverse().toArray(), []) ?? [];
  const [showRejected, setShowRejected] = useState(false);
  if (auth.status !== 'signedIn') return null;
  const { me, org } = auth;

  const signOut = async (forget: boolean) => {
    const pending = await pendingCount();
    if (pending) setOut({ pending, forget }); else await logout(forget);
  };

  return (
    <div className="card col">
      <div className="row">
        <span className="ico avatar lg">{(me.name || me.email)[0].toUpperCase()}</span>
        <div className="grow" style={{ minWidth: 0 }}>
          {editName ? (
            <form className="row" onSubmit={async (e) => { e.preventDefault(); const v = String(new FormData(e.currentTarget).get('n') ?? ''); try { await updateProfile({ name: v }); setEditName(false); } catch (err) { toast((err as Error).message); } }}>
              <input name="n" className="grow" defaultValue={me.name} aria-label="Your name" autoFocus /><button className="btn sm" type="submit">Save</button>
            </form>
          ) : <b className="ellip" style={{ display: 'block' }}>{me.name || 'Add your name'} <button className="btn sm ghost" onClick={() => setEditName(true)} aria-label="Edit name">✎</button></b>}
          <span className="muted small ellip" style={{ display: 'block' }}>{me.email}{auth.offline ? ' · signed in offline' : ''}</span>
        </div>
      </div>
      {org && (
        me.orgs.length > 1 ? (
          <label className="field"><span>Organization</span>
            <select value={org.orgId} onChange={(e) => void switchOrg(e.target.value).then(() => nav('/'))}>
              {me.orgs.map((o) => <option key={o.orgId} value={o.orgId}>{o.orgName} · {o.title || ROLE_LABEL[o.role]}</option>)}
            </select>
          </label>
        ) : <span className="small">{org.orgName} · <b>{org.title || ROLE_LABEL[org.role]}</b></span>
      )}
      {org && org.role !== 'viewer' && <button className="choice" onClick={() => nav('/org')}><span className="ico">🏒</span><span><b>Organization</b><small>{org.role === 'admin' ? 'Staff & roles, players & families, what they can see, conflicts, activity' : org.role === 'coach' ? 'Staff, players & families, conflicts' : 'Sync conflicts'}</small></span></button>}
      {me.sysadmin && <button className="choice" onClick={() => nav('/admin')}><span className="ico">🛠</span><span><b>System admin</b><small>Organizations, Team Admins and accounts</small></span></button>}
      {rejected.length > 0 && (
        <button className="choice warn" onClick={() => setShowRejected(true)}><span className="ico">⚠</span><span><b>{rejected.length} change{rejected.length === 1 ? '' : 's'} not synced</b><small>The server refused them (for example, your role can't delete). Review or download them.</small></span></button>
      )}
      <div className="row wrap">
        <button className="btn grow" disabled={auth.offline} onClick={() => setPw(true)}>{me.hasPassword ? 'Change password' : 'Set a password'}</button>
        <button className="btn grow" onClick={() => void signOut(false)}>Sign out</button>
      </div>
      {!me.hasPassword && <span className="muted small">Set a password to sign in on this device without internet.</span>}
      <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => void signOut(true)}>Sign out and remove me from this device</button>

      {pw && <Sheet title={me.hasPassword ? 'Change password' : 'Set a password'} onClose={() => setPw(false)}>
        <SetPassword current={me.hasPassword} onDone={() => { setPw(false); toast('Password saved'); }} onCancel={() => setPw(false)} />
      </Sheet>}
      {out && <Confirm danger title={`${out.pending} change${out.pending === 1 ? '' : 's'} not uploaded yet`}
        body="They stay saved on this device and upload the next time you sign in here. If you sign out on a shared device, someone else can't see them, but they won't reach the team until you're back."
        confirm="Sign out anyway" onNo={() => setOut(null)} onYes={() => { const f = out.forget; setOut(null); void logout(f); }} />}
      {showRejected && (
        <Sheet title="Not synced" onClose={() => setShowRejected(false)}>
          <div className="col">
            {rejected.map((r) => <div key={r.id} className="subcard small"><b>{r.kind}</b> · {r.error}<div className="muted">{new Date(r.at).toLocaleString()}</div></div>)}
            <button className="btn" onClick={() => download(`not-synced-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(rejected, null, 1))}>Download them (JSON)</button>
            <button className="btn danger" onClick={async () => { await db.rejected.clear(); setShowRejected(false); }}>Clear the list</button>
          </div>
        </Sheet>
      )}
    </div>
  );
}

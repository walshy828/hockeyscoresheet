import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate, useParams } from 'react-router-dom';
import { api, linkSignIn, login, offlineLogin, recentAccounts, resetPassword, setPassword, OFFLINE_DAYS, type Account } from '../auth.ts';

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="page authpage">
      <div className="authcard card col">
        <div className="authbrand"><img src="/icon.svg" alt="" width={44} height={44} /><b>Hockey Scoresheet</b></div>
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

const Err = ({ msg }: { msg: string }) => (msg ? <div role="alert" className="autherr">{msg}</div> : null);

/** Sign in: password (works offline for people who signed in here before), or an emailed one-time link. */
export function SignIn() {
  const nav = useNavigate();
  const recent = useLiveQuery(recentAccounts, []) ?? [];
  const [mode, setMode] = useState<'password' | 'link' | 'forgot'>('password');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sent, setSent] = useState('');
  const [picked, setPicked] = useState<Account | null>(null);
  const online = useOnline();

  const run = async (f: () => Promise<void>) => {
    setBusy(true); setErr('');
    try { await f(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const submit = () => run(async () => {
    if (mode === 'password') {
      if (picked && !online) await offlineLogin(picked, pw); else await login(picked?.email ?? email, pw);
      nav('/', { replace: true });
    } else {
      const r = await api<{ message: string }>('POST', mode === 'link' ? '/api/auth/magic' : '/api/auth/forgot', { email });
      setSent(mode === 'link' ? `Check ${email} for a sign-in link. It works once, for 15 minutes.` : `If ${email} has an account, a reset link is on its way.`);
      void r;
    }
  });

  if (sent) return (
    <Shell title="Check your email">
      <p className="muted" style={{ margin: 0 }}>{sent}</p>
      <span className="muted small">Not there? Look in spam, or try again in a minute.</span>
      <button className="btn" onClick={() => { setSent(''); setMode('password'); }}>Back to sign in</button>
    </Shell>
  );

  return (
    <Shell title={mode === 'forgot' ? 'Reset your password' : 'Sign in'}>
      {!online && <div className="banner">You're offline. People who signed in on this device in the last {OFFLINE_DAYS} days can sign in with their password.</div>}
      {mode === 'password' && recent.length > 0 && (
        <div className="col" style={{ gap: 6 }}>
          <span className="muted small">On this device</span>
          {recent.map((a) => (
            <button key={a.id} aria-label={`${a.name || a.email} (${a.email})`} aria-pressed={picked?.id === a.id} className={`choice ${picked?.id === a.id ? 'on' : ''}`} onClick={() => { setPicked(picked?.id === a.id ? null : a); setEmail(a.email); setErr(''); }}>
              <span className="ico avatar">{(a.name || a.email)[0].toUpperCase()}</span>
              <span><b>{a.name || a.email}</b><small>{a.email}{a.verifier ? '' : ' · uses emailed links'}</small></span>
            </button>
          ))}
        </div>
      )}
      <form className="col" onSubmit={(e) => { e.preventDefault(); if (!busy) void submit(); }}>
        {!picked && (
          <label className="field"><span>Email</span>
            <input type="email" inputMode="email" autoComplete="username" autoCapitalize="off" autoCorrect="off" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
        )}
        {mode === 'password' && (
          <label className="field"><span>Password{picked ? ` for ${picked.name || picked.email}` : ''}</span>
            <input type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} autoFocus={!!picked} />
          </label>
        )}
        <Err msg={err} />
        <button className="btn primary" type="submit" disabled={busy || (!picked && !email) || (mode === 'password' && !pw)}>
          {busy ? 'One moment…' : mode === 'password' ? 'Sign in' : mode === 'link' ? 'Email me a sign-in link' : 'Email me a reset link'}
        </button>
      </form>
      {mode === 'password' ? (<>
        <button className="btn" disabled={!online} onClick={() => { setMode('link'); setPicked(null); setErr(''); }}>✉ Email me a sign-in link instead</button>
        <button className="btn ghost sm" disabled={!online} onClick={() => { setMode('forgot'); setPicked(null); setErr(''); }}>Forgot password?</button>
      </>) : (
        <button className="btn ghost" onClick={() => { setMode('password'); setErr(''); }}>Back to password sign-in</button>
      )}
      <span className="muted small">Accounts are made by your team's staff. If you haven't been invited, ask your coach or team manager.</span>
    </Shell>
  );
}

function useOnline() {
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => {
    const a = () => setOn(true), b = () => setOn(false);
    window.addEventListener('online', a); window.addEventListener('offline', b);
    return () => { window.removeEventListener('online', a); window.removeEventListener('offline', b); };
  }, []);
  return on;
}

/** /auth/link/:token — magic link or invite. Asks once for a password so offline sign-in works later. */
export function LinkLanding() {
  const { token } = useParams();
  const nav = useNavigate();
  const [err, setErr] = useState('');
  const [needsPw, setNeedsPw] = useState(false);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    linkSignIn(token!).then((r) => { if (r.needsPassword) setNeedsPw(true); else nav('/', { replace: true }); }).catch((e) => setErr((e as Error).message));
  }, [token]);
  if (err) return <Shell title="Link didn't work"><Err msg={err} /><button className="btn primary" onClick={() => nav('/login', { replace: true })}>Go to sign in</button></Shell>;
  if (needsPw) return <SetPassword first onDone={() => nav('/', { replace: true })} />;
  return <Shell title="Signing you in…"><span className="muted">One moment.</span></Shell>;
}

/** /reset/:token */
export function ResetLanding() {
  const { token } = useParams();
  const nav = useNavigate();
  return <SetPassword reset={token} onDone={() => nav('/', { replace: true })} />;
}

export function SetPassword({ first, reset, current, onDone, onCancel }: { first?: boolean; reset?: string; current?: boolean; onDone: () => void; onCancel?: () => void }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [cur, setCur] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    if (pw.length < 8) return setErr('Use at least 8 characters');
    if (pw !== pw2) return setErr("The two passwords don't match");
    setBusy(true); setErr('');
    try {
      if (reset) await resetPassword(reset, pw); else await setPassword(pw, current ? cur : undefined);
      onDone();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const body = (
    <form className="col" onSubmit={(e) => { e.preventDefault(); if (!busy) void go(); }}>
      {first && <p className="muted" style={{ margin: 0 }}>You're in. Set a password so you can sign in on this device even without internet (at the rink). You can skip this and keep using emailed links.</p>}
      {current && <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></label>}
      <label className="field"><span>New password</span><input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus /></label>
      <label className="field"><span>Again</span><input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
      <Err msg={err} />
      <button className="btn primary" type="submit" disabled={busy || !pw}>{busy ? 'Saving…' : 'Save password'}</button>
      {first && <button type="button" className="btn ghost" onClick={onDone}>Skip for now</button>}
      {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
    </form>
  );
  if (onCancel) return body;
  return <Shell title={reset ? 'Choose a new password' : 'Set a password'}>{body}</Shell>;
}

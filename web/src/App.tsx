import { useSyncExternalStore, type ReactElement } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Games } from './screens/Games.tsx';
import { GameForm } from './screens/GameForm.tsx';
import { LocalGame } from './screens/Game.tsx';
import { Viewer } from './screens/Viewer.tsx';
import { TeamEdit, Teams } from './screens/Teams.tsx';
import { Settings } from './screens/Settings.tsx';
import { Schedule } from './screens/Schedule.tsx';
import { Season } from './screens/Season.tsx';
import { SeasonInsights } from './screens/SeasonInsights.tsx';
import { LinkLanding, ResetLanding, SignIn } from './screens/Auth.tsx';
import { Organization, SeasonPeople } from './screens/Organization.tsx';
import { Admin } from './screens/Admin.tsx';
import { Review } from './screens/Review.tsx';
import { logout, refreshMe, useAuth } from './auth.ts';
import { dbKey, onDbChange } from './db.ts';
import { Toasts } from './components/ui.tsx';

const svg = (d: string) => <svg className="ico" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;
const NAV: Array<[string, string, ReactElement, boolean]> = [
  ['/', 'Games', svg('M4 5h16M4 12h16M4 19h10'), true],
  ['/season', 'Season', svg('M4 20V10M10 20V4M16 20v-7M22 20H2'), false],
  ['/teams', 'Teams', svg('M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8'), false],
  ['/settings', 'Settings', svg('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'), false],
];

function useDbKey() {
  return useSyncExternalStore(onDbChange, () => dbKey);
}

export default function App() {
  const { pathname } = useLocation();
  const auth = useAuth();
  const key = useDbKey();

  // no login needed: a game's public link, and emailed sign-in / reset links
  if (pathname.startsWith('/p/')) return <><Routes><Route path="/p/:token" element={<Viewer />} /></Routes><Toasts /></>;
  if (pathname.startsWith('/auth/link/') || pathname.startsWith('/reset/')) {
    return <><Routes><Route path="/auth/link/:token" element={<LinkLanding />} /><Route path="/reset/:token" element={<ResetLanding />} /></Routes><Toasts /></>;
  }
  if (auth.status === 'loading') return <div className="page muted">Loading…</div>;
  if (auth.status === 'signedOut') return <><SignIn /><Toasts /></>;

  if (!auth.org) {
    return (
      <>
        <Routes>
          <Route path="/admin" element={<Admin />} />
          <Route path="*" element={<NoOrg />} />
        </Routes>
        <Toasts />
      </>
    );
  }

  const main = pathname === '/' || pathname.startsWith('/teams') || pathname === '/settings' || pathname === '/schedule' || pathname.startsWith('/season') || pathname.startsWith('/org') || pathname === '/admin';
  const staff = auth.org.role !== 'viewer';
  return (
    <>
      <div key={key} className={main ? 'app hasnav' : undefined} style={main ? undefined : { display: 'contents' }}>
        <AuthBanner />
        <Routes>
          <Route path="/" element={<Games />} />
          {staff && <Route path="/schedule" element={<Schedule />} />}
          <Route path="/season" element={<Season />} />
          <Route path="/season/insights" element={<SeasonInsights />} />
          {staff && <Route path="/game/new" element={<GameForm />} />}
          <Route path="/game/:id" element={<LocalGame />} />
          {staff && <Route path="/game/:id/edit" element={<GameForm />} />}
          {staff && <Route path="/game/:id/review" element={<Review />} />}
          <Route path="/teams" element={<Teams />} />
          <Route path="/teams/:id" element={<TeamEdit />} />
          <Route path="/settings" element={<Settings />} />
          {staff && <Route path="/org" element={<Organization />} />}
          {staff && <Route path="/org/season/:sid" element={<SeasonPeople />} />}
          <Route path="/admin" element={<Admin />} />
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Games />} />
        </Routes>
        {main && (
          <nav className="nav" aria-label="Main">
            {NAV.map(([to, label, icon, end]) => (
              <NavLink key={to} to={to} end={end} className={({ isActive }) => (isActive ? 'active' : '')}>{icon}{label}</NavLink>
            ))}
          </nav>
        )}
      </div>
      <Toasts />
    </>
  );
}

/** Offline sign-in / expired session: work continues, syncing waits. */
function AuthBanner() {
  const auth = useAuth();
  if (auth.status !== 'signedIn') return null;
  if (!auth.sessionOk && !auth.offline) {
    return (
      <div className="authbanner">
        <span>Your session ended. Your changes are saved on this device and will sync after you sign in again.</span>
        <button className="btn sm" onClick={() => void logout()}>Sign in</button>
      </div>
    );
  }
  return null;
}

function NoOrg() {
  const auth = useAuth();
  const nav = useNavigate();
  if (auth.status !== 'signedIn') return null;
  return (
    <div className="page authpage">
      <div className="authcard card col">
        <h1>Hi {auth.me.name || auth.me.email}</h1>
        {auth.me.sysadmin
          ? <><p className="muted" style={{ margin: 0 }}>You're the System Admin. Create an organization and invite its Team Admin to get started.</p><button className="btn primary" onClick={() => nav('/admin')}>Open admin</button></>
          : <p className="muted" style={{ margin: 0 }}>You're signed in, but no team has given you access yet{auth.offline ? ' (or this device is offline)' : ''}. Ask your coach or team manager to add you.</p>}
        <button className="btn" onClick={() => void refreshMe()}>Check again</button>
        <button className="btn ghost" onClick={() => void logout()}>Sign out</button>
      </div>
    </div>
  );
}

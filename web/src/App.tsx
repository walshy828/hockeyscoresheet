import type { ReactElement } from 'react';
import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { Games } from './screens/Games.tsx';
import { GameForm } from './screens/GameForm.tsx';
import { LocalGame } from './screens/Game.tsx';
import { Viewer } from './screens/Viewer.tsx';
import { TeamEdit, Teams } from './screens/Teams.tsx';
import { Settings } from './screens/Settings.tsx';
import { Schedule } from './screens/Schedule.tsx';
import { Season } from './screens/Season.tsx';
import { SeasonInsights } from './screens/SeasonInsights.tsx';
import { Join } from './screens/Join.tsx';
import { Toasts } from './components/ui.tsx';

const svg = (d: string) => <svg className="ico" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;
const NAV: Array<[string, string, ReactElement, boolean]> = [
  ['/', 'Games', svg('M4 5h16M4 12h16M4 19h10'), true],
  ['/season', 'Season', svg('M4 20V10M10 20V4M16 20v-7M22 20H2'), false],
  ['/teams', 'Teams', svg('M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8'), false],
  ['/settings', 'Settings', svg('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'), false],
];

export default function App() {
  const { pathname } = useLocation();
  const main = pathname === '/' || pathname.startsWith('/teams') || pathname === '/settings' || pathname === '/join' || pathname === '/schedule' || pathname.startsWith('/season');
  return (
    <>
      <div className={main ? 'app hasnav' : undefined} style={main ? undefined : { display: 'contents' }}>
        <Routes>
          <Route path="/" element={<Games />} />
          <Route path="/schedule" element={<Schedule />} />
          <Route path="/season" element={<Season />} />
          <Route path="/season/insights" element={<SeasonInsights />} />
          <Route path="/join" element={<Join />} />
          <Route path="/game/new" element={<GameForm />} />
          <Route path="/game/:id" element={<LocalGame />} />
          <Route path="/game/:id/edit" element={<GameForm />} />
          <Route path="/v/:token" element={<Viewer />} />
          <Route path="/teams" element={<Teams />} />
          <Route path="/teams/:id" element={<TeamEdit />} />
          <Route path="/settings" element={<Settings />} />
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

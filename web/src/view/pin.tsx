import { useNavigate } from 'react-router-dom';
import type { Game } from '../../../shared/src/types.ts';
import { canNow } from '../auth.ts';
import { toast } from '../components/ui.tsx';

/**
 * Switching from viewing to scoring. Allowed for Team Admins, coaches and team managers;
 * players and families stay read-only.
 */
export function useScoreGate(game: Game, toggleMode?: () => void) {
  const nav = useNavigate();
  const enter = async () => {
    if (!canNow('game.score')) { toast('Your role is view-only. Ask a coach or Team Admin if you need to score.'); return; }
    if (toggleMode) toggleMode(); else nav(`/game/${game.id}`);
  };
  return { enter, sheet: null };
}

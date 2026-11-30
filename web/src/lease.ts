import { useEffect, useState } from 'react';
import { api, getAuth } from './auth.ts';
import { deviceId } from './db.ts';

export interface LeaseHolder { name: string; since: string; sameUser: boolean }

/**
 * One scoring device per game. While scoring, this device renews a 60s lease every 20s. If another device holds
 * it, `holder` says who, and `take()` takes over. Offline there is no lease (scoring is never blocked); the rare
 * double-scored game is caught afterwards and merged on the Review screen.
 */
export function useScorerLease(gameId: string, active: boolean) {
  const [holder, setHolder] = useState<LeaseHolder | null>(null);
  const call = async (body: Record<string, unknown>) => {
    const a = getAuth();
    if (a.status !== 'signedIn' || !a.org || !gameId) return;
    try {
      const r = await api<{ ok: boolean; holder: LeaseHolder | null }>('POST', `/api/orgs/${a.org.orgId}/games/${gameId}/lease`, { deviceId: await deviceId(), ...body });
      setHolder(r.ok ? null : r.holder);
    } catch { /* offline or game not synced yet: keep scoring */ }
  };
  useEffect(() => {
    if (!active) { setHolder(null); return; }
    void call({});
    const t = setInterval(() => void call({}), 20_000);
    return () => { clearInterval(t); void call({ release: true }); };
  }, [gameId, active]);
  return { holder, take: () => call({ take: true }) };
}

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { Game, GameEvent } from '../../../shared/src/types.ts';
import { eventsCsv, gameJson, playersCsv, publicLink, summaryText } from '../export.ts';
import { api, OfflineError, useAuth, useCan } from '../auth.ts';
import { sideName } from '../describe.ts';
import { Confirm, Sheet, download, toast } from './ui.tsx';

/** The game's public link for parents: off by default, staff turn it on, and it can be replaced or turned off. */
function usePublicLink(game: Game) {
  const auth = useAuth();
  const orgId = auth.status === 'signedIn' ? auth.org?.orgId : undefined;
  const canSee = useCan('view.private');
  const [state, setState] = useState<{ loading: boolean; enabled: boolean; token: string | null; error?: string }>({ loading: true, enabled: false, token: null });
  const url = `/api/orgs/${orgId}/games/${game.id}/public`;
  useEffect(() => {
    if (!orgId || !canSee) { setState({ loading: false, enabled: false, token: null }); return; }
    api<{ enabled: boolean; token: string | null }>('GET', url).then((r) => setState({ loading: false, ...r }))
      .catch((e) => setState({ loading: false, enabled: false, token: null, error: e instanceof OfflineError ? 'Connect to the internet to manage the public link.' : (e as Error).message }));
  }, [url, canSee]);
  const set = async (body: { enabled?: boolean; regenerate?: boolean }) => {
    try { const r = await api<{ enabled: boolean; token: string | null }>('POST', url, body); setState({ loading: false, ...r }); }
    catch (e) { toast(e instanceof OfflineError ? 'You need a connection for this' : (e as Error).message); }
  };
  return { ...state, link: state.enabled && state.token ? publicLink(state.token) : '', set, canSee };
}

export function ShareSheet({ game, events, onClose, onPrint }: { game: Game; events: GameEvent[]; onClose: () => void; onPrint?: () => void }) {
  const pub = usePublicLink(game);
  const canShare = useCan('game.share');
  const link = pub.link;
  const [qr, setQr] = useState('');
  const [confirmNew, setConfirmNew] = useState(false);
  useEffect(() => { if (link) void QRCode.toDataURL(link, { margin: 1, width: 320 }).then(setQr); else setQr(''); }, [link]);
  const slug = `${sideName(game, 'away')}-at-${sideName(game, 'home')}-${game.date.slice(0, 10)}`.replace(/[^\w-]+/g, '_');
  const subject = `${sideName(game, 'away')} at ${sideName(game, 'home')} – ${game.date.slice(0, 10)}`;

  const share = async () => {
    const text = summaryText(game, events, link || undefined);
    try {
      if (navigator.share) { await navigator.share({ title: subject, text }); return; }
    } catch { return; }
    await navigator.clipboard?.writeText(text);
    toast('Summary copied');
  };

  return (
    <Sheet title="Share & export" onClose={onClose}>
      <div className="col">
        {pub.canSee && (
          <div className="card col" style={{ alignItems: 'stretch' }}>
            <div className="row">
              <b className="grow">Public link for parents</b>
              {canShare && !pub.loading && !pub.error && (
                <label className="row small"><input type="checkbox" aria-label="Public link on" style={{ width: 22, minHeight: 22 }} checked={pub.enabled} onChange={(e) => void pub.set({ enabled: e.target.checked })} /> {pub.enabled ? 'On' : 'Off'}</label>
              )}
            </div>
            {pub.loading && <span className="muted small">Checking…</span>}
            {pub.error && <span className="muted small">{pub.error}</span>}
            {!pub.loading && !pub.error && !pub.enabled && (
              <span className="muted small">{canShare ? 'Off. Turn it on to give anyone with the link a live, read-only scoresheet: score, box score, goals, penalties and rosters. No login needed. Shot locations, lines, ice time and notes are never included.' : 'Off. A coach or Team Admin can turn it on.'}</span>
            )}
            {link && (<>
              {qr && <img src={qr} width={180} height={180} alt="QR code for the public link" style={{ background: '#fff', borderRadius: 8, alignSelf: 'center' }} />}
              <code style={{ wordBreak: 'break-all', fontSize: 12 }}>{link}</code>
              <div className="row">
                <button className="btn grow" onClick={async () => { await navigator.clipboard?.writeText(link); toast('Link copied'); }}>Copy link</button>
                <button className="btn grow" onClick={() => { void navigator.share?.({ url: link, title: subject }).catch(() => {}); }} disabled={!navigator.share}>Share…</button>
              </div>
              {canShare && <button className="btn sm ghost" onClick={() => setConfirmNew(true)}>Make a new link (the old one stops working)</button>}
              <span className="muted small">Anyone with the link can watch, live. Updates appear once the scorer's device has synced.</span>
            </>)}
          </div>
        )}
        <a className="btn primary" href={`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(summaryText(game, events, link || undefined))}`}>✉ Email box score</a>
        <button className="btn" onClick={share}>Share summary text…</button>
        {onPrint && <button className="btn" onClick={() => { onPrint(); onClose(); setTimeout(() => window.print(), 400); }}>🖨 Print / Save as PDF</button>}
        <div className="row wrap">
          <button className="btn grow" onClick={() => download(`${slug}.csv`, eventsCsv(game, events), 'text/csv')}>Events CSV</button>
          <button className="btn grow" onClick={() => download(`${slug}-players.csv`, playersCsv(game, events), 'text/csv')}>Players CSV</button>
          <button className="btn grow" onClick={() => download(`${slug}.json`, gameJson(game, events))}>Game backup (JSON)</button>
        </div>
      </div>
      {confirmNew && <Confirm title="Make a new link?" body="Anyone using the current link loses access. Share the new one with the people who should have it." confirm="Make new link" onNo={() => setConfirmNew(false)} onYes={() => { setConfirmNew(false); void pub.set({ regenerate: true, enabled: true }); }} />}
    </Sheet>
  );
}

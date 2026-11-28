import { useRef, useState } from 'react';
import { toLogo } from '../image.ts';
import { Sheet } from './ui.tsx';

type Tab = 'upload' | 'search' | 'link';
interface Hit { title: string; thumb: string; url: string }

const api = async <T,>(path: string): Promise<T> => {
  const r = await fetch(path);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
};

/** Add a logo by upload, camera, web search or image / page link. Always resolves to a small data URL. */
export function LogoPicker({ teamName, suggestions = [], onPick, onClose }: { teamName?: string; suggestions?: Array<{ label: string; url: string }>; onPick: (dataUrl: string) => void; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('upload');
  const [q, setQ] = useState(teamName ?? '');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const cam = useRef<HTMLInputElement>(null);

  const run = async (f: () => Promise<string>) => {
    setBusy(true); setErr('');
    try { onPick(await f()); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const fromUrl = (url: string) => run(async () => toLogo((await api<{ dataUrl: string }>(`/api/logo/fetch?url=${encodeURIComponent(url)}`)).dataUrl));
  const search = async () => {
    if (q.trim().length < 2) return;
    setBusy(true); setErr(''); setHits(null);
    try { setHits((await api<{ results: Hit[] }>(`/api/logo/search?q=${encodeURIComponent(q.trim())}`)).results); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Sheet title="Team logo" onClose={onClose}>
      <div className="col">
        {suggestions.map((s) => <button key={s.url} className="btn" disabled={busy} onClick={() => void fromUrl(s.url)}>{s.label}</button>)}
        <div className="seg" role="tablist">
          {([['upload', 'Photo / file'], ['search', 'Search web'], ['link', 'Link']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
        </div>
        {tab === 'upload' && (
          <div className="col">
            <button className="btn primary" disabled={busy} onClick={() => cam.current?.click()}>📷 Take a picture of the logo</button>
            <button className="btn" disabled={busy} onClick={() => file.current?.click()}>Choose an image…</button>
            <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void run(() => toLogo(f)); }} />
            <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void run(() => toLogo(f)); }} />
            <span className="muted small">Tip: a clear shot of the crest on a plain background works best. Logos are shrunk to 256 px and stored on this device.</span>
          </div>
        )}
        {tab === 'search' && (
          <div className="col">
            <form className="row" onSubmit={(e) => { e.preventDefault(); void search(); }}>
              <input type="search" className="grow" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Team or school name" aria-label="Logo search" />
              <button className="btn primary" disabled={busy}>Search</button>
            </form>
            {hits && hits.length === 0 && <span className="muted small">No logos found. Try the league or a nickname, or paste a link to the school's site.</span>}
            <div className="logo-grid">{hits?.map((h) => <button key={h.url} className="logo-hit" title={h.title} disabled={busy} onClick={() => void fromUrl(h.url)}><img src={h.thumb} alt={h.title} loading="lazy" /></button>)}</div>
            <span className="muted small">Searches Wikimedia Commons, which covers pro, college and many club logos. High-school crests usually come from the school's website: use Link.</span>
          </div>
        )}
        {tab === 'link' && (
          <form className="col" onSubmit={(e) => { e.preventDefault(); if (link.trim()) void fromUrl(link.trim()); }}>
            <input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://… image or the school's website" aria-label="Image or page link" />
            <button className="btn primary" disabled={busy || !link.trim()}>Use this</button>
            <span className="muted small">Paste a direct image link, or any web page and its share image / icon is used.</span>
          </form>
        )}
        {busy && <div className="muted small">Working…</div>}
        {err && <div className="banner" role="alert">{err}</div>}
      </div>
    </Sheet>
  );
}

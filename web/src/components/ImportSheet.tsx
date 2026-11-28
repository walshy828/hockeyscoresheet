import { useEffect, useRef, useState } from 'react';
import { normalizeRoster, normalizeSchedule, parseScheduleText, type ParsedGame, type ParsedRoster } from '../../../shared/src/importparse.ts';
import { gradYearFromText } from '../../../shared/src/grade.ts';
import { toScan } from '../image.ts';
import { parseRoster } from '../roster.ts';
import { ClassSelect } from './ClassSelect.tsx';
import { Sheet } from './ui.tsx';

let aiCache: Promise<boolean> | undefined;
/** Does the server have an AI key? Cached for the session. */
export const aiAvailable = () => (aiCache ??= fetch('/api/ai/status').then((r) => r.json()).then((j) => !!j.enabled).catch(() => false));
export function useAi(): boolean | null {
  const [v, setV] = useState<boolean | null>(null);
  useEffect(() => { void aiAvailable().then(setV); }, []);
  return v;
}

type Result = { kind: 'roster'; roster: ParsedRoster } | { kind: 'schedule'; games: ParsedGame[] };

/**
 * One import flow for rosters and schedules: snap a photo, pick a screenshot/PDF, or paste text.
 * With an AI key on the server it reads photos and messy text; without one, pasted text is still parsed locally.
 */
export function ImportSheet({ kind, season = '', hint, onRoster, onSchedule, onClose }: {
  kind: 'roster' | 'schedule'; season?: string; hint?: string;
  onRoster?: (r: ParsedRoster) => void; onSchedule?: (g: ParsedGame[]) => void; onClose: () => void;
}) {
  const ai = useAi();
  const [text, setText] = useState('');
  const [scan, setScan] = useState<{ url: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<Result | null>(null);
  const cam = useRef<HTMLInputElement>(null);
  const pick = useRef<HTMLInputElement>(null);

  const attach = async (f?: File) => {
    if (!f) return;
    setErr('');
    try { setScan({ url: await toScan(f), name: f.name || 'Photo' }); } catch (e) { setErr((e as Error).message); }
  };

  const local = (): Result | null => {
    if (kind === 'roster') {
      const players = parseRoster(text, season).map((p) => ({ number: p.number, name: p.name, pos: p.pos, gradYear: p.gradYear }));
      return players.length ? { kind, roster: { players, staff: [] } } : null;
    }
    const games = parseScheduleText(text, season);
    return games.length ? { kind, games } : null;
  };

  const read = async () => {
    setBusy(true); setErr('');
    try {
      if (ai && (scan || text.trim())) {
        const r = await fetch('/api/ai/parse', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, text: text.trim() || undefined, image: scan?.url, hint }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
        const out: Result = kind === 'roster' ? { kind, roster: normalizeRoster(j.roster) } : { kind, games: normalizeSchedule({ games: j.games }) };
        if ((out.kind === 'roster' ? out.roster.players.length + out.roster.staff.length : out.games.length) === 0) throw new Error('Nothing readable found. Try a sharper photo or paste the text.');
        setRes(out);
      } else {
        if (scan) throw new Error('Reading photos needs AI. Ask whoever runs this server to set ANTHROPIC_API_KEY, or paste the text instead.');
        const out = local();
        if (!out) throw new Error(kind === 'roster' ? 'No players found. Use one per line, like “12 Jane Smith C”.' : 'No games found. Use one per line, like “Dec 5 7pm vs Natick”.');
        setRes(out);
      }
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const noun = kind === 'roster' ? 'roster' : 'schedule';
  return (
    <Sheet title={res ? `Check the ${noun}` : `Import ${noun}`} onClose={onClose}>
      {!res ? (
        <div className="col">
          <div className="row">
            <button className="btn grow" onClick={() => cam.current?.click()}>📷 Take photo</button>
            <button className="btn grow" onClick={() => pick.current?.click()}>🖼 Screenshot / PDF</button>
          </div>
          <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void attach(e.target.files?.[0]); e.target.value = ''; }} />
          <input ref={pick} type="file" accept="image/*,application/pdf" hidden onChange={(e) => { void attach(e.target.files?.[0]); e.target.value = ''; }} />
          {scan && <div className="row scan"><span className="grow small">📎 {scan.name}</span>{scan.url.startsWith('data:image') && <img src={scan.url} alt="" />}<button className="btn sm ghost" onClick={() => setScan(null)}>Remove</button></div>}
          <label className="field"><span>…or paste {kind === 'roster' ? 'the roster' : 'the schedule'} from a website, email or message</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={kind === 'roster' ? '12 Jane Smith C\n9 Bob Lee D\n30 Sam Stone G' : 'Fri Dec 5, 7:00 PM  vs Natick\nSat Dec 13, 2pm  @ Burlington'} />
          </label>
          <span className="muted small">{ai === false ? (kind === 'roster' ? 'Paste one player per line. Photos need AI enabled on the server.' : 'Paste one game per line. Photos need AI enabled on the server.') : ai ? '✨ AI reads photos and messy text for you. You review everything before it is added.' : ' '}</span>
          {err && <div className="banner" role="alert">{err}</div>}
          <button className="btn primary" disabled={busy || (!scan && !text.trim())} onClick={() => void read()}>{busy ? 'Reading…' : ai ? '✨ Read it' : 'Read it'}</button>
        </div>
      ) : res.kind === 'roster'
        ? <RosterPreview season={season} r={res.roster} onBack={() => setRes(null)} onUse={(r) => { onRoster?.(r); onClose(); }} />
        : <SchedulePreview games={res.games} onBack={() => setRes(null)} onUse={(g) => { onSchedule?.(g); onClose(); }} />}
    </Sheet>
  );
}

function RosterPreview({ r, season, onBack, onUse }: { r: ParsedRoster; season: string; onBack: () => void; onUse: (r: ParsedRoster) => void }) {
  const [rows, setRows] = useState(r.players.map((p) => ({ ...p, gradYear: p.gradYear ?? gradYearFromText(p.year, season), on: true })));
  const [staff, setStaff] = useState(r.staff.map((s) => ({ ...s, on: true })));
  const n = rows.filter((x) => x.on).length + staff.filter((x) => x.on).length;
  return (
    <div className="col">
      <div className="muted small">Fix anything that looks off, untick what you don't want.</div>
      <div className="preview col">
        {rows.map((p, i) => (
          <div className="row" key={i} style={{ opacity: p.on ? 1 : 0.4 }}>
            <input type="checkbox" aria-label="Include" checked={p.on} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} style={{ width: 24, minHeight: 24 }} />
            <input aria-label="Number" inputMode="numeric" style={{ width: 56, textAlign: 'center', fontWeight: 800 }} value={p.number} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, number: e.target.value.replace(/\D/g, '').slice(0, 3) } : x)))} />
            <input aria-label="Name" className="grow" value={p.name} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <select aria-label="Position" style={{ width: 72 }} value={p.pos} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, pos: e.target.value as typeof p.pos } : x)))}>{['C', 'LW', 'RW', 'D', 'G', 'F'].map((x) => <option key={x}>{x}</option>)}</select>
            {season && <ClassSelect season={season} value={p.gradYear} width={84} onChange={(g) => setRows(rows.map((x, j) => (j === i ? { ...x, gradYear: g } : x)))} />}
          </div>
        ))}
        {staff.map((s, i) => (
          <div className="row" key={`s${i}`} style={{ opacity: s.on ? 1 : 0.4 }}>
            <input type="checkbox" aria-label="Include" checked={s.on} onChange={(e) => setStaff(staff.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} style={{ width: 24, minHeight: 24 }} />
            <span className="badge">Staff</span><span className="grow">{s.name}</span><span className="muted small">{s.role}</span>
          </div>
        ))}
      </div>
      <div className="row"><button className="btn grow" onClick={onBack}>Back</button><button className="btn primary grow" disabled={!n} onClick={() => onUse({ ...r, players: rows.filter((x) => x.on).map(({ on: _o, year: _y, ...p }) => p), staff: staff.filter((x) => x.on).map(({ on: _o, ...s }) => s) })}>Add {n}</button></div>
    </div>
  );
}

function SchedulePreview({ games, onBack, onUse }: { games: ParsedGame[]; onBack: () => void; onUse: (g: ParsedGame[]) => void }) {
  const [rows, setRows] = useState(games.map((g) => ({ ...g, on: true })));
  const upd = (i: number, p: Partial<ParsedGame & { on: boolean }>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const n = rows.filter((x) => x.on).length;
  const unknown = rows.filter((x) => x.on && x.home === null).length;
  return (
    <div className="col">
      <div className="muted small">Set Home / Away where it says “?”. Games you already have are skipped automatically.</div>
      <div className="preview col">
        {rows.map((g, i) => (
          <div className="row" key={i} style={{ opacity: g.on ? 1 : 0.4 }}>
            <input type="checkbox" aria-label="Include" checked={g.on} onChange={(e) => upd(i, { on: e.target.checked })} style={{ width: 24, minHeight: 24 }} />
            <input type="date" aria-label="Date" style={{ width: 140 }} value={g.date} onChange={(e) => upd(i, { date: e.target.value })} />
            <input type="time" aria-label="Time" style={{ width: 104 }} value={g.time} onChange={(e) => upd(i, { time: e.target.value })} />
            <input aria-label="Opponent" className="grow" value={g.opponent} onChange={(e) => upd(i, { opponent: e.target.value })} />
            <button type="button" className="btn sm" style={{ width: 64 }} onClick={() => upd(i, { home: g.home === null ? true : g.home ? false : null })}>{g.home === null ? '?' : g.home ? 'Home' : 'Away'}</button>
          </div>
        ))}
      </div>
      <div className="row"><button className="btn grow" onClick={onBack}>Back</button><button className="btn primary grow" disabled={!n} onClick={() => onUse(rows.filter((x) => x.on).map(({ on: _o, ...g }) => ({ ...g, home: g.home ?? true })))}>Add {n} game{n === 1 ? '' : 's'}{unknown ? ` (${unknown} as Home)` : ''}</button></div>
    </div>
  );
}

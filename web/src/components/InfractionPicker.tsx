import { useState } from 'react';
import type { PenaltyType } from '../../../shared/src/types.ts';

const FREQ_KEY = 'hs:penFreq';
const SEED = ['TRIP', 'HOOK', 'SLASH', 'HOLD', 'INTF', 'ROUGH'];
const readFreq = (): Record<string, number> => { try { return JSON.parse(localStorage.getItem(FREQ_KEY) || '{}'); } catch { return {}; } };
/** Count a saved penalty so the infractions this scorer actually calls float to the top row. */
export function rememberInfraction(code: string) {
  try { const f = readFreq(); f[code] = (f[code] ?? 0) + 1; localStorage.setItem(FREQ_KEY, JSON.stringify(f)); } catch { /* private mode */ }
}
/** The six most-called infractions on this device (a sensible default set until there is history). */
function commonTypes(types: PenaltyType[]): PenaltyType[] {
  const f = readFreq();
  const used = types.filter((t) => f[t.code]).sort((a, b) => f[b.code] - f[a.code]);
  const seed = SEED.map((c) => types.find((t) => t.code === c)).filter((t): t is PenaltyType => !!t && !used.includes(t));
  return [...used, ...seed].slice(0, 6);
}

/** Searchable list of infractions: type to filter by name or code, tap to pick. */
export function InfractionPicker({ types, selected, onPick, mark }: {
  types: PenaltyType[]; selected?: string; onPick: (t: PenaltyType) => void; mark?: boolean;
}) {
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const shown = needle ? types.filter((t) => t.label.toLowerCase().includes(needle) || t.code.toLowerCase().includes(needle)) : types;
  return (
    <>
      <input type="search" className="lf-note" style={{ minHeight: 44 }} placeholder="Search infractions…" aria-label="Search infractions" value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && shown.length === 1) { e.preventDefault(); onPick(shown[0]); } }} />
      {!needle && (
        <>
          <div className="ff-l">Common</div>
          <div className="chips" role="group" aria-label="Common infractions">
            {commonTypes(types).map((t) => <button key={t.code} className={`btn sm ${selected === t.code ? 'primary' : ''}`} onClick={() => onPick(t)}>{t.label}{mark && t.gm ? ' *' : ''}</button>)}
          </div>
          <div className="ff-l">All infractions</div>
        </>
      )}
      <div className="chips">
        {shown.map((t) => <button key={t.code} className={`btn sm ${selected === t.code ? 'primary' : ''}`} onClick={() => onPick(t)}>{t.label}{mark && t.gm ? ' *' : ''}</button>)}
        {shown.length === 0 && <span className="muted small">No infraction matches “{q}”.</span>}
      </div>
    </>
  );
}

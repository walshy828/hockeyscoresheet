import { useState } from 'react';
import type { Player } from '../../../shared/src/types.ts';
import { uid } from '../ids.ts';
import { parseRoster } from '../roster.ts';
import type { OnlineStat } from '../../../shared/src/types.ts';
import { ClassSelect } from './ClassSelect.tsx';
import { PlayerSheet } from './PlayerSheet.tsx';
import { Confirm, POS, Sheet } from './ui.tsx';
import { useCan } from '../auth.ts';

/** `perGame` adds a Playing checkbox per player (unchecked = scratched for this game only). */
export function RosterEditor({ players, onChange, perGame, season, stats }: { players: Player[]; onChange: (p: Player[]) => void; perGame?: boolean; /** season name: turns on the Class column and the player card */ season?: string; stats?: Record<string, OnlineStat> }) {
  const [card, setCard] = useState<string | null>(null);
  const [paste, setPaste] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Player | null>(null);
  // removing someone from a team's roster is a delete (coaches and Team Admins); a game's own roster copy is editable by managers too
  const canRemove = useCan('doc.delete') || !!perGame;
  const upd = (id: string, patch: Partial<Player>) => onChange(players.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const sorted = [...players].sort((a, b) => Number(a.number) - Number(b.number));
  const dup = new Set(players.map((p) => p.number).filter((n, i, a) => n && a.indexOf(n) !== i));

  return (
    <div className="col">
      {sorted.map((p) => (
        <div className="row proster" key={p.id} style={{ alignItems: 'stretch', opacity: p.scratched ? 0.5 : 1 }}>
          {perGame && <input type="checkbox" aria-label={`Playing: ${p.name || p.number}`} title="Playing in this game" style={{ width: 28, minHeight: 0, alignSelf: 'center' }} checked={!p.scratched} onChange={(e) => upd(p.id, { scratched: e.target.checked ? undefined : true })} />}
          <input aria-label="Number" inputMode="numeric" style={{ width: 64, textAlign: 'center', fontWeight: 800, borderColor: dup.has(p.number) ? 'var(--bad)' : undefined }} value={p.number} onChange={(e) => upd(p.id, { number: e.target.value.replace(/\D/g, '').slice(0, 3) })} />
          <input aria-label="Name" className="grow pr-name" placeholder="Name" value={p.name} onChange={(e) => upd(p.id, { name: e.target.value })} />
          {season && !perGame && <ClassSelect className="pr-ctl" season={season} value={p.gradYear} onChange={(gradYear) => upd(p.id, { gradYear })} width={96} />}
          <select aria-label="Position" className="pr-ctl" style={{ width: 74 }} value={p.pos} onChange={(e) => upd(p.id, { pos: e.target.value as Player['pos'] })}>
            {POS.map((x) => <option key={x}>{x}</option>)}
          </select>
          <select aria-label="Captain" className="pr-ctl" style={{ width: 62 }} value={p.captain ?? ''} onChange={(e) => upd(p.id, { captain: (e.target.value || undefined) as Player['captain'] })}>
            <option value="">–</option><option value="C">C</option><option value="A">A</option>
          </select>
          {season && !perGame && <button className="btn icon" aria-label={`Scouting card: ${p.name || p.number}`} title={p.notes ? 'Has notes' : 'Notes and stats'} onClick={() => setCard(p.id)} style={{ position: 'relative' }}>ⓘ{p.notes && <span aria-hidden style={{ position: 'absolute', top: 6, right: 6, width: 8, height: 8, borderRadius: 4, background: 'var(--accent, #d6322e)' }} />}</button>}
          {canRemove && <button className="btn icon danger" aria-label={`Remove ${p.name || p.number}`} onClick={() => setRemoving(p)}>✕</button>}
        </div>
      ))}
      {dup.size > 0 && <div className="banner">Duplicate jersey numbers: {[...dup].join(', ')}</div>}
      <div className="row">
        <button className="btn grow" onClick={() => onChange([...players, { id: uid(), number: '', name: '', pos: 'F' }])}>＋ Add player</button>
        <button className="btn grow" onClick={() => setPaste('')}>Paste roster</button>
      </div>
      {card && season && players.find((x) => x.id === card) && <PlayerSheet player={players.find((x) => x.id === card)!} season={season} online={stats?.[card]} onChange={(patch) => upd(card, patch)} onClose={() => setCard(null)} />}
      {removing && (
        <Confirm danger title="Remove player?" body={`Remove ${[removing.number && `#${removing.number}`, removing.name].filter(Boolean).join(' ') || 'this player'} from the roster?`} confirm="Remove"
          onNo={() => setRemoving(null)}
          onYes={() => { onChange(players.filter((x) => x.id !== removing.id)); setRemoving(null); }} />
      )}
      {paste !== null && (
        <Sheet title="Paste roster" onClose={() => setPaste(null)}>
          <p className="muted small">One player per line: number, name, position (C, LW, RW, D, G). Add a class if you have it: <code>12 Jane Smith C SR</code></p>
          <textarea autoFocus value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'12 Jane Smith C\n9 Bob Lee D\n30 Sam Stone G'} />
          <button className="btn primary" style={{ width: '100%', marginTop: 10 }} onClick={() => { onChange([...players, ...parseRoster(paste, season)]); setPaste(null); }}>
            Add {parseRoster(paste, season).length} players
          </button>
        </Sheet>
      )}
    </div>
  );
}

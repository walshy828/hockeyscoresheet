import { useLiveQuery } from 'dexie-react-hooks';
import { gradeIn, GRADE_LONG } from '../../../shared/src/grade.ts';
import { fmtToi } from '../../../shared/src/derive.ts';
import { playerLog, playerSummary, totalsOfLog } from '../../../shared/src/playerstats.ts';
import type { Contact, OnlineStat, Player } from '../../../shared/src/types.ts';
import { db } from '../db.ts';
import { ClassSelect } from './ClassSelect.tsx';
import { POS, Sheet } from './ui.tsx';

/** Every final game this player dressed for (any season), with its events. Keyed by player id, which survives season to season. */
function useLog(id: string) {
  return useLiveQuery(async () => {
    const games = (await db.games.toArray()).filter((g) => !g.deleted && g.status === 'final' && [...g.home.players, ...g.away.players].some((p) => p.id === id));
    const inputs = [];
    for (const game of games) inputs.push({ game, events: await db.events.where('gameId').equals(game.id).toArray() });
    return { id, log: playerLog(id, inputs) };
  }, [id]);
}

/**
 * A mini scouting card for one player: class, private notes, what the online source says about their season, and what
 * you have tracked yourself, game by game. Works for opponents too (their id is copied into the games you score).
 */
export function PlayerSheet({ player, season, online, onChange, onClose }: {
  player: Player; season: string; online?: OnlineStat; onChange: (patch: Partial<Player>) => void; onClose: () => void;
}) {
  const res = useLog(player.id);
  const log = res?.id === player.id ? res.log : undefined;
  const t = log ? totalsOfLog(log) : undefined;
  const grade = gradeIn(player.gradYear, season);
  const isG = player.pos === 'G';
  const summary = log ? playerSummary(log, online) : [];
  const title = [player.number && `#${player.number}`, player.name || 'Player'].filter(Boolean).join(' ');

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="col">
        <div className="row">
          <select aria-label="Position" style={{ width: 82 }} value={player.pos} onChange={(e) => onChange({ pos: e.target.value as Player['pos'] })}>{POS.map((x) => <option key={x}>{x}</option>)}</select>
          <ClassSelect season={season} value={player.gradYear} onChange={(gradYear) => onChange({ gradYear })} width={110} />
          <span className="muted small grow">
            {player.gradYear ? (typeof grade === 'number' ? `${GRADE_LONG[grade]} · class of ${player.gradYear}` : grade === 'grad' ? `Graduated (class of ${player.gradYear})` : `Class of ${player.gradYear}`) : 'Set a class to track grade and carry the roster forward.'}
          </span>
        </div>
        <label className="field"><span>Scouting notes</span>
          <textarea value={player.notes ?? ''} onChange={(e) => onChange({ notes: e.target.value || undefined })} placeholder={'Shoots left, likes to cut to the slot.\nTakes lazy penalties late. Weak backhand on faceoffs.'} />
        </label>
        <span className="muted small">🔒 Notes are for staff only: never shown to players, families or shared links, and never copied into games.</span>
        <ContactsEditor contacts={player.contacts ?? []} onChange={(contacts) => onChange({ contacts: contacts.length ? contacts : undefined })} />

        {summary.length > 0 && <div className="card col"><b>What the numbers say</b>{summary.map((s) => <span key={s} className="small">• {s}</span>)}</div>}

        {online && (
          <div className="card col">
            <b>Online season totals</b>
            <div className="tablewrap"><table className="t"><thead><tr><th>GP</th><th>G</th><th>A</th><th>Pts</th><th>PIM</th></tr></thead>
              <tbody><tr><td>{online.gp ?? '–'}</td><td>{online.g ?? '–'}</td><td>{online.a ?? '–'}</td><td>{online.pts ?? '–'}</td><td>{online.pim ?? '–'}</td></tr></tbody></table></div>
            <span className="muted small">Synced {new Date(online.at).toLocaleDateString()}{player.link && <> · <a href={player.link} target="_blank" rel="noreferrer">player page ↗</a></>}</span>
          </div>
        )}
        {!online && player.link && <a className="small" href={player.link} target="_blank" rel="noreferrer">Player page on MyHockeyLive ↗</a>}

        <div className="card col">
          <b>Tracked by you{t && t.gp > 0 ? ` · ${t.gp} game${t.gp === 1 ? '' : 's'}` : ''}</b>
          {!log ? <span className="muted small">Loading…</span> : log.length === 0 ? (
            <span className="muted small">No finished games with this player yet. Once you score games, each one shows up here.</span>
          ) : (
            <div className="tablewrap">
              <table className="t">
                <thead><tr><th className="l">Game</th>{isG ? <><th>SA</th><th>SV</th><th>GA</th></> : <><th>G</th><th>A</th><th>P</th><th>PIM</th><th>+/-</th><th>SOG</th><th>TOI</th></>}</tr></thead>
                <tbody>
                  {[...log].reverse().map((r) => (
                    <tr key={r.gameId}>
                      <td className="l">{r.date.slice(5, 10)} {r.home ? 'vs' : '@'} {r.opponent} <span className="muted">{r.result} {r.gf}-{r.ga}</span></td>
                      {isG ? <><td>{r.sa}</td><td>{r.sv}</td><td>{r.gaa}</td></> : <><td>{r.g}</td><td>{r.a}</td><td>{r.pts}</td><td>{r.pim}</td><td>{r.pm > 0 ? `+${r.pm}` : r.pm}</td><td>{r.sog}</td><td>{fmtToi(r.toi)}</td></>}
                    </tr>
                  ))}
                  {t && <tr style={{ fontWeight: 800 }}><td className="l">Total</td>{isG ? <><td>{t.sa}</td><td>{t.sv}</td><td>{t.ga}</td></> : <><td>{t.g}</td><td>{t.a}</td><td>{t.pts}</td><td>{t.pim}</td><td>{t.pm > 0 ? `+${t.pm}` : t.pm}</td><td>{t.sog}</td><td>{fmtToi(t.toi)}</td></>}</tr>}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <button className="btn primary" onClick={onClose}>Done</button>
      </div>
    </Sheet>
  );
}

/** Player and parent emails / phones. Used for "Invite roster" (read-only access for the season). Staff only. */
function ContactsEditor({ contacts, onChange }: { contacts: Contact[]; onChange: (c: Contact[]) => void }) {
  const upd = (i: number, patch: Partial<Contact>) => onChange(contacts.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <div className="field"><span>Player &amp; family contacts</span>
      {contacts.map((c, i) => (
        <div className="row wrap" key={i}>
          <select aria-label="Who" style={{ width: 110 }} value={c.label} onChange={(e) => upd(i, { label: e.target.value })}>
            {['Player', 'Parent', 'Guardian', 'Other'].map((x) => <option key={x}>{x}</option>)}
          </select>
          <input className="grow" type="email" inputMode="email" autoCapitalize="off" placeholder="email@example.com" aria-label="Email" value={c.email ?? ''} onChange={(e) => upd(i, { email: e.target.value.trim() || undefined })} />
          <input style={{ width: 150 }} type="tel" inputMode="tel" placeholder="Phone (optional)" aria-label="Phone" value={c.phone ?? ''} onChange={(e) => upd(i, { phone: e.target.value || undefined })} />
          <button className="btn icon ghost" aria-label="Remove contact" onClick={() => onChange(contacts.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => onChange([...contacts, { label: contacts.length ? 'Parent' : 'Player' }])}>＋ Add email</button>
      <span className="muted small">Use "Players &amp; families" on the Season page to give these people read-only access for the season. Contacts are private to staff.</span>
    </div>
  );
}

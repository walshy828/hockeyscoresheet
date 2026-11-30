/**
 * /game/:id/review — fix a game that was scored twice.
 *
 * Two devices, one game: pick whose goals / shots / penalties count (the rest are voided).
 * Two records of one game: keep one, copy any events you want from the other, and the other is marked merged.
 * Nothing is erased: a merge is a set of `void` / copied events plus a `mergedInto` marker, and "Undo" reverses it.
 */
import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate, useParams } from 'react-router-dom';
import { activeVoidTargets, effectiveEvents } from '../../../shared/src/derive.ts';
import { SCORING_TYPES, findDuplicates, multiScorer, tallyByPeriod, type Tally } from '../../../shared/src/conflicts.ts';
import type { Game, GameEvent } from '../../../shared/src/types.ts';
import { addEvents, db, deviceId, saveGame } from '../db.ts';
import { describe, sideName, timeLabel } from '../describe.ts';
import { uid } from '../ids.ts';
import { toast } from '../components/ui.tsx';
import { dateLabel } from './Season.tsx';

const mkEvent = async (gameId: string, type: 'void', data: Record<string, any>, ref: GameEvent): Promise<GameEvent> =>
  ({ id: uid(), gameId, deviceId: await deviceId(), type, period: ref.period, clock: ref.clock, wall: Date.now(), data });

function TallyTable({ game, events, label }: { game: Game; events: GameEvent[]; label: string }) {
  const t = tallyByPeriod(events);
  const periods = [...t.keys()].sort((a, b) => a - b);
  const sum = (s: 'home' | 'away', k: keyof Tally) => periods.reduce((n, p) => n + t.get(p)![s][k], 0);
  return (
    <div className="col" style={{ gap: 4 }}>
      <b>{label}</b>
      <table className="tally">
        <thead><tr><th /> {periods.map((p) => <th key={p}>P{p}</th>)}<th>Total</th></tr></thead>
        <tbody>
          {(['away', 'home'] as const).map((s) => (
            <tr key={s}><th>{sideName(game, s)}</th>{periods.map((p) => { const x = t.get(p)![s]; return <td key={p}>{x.goals}G {x.shots}S {x.penalties}P</td>; })}<td><b>{sum(s, 'goals')}G</b> {sum(s, 'shots')}S {sum(s, 'penalties')}P</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Review() {
  const { id } = useParams();
  const nav = useNavigate();
  const game = useLiveQuery(() => db.games.get(id!), [id]);
  const games = useLiveQuery(() => db.games.toArray(), []) ?? [];
  const all = useLiveQuery(() => db.events.toArray(), []) ?? [];
  const mine = useLiveQuery(deviceId, []) ;
  const events = useMemo(() => all.filter((e) => e.gameId === id), [all, id]);
  const streams = useMemo(() => multiScorer(events), [events]);
  const dupGroup = useMemo(() => (game ? findDuplicates(games).find((g) => g.some((x) => x.id === game.id)) ?? [] : []), [games, game]);
  const others = dupGroup.filter((g) => g.id !== id);
  const merges = useMemo(() => {
    // merges done on this game: void / copy events tagged with a merge id that are still in effect
    const active = activeVoidTargets(events);
    const ids = new Map<string, number>();
    for (const e of events) if (e.data?.merge && !active.has(e.id)) ids.set(e.data.merge, (ids.get(e.data.merge) ?? 0) + 1);
    for (const g of games) if (g.mergedInto === id && g.mergeId && !ids.has(g.mergeId)) ids.set(g.mergeId, 0);
    return ids;
  }, [events, games, id]);
  const mergedHere = games.filter((g) => g.mergedInto === id);

  if (!game) return <div className="page muted">Loading…</div>;

  const undo = async (mergeId: string) => {
    const tagged = events.filter((e) => e.data?.merge === mergeId);
    const out: GameEvent[] = [];
    for (const e of tagged) out.push({ ...(await mkEvent(game.id, 'void', { target: e.id }, e)) });
    await addEvents(out);
    for (const g of games.filter((x) => x.mergedInto === game.id && x.mergeId === mergeId)) {
      const { mergeId: _m, mergedInto: _i, ...rest } = g;
      await saveGame(rest as Game);
    }
    toast('Merge undone');
  };

  return (
    <div className="page">
      <div className="topbar"><button className="btn icon ghost" aria-label="Back" onClick={() => nav(-1)}>‹</button><h1>Review game</h1></div>
      <div className="col">
        <div className="card col">
          <b>{sideName(game, 'away')} at {sideName(game, 'home')}</b>
          <span className="muted small">{dateLabel(game.date)}{game.venue ? ` · ${game.venue}` : ''}</span>
        </div>
        {streams.length === 0 && others.length === 0 && merges.size === 0 && <div className="card muted">Nothing to review: this game was scored once.</div>}
        {streams.length > 0 && <TwoDevices game={game} events={events} streams={streams} mine={mine} />}
        {others.map((o) => <Duplicate key={o.id} game={game} other={o} events={events} otherEvents={all.filter((e) => e.gameId === o.id)} />)}
        {merges.size > 0 && (
          <div className="card col">
            <h3>Merges on this game</h3>
            {[...merges.entries()].map(([m, n]) => (
              <div className="row" key={m}><span className="grow small">{n} change{n === 1 ? '' : 's'}{mergedHere.some((g) => g.mergeId === m) ? ' · plus a duplicate record hidden' : ''}</span><button className="btn sm" onClick={() => void undo(m)}>Undo</button></div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function EventPick({ game, list, keep, setKeep }: { game: Game; list: GameEvent[]; keep: Set<string>; setKeep: (s: Set<string>) => void }) {
  const shown = list.filter((e) => e.type === 'goal' || e.type === 'penalty');
  const shots = list.filter((e) => e.type === 'shot' || e.type === 'faceoff');
  const toggle = (ids: string[], on: boolean) => { const n = new Set(keep); for (const i of ids) { if (on) n.add(i); else n.delete(i); } setKeep(n); };
  return (
    <div className="col" style={{ gap: 4 }}>
      {shown.map((e) => {
        const d = describe(game, e);
        return (
          <label key={e.id} className="row small pickrow">
            <input type="checkbox" checked={keep.has(e.id)} onChange={(x) => toggle([e.id], x.target.checked)} style={{ width: 22, minHeight: 22 }} />
            <span className="muted" style={{ width: 70 }}>{timeLabel(game, e)}</span>
            <span className="grow"><b>{d.title}</b>{d.sub ? ` · ${d.sub}` : ''}</span>
          </label>
        );
      })}
      {shots.length > 0 && (
        <label className="row small pickrow">
          <input type="checkbox" checked={shots.every((e) => keep.has(e.id))} onChange={(x) => toggle(shots.map((e) => e.id), x.target.checked)} style={{ width: 22, minHeight: 22 }} />
          <span className="grow">{shots.length} shots &amp; faceoffs</span>
        </label>
      )}
    </div>
  );
}

function TwoDevices({ game, events, streams, mine }: { game: Game; events: GameEvent[]; streams: ReturnType<typeof multiScorer>; mine?: string }) {
  const eff = effectiveEvents(events).filter((e) => SCORING_TYPES.has(e.type));
  const [keep, setKeep] = useState<Set<string>>(() => new Set(eff.filter((e) => e.deviceId === streams[0].deviceId).map((e) => e.id)));
  const [busy, setBusy] = useState(false);
  const name = (d: string, i: number) => `${d === mine ? 'This device' : `Device ${i + 1}`} (${streams[i].count} entries)`;
  const apply = async () => {
    setBusy(true);
    const merge = uid();
    const drop = eff.filter((e) => !keep.has(e.id));
    const out: GameEvent[] = [];
    for (const e of drop) out.push(await mkEvent(game.id, 'void', { target: e.id, merge }, e));
    await addEvents(out);
    toast(`${drop.length} duplicate entr${drop.length === 1 ? 'y' : 'ies'} removed. Undo is on this screen.`);
    setBusy(false);
  };
  return (
    <div className="card col">
      <h3>Scored on {streams.length} devices</h3>
      <span className="muted small">Both recorded the same periods, so goals and shots may be counted twice. Pick what counts; everything else is set aside (not deleted).</span>
      {streams.map((s, i) => <TallyTable key={s.deviceId} game={game} events={events.filter((e) => e.deviceId === s.deviceId || !SCORING_TYPES.has(e.type))} label={name(s.deviceId, i)} />)}
      <div className="row wrap">
        {streams.map((s, i) => <button key={s.deviceId} className="btn sm" onClick={() => setKeep(new Set(eff.filter((e) => e.deviceId === s.deviceId).map((e) => e.id)))}>Keep only {i === 0 && s.deviceId !== mine ? `device 1` : name(s.deviceId, i).split(' (')[0].toLowerCase()}</button>)}
        <button className="btn sm" onClick={() => setKeep(new Set(eff.map((e) => e.id)))}>Keep everything</button>
      </div>
      {streams.map((s, i) => (
        <details key={s.deviceId} className="subcard">
          <summary><b>{name(s.deviceId, i)}</b></summary>
          <EventPick game={game} list={eff.filter((e) => e.deviceId === s.deviceId)} keep={keep} setKeep={setKeep} />
        </details>
      ))}
      <TallyTable game={game} events={events.filter((e) => !SCORING_TYPES.has(e.type) || keep.has(e.id))} label="Result" />
      <button className="btn primary" disabled={busy} onClick={() => void apply()}>Apply</button>
    </div>
  );
}

function Duplicate({ game, other, events, otherEvents }: { game: Game; other: Game; events: GameEvent[]; otherEvents: GameEvent[] }) {
  const nav = useNavigate();
  const otherEff = effectiveEvents(otherEvents);
  const scoring = otherEff.filter((e) => SCORING_TYPES.has(e.type));
  const hereHas = effectiveEvents(events).some((e) => SCORING_TYPES.has(e.type));
  const [keep, setKeep] = useState<Set<string>>(() => new Set(hereHas ? [] : otherEff.map((e) => e.id)));
  const [busy, setBusy] = useState(false);
  const apply = async () => {
    setBusy(true);
    const merge = uid();
    const dev = await deviceId();
    // copy the chosen events (and the clock, if this game has none) under new ids, mapping players by number
    const map = (side: 'home' | 'away', pid?: string) => {
      if (!pid) return pid;
      const n = other[side].players.find((p) => p.id === pid)?.number;
      return game[side].players.find((p) => p.number === n)?.id ?? pid;
    };
    const copy = otherEff.filter((e) => keep.has(e.id) || (!hereHas && e.type === 'clock'));
    const out: GameEvent[] = copy.map((e) => {
      const d = { ...e.data };
      const side = d.team as 'home' | 'away' | undefined;
      if (side === 'home' || side === 'away') {
        for (const k of ['scorer', 'player', 'servedBy']) if (d[k]) d[k] = map(side, d[k]);
        if (Array.isArray(d.assists)) d.assists = d.assists.map((a: string) => map(side, a));
        if (d.loser) d.loser = map(side === 'home' ? 'away' : 'home', d.loser);
        if (d.blocker) d.blocker = map(side === 'home' ? 'away' : 'home', d.blocker);
      }
      return { ...e, id: uid(), gameId: game.id, deviceId: dev, wall: e.wall, data: { ...d, merge, mergedFrom: e.id } };
    });
    if (out.length) await addEvents(out);
    await saveGame({ ...other, mergedInto: game.id, mergeId: merge });
    if (other.status === 'final' && game.status !== 'final') await saveGame({ ...game, status: 'final' });
    toast(`Merged. ${out.length} entr${out.length === 1 ? 'y' : 'ies'} copied; the other record is hidden.`);
    setBusy(false);
  };
  return (
    <div className="card col">
      <h3>Another record of this game</h3>
      <span className="muted small">Same day and teams{other.extId && other.extId === game.extId ? ' (same schedule entry)' : ''}. Keep this one and bring over what you need from the other. The other record is hidden, not deleted.</span>
      <TallyTable game={game} events={events} label="This record" />
      <TallyTable game={other} events={otherEvents} label={`Other record${other.status !== 'scheduled' ? ` (${other.status})` : ''}`} />
      {scoring.length > 0 && (
        <details className="subcard" open={!hereHas}>
          <summary><b>Copy from the other record</b></summary>
          <EventPick game={other} list={scoring} keep={keep} setKeep={setKeep} />
        </details>
      )}
      <div className="row wrap">
        <button className="btn primary grow" disabled={busy} onClick={() => void apply()}>Keep this record &amp; merge</button>
        <button className="btn grow" onClick={() => nav(`/game/${other.id}/review`)}>Keep the other one instead</button>
      </div>
    </div>
  );
}

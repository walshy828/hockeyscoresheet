import { useMemo, useState } from 'react';
import { clockAt, fmtClock } from '../../../shared/src/derive.ts';
import { periodLength, periodName } from '../../../shared/src/rules.ts';
import { useGame } from '../ctx.ts';
import { Sheet, useNow } from './ui.tsx';
import { useMyTeam } from '../teamsearch.ts';

export function useClock() {
  const { events, game, anchor } = useGame();
  const clockEvts = useMemo(() => events.filter((e) => e.type === 'clock'), [events]);
  const t = useNow(200);
  const c = clockAt(clockEvts, anchor === 'recv' ? t + serverOffset : t, anchor);
  const len = periodLength(c.period, game.rules);
  return { ...c, remaining: Number.isFinite(c.remaining) ? c.remaining : len, len };
}

// viewer clock is anchored on server receive time; offset corrects local clock skew
let serverOffset = 0;
export const setServerOffset = (o: number) => { serverOffset = o; };

export function ClockDisplay({ compact }: { compact?: boolean }) {
  const { canEdit, actions, game, d } = useGame();
  const c = useClock();
  const me = useMyTeam();
  const [open, setOpen] = useState(false);
  if (game.status === 'final') {
    // games made before a team was linked have no teamId, so fall back to matching by name
    const is = (r: typeof game.home) => !!me && (r.teamId === me.id || (!r.teamId && r.name.trim().toLowerCase() === me.name.trim().toLowerCase()));
    const mine = is(game.home) ? 'home' : is(game.away) ? 'away' : null;
    const diff = mine ? d.score[mine] - d.score[mine === 'home' ? 'away' : 'home'] : 0;
    const res = !mine ? null : diff > 0 ? { k: 'win', t: 'WIN' } : diff < 0 ? { k: 'loss', t: 'LOSS' } : { k: 'tie', t: 'TIE' };
    return (
      <div className="clockbox">
        <div className="small muted" style={{ fontWeight: 700 }}>Final result</div>
        {res ? <div className={`result ${res.k}`}>{res.t}</div> : <div className="result none" aria-label="No result for my team">—</div>}
      </div>
    );
  }
  const cls = c.remaining <= 0 ? 'zero' : c.running ? 'run' : 'stop';
  return (
    <div className="clockbox">
      <div className="small muted" style={{ fontWeight: 700 }}>{periodName(c.period, game.rules)}{c.running ? '' : c.remaining >= c.len ? ' · ready' : ' · stopped'}</div>
      {canEdit ? (
        <button className={`clock ${cls}`} onClick={() => setOpen(true)} aria-label="Adjust clock">{fmtClock(c.remaining)}</button>
      ) : (
        <div className={`clock ${cls}`}>{fmtClock(c.remaining)}</div>
      )}
      {canEdit && !compact && (
        <div className="clockbtns">
          <button className={`btn sm ${c.running ? '' : 'primary'}`} style={{ minWidth: 92 }} onClick={() => void actions.toggleClock()}>{c.running ? '⏸ Stop' : '▶ Start'}</button>
        </div>
      )}
      {open && <ClockSheet onClose={() => setOpen(false)} />}
    </div>
  );
}

function ClockSheet({ onClose }: { onClose: () => void }) {
  const { actions, game } = useGame();
  const c = useClock();
  const [m, setM] = useState('');
  const [s, setS] = useState('');
  const [exact, setExact] = useState(false);
  const nudge = (d: number) => void actions.adjustClock(d);
  const apply = () => {
    const secs = Math.min(Number(m || 0), 99) * 60 + Math.min(Number(s || 0), 59);
    void actions.setClock(secs, undefined, c.running);
    setM(''); setS(''); setExact(false);
  };
  const maxP = game.rules.periods + (game.rules.otEnabled ? 1 : 0);
  const periods = Array.from({ length: Math.max(maxP, c.period) }, (_, i) => i + 1);
  const cls = c.remaining <= 0 ? 'zero' : c.running ? 'run' : 'stop';
  // minus on the left, plus on the right, biggest step last: fine tuning is the most common move
  const steps: { sec: number; label: string; unit: string }[] = [
    { sec: 1, label: '1', unit: 'sec' },
    { sec: 10, label: '10', unit: 'sec' },
    { sec: 60, label: '1', unit: 'min' },
  ];
  return (
    <Sheet onClose={onClose}>
      <div className="cs">
        <div className={`cs-face ${cls}`}>
          <div className="cs-state">{c.running ? 'RUNNING' : c.remaining >= c.len ? 'READY' : 'STOPPED'}</div>
          <div className="cs-time">{fmtClock(c.remaining)}</div>
        </div>

        <button className={`cs-go ${c.running ? 'stop' : 'start'}`} onClick={() => void actions.toggleClock()} disabled={!c.running && c.remaining <= 0}>
          {c.running ? '⏸  Stop clock' : '▶  Start clock'}
        </button>

        <div className="cs-nudge" role="group" aria-label="Nudge clock">
          {steps.map((st) => (
            <div className="cs-nrow" key={st.sec}>
              <button className="cs-n minus" aria-label={`Remove ${st.label} ${st.unit}`} onClick={() => nudge(-st.sec)}>
                <span className="cs-sign">−</span><b>{st.label}</b><i>{st.unit}</i>
              </button>
              <button className="cs-n plus" aria-label={`Add ${st.label} ${st.unit}`} onClick={() => nudge(st.sec)}>
                <span className="cs-sign">+</span><b>{st.label}</b><i>{st.unit}</i>
              </button>
            </div>
          ))}
        </div>

        <div className="cs-label">Period</div>
        <div className="cs-periods" role="group" aria-label="Period">
          {periods.map((p) => (
            <button key={p} className={`cs-p ${p === c.period ? 'on' : ''}`} aria-pressed={p === c.period}
              onClick={() => { if (p !== c.period) void actions.setClock(periodLength(p, game.rules), p, false); }}>
              {periodName(p, game.rules)}
            </button>
          ))}
          <button className="cs-p next" onClick={() => { void actions.nextPeriod(); }} aria-label="Next period">Next ›</button>
        </div>

        <div className="cs-quick">
          <button className="btn grow" onClick={() => void actions.setClock(c.len, undefined, false)}>↺ Reset to {fmtClock(c.len)}</button>
          <button className="btn grow" onClick={() => void actions.setClock(0, undefined, false)}>⏹ End period</button>
        </div>

        {exact ? (
          <div className="cs-exact">
            <input aria-label="Minutes" autoFocus inputMode="numeric" placeholder="MM" value={m} onChange={(e) => setM(e.target.value.replace(/\D/g, '').slice(0, 2))} />
            <b>:</b>
            <input aria-label="Seconds" inputMode="numeric" placeholder="SS" value={s} onChange={(e) => setS(e.target.value.replace(/\D/g, '').slice(0, 2))} onKeyDown={(e) => e.key === 'Enter' && (m || s) && apply()} />
            <button className="btn primary" disabled={!m && !s} onClick={apply}>Set</button>
          </div>
        ) : (
          <button className="btn ghost" onClick={() => setExact(true)}>⌨ Type exact time</button>
        )}

        <button className="btn primary cs-done" onClick={onClose}>Done</button>
      </div>
    </Sheet>
  );
}

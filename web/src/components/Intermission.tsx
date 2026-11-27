import { useMemo } from 'react';
import type { Side } from '../../../shared/src/types.ts';
import { buildInsights, periodReviews, type Tone } from '../../../shared/src/insights.ts';
import { unitStats } from '../../../shared/src/linestats.ts';
import { periodName } from '../../../shared/src/rules.ts';
import { useGame } from '../ctx.ts';
import { sideName } from '../describe.ts';
import { useLocalSetting } from '../theme.ts';
import { InsightList } from '../view/InsightsSection.tsx';
import { UnitTable } from '../view/LinesSection.tsx';
import { Sheet } from './ui.tsx';

/** most useful first: problems, then openings, then what's working */
const RANK: Record<Tone, number> = { bad: 0, exploit: 1, good: 2, watch: 3 };

/** The between-periods talk in one screen: how the period went, the top points so far, and how each line did. */
export function IntermissionSheet({ period, onClose }: { period: number; onClose: () => void }) {
  const { game, d } = useGame();
  // same "our team" choice as the coach's view of this game
  const [focus, setFocus] = useLocalSetting<Side>(`focus:${game.id}`, 'home');
  const review = useMemo(() => periodReviews(d, game, focus).find((r) => r.period === period), [d, game, focus, period]);
  const points = useMemo(() => buildInsights(d, game, focus).sort((a, b) => RANK[a.tone] - RANK[b.tone]).slice(0, 5), [d, game, focus]);
  const units = useMemo(() => unitStats(d, game, focus, { period }), [d, game, focus, period]);
  const name = periodName(period, game.rules);

  return (
    <Sheet title={`After the ${name} — ${sideName(game, focus)}`} onClose={onClose}>
      <div className="col">
        <div className="seg" role="radiogroup" aria-label="Team">
          {(['home', 'away'] as Side[]).map((s) => <button key={s} className={`${s} ${focus === s ? 'on' : ''}`} onClick={() => setFocus(s)}>{sideName(game, s)}</button>)}
        </div>
        {review && (
          <div className={`vw-review ${review.result}`}>
            <div className="row"><b className="grow">{name} period</b><span className="vw-result">{review.result === 'won' ? 'Won' : review.result === 'lost' ? 'Lost' : 'Even'} {review.score[0]}–{review.score[1]}</span></div>
            {review.good.map((g) => <div key={g} className="vw-line good"><span aria-hidden="true">✓</span>{g}</div>)}
            {review.bad.map((g) => <div key={g} className="vw-line bad"><span aria-hidden="true">!</span>{g}</div>)}
          </div>
        )}
        <h3>Key points so far</h3>
        <InsightList items={points} empty="Not enough recorded yet to call anything out." />
        <h3>Lines in the {name}</h3>
        <div className="tablewrap"><UnitTable game={game} side={focus} units={units} compact /></div>
        <button className="btn primary" onClick={onClose}>Done</button>
      </div>
    </Sheet>
  );
}

import { classLabel, gradeOptions } from '../../../shared/src/grade.ts';

/**
 * Class picker for a season. Stores the graduation year, shows the grade ("Sr '27") so it reads at a glance.
 * A player whose class is outside Fr–Sr for this season (graduated, or not yet in high school) still shows as what they are.
 */
export function ClassSelect({ season, value, onChange, width = 96, className }: { season: string; className?: string; value?: number; onChange: (gradYear: number | undefined) => void; width?: number }) {
  const opts = gradeOptions(season);
  const odd = value && !opts.some((o) => o.gradYear === value);
  return (
    <select aria-label="Class" className={className} title="Grade (class of)" style={{ width }} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : undefined)}>
      <option value="">Class</option>
      {opts.map((o) => <option key={o.gradYear} value={o.gradYear}>{classLabel(o.gradYear, season)}</option>)}
      {odd && <option value={value}>{classLabel(value, season)}</option>}
    </select>
  );
}

/**
 * Class year. A player's graduation year ("class of 2027") never changes, so it is what we store; the grade is
 * derived for whatever season you are looking at. For the 2026-27 season (which ends in 2027): class of 2027 = Senior,
 * 2028 = Junior, 2029 = Sophomore, 2030 = Freshman. Copying a roster into next season therefore moves everyone up
 * a grade with no edits, and anyone whose class has passed is a graduate.
 */
export type Grade = 9 | 10 | 11 | 12;
export const GRADE_SHORT: Record<Grade, string> = { 9: 'Fr', 10: 'So', 11: 'Jr', 12: 'Sr' };
export const GRADE_LONG: Record<Grade, string> = { 9: 'Freshman', 10: 'Sophomore', 11: 'Junior', 12: 'Senior' };

/** "2026-27" → 2027 (the spring a senior in that season graduates). */
export function seasonEndYear(name: string): number | undefined {
  const m = /(\d{4})-(\d{2})/.exec(name);
  return m ? Number(m[1]) + 1 : undefined;
}

/** Grade in a season: 9–12, or 'grad' if the class has already graduated, 'under' if not yet in high school (8th or younger). */
export function gradeIn(gradYear: number | undefined, season: string): Grade | 'grad' | 'under' | undefined {
  const end = seasonEndYear(season);
  if (!gradYear || end == null) return undefined;
  const g = 12 - (gradYear - end);
  return g > 12 ? 'grad' : g < 9 ? 'under' : (g as Grade);
}

/** Compact label: "Sr '27". Falls back to "'27" when the season is unknown, "" when there is no class year. */
export function classLabel(gradYear: number | undefined, season?: string): string {
  if (!gradYear) return '';
  const yy = `'${String(gradYear).slice(-2)}`;
  const g = season ? gradeIn(gradYear, season) : undefined;
  return typeof g === 'number' ? `${GRADE_SHORT[g]} ${yy}` : g === 'grad' ? `Grad ${yy}` : g === 'under' ? `8th ${yy}` : yy;
}

export const graduated = (gradYear: number | undefined, season: string) => gradeIn(gradYear, season) === 'grad';

/** The graduation year that makes someone a given grade in a season. */
export function gradYearFor(grade: Grade, season: string): number | undefined {
  const end = seasonEndYear(season);
  return end == null ? undefined : end + (12 - grade);
}

/** Options for a class picker in a season: Fr/So/Jr/Sr with their class year. */
export function gradeOptions(season: string): Array<{ grade: Grade; gradYear: number; label: string }> {
  const out: Array<{ grade: Grade; gradYear: number; label: string }> = [];
  for (const g of [9, 10, 11, 12] as Grade[]) { const y = gradYearFor(g, season); if (y) out.push({ grade: g, gradYear: y, label: `${GRADE_LONG[g]} · class of ${y}` }); }
  return out;
}

/**
 * Read an online / pasted class designation for a season: "SR", "Junior", "so.", "12", "11th", "2027", "'27", "FR".
 * Returns the graduation year, or undefined when it can't be read.
 */
export function gradYearFromText(text: string | undefined, season: string): number | undefined {
  const t = (text ?? '').trim().toLowerCase().replace(/[.\s]/g, '');
  if (!t) return undefined;
  const end = seasonEndYear(season);
  const full = /^(?:class(?:of)?)?(20\d{2})$/.exec(t);
  if (full) return Number(full[1]);
  const short = /^(?:class(?:of)?)?'(\d{2})$/.exec(t);
  if (short) return 2000 + Number(short[1]);
  let grade: Grade | undefined;
  if (/^(sr|senior|12|12th|grade12|g12)$/.test(t)) grade = 12;
  else if (/^(jr|junior|11|11th|grade11|g11)$/.test(t)) grade = 11;
  else if (/^(so|soph|sophomore|10|10th|grade10|g10)$/.test(t)) grade = 10;
  else if (/^(fr|fresh|freshman|9|9th|grade9|g9)$/.test(t)) grade = 9;
  return grade && end ? gradYearFor(grade, season) : undefined;
}

/** Roll a roster into a new season: everyone moves up a grade for free, anyone whose class has passed is left behind. */
export function rollForward<T extends { gradYear?: number }>(players: T[], season: string): { keep: T[]; graduated: T[]; unknown: number } {
  const keep: T[] = [], graduated: T[] = [];
  for (const p of players) (isGraduated(p.gradYear, season) ? graduated : keep).push(p);
  return { keep, graduated, unknown: keep.filter((p) => !p.gradYear).length };
}
const isGraduated = (y: number | undefined, season: string) => gradeIn(y, season) === 'grad';

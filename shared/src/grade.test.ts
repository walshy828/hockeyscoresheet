import { describe, expect, it } from 'vitest';
import { rollForward, classLabel, gradeIn, gradeOptions, gradYearFor, gradYearFromText, graduated, seasonEndYear } from './grade.ts';

describe('class year', () => {
  it('2027 is a senior in 2026-27, a junior the year before', () => {
    expect(seasonEndYear('2026-27')).toBe(2027);
    expect(gradeIn(2027, '2026-27')).toBe(12);
    expect(gradeIn(2027, '2025-26')).toBe(11);
    expect(gradeIn(2030, '2026-27')).toBe(9);
    expect(gradeIn(2031, '2026-27')).toBe('under');
    expect(gradeIn(2026, '2026-27')).toBe('grad');
    expect(gradeIn(undefined, '2026-27')).toBeUndefined();
    expect(gradeIn(2027, 'Fall')).toBeUndefined();
  });
  it('moving to next season moves everyone up with no edits', () => {
    expect(gradeIn(2028, '2026-27')).toBe(11);
    expect(gradeIn(2028, '2027-28')).toBe(12);
    expect(graduated(2027, '2027-28')).toBe(true);
    expect(graduated(2028, '2027-28')).toBe(false);
  });
  it('labels', () => {
    expect(classLabel(2027, '2026-27')).toBe("Sr '27");
    expect(classLabel(2029, '2026-27')).toBe("So '29");
    expect(classLabel(2026, '2026-27')).toBe("Grad '26");
    expect(classLabel(2027)).toBe("'27");
    expect(classLabel(undefined, '2026-27')).toBe('');
  });
  it('reads online and typed designations', () => {
    const s = '2026-27';
    expect(gradYearFromText('SR', s)).toBe(2027);
    expect(gradYearFromText('Jr.', s)).toBe(2028);
    expect(gradYearFromText('so', s)).toBe(2029);
    expect(gradYearFromText('Freshman', s)).toBe(2030);
    expect(gradYearFromText('12', s)).toBe(2027);
    expect(gradYearFromText('10th', s)).toBe(2029);
    expect(gradYearFromText('2028', s)).toBe(2028);
    expect(gradYearFromText("'27", s)).toBe(2027);
    expect(gradYearFromText('', s)).toBeUndefined();
    expect(gradYearFromText('goalie', s)).toBeUndefined();
    expect(gradYearFromText('SR', '2025-26')).toBe(2026);
  });
  it('picker options', () => {
    expect(gradeOptions('2026-27').map((o) => o.gradYear)).toEqual([2030, 2029, 2028, 2027]);
    expect(gradYearFor(12, '2026-27')).toBe(2027);
  });
});

describe('roll forward', () => {
  it('drops graduates, keeps everyone else, counts the unknown', () => {
    const roster = [{ n: 'a', gradYear: 2026 }, { n: 'b', gradYear: 2027 }, { n: 'c', gradYear: 2029 }, { n: 'd' }];
    const r = rollForward(roster, '2026-27');
    expect(r.graduated.map((p) => p.n)).toEqual(['a']);
    expect(r.keep.map((p) => p.n)).toEqual(['b', 'c', 'd']);
    expect(r.unknown).toBe(1);
    expect(rollForward(roster, '2027-28').graduated.map((p) => p.n)).toEqual(['a', 'b']);
  });
});

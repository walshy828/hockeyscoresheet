import { describe, expect, it } from 'vitest';
import { findDate, normalizeRoster, normalizeSchedule, parseScheduleText } from './importparse.ts';

describe('parseScheduleText', () => {
  it('reads dates, times, home/away and opponents', () => {
    const g = parseScheduleText('Fri Dec 5 7:00 PM vs Natick\n12/12/2026 @ Burlington (Away) - Burlington Ice\nJan 3  2pm  Lexington  Home\nnothing here', '2026-27');
    expect(g).toEqual([
      { date: '2026-12-05', time: '19:00', opponent: 'Natick', home: true, venue: '' },
      { date: '2026-12-12', time: '', opponent: 'Burlington', home: false, venue: 'Burlington Ice' },
      { date: '2027-01-03', time: '14:00', opponent: 'Lexington', home: true, venue: '' },
    ]);
  });
  it('infers the year from the season', () => {
    expect(findDate('2/9', '2026-27')?.date).toBe('2027-02-09');
    expect(findDate('10/30', '2026-27')?.date).toBe('2026-10-30');
  });
});

describe('normalize', () => {
  it('coerces model output and drops junk', () => {
    const r = normalizeRoster({ teamName: ' Hawks ', players: [{ number: '#12', name: 'Jane  Smith', pos: 'center', captain: 'c' }, { number: '12', name: 'dup' }, { number: 'x', name: '' }, { number: 9, name: 'Bob', pos: 'defense' }], staff: [{ name: 'Coach K', email: 'nope' }] });
    expect(r.teamName).toBe('Hawks');
    expect(r.players).toEqual([{ number: '12', name: 'Jane Smith', pos: 'C', captain: 'C' }, { number: '9', name: 'Bob', pos: 'D', captain: undefined }]);
    expect(r.staff).toEqual([{ name: 'Coach K', role: 'Coach', email: undefined, phone: undefined }]);
  });
  it('keeps only valid games', () => {
    expect(normalizeSchedule({ games: [{ date: '2026-12-05', time: '7:00', opponent: 'A', home: false }, { date: 'soon', opponent: 'B' }] })).toEqual([{ date: '2026-12-05', time: '07:00', opponent: 'A', home: false, venue: '' }]);
  });
});

describe('class year from imports', () => {
  it('keeps the year text the model read', () => {
    const r = normalizeRoster({ players: [{ number: '9', name: 'A', pos: 'C', year: 'SR' }, { number: '4', name: 'B', year: null }] });
    expect(r.players.map((p) => p.year)).toEqual(['SR', undefined]);
  });
});

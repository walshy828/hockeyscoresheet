import { describe, expect, it } from 'vitest';
import { ACTIONS, ROLES, can, viewerSettings } from './permissions.ts';
import { mergeDoc } from './merge.ts';
import { publicEvents, publicGame, viewerGame } from './trim.ts';
import { effectiveEvents } from './derive.ts';
import type { Game, GameEvent } from './types.ts';

describe('permissions', () => {
  const expected: Record<string, string> = {
    // action: roles allowed, in admin/coach/manager/viewer order (1 = allowed)
    'view': '1111', 'view.private': '1110', 'doc.create': '1110', 'doc.edit': '1110', 'doc.delete': '1100',
    'game.score': '1110', 'game.share': '1100', 'game.merge': '1110', 'season.access': '1100',
    'org.members': '1000', 'org.settings': '1000', 'audit.view': '1000',
  };
  it('matches the role table for every role and action', () => {
    expect(ACTIONS.sort()).toEqual(Object.keys(expected).sort());
    for (const a of ACTIONS) expect(ROLES.map((r) => (can(r, a) ? '1' : '0')).join(''), a).toBe(expected[a]);
  });
  it('nobody without a role can do anything', () => {
    for (const a of ACTIONS) expect(can(null, a)).toBe(false);
  });
  it('viewer settings default to open', () => {
    expect(viewerSettings(undefined)).toEqual({ scores: true, stats: true, pastSeasons: true });
    expect(viewerSettings({ viewer: { scores: false } }).scores).toBe(false);
  });
});

describe('mergeDoc', () => {
  const base = { id: 'g', venue: 'A', level: 'V', home: { name: 'H' }, updated: 1 };
  it('takes changes from both sides on different fields', () => {
    const r = mergeDoc(base, { ...base, venue: 'B', updated: 2 }, { ...base, level: 'JV', updated: 3 });
    expect(r.doc).toMatchObject({ venue: 'B', level: 'JV', updated: 3 });
    expect(r.conflicts).toEqual([]);
  });
  it('newer edit wins a same-field clash and the loser is reported', () => {
    const r = mergeDoc(base, { ...base, venue: 'B', updated: 5 }, { ...base, venue: 'C', updated: 3 });
    expect(r.doc.venue).toBe('B');
    expect(r.conflicts).toEqual([{ field: 'venue', won: 'B', lost: 'C', winner: 'server' }]);
  });
  it('identical changes are not conflicts; nested objects compare by value', () => {
    const r = mergeDoc(base, { ...base, home: { name: 'X' }, updated: 2 }, { ...base, home: { name: 'X' }, updated: 3 });
    expect(r.conflicts).toEqual([]);
  });
  it('a field removed by the client is removed', () => {
    const r = mergeDoc(base, { ...base, updated: 2 }, { id: 'g', venue: 'A', home: { name: 'H' }, updated: 3 } as any);
    expect('level' in r.doc).toBe(false);
  });
});

const g = {
  id: 'g', date: '', venue: '', level: '', officials: 'Ref', scorekeeper: 'Sam', notes: 'private', status: 'live', created: 1, updated: 1,
  rules: {} as any, lines: { home: {} } as any,
  home: { name: 'H', color: '#f00', players: [{ id: 'p', number: '9', name: 'Ann', pos: 'C', notes: 'n', contacts: [{ email: 'a@b.c', label: 'Parent' }], gradYear: 2027 }] },
  away: { name: 'A', color: '#00f', players: [] },
} as unknown as Game;
const e = (id: string, type: GameEvent['type'], data: Record<string, any>): GameEvent => ({ id, gameId: 'g', deviceId: 'd', type, period: 1, clock: 1, wall: 1, data });

describe('trim', () => {
  it('viewer copy drops notes and contacts', () => {
    const v = viewerGame(g);
    expect(v.notes).toBe('');
    expect(v.home.players[0]).not.toHaveProperty('notes');
    expect(v.home.players[0]).not.toHaveProperty('contacts');
    expect(v.home.players[0].gradYear).toBe(2027);
  });
  it('public copy keeps the scoresheet and drops coaching detail', () => {
    const p = publicGame(g);
    expect(p.home.players[0]).toEqual({ id: 'p', number: '9', name: 'Ann', pos: 'C' });
    expect(p).not.toHaveProperty('lines');
    expect(p.notes).toBe('');
    const es = publicEvents([
      e('1', 'goal', { team: 'home', scorer: 'p', assists: [], x: 1, y: 2, tags: ['rebound'] }),
      e('2', 'shift', { team: 'home', player: 'p', action: 'on' }),
      e('3', 'note', { text: 'bench' }),
      e('4', 'faceoff', { team: 'home', dot: 'c' }),
      e('5', 'edit', { target: '1', patch: { x: 5, scorer: 'q' } }),
    ]);
    expect(es.map((x) => x.id)).toEqual(['1', '5']);
    expect(es[0].data).toEqual({ team: 'home', scorer: 'p', assists: [] });
    expect(es[1].data.patch).toEqual({ scorer: 'q' });
  });
});

describe('void of a void restores the event (merge undo)', () => {
  it('restores', () => {
    const goal = e('goal1', 'goal', { team: 'home', assists: [], strength: 'EV' });
    const v1 = e('v1', 'void', { target: 'goal1' });
    expect(effectiveEvents([goal, v1]).map((x) => x.id)).toEqual([]);
    expect(effectiveEvents([goal, v1, e('v2', 'void', { target: 'v1' })]).map((x) => x.id)).toEqual(['goal1']);
    expect(effectiveEvents([goal, v1, e('v2', 'void', { target: 'v1' }), e('v3', 'void', { target: 'v2' })]).map((x) => x.id)).toEqual([]);
  });
});

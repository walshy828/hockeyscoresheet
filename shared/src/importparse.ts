/**
 * Import helpers shared by the browser and the server: a forgiving text parser for pasted schedules, and strict
 * normalisers for what an AI model returns (never trust model output: coerce it, drop what doesn't fit).
 */
import type { Position } from './types.ts';

/** `year` = the class as written ("SR", "Junior", "2027"); `gradYear` once resolved against a season (see grade.ts). */
export interface ParsedPlayer { number: string; name: string; pos: Position; captain?: 'C' | 'A'; year?: string; gradYear?: number }
export interface ParsedStaff { name: string; role: string; email?: string; phone?: string }
export interface ParsedRoster { teamName?: string; players: ParsedPlayer[]; staff: ParsedStaff[] }
/** `home` null = unknown (the user is asked). `date` is YYYY-MM-DD, `time` HH:MM (24h) or ''. */
export interface ParsedGame { date: string; time: string; opponent: string; home: boolean | null; venue: string }

const POS: Record<string, Position> = { C: 'C', CENTER: 'C', LW: 'LW', RW: 'RW', W: 'LW', WING: 'LW', WINGER: 'LW', D: 'D', DEF: 'D', DEFENSE: 'D', DEFENCE: 'D', G: 'G', GK: 'G', GOALIE: 'G', GOALTENDER: 'G', F: 'F', FWD: 'F', FORWARD: 'F' };
const str = (v: unknown, max = 80) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, max) : '');

export function normalizeRoster(raw: any): ParsedRoster {
  const players: ParsedPlayer[] = [];
  const seen = new Set<string>();
  for (const p of Array.isArray(raw?.players) ? raw.players.slice(0, 80) : []) {
    const number = str(p?.number, 3).replace(/^#/, '');
    const name = str(p?.name);
    if (!/^\d{1,3}$/.test(number) && !name) continue;
    if (number && seen.has(number)) continue;
    if (number) seen.add(number);
    const pos = POS[str(p?.pos ?? p?.position, 20).toUpperCase()] ?? 'F';
    const cap = str(p?.captain, 2).toUpperCase();
    const year = str(p?.year ?? p?.class ?? p?.grade ?? p?.gradYear, 12);
    players.push({ number: /^\d{1,3}$/.test(number) ? number : '', name, pos, captain: cap === 'C' || cap === 'A' ? cap : undefined, year: year || undefined });
  }
  const staff: ParsedStaff[] = [];
  for (const s of Array.isArray(raw?.staff) ? raw.staff.slice(0, 20) : []) {
    const name = str(s?.name);
    if (!name) continue;
    const email = str(s?.email, 120);
    staff.push({ name, role: str(s?.role, 40) || 'Coach', email: email.includes('@') ? email : undefined, phone: str(s?.phone, 30) || undefined });
  }
  return { teamName: str(raw?.teamName) || undefined, players, staff };
}

export function normalizeSchedule(raw: any): ParsedGame[] {
  const out: ParsedGame[] = [];
  for (const g of Array.isArray(raw?.games) ? raw.games.slice(0, 120) : []) {
    const date = str(g?.date, 10);
    const opponent = str(g?.opponent, 80);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !opponent) continue;
    const time = /^\d{1,2}:\d{2}$/.test(str(g?.time, 5)) ? str(g.time, 5).padStart(5, '0') : '';
    out.push({ date, time, opponent, home: typeof g?.home === 'boolean' ? g.home : null, venue: str(g?.venue, 100) });
  }
  return out;
}

const MONTH = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const pad = (n: number) => String(n).padStart(2, '0');

/** Season "2026-27" => the calendar year a given month falls in (Aug–Dec = first year, Jan–Jul = second). */
export function yearFor(month: number, season: string): number {
  const y1 = Number(season.slice(0, 4)) || new Date().getFullYear();
  return month >= 8 ? y1 : y1 + 1;
}

/** Pull "Dec 5", "12/5", "12/05/2026", "2026-12-05" and a time out of a line. */
export function findDate(line: string, season: string): { date: string; time: string; rest: string } | null {
  let m: RegExpExecArray | null;
  let date = '';
  let rest = line;
  const cut = (x: RegExpExecArray) => { rest = (line.slice(0, x.index) + ' ' + line.slice(x.index + x[0].length)); };
  if ((m = /(\d{4})-(\d{2})-(\d{2})/.exec(line))) { date = `${m[1]}-${m[2]}-${m[3]}`; cut(m); }
  else if ((m = /(?<![\d:])(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?![\d:])/.exec(line))) {
    const mo = Number(m[1]), d = Number(m[2]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const y = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : yearFor(mo, season);
    date = `${y}-${pad(mo)}-${pad(d)}`; cut(m);
  } else if ((m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?/i.exec(line))) {
    const mo = MONTH.indexOf(m[1].toLowerCase()) + 1;
    date = `${m[3] ?? yearFor(mo, season)}-${pad(mo)}-${pad(Number(m[2]))}`; cut(m);
  } else return null;
  let time = '';
  const t = /(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?/i.exec(rest) ?? /\b(\d{1,2}):(\d{2})\b()/.exec(rest);
  if (t) {
    let h = Number(t[1]);
    if (t[3]) { h %= 12; if (t[3].toLowerCase() === 'p') h += 12; }
    time = `${pad(h)}:${t[2] ?? '00'}`;
    rest = rest.replace(t[0], ' ');
  }
  return { date, time, rest: rest.replace(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?/gi, ' ') };
}

/** Local fallback for pasted schedules: one game per line, "Dec 5 7pm vs Natick", "12/12 @ Burlington (Away)". */
export function parseScheduleText(text: string, season: string): ParsedGame[] {
  const out: ParsedGame[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const f = findDate(line, season);
    if (!f) continue;
    let rest = f.rest;
    let home: boolean | null = null;
    const away = /(?:^|\s)(@|at)\s+/i.exec(rest);
    const vs = /(?:^|\s)(vs\.?|v\.?|versus)\s+/i.exec(rest);
    const tag = /\((home|away)\)|\b(home|away)\b/i.exec(rest);
    if (away) { home = false; rest = rest.replace(away[0], ' '); }
    else if (vs) { home = true; rest = rest.replace(vs[0], ' '); }
    if (tag) { home = (tag[1] ?? tag[2]).toLowerCase() === 'home'; rest = rest.replace(tag[0], ' '); }
    const [opp, ...venue] = rest.split(/\s+[-–—|,]\s+|\t+|\s{2,}|[|]/).map((s) => s.trim()).filter(Boolean);
    const opponent = (opp ?? '').replace(/^[-–—:,\s]+|[-–—:,\s]+$/g, '');
    if (!opponent) continue;
    out.push({ date: f.date, time: f.time, opponent, home, venue: venue.join(', ') });
  }
  return out;
}

/** Instructions given to the model; kept here so tests and server agree on the JSON shape. */
export const AI_PROMPTS = {
  roster: 'Read this hockey team roster (it may be a photo, a screenshot, a PDF or pasted text, with columns in any order). Return ONLY JSON: {"teamName": string|null, "players": [{"number": string, "name": string, "pos": "C"|"LW"|"RW"|"D"|"G"|"F", "captain": "C"|"A"|null, "year": string|null}], "staff": [{"name": string, "role": string, "email": string|null, "phone": string|null}]}. Use "F" when a forward position is not LW/RW/C. Put coaches and managers in staff, not players. "year" is each player\'s class or grade exactly as printed ("SR", "Jr", "Sophomore", "12", "2027"), or null if the sheet has none. Write names as "First Last". Do not invent anyone; skip rows you cannot read.',
  schedule: 'Read this hockey schedule (it may be a photo, a screenshot or pasted text). Return ONLY JSON: {"games": [{"date": "YYYY-MM-DD", "time": "HH:MM" (24h) or null, "opponent": string, "home": true|false|null, "venue": string|null}]}. "home" is from the point of view of the team the schedule belongs to: "vs" / "home" = true, "@" / "at" / "away" = false, unknown = null. If the year is missing use the year in the hint. Only include games, not practices. Do not invent games.',
} as const;

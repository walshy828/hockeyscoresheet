/**
 * MyHockeyLive (MIAA section) adapter: pure HTML parsers plus the stat comparison.
 * MyHockeyLive is the public site that carries MIAA rosters, schedules, standings and player stats
 * for every boys and girls ice hockey program in Massachusetts.
 */
import type { Position } from './types.ts';

export const MHL_BASE = 'https://www.myhockeylive.com';

export interface ExtTeamRef { ref: string; name: string; gender: 'Boys' | 'Girls' | '' }
export interface ExtLeague { id: string; name: string }
export interface ExtPlayer { number: string; name: string; year: string; link?: string; pos: Position; gp?: number; g?: number; a?: number; pts?: number; pim?: number }
export interface ExtStaff { name: string; role: string; email?: string; phone?: string }
export interface ExtRecord { gp: number; w: number; l: number; t: number; gf: number; ga: number; label: string }
export interface ExtTeam {
  provider: 'myhockeylive';
  ref: string;
  name: string;
  season: string;
  url: string;
  players: ExtPlayer[];
  /** absolute URL of the school's logo, when the page has one */
  logo?: string;
  /** team colour from the page header */
  color?: string;
  staff: ExtStaff[];
  /** first record table on the page (overall / division) */
  record?: ExtRecord;
  /** every season this program has a page for. MyHockeyLive issues a new team id each season. */
  seasons: ExtSeasonRef[];
}
export interface ExtSeasonRef { season: string; ref: string; active: boolean }
export interface ExtGame { id: string; when: string; home: ExtTeamRef; away: ExtTeamRef; venue: string; kind: string }

const decode = (s: string) =>
  s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export const REF_RE = /^\d+-[a-z0-9-]+$/;
export const LEAGUE_RE = /^\d+-[a-z0-9-]+$/;
export const SEASON_RE = /^\d{4}-\d{2}$/;

export const teamUrl = (ref: string) => `${MHL_BASE}/miaa/teams/${ref}`;

export function parseDirectory(html: string): ExtTeamRef[] {
  const out: ExtTeamRef[] = [];
  const re = /<strong><a href="\/miaa\/teams\/(\d+-[a-z0-9-]+)">([^<]+)<\/a><\/strong>\s*(?:–|&ndash;|-)?\s*(Boys|Girls)?/g;
  for (let m: RegExpExecArray | null; (m = re.exec(html)); ) out.push({ ref: m[1], name: decode(m[2]), gender: (m[3] as 'Boys' | 'Girls') ?? '' });
  return out;
}

export function parseLeagues(html: string): ExtLeague[] {
  const seen = new Map<string, string>();
  const re = /league=(\d+-[a-z0-9-]+)(?:&amp;season=[\d-]+)?"><span class='icon-clipboard'><\/span>\s*([^<]+)</g;
  for (let m: RegExpExecArray | null; (m = re.exec(html)); ) if (!seen.has(m[1])) seen.set(m[1], decode(m[2]));
  return [...seen].map(([id, name]) => ({ id, name }));
}

const POS: Record<string, Position> = { C: 'C', LW: 'LW', RW: 'RW', W: 'LW', D: 'D', G: 'G', F: 'F' };
const num = (s: string) => (s.trim() === '' || !Number.isFinite(Number(s)) ? undefined : Number(s));

export function parseTeamPage(html: string, ref: string): ExtTeam {
  const title = /<title>[^<]*?–\s*([^<]+)<\/title>/.exec(html)?.[1] ?? '';
  const h1 = /<article class="team full">\s*<h1>([^<]+)<\/h1>/.exec(html)?.[1] ?? title;
  const full = decode(h1);
  const season = /(\d{4}-\d{2})\s*$/.exec(full)?.[1] ?? '';
  const name = full.replace(/\s*\d{4}-\d{2}\s*$/, '').trim();
  const table = /<table class="player_stats"[^>]*>([\s\S]*?)<\/table>/.exec(html)?.[1] ?? '';
  const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(table)?.[1] ?? '';
  const players: ExtPlayer[] = [];
  for (const row of body.match(/<tr>[\s\S]*?<\/tr>/g) ?? []) {
    const c = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => decode(m[1]));
    if (c.length < 4 || !c[1]) continue;
    const href = /<a href="(\/miaa\/players\/[^"]+)"/.exec(row)?.[1];
    players.push({ number: c[0], name: c[1], year: c[2], link: href ? MHL_BASE + href : undefined, pos: POS[c[3].toUpperCase()] ?? 'F', gp: num(c[4] ?? ''), g: num(c[5] ?? ''), a: num(c[6] ?? ''), pts: num(c[7] ?? ''), pim: num(c[8] ?? '') });
  }
  const logo = /<article class="team full">\s*<img[^>]*class="logo"[^>]*src="([^"]+)"/.exec(html)?.[1];
  const color = /<header class="team"[^>]*background-color:\s*(#[0-9a-fA-F]{6})/.exec(html)?.[1];
  const staff: ExtStaff[] = [];
  const dl = /<dl class="staff">([\s\S]*?)<\/dl>/.exec(html)?.[1] ?? '';
  for (const part of dl.split(/(?=<dt>)/)) {
    const n = /<dt>([\s\S]*?)<\/dt>/.exec(part)?.[1];
    if (!n) continue;
    const contacts = [...part.matchAll(/<dd class="contact">([\s\S]*?)<\/dd>/g)].map((m) => decode(m[1]));
    staff.push({
      name: decode(n), role: decode(/<dd class="position">([\s\S]*?)<\/dd>/.exec(part)?.[1] ?? 'Coach'),
      email: contacts.find((c) => c.includes('@')), phone: contacts.find((c) => /\d{3}\D*\d{3}\D*\d{4}/.test(c) && !c.includes('@')),
    });
  }
  let record: ExtRecord | undefined;
  const rec = /<h4>(?:<a[^>]*>)?([^<]*)(?:<\/a>)?<\/h4>\s*<table class="record">[\s\S]*?<tbody>\s*<tr>([\s\S]*?)<\/tr>/.exec(html);
  if (rec) {
    const v = [...rec[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => Number(decode(m[1])) || 0);
    if (v.length >= 6) record = { gp: v[0], w: v[1], l: v[2], t: v[3], gf: v[4], ga: v[5], label: decode(rec[1]) };
  }
  const seasons: ExtSeasonRef[] = [];
  const list = /<ul class="seasons">([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';
  for (const m of list.matchAll(/<li class="([^"]*)">\s*<a href="\/miaa\/teams\/(\d+-[a-z0-9-]+)">[\s\S]*?(\d{4}-\d{2})\s*Season/g)) seasons.push({ season: m[3], ref: m[2], active: m[1].includes('active') });
  return { provider: 'myhockeylive', ref, name, season, url: teamUrl(ref), players, logo, color, staff, record, seasons };
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** "Dec.  6, 10:40 AM" in a season like "2026-27" => "2026-12-06T10:40" (months before August belong to the second year). */
export function mhlWhen(text: string, season: string): string {
  const m = /([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s*(?:(\d{1,2}):(\d{2})\s*([AP]M))?/i.exec(text);
  const y1 = Number(season.slice(0, 4)) || new Date().getFullYear();
  if (!m) return '';
  const mo = MONTHS[m[1].toLowerCase()];
  if (!mo) return '';
  const year = mo >= 8 ? y1 : y1 + 1;
  let h = m[3] ? Number(m[3]) % 12 : 19;
  if (m[5]?.toUpperCase() === 'PM') h += 12;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${year}-${pad(mo)}-${pad(Number(m[2]))}T${pad(h)}:${m[4] ?? '00'}`;
}

/** The schedule table on /miaa/schedules/<ref>. Rows read "A at B" (A visits B). */
export function parseSchedule(html: string, season: string): ExtGame[] {
  const out: ExtGame[] = [];
  for (const row of html.match(/<tr data-game_id="\d+"[\s\S]*?<\/tr>/g) ?? []) {
    const id = /data-game_id="(\d+)"/.exec(row)![1];
    const kind = /data-game_record_type="([^"]*)"/.exec(row)?.[1] ?? '';
    const when = mhlWhen(decode(/<td class="datetime">([\s\S]*?)<\/td>/.exec(row)?.[1] ?? ''), season);
    const nameCell = /<td class="name">([\s\S]*?)<\/td>/.exec(row)?.[1] ?? '';
    const links = [...nameCell.matchAll(/<a href="\/miaa\/teams\/(\d+-[a-z0-9-]+)">([^<]+)<\/a>/g)].map((m) => ({ ref: m[1], name: decode(m[2]), gender: '' as const }));
    if (links.length < 2) continue;
    out.push({ id, when, away: links[0], home: links[1], venue: decode(/<td class="venue">\s*<abbr[^>]*>([^<]*)</.exec(row)?.[1] ?? ''), kind });
  }
  return out;
}

/* ---------- comparison ---------- */

export interface LocalLine { number: string; name: string; gp: number; g: number; a: number; pim: number }
export type CompareKind = 'match' | 'diff' | 'onlyApp' | 'onlyOnline';
export interface CompareRow {
  kind: CompareKind;
  number: string;
  name: string;
  nameOnline?: string;
  app?: LocalLine;
  online?: ExtPlayer;
  /** stat columns that disagree (online blanks count as 0) */
  diffs: Array<'gp' | 'g' | 'a' | 'pim'>;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

/** Match by jersey number; a differing name is flagged through `nameOnline`. */
export function compareStats(local: LocalLine[], online: ExtPlayer[]): CompareRow[] {
  const on = new Map(online.map((p) => [p.number, p]));
  const rows: CompareRow[] = [];
  for (const l of local) {
    const o = on.get(l.number);
    on.delete(l.number);
    if (!o) { rows.push({ kind: 'onlyApp', number: l.number, name: l.name, app: l, diffs: [] }); continue; }
    const diffs = (['gp', 'g', 'a', 'pim'] as const).filter((k) => (o[k] ?? 0) !== l[k]);
    rows.push({ kind: diffs.length ? 'diff' : 'match', number: l.number, name: l.name, nameOnline: norm(o.name) === norm(l.name) ? undefined : o.name, app: l, online: o, diffs });
  }
  for (const o of on.values()) rows.push({ kind: 'onlyOnline', number: o.number, name: o.name, online: o, diffs: [] });
  return rows.sort((a, b) => Number(a.number) - Number(b.number) || a.number.localeCompare(b.number));
}

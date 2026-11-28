import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { AI_PROMPTS, normalizeRoster, normalizeSchedule } from '../../shared/src/importparse.ts';

export const aiEnabled = () => !!process.env.ANTHROPIC_API_KEY;
const MODEL = () => process.env.AI_MODEL || 'claude-sonnet-5-5';

/** Ask the model to turn a photo / screenshot / pasted text into structured JSON, then coerce it. */
export async function aiParse(kind: 'roster' | 'schedule', input: { text?: string; image?: string; hint?: string }) {
  const content: any[] = [];
  if (input.image) {
    const m = /^data:(image\/(?:png|jpeg|webp|gif)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(input.image);
    if (!m) throw new Error('unsupported image');
    content.push(m[1] === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: m[1], data: m[2] } }
      : { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
  }
  content.push({ type: 'text', text: `${AI_PROMPTS[kind]}\n${input.hint ? `Hint: ${input.hint}\n` : ''}${input.text ? `\n---\n${input.text.slice(0, 20_000)}` : ''}` });
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: MODEL(), max_tokens: 4096, messages: [{ role: 'user', content }] }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!r.ok) throw new Error(`AI service ${r.status}`);
  const body = (await r.json()) as { content?: Array<{ type: string; text?: string }> };
  const text = body.content?.filter((c) => c.type === 'text').map((c) => c.text).join('') ?? '';
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) throw new Error('no data found');
  const raw = JSON.parse(json);
  return kind === 'roster' ? { kind, roster: normalizeRoster(raw) } : { kind, games: normalizeSchedule(raw) };
}

/* ---------- outbound fetches for logos: only public http(s) hosts, size-capped ---------- */

const privateIp = (ip: string) =>
  /^(10\.|127\.|169\.254\.|192\.168\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || /^(::1?$|fc|fd|fe80)/i.test(ip) || ip.startsWith('::ffff:');

export async function assertPublicUrl(raw: string): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('bad url');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw new Error('blocked host');
  return u;
}

async function getCapped(url: string, max: number, accept: string) {
  let cur = url;
  for (let hop = 0; hop < 4; hop++) {
    const u = await assertPublicUrl(cur);
    const r = await fetch(u, { redirect: 'manual', headers: { 'User-Agent': 'hockeyscoresheet/1.0 (logo import)', Accept: accept }, signal: AbortSignal.timeout(10_000) });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { cur = new URL(r.headers.get('location')!, u).href; continue; }
    if (!r.ok) throw new Error(`upstream ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > max) throw new Error('too large');
    return { buf, type: (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase(), url: u.href };
  }
  throw new Error('too many redirects');
}

/** A direct image URL, or a web page (its og:image / touch icon is used). Returns a data URL. */
export async function fetchLogo(url: string): Promise<{ dataUrl: string; from: string }> {
  let res = await getCapped(url, 6_000_000, 'image/*,text/html;q=0.8');
  if (res.type === 'text/html') {
    const html = res.buf.toString('utf8', 0, 400_000);
    const pick = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i.exec(html)?.[1]
      ?? /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(html)?.[1]
      ?? /<link[^>]+rel=["'](?:apple-touch-icon|icon)[^"']*["'][^>]+href=["']([^"']+)/i.exec(html)?.[1];
    if (!pick) throw new Error('no logo found on that page');
    res = await getCapped(new URL(pick.replace(/&amp;/g, '&'), res.url).href, 6_000_000, 'image/*');
  }
  if (!/^image\/(png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(res.type)) throw new Error('not an image');
  return { dataUrl: `data:${res.type};base64,${res.buf.toString('base64')}`, from: res.url };
}

/** Wikimedia Commons image search (no key needed). Good for pro / college / well-known club logos. */
export async function searchLogos(q: string): Promise<Array<{ title: string; thumb: string; url: string }>> {
  const api = `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=12&gsrsearch=${encodeURIComponent(`${q} logo`)}&prop=imageinfo&iiprop=url|mime&iiurlwidth=160&origin=*`;
  const r = await fetch(api, { headers: { 'User-Agent': 'hockeyscoresheet/1.0 (logo search)' }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`upstream ${r.status}`);
  const j = (await r.json()) as { query?: { pages?: Record<string, { title: string; imageinfo?: Array<{ thumburl?: string; url: string; mime: string }> }> } };
  return Object.values(j.query?.pages ?? {})
    .map((p) => ({ title: p.title.replace(/^File:/, '').replace(/\.[a-z]+$/i, ''), info: p.imageinfo?.[0] }))
    .filter((p) => p.info && /^image\/(png|jpeg|svg\+xml|webp)$/.test(p.info.mime))
    .map((p) => ({ title: p.title, thumb: p.info!.thumburl ?? p.info!.url, url: p.info!.thumburl ?? p.info!.url }));
}

/** Browser-side image helpers: shrink logos to a small data URL and pull team colours out of them. */

const load = (src: string) => new Promise<HTMLImageElement>((res, rej) => {
  const i = new Image();
  i.onload = () => res(i);
  i.onerror = () => rej(new Error('Could not read that image'));
  i.src = src;
});
const readFile = (f: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(f); });

/** Resize to fit `max` px (keeps transparency, so PNG). Accepts a File or any image data/blob URL. */
export async function toLogo(src: Blob | string, max = 256): Promise<string> {
  const url = typeof src === 'string' ? src : await readFile(src);
  const img = await load(url);
  const w = img.naturalWidth || 256, h = img.naturalHeight || 256;
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

/** A photo/screenshot for AI reading: JPEG, long side <= 1600px. PDFs pass through. */
export async function toScan(f: Blob): Promise<string> {
  if (f.type === 'application/pdf') {
    if (f.size > 6_000_000) throw new Error('That PDF is too large (6 MB max)');
    return readFile(f);
  }
  const img = await load(await readFile(f));
  const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  const x = c.getContext('2d')!;
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}

const hex = (r: number, g: number, b: number) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const hsv = (r: number, g: number, b: number) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: ((h * 60) + 360) % 360, s: mx ? d / mx : 0, v: mx / 255 };
};

/** Two dominant, saturated colours of a logo (ignores transparent / white / grey pixels). */
export async function logoColors(dataUrl: string): Promise<{ primary: string; secondary: string } | null> {
  const img = await load(dataUrl);
  const c = document.createElement('canvas');
  c.width = c.height = 48;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(img, 0, 0, 48, 48);
  const px = x.getImageData(0, 0, 48, 48).data;
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  let dark = 0, light = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 200) continue;
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
    const { s, v } = hsv(r, g, b);
    if (v < 0.22) { dark++; continue; }
    if (s < 0.18) { if (v > 0.8) light++; continue; }
    const k = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const cur = buckets.get(k) ?? { n: 0, r: 0, g: 0, b: 0 };
    cur.n++; cur.r += r; cur.g += g; cur.b += b;
    buckets.set(k, cur);
  }
  const list = [...buckets.values()].sort((a, b) => b.n - a.n).map((b) => ({ n: b.n, r: b.r / b.n, g: b.g / b.n, b: b.b / b.n }));
  if (!list.length) return dark > light ? { primary: '#1c1c1c', secondary: '#9aa6bd' } : null;
  const first = list[0];
  const h1 = hsv(first.r, first.g, first.b).h;
  const second = list.find((c2) => { const dh = Math.abs(hsv(c2.r, c2.g, c2.b).h - h1); return Math.min(dh, 360 - dh) > 40 && c2.n > list[0].n * 0.08; });
  const sec = second ? hex(second.r, second.g, second.b) : dark > light * 0.5 ? '#111827' : '#ffffff';
  return { primary: hex(first.r, first.g, first.b), secondary: sec };
}

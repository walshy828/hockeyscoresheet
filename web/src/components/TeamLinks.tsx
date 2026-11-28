import { useState } from 'react';
import type { Team, TeamLink } from '../../../shared/src/types.ts';
import { uid } from '../ids.ts';

const kindOf = (u: string): TeamLink['kind'] => (/arbiter|myhockeylive|miaa|league/i.test(u) ? 'league' : /stats|score/i.test(u) ? 'stats' : /facebook|instagram|x\.com|twitter|tiktok/i.test(u) ? 'social' : /roster/i.test(u) ? 'roster' : /schedule/i.test(u) ? 'schedule' : 'other');
const labelOf = (u: string) => {
  try { const h = new URL(u).hostname.replace(/^www\./, ''); return /arbiter/.test(h) ? 'Arbiter Live' : /myhockeylive/.test(h) ? 'MyHockeyLive' : /miaa\.net/.test(h) ? 'MIAA' : h; } catch { return u; }
};
const ICON: Record<TeamLink['kind'], string> = { league: '🏆', schedule: '📅', stats: '📊', roster: '👥', social: '💬', other: '🔗' };

/** Where to find out more about a team: saved links plus one-tap searches of the usual places. */
export function TeamLinks({ team, onChange }: { team: Team; onChange: (t: Team) => void }) {
  const [url, setUrl] = useState('');
  const links = team.links ?? [];
  const q = encodeURIComponent(`${team.name} hockey`);
  const finders: Array<[string, string]> = [
    ['Arbiter Live', `https://www.google.com/search?q=${q}+schedule+site%3Aarbiterlive.com`],
    ['MyHockeyLive', `https://www.google.com/search?q=${q}+site%3Amyhockeylive.com`],
    ['MIAA', `https://www.google.com/search?q=${q}+site%3Amiaa.net`],
    ['Elite Prospects', `https://www.eliteprospects.com/search/team?q=${encodeURIComponent(team.name)}`],
    ['Web', `https://www.google.com/search?q=${q}+roster+schedule+stats`],
  ];
  const add = () => {
    let u = url.trim();
    if (!u) return;
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
    try { new URL(u); } catch { return; }
    onChange({ ...team, links: [...links, { id: uid(), kind: kindOf(u), label: labelOf(u), url: u }] });
    setUrl('');
  };
  return (
    <div className="card col">
      <h3>Find out more</h3>
      <span className="muted small">Save the pages that matter for this team — league page, Arbiter Live schedule, season stats — so they're one tap away.</span>
      {links.map((l) => (
        <div className="row linkrow" key={l.id}>
          <span aria-hidden>{ICON[l.kind]}</span>
          <a className="grow" href={l.url} target="_blank" rel="noreferrer noopener"><b>{l.label}</b><span className="muted small"> {(() => { try { return new URL(l.url).hostname.replace(/^www\./, ''); } catch { return ''; } })()} ↗</span></a>
          <select aria-label="Link type" style={{ width: 104 }} value={l.kind} onChange={(e) => onChange({ ...team, links: links.map((x) => (x.id === l.id ? { ...x, kind: e.target.value as TeamLink['kind'] } : x)) })}>
            {(['league', 'schedule', 'stats', 'roster', 'social', 'other'] as const).map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
          <button className="btn icon ghost danger" aria-label={`Remove ${l.label}`} onClick={() => onChange({ ...team, links: links.filter((x) => x.id !== l.id) })}>✕</button>
        </div>
      ))}
      <form className="row" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input className="grow" type="url" inputMode="url" placeholder="Paste a link (https://…)" aria-label="Add link" value={url} onChange={(e) => setUrl(e.target.value)} />
        <button className="btn" disabled={!url.trim()}>Add</button>
      </form>
      {team.name.trim() && (
        <div>
          <div className="muted small" style={{ marginBottom: 6 }}>Look this team up on…</div>
          <div className="chips">{finders.map(([n, h]) => <a key={n} className="btn sm" href={h} target="_blank" rel="noreferrer noopener" style={{ textDecoration: 'none' }}>{n} ↗</a>)}</div>
        </div>
      )}
    </div>
  );
}

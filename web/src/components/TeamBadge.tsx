import type { CSSProperties } from 'react';

interface Look { name?: string; color: string; color2?: string; logo?: string }

const initials = (n = '') => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

/** The team's logo, or its initials on the primary colour with a secondary-colour ring. */
export function TeamBadge({ team, size = 40, className = '' }: { team: Look; size?: number; className?: string }) {
  const style = { width: size, height: size, '--tb-1': team.color, '--tb-2': team.color2 ?? team.color, fontSize: Math.round(size * 0.38) } as CSSProperties;
  return team.logo
    ? <span className={`tbadge logo ${className}`} style={style} aria-hidden><img src={team.logo} alt="" draggable={false} /></span>
    : <span className={`tbadge ${className}`} style={style} aria-hidden>{initials(team.name)}</span>;
}

/** Primary / secondary pickers with a live jersey-stripe preview. `onFromLogo` offers colours read from the logo. */
export function ColorPair({ color, color2, onChange, onFromLogo }: { color: string; color2?: string; onChange: (c: { color: string; color2?: string }) => void; onFromLogo?: () => void }) {
  const second = color2 ?? color;
  return (
    <div className="colorpair">
      <div className="cp-tiles">
        <label className="cp-tile"><input type="color" value={color} onChange={(e) => onChange({ color: e.target.value, color2 })} aria-label="Primary colour" /><span className="cp-sw" style={{ background: color }} /><span><b>Primary</b><small>{color.toUpperCase()}</small></span></label>
        <label className="cp-tile"><input type="color" value={second} onChange={(e) => onChange({ color, color2: e.target.value })} aria-label="Secondary colour" /><span className="cp-sw" style={{ background: second }} /><span><b>Secondary</b><small>{color2 ? color2.toUpperCase() : 'same as primary'}</small></span></label>
      </div>
      <div className="cp-actions">
        <div className="cp-preview" aria-hidden style={{ background: color, boxShadow: `inset 0 -6px 0 ${second}` }} title="Preview: primary fill with secondary trim" />
        <button type="button" className="btn sm" onClick={() => onChange({ color: second, color2: color })}>⇄ Swap</button>
        {onFromLogo && <button type="button" className="btn sm" onClick={onFromLogo}>✨ From logo</button>}
      </div>
    </div>
  );
}

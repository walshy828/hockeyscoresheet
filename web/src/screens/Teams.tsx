import { useLiveQuery } from 'dexie-react-hooks';
import { useCan } from '../auth.ts';
import { same } from '../../../shared/src/merge.ts';
import { useNavigate, useParams } from 'react-router-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import { db } from '../db.ts';
import { uid } from '../ids.ts';
import type { StaffMember, Team } from '../../../shared/src/types.ts';
import { OnlineLink, Picker } from '../components/OnlineLink.tsx';
import { RosterEditor } from '../components/RosterEditor.tsx';
import { ImportSheet } from '../components/ImportSheet.tsx';
import { LogoPicker } from '../components/LogoPicker.tsx';
import { TeamLinks } from '../components/TeamLinks.tsx';
import { ColorPair, TeamBadge } from '../components/TeamBadge.tsx';
import { Confirm, Sheet, toast } from '../components/ui.tsx';
import { DEFAULT_COLOR, linkProgram, loadExt, mergeRoster, mergeStaff, syncTeamSeason } from '../mhlclient.ts';
import { logoColors } from '../image.ts';
import { setMyTeamId, sortTeams, teamMatches, useMyTeamId } from '../teamsearch.ts';
import { seasonNameFor, carryText, copyRosterForward, createSeason, emptyTeamSeason, ensureTeamSeason, previousSeason, saveTeamSeason, setRosterLock, useCurrentSeason, useRosterMap, useSeasonLock, useSeasons, useTeamSeason } from '../seasons.ts';
import { lockReasonText, seasonKey } from '../../../shared/src/seasonlock.ts';
import type { Season, TeamSeason } from '../../../shared/src/types.ts';

const recordLabel = (r?: TeamSeason) => (r?.record && r.record.gp ? `${r.record.w}-${r.record.l}-${r.record.t}` : '');

export function Teams() {
  const nav = useNavigate();
  const teams = useLiveQuery(() => db.teams.toArray(), []) ?? [];
  const myId = useMyTeamId();
  const season = useCurrentSeason();
  const rosters = useRosterMap(season?.id);
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const canCreate = useCan('doc.create'), canEditTeams = useCan('doc.edit');
  const all = teams.filter((t) => !t.deleted);
  const live = sortTeams(all.filter((t) => teamMatches(t, q, rosters.get(t.id)?.players)), myId);
  const mine = live.find((t) => t.id === myId);
  const rest = live.filter((t) => t.id !== myId);

  const card = (t: Team, hero = false) => {
    const r = rosters.get(t.id);
    const n = r?.players.length ?? 0;
    return (
    <div key={t.id} className={`card teamcard ${hero ? 'hero' : ''}`} style={{ '--tc': t.color, '--tc2': t.color2 ?? t.color } as React.CSSProperties}>
      <button className="teamcard-main" onClick={() => nav(`/teams/${t.id}`)}>
        <TeamBadge team={t} size={hero ? 64 : 48} />
        <span className="grow" style={{ minWidth: 0 }}>
          <b className="tc-name">{t.name || 'Unnamed team'}</b>
          <span className="muted small tc-sub">
            {hero ? `My team${season ? ` · ${season.name}` : ''}` : t.league || (n ? `${n} players` : 'No roster this season')}
            {recordLabel(r) && ` · ${recordLabel(r)}`}
          </span>
          {q.trim() && <span className="muted small tc-sub">{(r?.players ?? []).filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 3).map((p) => `#${p.number} ${p.name}`).join(' · ')}</span>}
        </span>
        <span className="muted small">{hero && t.league ? t.league + ' ' : ''}{n}<span aria-hidden> ›</span></span>
      </button>
      {canEditTeams && <button className="btn ghost icon" aria-label={t.favorite ? 'Remove favorite' : 'Add favorite'} onClick={() => void db.teams.put({ ...t, favorite: !t.favorite, updated: Date.now() })}>{t.favorite ? '★' : '☆'}</button>}
    </div>
    );
  };

  return (
    <div className="page">
      <div className="topbar"><h1>Teams</h1>{canCreate && <button className="btn sm primary" onClick={() => setAdding(true)}>＋ Add team</button>}</div>
      <div className="col">
        {all.length > 1 && <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search teams or players" aria-label="Search teams or players" />}
        {all.length > 0 && live.length === 0 && <div className="card muted">No team or player matches “{q}”.</div>}
        {all.length === 0 && (
          <div className="card col empty">
            <b>{canCreate ? 'Add your team first' : 'No teams yet'}</b>
            {canCreate && <span className="muted">Find it online to pull in the logo, colours, roster and coaches, photograph a roster sheet, or paste one in.</span>}
            {canCreate && <button className="btn primary" onClick={() => setAdding(true)}>＋ Add team</button>}
          </div>
        )}
        {mine && card(mine, true)}
        {all.length > 0 && !myId && canEditTeams && <div className="card muted small">Pick which team is yours — open a team and tap “Set as my team”. It’s remembered per season.</div>}
        {rest.length > 0 && mine && <h3 className="section-h">Other teams</h3>}
        {rest.map((t) => card(t))}
      </div>
      {adding && <AddTeam onClose={() => setAdding(false)} onCreated={(t) => { setAdding(false); nav(`/teams/${t.id}`); }} />}
    </div>
  );
}

/** The season new teams are added to: the one in view, creating one if the app has none yet. */
async function targetSeason(preferKey?: string): Promise<Season> {
  const all = (await db.seasons.toArray()).filter((x) => !x.deleted);
  const byKey = preferKey ? all.find((x) => seasonKey(x.name) === preferKey) : undefined;
  if (byKey) return byKey;
  const { kvGet } = await import('../db.ts');
  const cur = await kvGet<string>('currentSeasonId', '');
  return all.find((x) => x.id === cur) ?? all.sort((x, y) => y.name.localeCompare(x.name))[0] ?? (await createSeason(preferKey ?? seasonNameFor()));
}

/** Three ways in: find online, import a roster (photo / paste), or start blank. */
function AddTeam({ onClose, onCreated }: { onClose: () => void; onCreated: (t: Team) => void }) {
  const [step, setStep] = useState<'menu' | 'find' | 'import'>('menu');
  const [busy, setBusy] = useState(false);
  const curSeason = useCurrentSeason();
  const blank = (): Team => ({ id: uid(), name: '', color: DEFAULT_COLOR, updated: Date.now() });
  const create = async (t: Team) => { await db.teams.put(t); onCreated(t); };
  if (step === 'find') return (
    <Picker onClose={onClose} onPick={async (r) => {
      setBusy(true);
      try {
        const ext = await loadExt(r.ref);
        const season = await targetSeason(ext.season);
        const t = linkProgram(blank(), ext);
        await db.teams.put(t);
        // explicit, brand-new team: nothing exists yet that a lock would be protecting
        const out = await syncTeamSeason(t, season, { ref: r.ref, ext, override: true });
        onCreated(out.team);
        toast(`${out.team.name} added to ${season.name} with ${out.ts.players.length} players${out.team.logo ? ' and logo' : ''}`);
      } catch (e) { toast(`Couldn't import: ${(e as Error).message}`); setBusy(false); }
    }} />
  );
  if (step === 'import') return (
    <ImportSheet kind="roster" season={curSeason?.name ?? seasonNameFor()} onClose={onClose} onRoster={async (r) => {
      const t = { ...blank(), name: r.teamName ?? '' };
      const season = await targetSeason();
      await db.teams.put(t);
      await saveTeamSeason({ ...emptyTeamSeason(season.id, t.id), players: mergeRoster([], r.players, season.name).players, staff: mergeStaff([], r.staff) });
      onCreated(t);
    }} />
  );
  return (
    <Sheet title="Add a team" onClose={onClose}>
      <div className="col">
        <button className="choice" disabled={busy} onClick={() => setStep('find')}><span className="ico">🔎</span><span><b>Find it online</b><small>MIAA schools via MyHockeyLive — logo, colours, this season’s roster and coaches in one tap</small></span></button>
        <button className="choice" onClick={() => setStep('import')}><span className="ico">📷</span><span><b>Photo or pasted roster</b><small>Snap a roster sheet or paste from a website, email or text</small></span></button>
        <button className="choice" onClick={() => void create(blank())}><span className="ico">✍️</span><span><b>Start blank</b><small>Type it in yourself</small></span></button>
      </div>
    </Sheet>
  );
}

type Tab = 'roster' | 'staff' | 'info';
const ROLES = ['Head Coach', 'Assistant Coach', 'Manager', 'Trainer', 'Other'];

export function TeamEdit() {
  const { id } = useParams();
  const nav = useNavigate();
  const stored = useLiveQuery(() => db.teams.get(id!), [id]);
  const [t, setT] = useState<Team | null>(null);
  const [del, setDel] = useState(false);
  const [tab, setTab] = useState<Tab>('roster');
  const [logoOpen, setLogoOpen] = useState(false);
  const isMine = useMyTeamId() === id;
  const seasons = useSeasons();
  const cur = useCurrentSeason();
  const [sid, setSid] = useState<string>();
  const season = seasons.find((x) => x.id === (sid ?? cur?.id)) ?? cur;
  const ts = useTeamSeason(id, season?.id);
  const canEdit = useCan('doc.edit'), canDelete = useCan('doc.delete');
  useEffect(() => { if (stored && !t) setT(stored); }, [stored, t]);
  // autosave: edits are persisted as you type (only real changes: opening a team must not mark it for upload)
  useEffect(() => {
    if (!t || !canEdit) return;
    const strip = ({ updated: _u, dirty: _d, rev: _r, ...x }: any) => x;
    if (stored && same(strip(t), strip(stored))) return;
    const h = setTimeout(() => void db.teams.put({ ...t, updated: Date.now() }), 250);
    return () => clearTimeout(h);
  }, [t]);
  if (!t) return <div className="page muted">Loading…</div>;

  return (
    <div className="page">
      <div className="topbar">
        <button className="btn icon ghost" aria-label="Back" onClick={() => nav('/teams')}>‹</button>
        <h1>{t.name || 'New team'}</h1>
        {canDelete && <button className="btn danger sm" onClick={() => setDel(true)}>Delete</button>}
      </div>
      <div className="col">
        <fieldset className="ro" disabled={!canEdit}>
        <div className="card col teamhead" style={{ '--tc': t.color, '--tc2': t.color2 ?? t.color } as React.CSSProperties}>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <button className="logo-btn" aria-label={t.logo ? 'Change logo' : 'Add logo'} onClick={() => setLogoOpen(true)}>
              <TeamBadge team={t} size={84} />
              <span className="logo-edit">{t.logo ? 'Change' : '＋ Logo'}</span>
            </button>
            <div className="col grow">
              <label className="field"><span>Team name</span><input value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} placeholder="Algonquin High School" /></label>
              <label className="field"><span>League / division</span><input value={t.league ?? ''} onChange={(e) => setT({ ...t, league: e.target.value })} placeholder="Tuesday Night League" /></label>
            </div>
          </div>
          <ColorPair color={t.color} color2={t.color2} onChange={(c) => setT({ ...t, ...c })}
            onFromLogo={t.logo ? async () => { const c = await logoColors(t.logo!); if (c) setT({ ...t, color: c.primary, color2: c.secondary }); else toast('No clear colours in that logo'); } : undefined} />
          <div className="row">
            <button type="button" className={`btn grow ${isMine ? 'primary' : ''}`} onClick={() => void setMyTeamId(isMine ? undefined : t.id)}>{isMine ? `✓ My team${cur ? ` (${cur.name})` : ''}` : 'Set as my team'}</button>
            <button type="button" className={`btn grow ${t.favorite ? 'primary' : ''}`} onClick={() => setT({ ...t, favorite: !t.favorite })}>{t.favorite ? '★ Favorite' : '☆ Favorite'}</button>
          </div>
          <span className="muted small">Name, logo and colours belong to the team and carry across seasons. Rosters, coaches and the online record are kept separately for each season below.</span>
        </div>
        </fieldset>

        {season ? <SeasonBar team={t} season={season} seasons={seasons} onPick={setSid} ts={ts} /> : (
          <div className="card col"><b>No season yet</b><span className="muted small">Rosters are kept per season. Create a season to start one for this team.</span><button className="btn primary" onClick={() => nav('/season')}>Set up a season</button></div>
        )}

        {season && (<>
          <div className="seg" role="tablist" aria-label="Team sections">
            {([['roster', `Roster (${ts?.players.length ?? 0})`], ['staff', `Staff (${ts?.staff.length ?? 0})`], ['info', 'Online & links']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
          </div>
          <fieldset className="ro col" disabled={!canEdit}>
          {tab !== 'info' && <SeasonRoster key={season.id} team={t} season={season} seasons={seasons} tab={tab} onTeam={setT} />}
          {tab === 'info' && (<>
            <OnlineLink team={t} onChange={setT} season={season} seasons={seasons} />
            {ts?.record && ts.record.gp > 0 && <div className="card"><b>Official record, {season.name}</b> <span className="muted small">({ts.record.label ?? 'online'}, synced {new Date(ts.record.at).toLocaleDateString()})</span><div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{ts.record.w}-{ts.record.l}-{ts.record.t} <span className="muted small" style={{ fontWeight: 500 }}>GF {ts.record.gf} · GA {ts.record.ga}</span></div></div>}
            <TeamLinks team={t} onChange={setT} />
          </>)}
          </fieldset>
        </>)}
      </div>
      {logoOpen && <LogoPicker teamName={t.name} onClose={() => setLogoOpen(false)}
        onPick={async (logo) => { const c = await logoColors(logo).catch(() => null); setT({ ...t, logo, ...(c && t.color === DEFAULT_COLOR ? { color: c.primary, color2: c.secondary } : {}) }); setLogoOpen(false); toast(c && t.color === DEFAULT_COLOR ? 'Logo added — team colours picked from it' : 'Logo added'); }} />}
      {del && <Confirm danger title="Delete team?" body="Past games keep their own copy of the roster." confirm="Delete" onNo={() => setDel(false)} onYes={async () => { await db.teams.put({ ...t, deleted: true, updated: Date.now() }); toast('Team deleted'); nav('/teams'); }} />}
    </div>
  );
}

/** Which season's roster is being shown, and whether online sync may touch it. */
function SeasonBar({ team, season, seasons, onPick, ts }: { team: Team; season: Season; seasons: Season[]; onPick: (id: string) => void; ts?: TeamSeason }) {
  const lock = useSeasonLock(season);
  const locked = ts?.locked ?? lock.locked;
  const why = ts?.locked != null ? (ts.locked ? 'you locked this roster' : '') : lockReasonText(lock.reason);
  return (
    <div className="card col seasonbar2">
      <div className="row">
        <label className="field grow"><span>Season</span>
          <select value={season.id} onChange={(e) => onPick(e.target.value)} aria-label="Season">{seasons.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        </label>
        <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={() => void setRosterLock(team.id, season.id, locked ? false : true)}>{locked ? '🔒 Locked' : '🔓 Open'}</button>
      </div>
      {locked
        ? <span className="small">🔒 {season.name} is frozen{why ? ` (${why})` : ''}. Online sync will not change this roster, its coaches or its record. You can still edit by hand. Tap Locked to reopen.</span>
        : <span className="muted small">Open: online sync can update this season’s roster. It locks automatically 30 days after the season’s last game once a newer season exists, or after the season ends.</span>}
      <span className="muted small">Scored games always keep their own copy of the roster, so changes here never rewrite a past game.</span>
    </div>
  );
}

/** Roster and coaches for one team in one season (state is keyed by season, so switching seasons loads a different record). */
function SeasonRoster({ team, season, seasons, tab, onTeam }: { team: Team; season: Season; seasons: Season[]; tab: 'roster' | 'staff'; onTeam: (t: Team) => void }) {
  const stored = useTeamSeason(team.id, season.id);
  const lock = useSeasonLock(season);
  const [r, setR] = useState<TeamSeason | null>(null);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const dirty = useRef(false);
  const lastSaved = useRef(0);
  const prev = previousSeason(seasons, season);
  const prevRoster = useTeamSeason(team.id, prev?.id);
  const locked = r?.locked ?? lock.locked;

  useEffect(() => { // external changes (a sync) refresh the editor; our own saves do not
    if (stored === undefined && r) return;
    if (!r || (stored && stored.updated !== lastSaved.current && !dirty.current)) setR(stored ?? emptyTeamSeason(season.id, team.id));
  }, [stored, r, season.id, team.id]);
  useEffect(() => {
    if (!r || !dirty.current) return;
    const h = setTimeout(() => { const at = Date.now(); lastSaved.current = at; dirty.current = false; void db.teamSeasons.put({ ...r, updated: at }); }, 250);
    return () => clearTimeout(h);
  }, [r]);
  if (!r) return <div className="muted">Loading…</div>;
  const edit = (p: Partial<TeamSeason>) => { dirty.current = true; setR({ ...r, ...p }); };
  const staff = r.staff;
  const updStaff = (sid: string, p: Partial<(typeof staff)[number]>) => edit({ staff: staff.map((x) => (x.id === sid ? { ...x, ...p } : x)) });
  const ref = team.source?.refs[seasonKey(season.name) ?? ''] ?? r.ref;
  const empty = r.players.length === 0 && staff.length === 0;

  const sync = async () => {
    setBusy(true);
    try { const o = await syncTeamSeason(team, season); onTeam(o.team); toast(`${season.name}: ${o.added} added, ${o.updated} updated${o.ext.staff.length ? `, ${o.ext.staff.length} coaches` : ''}`); }
    catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const carry = async () => {
    if (!prev) return;
    await flush();
    toast(carryText(await copyRosterForward(team.id, prev.id, season.id), prev.name));
  };
  const flush = async () => { if (dirty.current) { const at = Date.now(); lastSaved.current = at; dirty.current = false; await db.teamSeasons.put({ ...r, updated: at }); } };

  return (
    <div className="col">
      {empty && (
        <div className="card col">
          <b>No roster for {season.name} yet</b>
          <span className="muted small">Each season has its own roster. Start it from one of these:</span>
          {prev && prevRoster && prevRoster.players.length > 0 && <button className="btn" onClick={() => void carry()}>Copy {prev.name} roster ({prevRoster.players.length} players): everyone moves up a grade, graduates stay behind</button>}
          {ref && <button className="btn" disabled={busy || locked} onClick={() => void sync()}>{busy ? 'Loading…' : `Sync ${season.name} from MyHockeyLive`}</button>}
          <button className="btn" onClick={() => setImporting(true)}>📷 Photo or pasted roster</button>
        </div>
      )}
      {tab === 'roster' && (<>
        {!empty && (
          <div className="row">
            <button className="btn grow" onClick={() => setImporting(true)}>📷 Import from photo or text</button>
            {ref && <button className="btn grow" disabled={busy || locked} title={locked ? 'Locked: unlock to sync' : undefined} onClick={() => void sync()}>{busy ? 'Loading…' : '↻ Sync online'}</button>}
          </div>
        )}
        <RosterEditor players={r.players} season={season.name} stats={r.stats} onChange={(players) => edit({ players })} />
        {r.syncedAt && <span className="muted small">Synced from MyHockeyLive {new Date(r.syncedAt).toLocaleString()}.</span>}
        <p className="muted small">Changes save automatically. To change who plays in one game, open that game’s Edit screen.</p>
      </>)}
      {tab === 'staff' && (
        <div className="col">
          {staff.length === 0 && <div className="card muted small">No coaches for {season.name}. Sync them from MyHockeyLive, import from a roster photo, or add them here.</div>}
          {staff.map((s) => (
            <div className="card col" key={s.id}>
              <div className="row">
                <input className="grow" aria-label="Name" placeholder="Name" value={s.name} onChange={(e) => updStaff(s.id, { name: e.target.value })} />
                <select aria-label="Role" style={{ width: 150 }} value={ROLES.includes(s.role) ? s.role : 'Other'} onChange={(e) => updStaff(s.id, { role: e.target.value })}>{ROLES.map((x) => <option key={x}>{x}</option>)}</select>
                <button className="btn icon danger" aria-label={`Remove ${s.name}`} onClick={() => edit({ staff: staff.filter((x) => x.id !== s.id) })}>✕</button>
              </div>
              <div className="row">
                <input className="grow" type="email" aria-label="Email" placeholder="Email" value={s.email ?? ''} onChange={(e) => updStaff(s.id, { email: e.target.value || undefined })} />
                <input className="grow" type="tel" aria-label="Phone" placeholder="Phone" value={s.phone ?? ''} onChange={(e) => updStaff(s.id, { phone: e.target.value || undefined })} />
                {s.email && <a className="btn icon" aria-label="Email" href={`mailto:${s.email}`}>✉️</a>}
                {s.phone && <a className="btn icon" aria-label="Call" href={`tel:${s.phone}`}>📞</a>}
              </div>
            </div>
          ))}
          <button className="btn" onClick={() => edit({ staff: [...staff, { id: uid(), name: '', role: staff.length ? 'Assistant Coach' : 'Head Coach' }] })}>＋ Add coach / staff</button>
        </div>
      )}
      {importing && <ImportSheet kind="roster" season={season.name} hint={`Team: ${team.name}, season ${season.name}`} onClose={() => setImporting(false)} onRoster={(x) => {
        const m = mergeRoster(r.players, x.players, season.name);
        edit({ players: m.players, staff: mergeStaff(r.staff, x.staff) });
        if (!team.name.trim() && x.teamName) onTeam({ ...team, name: x.teamName });
        toast(`${m.added} added, ${m.updated} updated${x.staff.length ? `, ${x.staff.length} staff` : ''}`);
      }} />}
    </div>
  );
}

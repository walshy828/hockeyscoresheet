/**
 * Who can do what. One table, used by the server to enforce and by the app to hide controls,
 * so the two never disagree.
 *
 * Roles inside an organization (highest first):
 *  - admin   "Team Admin": everything, including people and roles. Usually the head coach (shown with a custom title).
 *  - coach   everything content-wise, including delete/restore and sharing, but not people/roles.
 *  - manager score games; create and edit games, schedule, teams and rosters. Never deletes.
 *  - viewer  player / family: read-only, per season, limited to what the org's viewer settings allow.
 * The System Admin (users.is_sysadmin) manages organizations and accounts, and sees org data only as a member.
 */
export type Role = 'admin' | 'coach' | 'manager' | 'viewer';
export type StaffRole = Exclude<Role, 'viewer'>;

export const ROLES: Role[] = ['admin', 'coach', 'manager', 'viewer'];
export const STAFF_ROLES: StaffRole[] = ['admin', 'coach', 'manager'];

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Team Admin',
  coach: 'Coach',
  manager: 'Team Manager',
  viewer: 'Player / Family',
};

export const ROLE_HELP: Record<Role, string> = {
  admin: 'Everything, including inviting people and changing roles. Every organization needs at least one.',
  coach: 'Everything with games, teams, rosters and seasons, including deleting and sharing. Cannot manage people.',
  manager: 'Scores games and creates or edits games, the schedule, teams and rosters. Cannot delete anything.',
  viewer: 'Read-only. Sees the seasons they are added to, limited by the viewer settings.',
};

export type Action =
  | 'view'             // see the org's data (viewers: trimmed to their seasons)
  | 'view.private'     // coaching notes, scouting, player contacts, voice notes
  | 'doc.create'       // new season / team / roster / game
  | 'doc.edit'         // change any of those
  | 'doc.delete'       // delete or restore any of those
  | 'game.score'       // add events (goals, shots, clock, undo/void, edits)
  | 'game.share'       // turn a public link on/off, regenerate it
  | 'game.merge'       // resolve two-scorer / duplicate games and field conflicts
  | 'season.access'    // add / deactivate players and families for a season
  | 'org.members'      // invite staff, change roles and titles
  | 'org.settings'     // organization name and viewer settings
  | 'audit.view';      // the activity log

const MATRIX: Record<Action, Role[]> = {
  'view': ['admin', 'coach', 'manager', 'viewer'],
  'view.private': ['admin', 'coach', 'manager'],
  'doc.create': ['admin', 'coach', 'manager'],
  'doc.edit': ['admin', 'coach', 'manager'],
  'doc.delete': ['admin', 'coach'],
  'game.score': ['admin', 'coach', 'manager'],
  'game.share': ['admin', 'coach'],
  'game.merge': ['admin', 'coach', 'manager'],
  'season.access': ['admin', 'coach'],
  'org.members': ['admin'],
  'org.settings': ['admin'],
  'audit.view': ['admin'],
};

export function can(role: Role | undefined | null, action: Action): boolean {
  return !!role && MATRIX[action].includes(role);
}

export const ACTIONS = Object.keys(MATRIX) as Action[];
export const isStaff = (role: Role | undefined | null): role is StaffRole => !!role && role !== 'viewer';

/** What players and families may see. Schedule is always visible to them. */
export interface ViewerSettings {
  /** scores, box scores and live games */
  scores: boolean;
  /** season stats and insights */
  stats: boolean;
  /** seasons before the most recent one they were added to */
  pastSeasons: boolean;
}
export const DEFAULT_VIEWER: ViewerSettings = { scores: true, stats: true, pastSeasons: true };

export interface OrgSettings { viewer?: Partial<ViewerSettings> }
export const viewerSettings = (s: OrgSettings | undefined): ViewerSettings => ({ ...DEFAULT_VIEWER, ...(s?.viewer ?? {}) });

/** One organization as the signed-in user sees it. */
export interface Membership {
  orgId: string;
  orgName: string;
  role: Role;
  title?: string;
  /** viewers: seasons they can see */
  seasons?: string[];
  settings: OrgSettings;
}

export interface Me {
  id: string;
  email: string;
  name: string;
  phone?: string;
  sysadmin: boolean;
  hasPassword: boolean;
  orgs: Membership[];
}

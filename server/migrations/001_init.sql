-- Accounts, organizations, roles, synced documents and events.
CREATE EXTENSION IF NOT EXISTS citext;

CREATE SEQUENCE change_seq;

CREATE TABLE users (
  id            text PRIMARY KEY,
  email         citext UNIQUE NOT NULL,
  name          text NOT NULL DEFAULT '',
  phone         text,
  password_hash text,
  is_sysadmin   boolean NOT NULL DEFAULT false,
  disabled      boolean NOT NULL DEFAULT false,
  created       timestamptz NOT NULL DEFAULT now(),
  last_login    timestamptz
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device     text NOT NULL DEFAULT '',
  created    timestamptz NOT NULL DEFAULT now(),
  last_seen  timestamptz NOT NULL DEFAULT now(),
  expires    timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- one-time emailed links: password reset, magic sign-in, invite acceptance
CREATE TABLE auth_tokens (
  token_hash text PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('reset', 'magic', 'invite')),
  user_id    text REFERENCES users(id) ON DELETE CASCADE,
  email      citext NOT NULL,
  expires    timestamptz NOT NULL,
  used       timestamptz
);

CREATE TABLE orgs (
  id       text PRIMARY KEY,
  name     text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  disabled boolean NOT NULL DEFAULT false,
  created  timestamptz NOT NULL DEFAULT now()
);

-- staff: admin (Team Admin), coach, manager. Org-wide, across seasons.
CREATE TABLE org_members (
  org_id  text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role    text NOT NULL CHECK (role IN ('admin', 'coach', 'manager')),
  title   text NOT NULL DEFAULT '',
  active  boolean NOT NULL DEFAULT true,
  created timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX org_members_user ON org_members(user_id);

-- players / families: read-only, per season
CREATE TABLE season_access (
  org_id    text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  season_id text NOT NULL,
  user_id   text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label     text NOT NULL DEFAULT '',
  active    boolean NOT NULL DEFAULT true,
  created   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, season_id, user_id)
);
CREATE INDEX season_access_user ON season_access(user_id);

-- synced documents: season | team | teamSeason | game
CREATE TABLE docs (
  org_id     text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('season', 'team', 'teamSeason', 'game')),
  id         text NOT NULL,
  rev        integer NOT NULL,
  seq        bigint NOT NULL,
  doc        jsonb NOT NULL,
  deleted    boolean NOT NULL DEFAULT false,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id)
);
CREATE INDEX docs_org_seq ON docs(org_id, seq);

-- every revision, for three-way merges and restores
CREATE TABLE doc_history (
  kind       text NOT NULL,
  id         text NOT NULL,
  rev        integer NOT NULL,
  doc        jsonb NOT NULL,
  updated_by text,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id, rev)
);

CREATE TABLE events (
  id        text PRIMARY KEY,
  org_id    text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  game_id   text NOT NULL,
  json      jsonb NOT NULL,
  seq       bigint NOT NULL,
  recv      bigint NOT NULL,
  device_id text NOT NULL DEFAULT '',
  user_id   text
);
CREATE INDEX events_org_seq ON events(org_id, seq);
CREATE INDEX events_game ON events(game_id, seq);

CREATE TABLE audio (
  id      text PRIMARY KEY,
  org_id  text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  game_id text NOT NULL,
  mime    text NOT NULL,
  data    bytea NOT NULL
);

-- a field both sides changed: the value that lost, kept for review / restore
CREATE TABLE conflicts (
  id         text PRIMARY KEY,
  org_id     text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  doc_id     text NOT NULL,
  field      text NOT NULL,
  lost       jsonb,
  won        jsonb,
  lost_by    text,
  won_by     text,
  at         timestamptz NOT NULL DEFAULT now(),
  resolved   timestamptz,
  resolved_by text
);
CREATE INDEX conflicts_org ON conflicts(org_id) WHERE resolved IS NULL;

CREATE TABLE scorer_leases (
  game_id   text PRIMARY KEY,
  org_id    text NOT NULL,
  user_id   text NOT NULL,
  device_id text NOT NULL,
  heartbeat timestamptz NOT NULL
);

CREATE TABLE public_links (
  game_id text PRIMARY KEY,
  org_id  text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  token   text UNIQUE NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit (
  id      bigserial PRIMARY KEY,
  org_id  text,
  user_id text,
  action  text NOT NULL,
  kind    text,
  target  text,
  detail  jsonb,
  at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_org ON audit(org_id, id DESC);

# Hockey Scoresheet

Mobile/tablet-first, offline-first hockey scoresheet for coaches and team managers, with accounts, organizations and roles.
Runs with Docker Compose: the app, Postgres, and a nightly backup job.

```bash
cp .env.example .env              # set ADMIN_EMAIL, APP_URL, POSTGRES_PASSWORD and (optionally) Gmail SMTP
docker compose up -d --build      # http://localhost:8787  (HOST_PORT=xxxx to change)
docker compose logs scoresheet    # first boot: the System Admin's sign-in link is here if SMTP isn't set
```

> **Use HTTPS in real use.** Service workers (offline mode/install), secure cookies, microphone and speech recognition only work on
> `https://` or `localhost`. Put the app behind Caddy / Cloudflare Tunnel / Tailscale Serve, set `APP_URL` to the https address and
> `TRUST_PROXY=true`. Data lives in the `pgdata` volume; nightly `pg_dump` files (14 kept) in the `backups` volume.

## Accounts, organizations and roles
- **System Admin** (created from `ADMIN_EMAIL` on first boot): creates organizations and their first Team Admin(s), disables accounts, sends password resets, sees the activity log. Settings → System admin.
- Each **organization** has staff and players/families. One login can belong to several organizations (switch in Settings).

| Role | Can do |
|---|---|
| **Team Admin** (shown with a title, e.g. Head Coach) | Everything, including inviting staff and changing roles. Every organization keeps at least one; the last one can't be removed, demoted or disabled. |
| **Coach** | Everything with games, teams, rosters and seasons, including deleting/restoring, public links and merging. Not people. |
| **Team Manager** | Scores games, creates and edits games, schedule, teams and rosters. Never deletes. |
| **Player / Family** | Read-only, per season. Sees the schedule, rosters and, if allowed (Organization → What players & families see), scores/live games, season stats and earlier seasons. Never sees notes, scouting or contacts. |

The table lives in `shared/src/permissions.ts`; the server enforces it on every request and the app uses the same table to hide controls.

- **Players & families follow the roster.** Add player and parent emails on each player's card (ⓘ on the team roster). On Season → Players & families, **Invite roster** gives them read-only access to that season and emails a sign-in link. A new season starts empty: copy the roster forward (graduates drop off), then invite it. Staff can remove anyone's access per season.
- **Signing in:** email + password, or **Email me a sign-in link** (one-time, 15 minutes). Invites sign people straight in and offer to set a password. Resets are emailed (30 minutes, single use). No open sign-up: accounts exist only by invitation.
- **Offline sign-in:** anyone who signed in on a device with a password can sign in again there with no connection for 30 days (the password is checked against a PBKDF2 verifier stored on the device). Each person has their own local database per organization, so a shared rink tablet never mixes people's data, and signing out never loses unsynced work.
- **Email:** Gmail SMTP with an App Password (see `.env.example`). Without SMTP, emails are printed in the server log.
- **Public link for parents:** off by default. A coach or Team Admin turns it on in a game's Share sheet: an unguessable `/p/<token>` link + QR, no login, live. It shows the score, box score, goals, penalties, shots and rosters, never shot locations, lines, ice time, faceoff detail or notes (the server trims it). **Make a new link** kills the old one; turning it off or deleting the game stops it at once.
- **Roadmap:** Google / Apple sign-in, SMS/phone sign-in (phones are already stored on contacts), push notifications, messaging, payments.

## What it does
- **Scoring mode**: tap the rink where a shot/goal came from → pick team (auto-guessed from the end tapped), shooter, assists, result. Goal/shot/faceoff/penalty sheets, strength (EV/PP/SH/EN/PS) auto-detected from active penalties, minor penalties end on PP goals, undo on every action, edit/void anything from the Log.
- **Clock**: tap to adjust (±1s/10s/1m, type MM:SS, reset/end period, previous/next period). Every adjustment is logged; the clock survives reloads and offline.
- **Lines tab**: tap to put players on/off the ice (ice time per period, shifts, +/-); long-press a player for goal/shot/penalty/faceoff.
- **Stats**: box score, scoring/penalty summaries, shots by period, player & goalie stats (SV%), faceoff %, TOI, shot map + heat map with filters.
- **Seasons**: each season has *my team*, a schedule and its own analytics. Import the schedule from MyHockeyLive (MIAA), a photo/screenshot/PDF, or pasted text (Arbiter Live exports work this way); opponents are created automatically, with logos, colours and rosters when found online. **Season insights**: record, trends (last 3 games vs earlier), power play / penalty kill, faceoffs by zone, shot locations, player stats, +/- pairs and line/special-team units, with a "what to focus on" list.
- **Teams**: logo (upload, camera, web search, or link), primary + secondary colour (or pick them from the logo), roster, coaches/staff, saved links (league, Arbiter Live, stats). Logos appear on the rink, game cards and headers. Import rosters from MyHockeyLive, a photo, or pasted text.
- **Games**: create / edit / duplicate / delete (restorable) / export (JSON, CSV) / email / print-to-PDF. Team library with roster paste (`12 Jane Smith C`). Presets: High School (default), Youth, Junior/Adult, NHL-style, or custom.
- **View mode**: everyone in the organization can watch any game live in the app; players/families only see what the viewer settings allow. Parents without an account use the game's public link.
- **Voice**: push-to-talk commands ("goal home 17 assist 22 9", "shot away 4", "penalty home 12 tripping", "set clock 8 14", "stop clock", "note: …") confirmed with one tap; voice notes recorded offline and synced later. Uses the browser Speech API (Chrome/Safari).
- **Theme**: system / light / dark in Settings.

## No data loss
1. Every tap is an immutable event written to IndexedDB **before** the UI updates (`web/src/db.ts`).
2. A background outbox pushes unsynced events and changed seasons/teams/rosters/games when online (on sign-in, reconnect, foreground, every 16s, every 4s while a game is open, with backoff). Events carry client-generated UUIDs and are inserted `ON CONFLICT DO NOTHING`, so retries/duplicates/reordering are harmless. Documents carry the server revision they were based on; the server merges field by field, the newer edit wins a same-field clash and the other value is kept in **Organization → Sync conflicts** to put back (`shared/src/merge.ts`, `server/src/routes/sync.ts`). Anything the server refuses (e.g. a manager deleting) is restored from the server copy and listed under Settings → "not synced", downloadable.
3. Undo/edit/delete are new events — history is never erased. Game state is a pure function of the log (`shared/src/derive.ts`).
4. Persistent storage requested; the status chip shows Offline / N pending / Synced.
5. Safety nets: Settings → full JSON backup/restore, per-game JSON export, every document revision kept on the server (`doc_history`), nightly `pg_dump` (14 kept).
6. **Two scorers:** while scoring, a device holds a 60-second scorer lease; a second device is told who is scoring and can watch or take over. Offline there is no lease, so a game scored on two devices (or two records of one game: same schedule entry, or same day and teams) is flagged **needs review**. The Review screen compares them period by period and lets staff keep one device's entries, or keep one record and copy what they want from the other. Merges are `void`/copied events plus a hidden marker, so **Undo** restores everything.

## Seasons, rosters and online sync
- **Team** = the program (Algonquin High School): name, logo, colours, league, links. These carry across years.
- **Season** = a year (`2026-27`) with *my team*, a schedule and analytics.
- **Roster per season**: players, coaches and the official record are stored per team *per season*, for your team and every opponent. Player ids are kept when a roster is copied forward, so a player stays the same person year to year.
- **Class year**: each player can have a graduation year (class of 2027), shown as a grade for the season you're viewing (`Sr '27` in 2026-27, `Jr '27` the year before). It is stored once and never needs updating. A new season can start from last season's roster: everyone moves up a grade automatically and anyone whose class has passed is left behind as a graduate. MyHockeyLive's Year column (SR/JR/SO/FR) fills it in on sync, only where you haven't set one; pasted rosters accept a trailing class (`12 Jane Smith C SR`); the AI import reads a class column. See `shared/src/grade.ts`.
- **Player card** (ⓘ on a roster row): private scouting notes, the online season totals (GP/G/A/Pts/PIM, refreshed on sync while the season is open), and your own tracked game-by-game log and totals, plus a short plain-language read. It works for opponents too, so you can scout them from games you have scored. Notes live on the team roster only: they are never copied into a game, so they never reach the server or a shared viewer link.
- **Games** always keep their own copy of both rosters, so nothing you do to a roster ever rewrites a scored game.
- **MyHockeyLive gives a team a new id every season** (e.g. 4181-waltham for 2026-27, 3842-waltham for 2025-26). Linking a team once records every season's id, and each season is synced only from its own page. The Online tab shows each season's page, last sync and lock.
- **Locking**: online sync (and schedule import's opponent rosters) never changes a locked season. Automatic rule: a season locks 30 days after its last game once a newer season exists, or 30 days after 31 July of its second year. Set a season to Locked or Open by hand in Season settings, or per roster on the team page. Hand edits are always allowed. Logo and colours can only be changed by syncing the newest season. See `shared/src/seasonlock.ts` and `syncTeamSeason` in `web/src/mhlclient.ts` (the single place online data is written).
- Upgrading: existing rosters are split out per season automatically (each season gets the roster its team used in that season's most recent game; your latest library roster goes to the season it was last used in).

## AI import (optional)
Photo / screenshot / PDF import and messy-text parsing use the Anthropic API. Set `ANTHROPIC_API_KEY` (and optionally `AI_MODEL`, default `claude-sonnet-5-5`) on the server. Without a key, pasted rosters and schedules still import with the built-in parser. Logo search uses Wikimedia Commons; link imports only fetch public http(s) hosts.

## Dev
```bash
npm install
docker run -d --name hs-pg-test -p 55432:5432 -e POSTGRES_PASSWORD=test -e POSTGRES_DB=hs postgres:17-alpine
DATABASE_URL=postgres://postgres:test@localhost:55432/hs ADMIN_EMAIL=you@example.test APP_URL=http://localhost:5173 npm -w server run dev   # API on :8080
npm -w web run dev        # Vite with /api proxy on :5173
npm test                  # vitest: reducer, permissions table, merge, trimming, parsers, class years, player log
TEST_DATABASE_URL=postgres://postgres:test@localhost:55432/postgres npm -w server test   # API against a throwaway database
cd e2e && E2E_EMAIL=… E2E_PASSWORD=… npx playwright test   # offline sign-in + scoring + public link, against http://localhost:8787
```
Migrations are numbered SQL files in `server/migrations/`, applied at boot.

## Known limits
- Viewer clock is anchored to the server's receive time; a scorer who syncs late shows the clock late until the next clock event.
- Voice recognition quality/availability depends on the browser (Firefox has none); recording needs HTTPS.
- "Email box score" uses `mailto:`/Web Share; the server's SMTP is used for account email only.
- Offline sign-in needs a password set on that device (people who only use emailed links stay signed in, but can't sign in again offline).
- Rate limits are in memory (one server process).

# Hockey Scoresheet

Mobile/tablet-first, offline-first hockey scoresheet for coaches and team managers. Runs as one Docker container.

```bash
docker compose up -d --build     # http://localhost:8787  (HOST_PORT=xxxx to change)
```

> **Use HTTPS in real use.** Service workers (offline mode/install), microphone and speech recognition only work on
> `https://` or `localhost`. Put the container behind Caddy / Cloudflare Tunnel / Tailscale Serve. Data lives in the `scoresheet-data` volume.

## What it does
- **Scoring mode**: tap the rink where a shot/goal came from → pick team (auto-guessed from the end tapped), shooter, assists, result. Goal/shot/faceoff/penalty sheets, strength (EV/PP/SH/EN/PS) auto-detected from active penalties, minor penalties end on PP goals, undo on every action, edit/void anything from the Log.
- **Clock**: tap to adjust (±1s/10s/1m, type MM:SS, reset/end period, previous/next period). Every adjustment is logged; the clock survives reloads and offline.
- **Lines tab**: tap to put players on/off the ice (ice time per period, shifts, +/-); long-press a player for goal/shot/penalty/faceoff.
- **Stats**: box score, scoring/penalty summaries, shots by period, player & goalie stats (SV%), faceoff %, TOI, shot map + heat map with filters.
- **Seasons**: each season has *my team*, a schedule and its own analytics. Import the schedule from MyHockeyLive (MIAA), a photo/screenshot/PDF, or pasted text (Arbiter Live exports work this way); opponents are created automatically, with logos, colours and rosters when found online. **Season insights**: record, trends (last 3 games vs earlier), power play / penalty kill, faceoffs by zone, shot locations, player stats, +/- pairs and line/special-team units, with a "what to focus on" list.
- **Teams**: logo (upload, camera, web search, or link), primary + secondary colour (or pick them from the logo), roster, coaches/staff, saved links (league, Arbiter Live, stats). Logos appear on the rink, game cards and headers. Import rosters from MyHockeyLive, a photo, or pasted text.
- **Games**: create / edit / duplicate / delete (restorable) / export (JSON, CSV) / email / print-to-PDF. Team library with roster paste (`12 Jane Smith C`). Presets: High School (default), Youth, Junior/Adult, NHL-style, or custom.
- **Viewer mode**: every game has a read-only link + QR (`/v/<token>`); coaches see score, shots, faceoffs, ice time live over SSE, and a cached copy when offline.
- **Voice**: push-to-talk commands ("goal home 17 assist 22 9", "shot away 4", "penalty home 12 tripping", "set clock 8 14", "stop clock", "note: …") confirmed with one tap; voice notes recorded offline and synced later. Uses the browser Speech API (Chrome/Safari).
- **Theme**: system / light / dark in Settings.

## No data loss
1. Every tap is an immutable event written to IndexedDB **before** the UI updates (`web/src/db.ts`).
2. A background outbox pushes unsynced events when online (on reconnect, foreground, every 15s, with backoff). Events carry client-generated UUIDs; the server `INSERT OR IGNORE`s them, so retries/duplicates/reordering are harmless (`server/src/app.ts`). An event is only marked synced after the server acknowledges it.
3. Undo/edit/delete are new events — history is never erased. Game state is a pure function of the log (`shared/src/derive.ts`).
4. Persistent storage requested; the status chip shows Offline / N pending / Synced.
5. Safety nets: Settings → full JSON backup/restore, per-game JSON export, server SQLite (WAL, `synchronous=FULL`) with a daily `VACUUM INTO` backup (14 kept) in `/data/backups`.

Access model: no accounts. The creating device holds the scorer PIN; a second device can take over with **Games → Join** (view link + PIN). The viewer link is read-only.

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
npm -w server run dev     # API on :8080 (needs Node 24+: uses node:sqlite)
npm -w web run dev        # Vite with /api proxy
npm test                  # vitest: reducer, voice parser, roster parser, class years, player log
npm -w server test        # sync idempotency / pin / viewer / audio
cd e2e && npx playwright test   # offline E2E against http://localhost:8787
```

## Known limits
- Viewer clock is anchored to the server's receive time; a scorer who syncs late shows the clock late until the next clock event.
- Voice recognition quality/availability depends on the browser (Firefox has none); recording needs HTTPS.
- Email uses `mailto:`/Web Share (no SMTP server in the container). Pushing to two scorer devices at once is safe (union of events) but there is no live scorer lock.

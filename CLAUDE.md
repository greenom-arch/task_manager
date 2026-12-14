# CLAUDE.md – Mesima (personal task manager)

Single-user task manager built as a **Claude artifact installed as a Windows desktop app** (Claude desktop app → "Install as app"). No server, no build step, no own OAuth.

## Read first, in order
1. `docs/build-prompt.md` – the full product spec and build order. It is the source of truth.
2. `docs/security.md` – non-negotiable permission limits.
3. `docs/research.md` – feature priorities (must / nice / avoid) and why.
4. `docs/artifact.md` – the published artifact's slug and version. Always republish this artifact; never create a second one.

## How work is done here
- Source lives in `app/` and is published as-is (no build step, system fonts, no CDNs):
  - `index.html` – shell, desktop permission manifest, `claude:search` meta
  - `style.css` – all styling (RTL, light/dark)
  - `logic.js` – pure, DOM-free logic (parser, quadrants, recurrence, routines, rollover, planner, sync diff, hotkey rules). Runs in Node too.
  - `app.js` – store, views, keyboard, drag-and-drop, focus, calendar sync, desktop integration
  - `selftest.js` – in-app self-test (open `#debug` or Settings → בדיקות עצמיות)
- Logic changes go in `logic.js` with a test in `tests/logic.test.js`. Run `npm test` (or `node --test tests/*.test.js`).
- Decisions and open questions live in `docs/decisions.md`. Add to it when you make a product call.
- Before writing artifact code, read the platform docs with the claude-artifacts tools: `guide` (topics `pages`, `design`) and `describe_capabilities` for `db`, `user`, `mcp`, `desktop` (types: true), `ui`. Do not guess APIs. If the docs contradict the spec, follow the docs and note it in the PR.
- Publish with `publish_files` from `app/` (all five files). First publish creates the artifact; then declare capabilities with `declare_capabilities`, and write the slug to `docs/artifact.md`. Later: `get_artifact` → `publish_files` with `base_version`.
- One milestone per branch and PR (see GitHub issues). Commit after each working step.
- UI text in Hebrew (RTL). Code, identifiers, comments and commit messages in English.

## Hard rules
- Capabilities: `db`, `user`, `ui {claims:"all"}`, `desktop`, `mcp` (Google Calendar: `list_calendars`, `list_events`, `create_event`, `update_event`, `delete_event` only).
- Desktop permissions: exactly `shortcuts`, `menu-bar`, `notifications`. Never `full-access` or `overlay`.
- Write only to the dedicated tasks calendar; delete only events present in `syncMap`.
- No telemetry, no external requests, `textContent` for all external/user strings.
- Never write seed data on load; respect `fromCache` before the first write.

## Testing
- `#debug` opens the self-test panel (recurrence, routine reset, rollover, sync diff). Keep it green before each publish.
- `npm test` – 22 Node tests for `logic.js`.
- Check the page with the artifact emulator skill when available (`desktop` is not emulated; run it with `db,user,ui,mcp`).

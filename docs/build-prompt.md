# Build prompt: "Mesima" personal task manager (Claude desktop artifact)

You are a senior product engineer. Build a single-user personal task manager as a Claude artifact that the user installs as a desktop app from the Claude desktop app. Read the platform docs before writing code: call the artifact `guide` (topics `pages` and `design`) and `describe_capabilities` for `db`, `user`, `mcp`, `desktop` (with types) and `ui`. Do not guess any API; if a doc contradicts this prompt, follow the doc and tell me.

## Assumptions (change here if wrong)
- OS: Windows (primary). Calendar: one Google account via the claude.ai "Google Calendar" connector.
- Priority: low build and maintenance burden. No server, no own OAuth app, no build step: one self-contained artifact.
- UI language: Hebrew, full RTL (`dir="rtl"`), Hebrew date/time formatting with `Intl` and `he-IL`, week starts Sunday. Code, identifiers and comments in English.
- Single user. Desktop app is required. Phone access is nice-to-have: the same artifact opened in the Claude mobile app or a browser should get a responsive single-column layout (Inbox, Today list, Routines +1, quick add) without hotkeys, tray or notifications.

## Capabilities (least privilege, non-negotiable)
- Declare exactly: `db`, `user`, `ui: {claims: "all"}`, `desktop`, and `mcp` with server "Google Calendar" and ONLY tools `list_calendars`, `list_events`, `create_event`, `update_event`, `delete_event`.
- Desktop manifest permissions: exactly `["shortcuts", "menu-bar", "notifications"]`. Never request `full-access` or `overlay`. No accessibility, screen reading, file system, clipboard reading, or shell.
- No external network: no analytics, no CDNs, no remote fonts, no third-party scripts. Inline everything; use system fonts.
- Render every string that came from the calendar or user input with `textContent` (never `innerHTML`).
- Every capability can resolve `null` or be denied: degrade feature by feature and show a short Hebrew notice, never a blank screen.

## Data model (db, private path `data/users/<userId>/...`, one document per item)
- `tasks/{id}`: title, notes, listId, tagIds[], important (bool), urgent (bool), deadline?, durationMin (default 30), status (`inbox|backlog|scheduled|done|archived`), scheduledStart?, eventId?, deferCount, subtasks[], recurrence?, createdAt, updatedAt, completedAt?.
- `lists/{id}` (categories: name, color, icon, order) and `tags/{id}`.
- `routines/{id}`: title, period (`day|week|month|customDays:N`), periodAnchor, target (count), unit label, currentCount, currentPeriodStart, history[] (periodStart, count, target).
- `focusSessions/{id}`: taskId, start, plannedMin, actualMin, completed.
- `syncMap/{taskId}`: eventId, calendarId, lastPushedHash, lastSeenEventUpdated.
- `outbox/{id}`: pending calendar operations (op, payload, idempotencyKey, attempts, nextAttemptAt).
- `settings`: workHours, tasksCalendarId, readCalendarIds[], hotkeys, theme, schemaVersion.
- Include `schemaVersion` and run migrations on load. Never write seed data on load; handle an empty db with an onboarding screen. Never write before the first non-cache read returns (follow the db docs on `fromCache`).

## Screens
1. **Inbox / quick add** – everything captured fast lands here until triaged.
2. **Categories** – lists and tags with counts, colors, reorder, filter, rename, merge.
3. **Eisenhower matrix** – four quadrants derived from `important` × `urgent` (not a separate field). Drag between quadrants updates the flags. A task becomes urgent automatically 48h before its deadline. Warn when quadrant 1 holds more than 30% of open tasks ("everything is urgent" check).
4. **Daily planner** – main area (right side in RTL): hour grid (06:00–24:00, 15-minute snap) showing calendar events read-only (grey) and task blocks (colored by list). Side panel (left in RTL): the backlog bank sorted by quadrant (Q1, Q2, Q3, Q4), then deadline, then age. Drag a task into the grid to schedule it; drag block edges to resize; duration chips 15/30/45/60/90 on each card and number keys 1–5 set duration on the focused card. Show a load meter: "planned 6.5h of 8h free". Button "Suggest a plan" fills free slots greedily (Q1 first, deadline order, 10-minute buffers, inside work hours) and shows the result as a ghost preview that the user accepts or discards. Never auto-commit.
5. **Week view** – seven columns, same drag-and-drop, for weekly planning.
6. **Routines** – cards with progress bar `count/target` for the current period, +1 button, period countdown, history sparkline.
7. **Focus mode** – one task full screen, countdown (default = task duration, Pomodoro 25/5 optional), pause, finish, "+5 min". Notification at the end. Logs a focusSession; completing marks the task done.
8. **Morning ritual / shutdown ritual** – morning: review yesterday's leftovers, pick today's tasks, check load. Shutdown: for each unfinished scheduled task choose: tomorrow, back to bank, or archive.

## Logic
- **Recurrence engine**: rules daily/weekly(days)/monthly(day)/every N days; two modes, "from due date" and "from completion date". Create the next instance only when the current one completes. Use RRULE-compatible fields.
- **Routine reset**: on every load and every minute, for each routine compare now with `currentPeriodStart + period`; if passed (possibly several periods), push one history entry per elapsed period and reset count. Idempotent: running twice changes nothing.
- **Rollover**: at the first open of a new day, unfinished tasks scheduled for past days return to the bank with `deferCount++`. At `deferCount >= 3` ask: delete, split, or commit to a time.
- **Undo**: command stack of the last 50 reversible actions; Ctrl/Cmd+Z and an "Undone" toast with "Redo". Calendar side effects are undone through the outbox too.

## Two-way Google Calendar sync
- Setup: user picks one dedicated calendar for task blocks (recommend creating "משימות" in Google Calendar) and which calendars to read as busy time. Write ONLY to the tasks calendar.
- Push: scheduling a task enqueues `create_event` (or `update_event` if mapped) in the outbox; mark the event description with a footer line `mesima:<taskId>`. Use the outbox's idempotency key and the syncMap to avoid duplicates on retry. Unschedule → `delete_event`, only for events present in syncMap.
- Push happens immediately after each change (through the outbox).
- Pull: while the app runs, `watchTool` on `list_events` for the visible range with `refetchInterval` 5 minutes, plus a refresh on window focus, on opening the daily planner, and on a manual "Sync now" button. Diff against syncMap:
  - Event moved/resized in Google → update the task's time (calendar wins on time).
  - Title changed in the app or task completed → app wins on content.
  - Mapped event deleted in Google → unschedule the task back to the bank; never delete the task.
  - Unmapped events are read-only busy blocks.
- Show sync state per block (synced / pending / error) and the time of the last successful pull. Retry failed ops with exponential backoff; on authorization errors stop syncing and show a reconnect message; never retry non-retryable errors.
- Look up tool input shapes with `describeTool` before calling; send local times without `Z` as the connector expects.

## Keyboard and background
- Global (desktop app, works when the window is hidden). Windows allows only Ctrl+Shift or Alt+Shift chords; avoid Alt+Shift because it is the default Windows keyboard-language toggle (the user types Hebrew and English). Defaults: `Ctrl+Shift+Space` quick add (show window focused on the quick-add field), `Ctrl+Shift+F8` start focus on the current block, `Ctrl+Shift+F9` open today's plan. Make hotkeys configurable, check for conflicts, and show a clear message if registration fails.
- Tray item (Windows system tray; set an icon, since Windows shows no title): tooltip shows the current block or focus countdown; menu: Quick add, Start focus, Today, Pause sync, Quit.
- Hotkeys, tray and sync work only while the app is running. On Windows, closing the window may quit the app: provide a "Minimize to tray" button (`window.hide()`) and say in the user guide to open the app after each login.
- In-app: Cmd/Ctrl+K command palette (search tasks, run any command), N new task, / search, 1–4 switch screens, E Eisenhower, D day, W week, Space toggle done, arrows/J/K navigate, Enter edit, Esc close.
- Quick-add parser (Hebrew and English tokens): `#list`, `@tag`, `!1`–`!4` quadrant, `היום/מחר/יום ב'/12.1`, `14:00`, `30ד`/`1.5ש`/`30m`/`1h` duration, `כל יום/כל שבוע/every 3 days` recurrence. Show the parsed chips live before saving.

## Design
Calm, dense, keyboard-first, optimized for convenience over decoration; Hebrew RTL throughout (the hour grid's time labels on the right). Light and dark themes from the system. Quadrant colors consistent across screens. Draw an app icon on a 256px canvas and set it with `desktop.app.dock.setIcon`. Set window options once on load.

## Deliverables and process
1. First give me a short plan: file structure, data model, and any place where the platform docs differ from this prompt. Wait for my OK.
2. Build in this order, publishing and committing after each step so I can test: data model + inbox + quick add → categories + matrix → daily planner with drag/duration → routines + focus → calendar sync → global hotkeys + tray → rituals + week view.
3. Keep the source in the repository under `app/` (`index.html`, `style.css`, `logic.js`, `app.js`, `selftest.js`; no build step). Publish from those files with the artifact tools (`publish_files`) and record the artifact slug and current version in `docs/artifact.md`, so every later session republishes the same artifact instead of creating a new one.
4. Include a self-test panel (hidden behind `?debug`) that runs the recurrence, routine reset, rollover and sync-diff logic on fixtures and shows pass/fail.
5. Finish with a one-page Hebrew user guide inside the app (shortcuts, how sync works, what it can't do).

Out of scope: collaboration, sharing, email/Slack inboxes, AI features, mobile push notifications.

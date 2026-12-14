# Decisions log

Product and technical calls made while building the alpha (2026-12-14). Each entry: the decision, why, and how to reverse it.

## Made

1. **Claude artifact, not Tauri/Electron.** Gemini and Perplexity recommended Tauri. Their claim that artifacts cannot do background hotkeys or tray is outdated: the `desktop` capability provides global shortcuts, tray menu and notifications in the installed app. The artifact wins on Omer's top criterion, low build and maintenance load (no installer, no OAuth app, no updates to ship). Reverse if we need auto-start at login or a real background service.
2. **Sync cadence: push on every change, pull every 5 min + on window focus + manual.** Omer approved. The Calendar connector has no push notifications or `syncToken`.
3. **Sync identity without `extendedProperties`.** The connector cannot set private properties, so each event we create carries a `mesima:<taskId>` line in its description, and a `syncmap` collection stores taskId → eventId + last pushed hash. Pull compares against the map (see `diffPull` in `logic.js`).
4. **Conflict rule: the calendar wins on time, the app wins on content.** Moving an event in Google moves the task; title and notes come from the app. Deleting the event in Google sends the task back to the bank (not deleted).
5. **Writes go only to one chosen "tasks" calendar.** Other calendars are read-only busy time. Delete only events present in `syncmap`.
6. **Auto-fill is a preview.** "הצע תכנון" draws ghost blocks; nothing is scheduled until "אשר הצעה". Q4 tasks are never auto-placed. Long tasks that do not fit are split into linked chunks "(1/n)". Suggested starts snap to 15 minutes with a 10-minute buffer around events.
7. **Default hotkeys use Ctrl+Shift.** Alt+Shift switches keyboard language on Hebrew Windows. Defaults: quick add `Ctrl+Shift+Space`, focus `Ctrl+Shift+F8`, today `Ctrl+Shift+F9`. All three are editable in Settings, validated against Windows rules.
8. **Keys 1–4 set the quadrant; `[` and `]` change duration by 15 min.** The spec draft used 1–5 for duration presets. Quadrant is the more frequent action, and 1–4 maps directly to !1–!4 in quick add.
9. **Hotkeys register only after the user grants the permission** (button in Settings), never silently on load.
10. **Routine = counter per period** (day / week / month / every X days), resets on period boundary, history of past periods kept (last 60) and drawn as a sparkline.
11. **Overdue scheduled tasks roll back to the bank each new day** with a defer counter. At 3 defers the morning ritual asks: delete, split, or schedule now.
12. **Private events.** Per-task "עסוק" toggle writes the event title as "עסוק" instead of the task name.
13. **Calendar is called through Claude's Google Calendar connector only**, not through Composio, so the permission scope stays at one connector and five tools.
14. **Storage.** `db` under the user's private path when opened in Claude; `localStorage` fallback with a visible banner when opened elsewhere (browser preview).
15. **Focus mode does not block anything.** Fullscreen timer, pause, +5, done, optional Pomodoro 25/5, logs minutes per day. Esc exits and logs the partial session.

## Open (for Omer)

1. **Auto-start at Windows login.** Not available to artifacts today. Workaround: pin the installed app to the taskbar / Startup folder shortcut, if the installer creates one. Decide if this matters enough to revisit Tauri later.
2. **Reminders on events we create.** Currently `notificationLevel: NONE` and no Google reminders, because the app shows its own notification at task start. Want Google reminders instead (phone)?
3. **Week starts on Sunday.** Assumed for Israel. Confirm.
4. **Work hours default 09:00–18:00.** Used for free-time calculation and the suggested plan. Change in Settings.
5. **Recurring Google events** are read as busy time; we never edit them.
6. **Mobile.** Works as a narrow layout through the Claude mobile app; no hotkeys/tray. Deeper mobile work only if you use it.

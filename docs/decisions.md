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

16. **Day is 07:00–21:00, all of it plannable** (Omer, 2026-12-15). Replaces the assumed 09:00–18:00 work window. Free time = day minus calendar events and scheduled tasks; Omer blocks other time himself. Grid shows the same span; editable in Settings → שעות היום.
17. **Google reminders per task** (Omer, 2026-12-15). Settings hold the default (on/off + minutes, default off, 10 min). Each task can follow the default, turn it off, or pick 5/10/15/30/60/1440 minutes. Sent as a single `popup` override reminder; `useDefaultReminders` is always false so the calendar's own defaults never sneak in.
18. **Week starts on Sunday** (Omer confirmed, 2026-12-15).
19. **No auto-start at login** (Omer, 2026-12-15): he opens the app himself.
20. **Local-only blocks** (Omer, 2026-12-15). Per task: "בלוק מקומי" in the editor or `L` on a selected task. Default stays synced to Google. A local block creates no event; switching an already-synced task to local deletes its event (it is in `syncmap`, so the delete rule holds). Drawn with a dashed border and a ⌂ mark. Trade-off: local blocks do not show on the phone and get no Google reminder.

## Open

1. **Recurring Google events** are read as busy time; we never edit them.
2. **Mobile.** Works as a narrow layout through the Claude mobile app; no hotkeys/tray. Deeper mobile work only if used.

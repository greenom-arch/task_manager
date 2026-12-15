# Security requirements

Principle: the only external capability is Google Calendar. No file system, commands, accessibility, or screen reading.

| Area | Decision | Why |
| --- | --- | --- |
| Desktop permissions | Only `shortcuts`, `menu-bar`, `notifications`. No `full-access`, no `overlay` | `full-access` opens files and commands and is not needed. Quick add reuses the main window |
| Accessibility / screen reading | Forbidden | Global hotkeys go through Electron's API, no OS accessibility permission |
| Calendar tools | Only `list_calendars`, `list_events`, `create_event`, `update_event`, `delete_event` in the manifest | No Gmail, Drive or `respond_to_event` |
| Calendar write scope | Write only to a dedicated "משימות" calendar; read the primary calendar as busy time | A sync bug cannot move or delete real meetings |
| Tokens | None in code. OAuth is held by the claude.ai connector; the page never sees tokens | Main advantage over a standalone app |
| Data at rest | Private db path `data/users/<id>/`, unreadable even by the artifact owner. Not end-to-end encrypted: no passwords or medical data | |
| Telemetry | None: no analytics, CDNs, remote fonts | Zero third-party traffic |
| Injection | Calendar titles rendered with `textContent` only | Events can come from strangers via invites |
| Sharing | Artifact stays private; `ui: {claims:"all"}` hides share buttons | |
| Deletes | Delete a calendar event only if it is in `syncMap` (created by the app) | Never delete a foreign event |

Caveat: the Google OAuth scope is set by the connector, not by this artifact. The limits above are enforced by our code. True minimum scope (`calendar.events` on one calendar) would need a standalone app with its own OAuth, which was rejected for maintenance cost.

Do not route the calendar through third-party connector platforms (e.g. Composio): that adds another party holding a calendar token.

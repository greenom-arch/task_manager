# Published artifact

| Field | Value |
| --- | --- |
| Title | Mesima |
| Slug | `3f92acb8-09cf-4007-890e-7a02b9e6fb18` |
| Link | https://claude.ai/artifact/8rKGfXimnn9h6NeA4T1JGF |
| Current version | `1797283033-95f6` (alpha 0.1.1) |
| Runtime contract | 0.2.110 |
| Files | `index.html`, `style.css`, `logic.js`, `app.js`, `selftest.js` |
| Declared capabilities | `db {}`, `user {}`, `ui {claims:"all"}`, `desktop {}`, `mcp` → Google Calendar: `list_calendars`, `list_events`, `create_event`, `update_event`, `delete_event` |
| Desktop permissions (manifest in `index.html`) | `shortcuts`, `menu-bar`, `notifications` |
| Last published | 2026-12-14 |

Republish: `get_artifact` → `publish_files` with `base_version` and all five files. Capabilities carry over; only call `declare_capabilities` if they change.
Update this file on every publish.

# Research: competitors and feature priorities (2026-12-14)

Full Hebrew version with sources: https://claude.ai/artifact/FPDG9BX8RZ23WCd1Mq4L3p

## What to take from each app
| App | Take | Skip |
| --- | --- | --- |
| Sunsama | Guided morning planning and shutdown ritual; realistic-load meter | Dozens of integrations |
| Akiflow | Cmd/Ctrl+K command bar, single Inbox, manual drag to calendar | Unified inbox from Slack/Gmail (more permissions) |
| Motion | Duration + deadline + priority as scheduling inputs; "day is full" warning | Silent automatic rescheduling |
| TickTick | Eisenhower matrix, Pomodoro tied to a task, habits with frequency goals, natural-language input | Feature bloat |
| Todoist | Natural-language Quick Add; recurrence from due date vs. from completion (`every` / `every!`) | Team features |
| Things 3 | Start date vs. deadline, Inbox, Someday | |
| Amie / Notion Calendar | Drag task to calendar creates an event; full keyboard navigation | |
| Monday | Multiple views of the same data | Everything team-oriented |

Conclusion: Sunsama + TickTick's matrix and habits + Todoist's Quick Add, for one user.

## Priorities
**Must (UX):** natural-language quick add; global quick-add hotkey; Inbox; command palette; categories page; Eisenhower matrix with drag; daily planner (hour grid + bank sorted by quadrant); one-click duration; load meter; morning/shutdown rituals; focus mode; routines with counter and progress; undo; dark mode; full RTL.
**Nice:** week view; subtasks; planned-vs-actual stats.
**Avoid:** sharing/assignment/comments; unified inbox from Gmail/Slack.

**Must (logic):** recurrence engine (due-date and completion modes, next instance on completion); idempotent routine reset per period with history; rollover with defer counter (ask after 3); idempotent calendar sync with taskId↔eventId map; conflict rules (calendar wins on time, app wins on content, Google delete → back to bank); offline outbox with backoff; 50-step undo stack; schemaVersion + migrations; JSON export.
**Nice:** suggested auto-fill shown as ghost preview; dynamic urgency 48h before deadline.

Eisenhower caveat: people mark everything important+urgent. Derive urgency from deadlines where possible and warn when Q1 > 30% of open tasks.

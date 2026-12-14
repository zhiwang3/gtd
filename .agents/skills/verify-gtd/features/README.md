# GTD verification map

This directory is the maintained source for verifying user-facing behavior across the `agennt_gtd` Web UI (`apps/web`), CLI (`apps/cli`), and daemon (`apps/daemon`). Read this index before driving a journey, then follow the matching feature file as the recipe.

## Baseline preconditions

- Launch an isolated verification stack (`verify-gtd-harness.mjs launch --run-id <runId> --seed`) so `daemon` and `vite` bind ephemeral localhost ports and store SQLite in `%TEMP%\gtd-verify-data-<runId>`.
- Require `verify-gtd-harness.mjs doctor --run-id <runId>` to return `status: "HEALTHY"` and exit code `0`.
- Never drive `%LOCALAPPDATA%\gtd` or reuse an instance not started by this verification run.

## Driving conventions

- Start each feature journey from the baseline seeded state unless its preconditions specify an empty DB or extra fixture.
- Prefer `[data-testid=...]` selectors, `role` locators, and exact quoted labels over brittle DOM traversal or coordinates.
- Treat CLI commands literally after `--` (`verify-gtd-harness.mjs cli --run-id <runId> -- ...`).
- Every mutation must be proven by a readback view (`reload` + `assertText` in browser, or a read command like `gtd inbox` / `gtd today` in CLI).
- Run `verify-gtd-harness.mjs cleanup --run-id <runId>` at the end of every run; cleanup never deletes `--evidence-dir`.

## Proof and skip reporting

- Capture both the user action transcript (`--out` / `--save`) and the resulting state (`screenshot` + `ariaSnapshot`).
- Require `consoleErrors: []` and `pageErrors: []` for every Web UI proof run.
- Report any unreachable path with the attempted step and unmet precondition; never report a skipped entry point as verified via another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order:

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify-gtd-harness` starts with `Preconditions:` and uses labeled bullets pairing each user action with an exact harness invocation/step and observable result.
4. `Gotchas` lists real traps that can invalidate or confuse a verification run.

## Features

- [Create and triage](./create-and-triage.md) covers Inbox quick task capture and triage (`tab-inbox`), the global `+ New` creation modal (`sidebar-create-btn` → `create-modal` for Tasks, Projects, and Recurring Tasks), and CLI `add`/`inbox` parity.
- [Today and overdue](./today-and-overdue.md) covers the Today top quick-add bar, Committed, Due Today, per-item Overdue triage (with overflow-menu inline reschedule), global active alert acknowledgement, and absence of WIP banners/meters or in-view area chips.
- [Lookahead and buffers](./lookahead-and-buffers.md) covers all 5 Lookahead sections (Project Buffers, Upcoming Warnings, Upcoming Deadlines, Upcoming Start Dates, Upcoming Follow-Ups), 2-click project buffer expansion, per-item actions, and ZH/EN localization.
- [MECE Review](./mece-review.md) covers the 4-partition Review pools, persisted multi-sort (`review-sort-select`), 5-per-page pagination, 2-click project expansion, overflow row actions, and absence of removed top stat cards and navigation buttons.
- [Browse and trash restore](./browse-and-trash-restore.md) covers the `All / 全部` (`tab-projects`) 5-subtab catalog (`projects`, `tasks`, `recurrences`, `closed`, `trash`), starred-only filter, persisted sort, soft-delete confirmation, in-place Trash restore, and permanent delete.
- [Settings and backup](./settings-and-backup.md) covers `tab-settings` (`⚙`), ZH/EN language toggle, Light/Dark theme persistence, global Focus Area & threshold settings, and JSONL backup export/import.
- [Mobile responsive and M2 navigation](./mobile-responsive.md) covers 393×852 M2 bottom dock, top bar, bottom-drawer editors, iOS action sheets, project drilldown, and horizontal-overflow/occlusion regression checks.

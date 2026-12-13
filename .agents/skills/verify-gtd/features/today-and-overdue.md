# Today and overdue

Displays the user's daily execution surface (`tab-today`, default landing tab) with a top single-line Quick-Add bar, Committed tasks, Due Today items, per-item Overdue triage, and the global active alerts strip above `<main>`.

## Sub-features

- `today-quick-add`: Single-line form (`today-quick-add-form`, `today-quick-add-input`, `today-quick-add-submit`) captures a task under the active Focus Area (or `area-other`), promotes it to `Active`, and commits it directly to Today.
- `today-committed`: Lists committed tasks (`today-committed-section`, `today-item-<id>`) with `AlertColorBar`, left `CompleteCircleButton` (`today-complete-<id>`), conditional `ItemSubtitle` (`today-subtitle-<id>`), `PriorityStarButton`, and `RowOverflowMenu` (`today-more-<id>`: Remove from Today, Set Inactive, Abandon, Delete).
- `today-due`: Lists tasks due today (`today-scheduled-section`, `scheduled-candidate-<id>`) with `due-kind-badge-<id>`, `due-done-<id>`, inline **Add to Today** (`today-toggle-<id>`), `PriorityStarButton`, and `due-more-<id>` overflow menu.
- `today-overdue-triage`: Per-item overdue triage (`today-overdue-section`, `overdue-item-<id>`) with `overdue-kind-badge-<id>`, `overdue-done-<id>`, inline **Add to Today** (`overdue-today-<id>`, auto-activating Waiting tasks), and `overdue-more-<id>` overflow menu opening inline reschedule forms (`overdue-inline-form-<id>`, `overdue-inline-confirm-<id>`).
- `global-alerts-strip`: Persistent strip above `<main>` (`active-alerts-strip`, `active-alert-<taskId>`, `ack-alert-<taskId>`) for unacknowledged `Critical` and `Nudge` alerts with Ack and Snooze 15m.
- `no-wip-or-area-chips`: `[data-testid="wip-warning-banner"]`, `[data-testid="wip-meter"]`, and in-view area filter chip groups are removed by design; domain filtering follows `today.activeAreaId` from Settings.

## How to get to it (user POV)

- Open the Web UI (lands on Today by default), click `[data-testid="tab-today"]`, or press hotkey `2` outside text inputs.
- From terminal CLI, run `gtd today` against the isolated `GTD_DATA_DIR`.

## Driving it with verify-gtd-harness

Preconditions: Isolated stack launched with `--seed` and `doctor` returning `HEALTHY`.

- **Verify landing sections & removed chrome**: Run `browser` waiting for `[data-testid="today-view"]`, asserting `[data-testid="today-committed-section"]`, `[data-testid="today-scheduled-section"]`, and `[data-testid="today-overdue-section"]` are visible, and asserting `[data-testid="wip-warning-banner"]` and `[data-testid="wip-meter"]` are hidden.
- **Verify Quick-Add + Overdue Add to Today + reload persistence**: Fill `[data-testid="today-quick-add-input"]` with `"Verify Today Quick Add"`, click `[data-testid="today-quick-add-submit"]`, assert `[data-testid="today-committed-section"]` contains `"Verify Today Quick Add"`, click `[data-testid^="overdue-today-"]`, run `reload`, wait for `[data-testid="today-view"]`, and re-assert `"Verify Today Quick Add"` persists in `[data-testid="today-committed-section"]`.
- **Verify CLI readback**: Run `cli --run-id <runId> --save today-cli.json -- today` and confirm exit code `0` with `"Verify Today Quick Add"` present.
- **Capture proof**: Save `today-and-overdue.png` and `today-and-overdue.aria.txt` for `[data-testid="today-view"]`, confirming `consoleErrors: []` and `pageErrors: []`.

## Gotchas

- There are no batch overdue checkboxes, no batch toolbar, and no overdue "Wait" action in `TodayView`; reschedule lives inside `[data-testid^="overdue-more-"]`.
- Do not assert `[data-testid="wip-warning-banner"]` or `[data-testid="wip-meter"]` to be visible—both were intentionally removed even when `wipExceeded` is true.
- `ItemSubtitle` renders dates first with an `≡` indicator when notes exist, or a 1-line truncated note preview when undated.

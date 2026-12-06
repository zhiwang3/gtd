# Today and overdue

Today (`tab-today`) surfaces committed tasks, tasks due today (start date, hard deadline, or waiting follow-up), overdue triage actions, active critical alerts, and an overload warning banner without the legacy progress bar.

## Sub-features

- `today-sections` renders Committed (`today-committed-section`), Due (`today-scheduled-section`), and Overdue (`today-overdue-section`).
- `today-wip-warning` displays `[data-testid="wip-warning-banner"]` when committed count exceeds `todayWipCap`, while `.wip-meter` remains absent.
- `today-overdue-triage` executes inline or batch overdue resolution (commit today, reschedule, wait, drop, complete).
- `today-alert-ack` acknowledges a triggered critical alert in `[data-testid="active-alerts-strip"]`.

## How to get to it (user POV)

- Click `[data-testid="tab-today"]` (default landing tab).
- Select an area chip inside `aria-label` area filter group to filter Today by domain.
- Run `gtd today` in CLI for the terminal projection.

## Driving it with verify-gtd-harness

Preconditions:

- Isolated instance launched with `--seed` (seeds committed, due, overdue, and warning tasks in `Today`) and passing `doctor --run-id <runId>`.

- **Inspect Today landing view.** Open app root (`state.webUrl`) or click `[data-testid="tab-today"]` and wait for `[data-testid="today-view"]`. All three sections (`[data-testid="today-committed-section"]`, `[data-testid="today-scheduled-section"]`, `[data-testid="today-overdue-section"]`) are visible.
- **Verify WIP bar removal & warning banner.** Assert `.wip-meter` is hidden/absent. If seeded or mutated so committed items exceed `todayWipCap` (e.g., lowered in `[data-testid="tab-settings"]`), `[data-testid="wip-warning-banner"]` becomes visible.
- **Triage an overdue item.** Under `[data-testid="today-overdue-section"]`, select a seeded overdue task checkbox or click `[data-testid="overdue-today-<taskId>"]`, then `reload`. The task moves from Overdue into Committed (`[data-testid="today-committed-section"]`).
- **Capture proof.** Save `screenshot` (`today-and-overdue.png`), `ariaSnapshot` (`selector: "[data-testid='today-view']"`, `file: "today-and-overdue.aria.txt"`), and CLI readback `cli --run-id <runId> --save today-cli.json -- today`.

## Gotchas

- `InProgress` status is retired in the UI; committed items run on `Active` with `committedForDate = today`.
- Gray task metadata captions below Today task titles were removed by design; assert task titles and action buttons rather than timestamp subtitles.
- If `today-overdue-section` has overdue tasks, look for them ONLY here—Lookahead excludes Today and Overdue tasks.

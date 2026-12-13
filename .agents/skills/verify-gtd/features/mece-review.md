# MECE Review

Presents the 4 MECE review pools (`tab-review`) for tasks and projects outside Today and Lookahead, with persisted multi-sort, 5-per-page pool pagination, 2-click project expansion/editing, and folded overflow row actions.

## Sub-features

- `review-toolbar-and-sort`: Top toolbar renders the localized review date and `[data-testid="review-sort-select"]` (`aging`, `deadline`, `createdAt`, `name`). Top summary stat cards (`review-stat-*`), the Inbox shortcut button (`review-inbox-badge`), and the `Open Browse` button are removed by design; counts live inside each section's `<h3>` heading.
- `review-exceptions`: `[data-testid="review-exceptions-section"]` auto-hides when empty; when populated, displays unresolved version conflicts (`review-conflicts-section` with Keep Original / Overwrite / inline `conflict-merge-form-<id>`) and stalled active projects (`review-stalled-projects-section`, `stalled-project-<id>`).
- `review-active-and-waiting-pools`: Active Pool (`review-active-pool-section`: `review-active-tasks-list` + `review-active-projects-list`) and Waiting Pool (`review-waiting-pool-section`: `review-waiting-tasks-list` + `review-waiting-projects-section`) paginate at 5 items/page (`review-active-tasks-pagination`, `review-active-tasks-next`, etc.) and render aging badges (`aging-badge-<id>`, `aging-project-badge-<id>`).
- `review-inactive-pool`: `[data-testid="review-inactive-pool-section"]` starts collapsed behind `[data-testid="review-inactive-toggle"]`; expanding reveals `[data-testid="review-inactive-expanded"]` with Inactive (`非活跃`) tasks and projects (no aging badges, no inactive recurrences list).
- `review-row-interactions`: Tasks provide `CompleteCircleButton` (`review-*-done-<id>`), inline **Add to Today** (`review-*-today-<id>`), `PriorityStarButton`, and `RowOverflowMenu` (`review-*-more-<id>`). Projects provide `review-complete-project-<id>`, 1st-click child expansion (`review-project-children-<id>` + `review-project-edit-hint-<id>`), and 2nd-click `ProjectEditor` (`project-editor-modal`).

## How to get to it (user POV)

- Click `[data-testid="tab-review"]` (`回顾` / `Review`) in the left sidebar or press hotkey `4` outside text inputs.
- From terminal CLI, run `gtd review` against the isolated `GTD_DATA_DIR`.

## Driving it with verify-gtd-harness

Preconditions: Isolated stack launched with `--seed` and `doctor` returning `HEALTHY`.

- **Verify sort, pagination, and removed chrome**: Run `browser` clicking `[data-testid="tab-review"]`, waiting for `[data-testid="review-view"]`, asserting `[data-testid="review-sort-select"]` and `[data-testid="review-active-tasks-pagination"]` are visible, asserting `[data-testid="review-stat-active-pool"]` and `[data-testid="review-inbox-badge"]` are hidden, selecting `"name"` in `[data-testid="review-sort-select"]`, and clicking `[data-testid="review-active-tasks-next"]`.
- **Verify 2-click project expand/edit & Inactive toggle**: Click `[data-testid^="active-pool-project-"]`, assert `[data-testid^="review-project-children-"]` is visible, click `[data-testid^="review-project-edit-hint-"]` (on the card header), assert `[data-testid="project-editor-modal"]` is visible, press `Escape`, then click `[data-testid="review-inactive-toggle"]` and assert `[data-testid="review-inactive-expanded"]` is visible.
- **Verify overflow menu**: Click `[data-testid^="review-active-more-"]`, assert `[data-testid^="review-active-inactive-"]` is visible, and press `Escape`.
- **Verify CLI readback & proof**: Run `cli --run-id <runId> --save review-cli.json -- review`, and save `mece-review.png` + `mece-review.aria.txt` for `[data-testid="review-view"]`.

## Gotchas

- `review-stat-exceptions`, `review-stat-active-pool`, `review-stat-waiting-pool`, and `review-stat-inactive-pool` were removed; never assert their presence.
- `review-active-inactive-*` and `review-inactive-activate-*` live lazily inside `RowOverflowMenu` and are not in the DOM until `[data-testid^="review-*-more-"]` is clicked.
- Both `Someday` tasks and `OnHold` projects map to `"非活跃"` / `"Inactive"` in the UI.
- After a project card expands, clicking the card container's geometric center may land inside `.review-project-children` (which stops propagation). Target `[data-testid^="review-project-edit-hint-"]` (or `.task-title` inside the card header) for the 2nd click to open `ProjectEditor`.

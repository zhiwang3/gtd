# Browse and trash restore

Provides the unified 5-subtab catalog (`tab-projects`, labeled `全部` / `All`) with search, starred-only filtering, persisted sorting, unified editor soft-delete confirmation, in-place Trash restore, and two-step permanent delete.

## Sub-features

- `browse-toolbar`: Shared toolbar with `[data-testid="browse-search-input"]`, `[data-testid="browse-starred-only-toggle"]` (`P1` filter), and persisted `[data-testid="browse-sort-select"]` (`createdAt`, `deadline`, `name` stored in `localStorage["gtd.sort.browse"]`).
- `browse-five-subtabs`: `[data-testid="browse-subtab-projects"]` (master-detail open projects + inline `project-new-task-form`), `browse-subtab-tasks` (standalone open tasks with `browse-more-<id>` → `browse-delete-<id>`), `browse-subtab-recurrences` (all live recurrence rules opening `RecurrenceEditor`), `browse-subtab-closed` (closed standalone non-recurring tasks and closed projects, read-only until reopened to `Active`), and `browse-subtab-trash`.
- `single-confirm-soft-delete`: `TaskEditor`, `ProjectEditor`, and `RecurrenceEditor` each require only `Delete` → inline `Confirm` / `Cancel` (`*-delete` → `*-confirm-delete`) and auto-close on confirm (`ProjectEditor` defaults to `drop_remaining` + `end_series` without dropdowns).
- `trash-restore-and-hard-delete`: `[data-testid="browse-trash-panel"]` supports one-click in-place restore (`recall-task-<id>`, `restore-project-<id>`, `restore-rule-<id>`, plus `recall-supersede-task-<id>` on `SUCCESSOR_CONFLICT`) and two-step permanent delete (`hard-delete-{task|project|rule}-<id>` → `confirm-hard-delete-*`).

## How to get to it (user POV)

- Click `[data-testid="tab-projects"]` (`全部` / `All`) in the left sidebar or press hotkey `5` outside text inputs.
- Switch subtabs via `[data-testid="browse-subtab-*"]`.

## Driving it with verify-gtd-harness

Preconditions: Isolated stack launched with `--seed` and `doctor` returning `HEALTHY`.

- **Create deterministic Active task & verify search, sort, soft-delete, Trash restore, and reload persistence**: Run `browser` clicking `[data-testid="sidebar-create-btn"]`, selecting `[data-testid="new-task-mode-quick"]` inside `[data-testid="create-modal"]`, filling `[data-testid="inline-qc-title"]` with `"Browse Verify Active Task"` (default status `Active`), clicking `[data-testid="inline-qc-submit"]`, then clicking `[data-testid="tab-projects"]`, waiting for `[data-testid="projects-view"]`, clicking `[data-testid="browse-subtab-tasks"]`, filling `[data-testid="browse-search-input"]` with `"Browse Verify Active Task"`, selecting `"name"` in `[data-testid="browse-sort-select"]`, clicking `[data-testid^="browse-task-"]`, clicking `[data-testid="task-editor-delete"]` → `[data-testid="task-editor-confirm-delete"]`, switching to `[data-testid="browse-subtab-trash"]`, asserting `"Browse Verify Active Task"` is visible, clicking `[data-testid^="recall-task-"]`, running `reload`, returning to `tab-projects` → `browse-subtab-tasks`, searching `"Browse Verify Active Task"`, and asserting it is restored in place.
- **Capture proof**: Save `browse-trash-restore.png` and `browse-trash-restore.aria.txt` for `[data-testid="projects-view"]`, confirming `consoleErrors: []` and `pageErrors: []`.

## Gotchas

- `tab-projects` is labeled `全部` / `All` (not `浏览` / `Browse`), and `tab-inbox` is labeled `收集箱` / `Inbox`.
- Trash intentionally filters out recurring task instances (`recurrenceRuleId !== null`); delete/restore standalone tasks, projects, or recurrence rules when testing Trash.
- `CompleteCircleButton` inside Browse task rows uses `browse-done-<id>` and `proj-child-done-<id>` so `[data-testid^="browse-task-"]` and `[data-testid^="project-task-"]` strictly match card containers.

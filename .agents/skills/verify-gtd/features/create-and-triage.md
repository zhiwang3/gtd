# Create and triage

Captures quick tasks and triages the Inbox inside `tab-inbox` (`收集箱` / `Inbox`), creates Tasks, Projects, and Recurring Tasks from the global `+ New` modal (`sidebar-create-btn` → `create-modal`), and maintains full parity with CLI `add`/`inbox` commands against the same isolated SQLite database.

## Sub-features

- `inbox-quick-capture`: Inline `TaskCreateForm` at the top of `tab-inbox` starts collapsed (`inline-qc-title` + `inline-qc-expand-toggle` + `inline-qc-submit`); submitting collapsed captures directly into `Inbox` (`Silent`, default `area-other`), while expanding reveals notes, project inheritance, area, status (`Inbox`/`Active`/`Waiting`/`Someday`), dates, and popup-alert toggle.
- `inbox-triage-list`: Searchable Inbox list (`inbox-tasks-section`) where each row (`inbox-item-<id>`) offers left `CompleteCircleButton` (`inbox-complete-<id>`), click-to-open `TaskEditor`, inline Promote-to-Active button, `PriorityStarButton`, and `RowOverflowMenu` (`inbox-more-<id>`: Add to Today, Set Inactive, Abandon, Delete).
- `global-create-modal`: Sidebar `[data-testid="sidebar-create-btn"]` (`+ 新建` / `+ New`) opens `[data-testid="create-modal"]` with 3 mode tabs (`new-task-mode-quick`, `new-task-mode-project`, `new-task-mode-recurrence`), always-expanded forms, auto-close on submit, and `Escape` dismissal.
- `cli-add-inbox-parity`: CLI `add "<title>"` writes through the running daemon and is immediately visible in `gtd inbox` and the Web UI Inbox list.

## How to get to it (user POV)

- Click `[data-testid="tab-inbox"]` (`收集箱` / `Inbox`) in the left sidebar or press hotkey `1` outside text inputs.
- Click `[data-testid="sidebar-create-btn"]` (`+ 新建` / `+ New`) from any view to open `[data-testid="create-modal"]`.
- From terminal CLI, run `gtd add "<title>"` and `gtd inbox` against the isolated `GTD_DATA_DIR`.

## Driving it with verify-gtd-harness

Preconditions: Isolated stack launched with `--seed` and `doctor` returning `HEALTHY`.

- **Capture task in Inbox and verify reload persistence**: Run `browser` clicking `[data-testid="tab-inbox"]`, waiting for `[data-testid="inline-quick-create-form"]`, filling `[data-testid="inline-qc-title"]` with `"Verify skill proof task"`, clicking `[data-testid="inline-qc-submit"]`, asserting `[data-testid="inbox-tasks-section"]` contains `"Verify skill proof task"`, running `reload`, clicking `[data-testid="tab-inbox"]` again, and re-asserting `"Verify skill proof task"` is still present.
- **Verify global Create modal modes**: In the same browser pass, click `[data-testid="sidebar-create-btn"]`, wait for `[data-testid="create-modal"]`, click `[data-testid="new-task-mode-project"]` and assert `[data-testid="create-project-form"]` is visible, click `[data-testid="new-task-mode-recurrence"]` and assert `[data-testid="create-recurrence-form"]` is visible, press `Escape`, and assert `[data-testid="create-modal"]` is hidden.
- **Verify CLI parity**: Run `cli --run-id <runId> --save create-add.json -- add "CLI proof task"` followed by `cli --run-id <runId> --save create-inbox.json -- inbox` and assert `"CLI proof task"` appears in stdout.
- **Capture proof**: Save `create-and-triage.png` and `create-and-triage.aria.txt` for `[data-testid="inbox-view"]`, confirming `consoleErrors: []` and `pageErrors: []`.

## Gotchas

- `App` always resets `activeTab` to `"today"` after a full browser `reload`; always click `[data-testid="tab-inbox"]` after `reload` before asserting `[data-testid="inbox-tasks-section"]`.
- `tab-inbox` only renders `TaskCreateForm`; `[data-testid="new-task-mode-project"]` and `[data-testid="new-task-mode-recurrence"]` only exist inside `[data-testid="create-modal"]` after clicking `[data-testid="sidebar-create-btn"]`.
- The legacy `c` and `Ctrl+K` QuickCapture shortcuts are removed by design; never rely on keyboard `c` to open a capture modal.

# Create and triage

Create (`tab-inbox`) is the unified creation hub for capturing Inbox/Active/Waiting/Someday tasks, creating Projects, creating Recurrence Rules, and filtering or triaging existing Inbox items alongside equivalent CLI commands.

## Sub-features

- `create-quick-task` captures a task via `[data-testid="inline-quick-create-form"]` and renders it in `[data-testid="inbox-tasks-section"]`.
- `create-project` switches to `[data-testid="new-task-mode-project"]` and creates a project with status and optional deadline.
- `create-recurrence` switches to `[data-testid="new-task-mode-recurrence"]` and creates a `StrictCalendar` recurring rule.
- `create-cli` creates an Inbox task via `gtd add` and verifies persistence via `gtd inbox`.

## How to get to it (user POV)

- Click the Create navigation tab (`[data-testid="tab-inbox"]` / `新建`).
- Switch between `[data-testid="new-task-mode-quick"]`, `[data-testid="new-task-mode-project"]`, and `[data-testid="new-task-mode-recurrence"]`.
- Run `gtd add "<title>"` in a terminal connected to the same `GTD_DATA_DIR`.

## Driving it with verify-gtd-harness

Preconditions:

- Isolated instance launched with `--seed` and passing `doctor --run-id <runId>`.
- No existing task titled `Verify skill proof task` or `CLI proof task`.

- **Open Create tab.** Click `[data-testid="tab-inbox"]` and wait for `[data-testid="inline-quick-create-form"]`. `[data-testid="inline-qc-title"]` and `[data-testid="inline-qc-submit"]` are visible.
- **Create task in browser.** Run `browser` with `fill` on `[data-testid="inline-qc-title"]` (`"Verify skill proof task"`) and `click` on `[data-testid="inline-qc-submit"]`. `[data-testid="inbox-tasks-section"]` contains `"Verify skill proof task"` and the title input clears.
- **Confirm persistence across reload.** Run `reload` then `assertText` on `[data-testid="inbox-tasks-section"]` containing `"Verify skill proof task"`. The newly created task survives reload cleanly.
- **Verify Project & Recurrence modes.** Click `[data-testid="new-task-mode-project"]` (`[data-testid="create-project-form"]` becomes visible) and `[data-testid="new-task-mode-recurrence"]` (`[data-testid="create-recurrence-form"]` becomes visible). Switch back to `[data-testid="new-task-mode-quick"]`.
- **Create via CLI & read back.** Run `cli --run-id <runId> --save create-add.json -- add "CLI proof task"` followed by `cli --run-id <runId> --save create-inbox.json -- inbox`. Exit codes are `0` and `stdout` of `gtd inbox` includes `"CLI proof task"`.
- **Capture proof.** Include `screenshot` (`file: "create-and-triage.png"`) and `ariaSnapshot` (`selector: "[data-testid='inbox-view']"`, `file: "create-and-triage.aria.txt"`) in the `browser` actions after the final assertion.

## Gotchas

- `QuickCaptureModal` (`c` hotkey) was intentionally removed; all UI creation happens inside `tab-inbox`.
- Creating a task with `status: Active` and no dates moves it to Review Active Pool (`review-active-pool-section`), not `inbox-tasks-section`. Leave the default Inbox flow when checking `inbox-tasks-section`.
- Start Date & Deadline inputs in `[data-testid="inline-quick-create-form"]` and Status & Deadline in `[data-testid="create-project-form"]` should align horizontally at `1440x900`.

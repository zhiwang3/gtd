# Browse and trash restore

Browse (`tab-projects`) is the full-catalog inspector across five subtabs (Projects, Tasks, Recurrences, Closed, Trash) supporting search, sorting, simplified single-confirm soft delete, and in-place restoration back to pre-deletion status.

## Sub-features

- `browse-subtabs` switches between `[data-testid="browse-subtab-projects"]`, `browse-subtab-tasks`, `browse-subtab-recurrences`, `browse-subtab-closed`, and `browse-subtab-trash`.
- `browse-search-sort` filters items via `[data-testid="browse-search-input"]` and orders via `[data-testid="browse-sort-select"]`.
- `browse-simple-delete` soft-deletes a task, project, or recurrence rule with a single confirm/cancel prompt (no extra project closure dropdowns) and auto-closes the editor modal.
- `browse-trash-restore` restores a soft-deleted task from `[data-testid="browse-trash-panel"]` back to its pre-deletion status and location (not forced into Inbox).

## How to get to it (user POV)

- Click `[data-testid="tab-projects"]` (Browse / 浏览).
- Select one of the 5 subtabs to inspect active projects/tasks/recurrences, closed items, or Trash.
- Open `[data-testid="task-editor-modal"]`, click `[data-testid="task-editor-delete"]`, then `[data-testid="task-editor-confirm-delete"]`.
- Open `[data-testid="browse-subtab-trash"]` and click `[data-testid="recall-task-<id>"]`, `[data-testid="restore-project-<id>"]`, or `[data-testid="restore-rule-<id>"]`.

## Driving it with verify-gtd-harness

Preconditions:

- Isolated instance launched with `--seed` and passing `doctor`.
- Know an Active (non-Inbox) standalone task or create/locate one in `[data-testid="browse-subtab-tasks"]`.

- **Switch Browse subtabs & search.** Click `[data-testid="tab-projects"]`, wait for `[data-testid="projects-view"]`, type a keyword into `[data-testid="browse-search-input"]`, and verify filtered results in `[data-testid="browse-projects-panel"]` and `[data-testid="browse-tasks-panel"]`.
- **Soft-delete an Active task.** Click an active standalone `[data-testid^="browse-task-"]` item to open `[data-testid="task-editor-modal"]`, click `[data-testid="task-editor-delete"]`, then click `[data-testid="task-editor-confirm-delete"]`. The modal closes automatically and the task disappears from `browse-tasks-panel`.
- **Restore from Trash & verify in-place status.** Click `[data-testid="browse-subtab-trash"]`, wait for `[data-testid="browse-trash-panel"]`, locate `[data-testid^="recall-task-"]`, and click it. Run `reload`, navigate to `[data-testid="browse-subtab-tasks"]`, and assert the restored task returns to `browse-tasks-panel` rather than being forced into `Inbox`.
- **Capture proof.** Save `screenshot` (`browse-trash-restore.png`) and `ariaSnapshot` (`selector: "[data-testid='projects-view']"`, `file: "browse-trash-restore.aria.txt"`).

## Gotchas

- Soft-deleting an Active or Waiting task restores it to its original status on recovery; only tasks originally in `Inbox` return to `Inbox`.
- Closed items and Trash items live under `[data-testid="browse-subtab-closed"]` and `[data-testid="browse-subtab-trash"]` inside Browse, no longer inside Create (`tab-inbox`).
- Project deletion in `[data-testid="project-editor-modal"]` shows only Confirm / Cancel (`project-editor-confirm-delete`) and uses safe defaults automatically (`drop_remaining` + `end_series`).

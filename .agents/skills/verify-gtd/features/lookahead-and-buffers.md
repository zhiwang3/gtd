# Lookahead and buffers

Shows upcoming tasks and project deadline buffers inside the configured lookahead horizon (`tab-lookahead`), always rendering all 5 horizon panels with 2-click project buffer expansion, per-item actions, and ZH/EN localization.

## Sub-features

- `lookahead-five-panels`: Always renders `[data-testid="lookahead-buffers-section"]`, `[data-testid="lookahead-warnings-section"]`, `[data-testid="lookahead-deadlines-section"]`, `[data-testid="lookahead-scheduled-section"]`, and `[data-testid="lookahead-followups-section"]` (falling back to empty-state copy via `PaginatedList` when empty).
- `project-buffers-expand-and-edit`: Buffer cards (`project-buffer-<projectId>`) display `<Title>`, status badge (`缓冲健康`/`缓冲已消耗`/`已逾期` or `Healthy Buffer`/`Buffer Consumed`/`Overdue`), `CompleteCircleButton` (`lookahead-complete-project-<projectId>`), and `ItemSubtitle` (`buffer-subtitle-<projectId>` showing `截止日期： <date>` / `Deadline: <date>` without baseline timestamps or remaining-days legends). 1st click expands open child tasks (`lookahead-project-children-<projectId>`); 2nd click (or clicking `buffer-title-<projectId>`) opens `ProjectEditor`.
- `lookahead-task-actions`: All 4 task panels share `CompleteCircleButton` (`lookahead-done-<id>`), inline **Add to Today** (`lookahead-add-today-<id>`, auto-activating Waiting tasks), `PriorityStarButton`, and `RowOverflowMenu` (`lookahead-more-<id>`: Set Inactive, Abandon, Delete).
- `lookahead-localization`: Switching `[data-testid="header-lang-en"]` updates the scheduled heading to `Upcoming Start Dates (<n>)` and buffer subtitles to `Deadline: <date>`.

## How to get to it (user POV)

- Click `[data-testid="tab-lookahead"]` (`前瞻` / `Lookahead`) in the left sidebar or press hotkey `3` outside text inputs.
- Switch language via `[data-testid="header-lang-en"]` / `[data-testid="header-lang-zh"]` in the sidebar footer.
- From terminal CLI, run `gtd lookahead` against the isolated `GTD_DATA_DIR`.

## Driving it with verify-gtd-harness

Preconditions: Isolated stack launched with `--seed` and `doctor` returning `HEALTHY`.

- **Verify all 5 panels & buffer expansion**: Run `browser` clicking `[data-testid="tab-lookahead"]`, asserting `[data-testid="lookahead-view"]` and all 5 section testids are visible, clicking `[data-testid^="project-buffer-"]`, and asserting `[data-testid^="lookahead-project-children-"]` becomes visible.
- **Verify EN localization & restore ZH**: Click `[data-testid="header-lang-en"]`, assert `[data-testid="lookahead-scheduled-section"]` contains `"Upcoming Start Dates ("` and `[data-testid="lookahead-buffers-section"]` contains `"Deadline:"`, then switch back via `[data-testid="header-lang-zh"]`.
- **Verify CLI readback**: Run `cli --run-id <runId> --save lookahead-cli.json -- lookahead` and confirm exit code `0`.
- **Capture proof**: Save `lookahead.png` and `lookahead.aria.txt` for `[data-testid="lookahead-view"]`, confirming `consoleErrors: []` and `pageErrors: []`.

## Gotchas

- Buffer cards do not have a `"Buffer "` text prefix—match on the project title and `Deadline:` / `截止日期：`.
- Lookahead strictly excludes tasks dated today or overdue; only future dates within `lookaheadHorizonDays` appear here.
- Remember to reset language back to `header-lang-zh` if subsequent steps in the same browser session assert Chinese labels.

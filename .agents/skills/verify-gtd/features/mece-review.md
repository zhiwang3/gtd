# MECE Review

Review (`tab-review`) presents a zero-overlap MECE partition of all remaining non-timeline work across four pools (Exceptions, Active Pool, Waiting Pool, Inactive Pool) with 5-item pagination and two-click project inspection.

## Sub-features

- `review-stats` displays four top stat counters (`review-stat-exceptions`, `review-stat-active-pool`, `review-stat-waiting-pool`, `review-stat-inactive-pool`) without the removed Inbox or Browse navigation buttons.
- `review-exceptions` shows conflicts and stalled projects when non-empty, and hides empty subpanels automatically.
- `review-active-and-waiting` paginates tasks and projects to 5 per page and expands project children on first click before opening `ProjectEditor` on second click.
- `review-inactive-pool` toggles collapsed/expanded via `[data-testid="review-inactive-toggle"]` showing `[data-testid="review-inactive-expanded"]`.

## How to get to it (user POV)

- Click `[data-testid="tab-review"]`.
- Click a project row once to expand `[data-testid="review-project-children-<projectId>"]`, click again to open `[data-testid="project-editor-modal"]`.
- Click `[data-testid="review-inactive-toggle"]` to inspect OnHold/Someday tasks and OnHold projects.

## Driving it with verify-gtd-harness

Preconditions:

- Isolated instance launched with `--seed` (seeds >5 active pool tasks to exercise pagination, stalled project, waiting project, and inactive pool items) and passing `doctor`.

- **Open Review & verify trimmed header.** Click `[data-testid="tab-review"]`, wait for `[data-testid="review-view"]`, confirm `[data-testid="review-stat-active-pool"]` is visible, and assert `[data-testid="review-inbox-badge"]` and Browse shortcut button are hidden/absent.
- **Inspect Active Pool pagination & 2-click project expand.** Assert `[data-testid="review-active-tasks-list"]` renders at most 5 `[data-testid^="active-pool-task-"]` items on page 1. Click `[data-testid^="active-pool-project-"]` once and assert `[data-testid^="review-project-children-"]` becomes visible; click again to open `[data-testid="project-editor-modal"]`, then dismiss it.
- **Expand Inactive Pool.** Click `[data-testid="review-inactive-toggle"]` and `assertVisible` `[data-testid="review-inactive-expanded"]`.
- **Capture proof.** Save `screenshot` (`mece-review.png`), `ariaSnapshot` (`selector: "[data-testid='review-view']"`, `file: "mece-review.aria.txt"`), and CLI readback `cli --run-id <runId> --save review-cli.json -- review`.

## Gotchas

- `[data-testid="review-exceptions-section"]` hides completely when both `unresolvedConflicts` and `stalledProjects` are `0`.
- Clicking a project row only expands child tasks on the first click; a second click on the header opens `ProjectEditor`.
- Active tasks whose parent project is `OnHold` belong in `review-inactive-pool-section`, never in `review-active-pool-section`.

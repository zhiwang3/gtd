# Lookahead and buffers

Lookahead (`tab-lookahead`) previews upcoming future commitments within `lookaheadHorizonDays` (strictly excluding Today and Overdue), covering Upcoming Start Dates, deadlines, waiting follow-ups, and project buffers.

## Sub-features

- `lookahead-partitions` renders `[data-testid="lookahead-scheduled-section"]`, `[data-testid="lookahead-followups-section"]`, and `[data-testid="lookahead-buffers-section"]` when seeded items exist.
- `lookahead-en-heading` switches to English (`[data-testid="header-lang-en"]`) and verifies `[data-testid="lookahead-scheduled-section"]` reads `Upcoming Start Dates (<n>)`.
- `lookahead-buffers-clean` confirms project deadline buffers display deadline dates without the legacy baseline time or remaining-days legend.

## How to get to it (user POV)

- Click `[data-testid="tab-lookahead"]`.
- Toggle language via `[data-testid="header-lang-zh"]` or `[data-testid="header-lang-en"]`.
- Run `gtd lookahead` in CLI.

## Driving it with verify-gtd-harness

Preconditions:

- Isolated instance launched with `--seed` (includes upcoming start dates, future follow-ups, and a project buffer within 14 days) and passing `doctor`.

- **Open Lookahead in Chinese.** Click `[data-testid="tab-lookahead"]` and `assertVisible` `[data-testid="lookahead-view"]`. `[data-testid="lookahead-scheduled-section"]` and `[data-testid="lookahead-buffers-section"]` are visible.
- **Verify English heading (`Upcoming Start Dates`).** Click `[data-testid="header-lang-en"]` and `assertText` on `[data-testid="lookahead-scheduled-section"]` containing `"Upcoming Start Dates ("`.
- **Switch back to Chinese & check CLI.** Click `[data-testid="header-lang-zh"]` and run `cli --run-id <runId> --save lookahead-cli.json -- lookahead`. Exit code is `0` with matching upcoming items.
- **Capture proof.** Save `screenshot` (`lookahead.png`) and `ariaSnapshot` (`selector: "[data-testid='lookahead-view']"`, `file: "lookahead.aria.txt"`).

## Gotchas

- Lookahead strictly excludes tasks dated today or overdue; if a date matches `todayLocal`, verify it in `tab-today` instead.
- Project buffer cards intentionally hide benchmark timestamps and remaining-days legends (`Buffer <Title> 截止日期：...` in ZH, `Deadline: ...` in EN).

# Settings and backup

Manages interface language (`zh` / `en`), appearance theme (`light` / `dark`), global Focus Area, review/lookahead thresholds, and lossless JSONL export/import backup inside `tab-settings` (`⚙`).

## Sub-features

- `settings-language-and-theme`: `[data-testid="settings-language-panel"]` toggles `[data-testid="lang-btn-zh"]` / `[data-testid="lang-btn-en"]` (`localStorage["gtd.lang"]`) and `[data-testid="theme-btn-light"]` / `[data-testid="theme-btn-dark"]` (`document.documentElement.dataset.theme` + `localStorage["gtd.theme"]`).
- `settings-focus-and-thresholds`: `[data-testid="settings-form"]` updates global Focus Area (`settings-area-*`) and integer thresholds (`#set-lookahead`, `#set-ip-aging`, `#set-wait-aging`, `#set-someday-days`) with inline validation (`settings-error-*`). Removed fields (`#set-wip-cap`, `#set-default-alert`, `#set-tick-ms`, `#set-vacation`, `#set-nudge-start`, `create-area-form`) remain hidden while existing backend values are preserved on Save.
- `settings-jsonl-backup`: `[data-testid="settings-backup-panel"]` exports a full JSONL snapshot via `[data-testid="settings-export-btn"]` (`GET /api/export-data`) and previews/imports a JSONL file via `[data-testid="settings-import-input"]` → `[data-testid="settings-import-preview"]` → `[data-testid="settings-import-confirm-btn"]` (`POST /api/import-data`).

## How to get to it (user POV)

- Click the gear icon `[data-testid="tab-settings"]` (`⚙`) in the bottom-right of the left sidebar or press hotkey `6` outside text inputs.

## Driving it with verify-gtd-harness

Preconditions: Isolated stack launched with `--seed` and `doctor` returning `HEALTHY`.

- **Verify theme toggle, hidden legacy controls, and threshold save**: Run `browser` clicking `[data-testid="tab-settings"]`, waiting for `[data-testid="settings-view"]`, asserting `[data-testid="settings-backup-panel"]` is visible and `#set-wip-cap` is hidden, clicking `[data-testid="theme-btn-dark"]`, clicking `[data-testid="settings-form"] button[type="submit"]`, asserting `[data-testid="settings-view"]` shows saved confirmation, running `reload`, clicking `[data-testid="tab-settings"]`, and confirming theme & saved settings persist.
- **Verify JSONL export**: Click `[data-testid="settings-export-btn"]` and assert `[data-testid="settings-backup-status"]` becomes visible without `[data-testid="settings-backup-error"]`.
- **Capture proof**: Save `settings-and-backup.png` and `settings-and-backup.aria.txt` for `[data-testid="settings-view"]`, confirming `consoleErrors: []` and `pageErrors: []`.

## Gotchas

- `todayWipCap`, `defaultAlertLevel`, and `alertTickIntervalMs` inputs are hidden in the UI, but `SettingsView` still submits their existing values on Save so daemon defaults are not overwritten.
- Remember to reset theme back to `[data-testid="theme-btn-light"]` or language to `[data-testid="lang-btn-zh"]` if subsequent browser checks expect default light/Chinese state.

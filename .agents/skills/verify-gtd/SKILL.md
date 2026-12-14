---
name: verify-gtd
description: "Verify the local-first GTD app (Web UI, CLI, and Daemon) end-to-end against isolated disposable instances. Use when proving UI behavior, CLI commands, daemon persistence, or running pre-merge regression checks in this repo."
---

# Verify GTD

End-to-end verification playbook for `agennt_gtd` (`apps/web`, `apps/cli`, `apps/daemon`). Read [`features/README.md`](./features/README.md) before driving a journey.

## Surfaces & Isolation

- **Primary surface**: Vite React Web UI (`apps/web`) communicating with the local HTTP/SQLite daemon (`apps/daemon`) via the Vite `/api` proxy (auto-injecting `Authorization: Bearer` from `daemon.port`).
- **Secondary surface**: Terminal CLI (`apps/cli/dist/bin.js`) routing through `daemon.lock` / `daemon.port` or direct SQLite when offline.
- **Isolation rule**: Every verification run MUST use a disposable `GTD_DATA_DIR` (`%TEMP%\gtd-verify-data-<runId>`) and ephemeral ports (`GTD_PORT=0` for daemon, `port: 0` for Vite). NEVER touch or drive `%LOCALAPPDATA%\gtd` (`C:\Users\<user>\AppData\Local\gtd`). Refusing to run beats corrupting the user's live GTD database.

## Prerequisites (Windows PowerShell 5.1)

1. Put `node` and `npm` on `PATH` in each PowerShell call:
   ```powershell
   $env:Path = "C:\Users\zongpc\AppData\Local\Programs\nodejs;$env:Path"
   ```
2. Build workspace outputs if `apps/daemon/dist/main.js` or `apps/cli/dist/bin.js` is missing or stale:
   ```powershell
   npm run typecheck
   ```
3. Headless Chrome must exist at `C:\Program Files\Google\Chrome\Application\chrome.exe` (or set `GTD_CHROME_PATH`).

## Launch

Start an isolated daemon + Vite dev server pair with optional realistic seed data (`apps/web/scripts/seed-demo-data.mjs`):

```powershell
$env:Path = "C:\Users\zongpc\AppData\Local\Programs\nodejs;$env:Path"
node .agents/skills/verify-gtd/scripts/verify-gtd-harness.mjs launch --run-id <runId> --seed --evidence-dir <evidenceDir>
```

- Omit `--seed` to verify cold-start schema creation on an empty database.
- **Ready criteria**: The command returns exit code `0` and JSON with `"status": "READY"` only after:
  1. `daemon.port` exists and is owned by the spawned daemon PID,
  2. Daemon `GET /windows/today` returns `200` (DB schema + migrations complete),
  3. Vite server is listening on an ephemeral localhost port and `GET /api/health` through the proxy matches the spawned daemon PID.
- **Teardown**: Always run `cleanup --run-id <runId>` when finished (including on failure).
- **Windows session note**: When running from Windows PowerShell subshells that terminate child processes on exit, chain `launch`, `doctor`, `browser`/`cli`, and `cleanup` in a single PowerShell command so the isolated daemon and Vite server remain alive across steps.

## Doctor

Before driving any UI or CLI scenario, or whenever behavior looks off, run the read-only health probe:

```powershell
$env:Path = "C:\Users\zongpc\AppData\Local\Programs\nodejs;$env:Path"
node .agents/skills/verify-gtd/scripts/verify-gtd-harness.mjs doctor --run-id <runId>
```

Requires exit code `0` and `"status": "HEALTHY"` confirming:
- `isolatedDataDir: true` (does not match user real `%LOCALAPPDATA%\gtd`),
- `daemonPidAlive: true` & `vitePidAlive: true`,
- `daemonHealth: true` & `viteProxyHealth: true` (exact PID ownership),
- `webHtmlReady: true` (`#root` served),
- `chromeAvailable: true`.

## Drive

### 1. Drive Web UI (Headless Chrome via `playwright-core`)

Run declarative UI steps from a JSON array or JSON file using stable `[data-testid=...]` selectors:

```powershell
$env:Path = "C:\Users\zongpc\AppData\Local\Programs\nodejs;$env:Path"
node .agents/skills/verify-gtd/scripts/verify-gtd-harness.mjs browser --run-id <runId> --actions <actions.json> --out <transcript.json> [--viewport 393x852] [--mobile]
```

Supported ops in `--actions`:
- `click`, `fill`, `select`, `press`
- `waitFor`, `assertVisible`, `assertHidden`, `assertText`, `scrollIntoView`, `setViewport`
- `assertNoHorizontalOverflow`, `assertNoOcclusion`, `assertTouchTargets`
- `reload` (verifies database persistence across browser refresh)
- `screenshot` (`file` relative to `--evidence-dir`)
- `ariaSnapshot` (`selector`, `file` relative to `--evidence-dir`)

Key navigation handles (`apps/web/src/App.tsx`):
- Left sidebar (`[data-testid="app-sidebar"]`): `[data-testid="sidebar-create-btn"]` (`+ 新建` / `+ New`, opens `[data-testid="create-modal"]`), `[data-testid="tab-inbox"]` (Inbox / 收集箱), `[data-testid="tab-today"]` (Today / 今日), `[data-testid="tab-lookahead"]` (Lookahead / 前瞻), `[data-testid="tab-review"]` (Review / 回顾), `[data-testid="tab-projects"]` (All / 全部), `[data-testid="tab-settings"]` (`⚙` Settings / 设置).
- Language toggle: `[data-testid="header-lang-zh"]`, `[data-testid="header-lang-en"]`.

### 2. Drive CLI

Execute commands against the exact same isolated `GTD_DATA_DIR` (`daemon.lock` routes online mutations through the live daemon HTTP server):

```powershell
$env:Path = "C:\Users\zongpc\AppData\Local\Programs\nodejs;$env:Path"
node .agents/skills/verify-gtd/scripts/verify-gtd-harness.mjs cli --run-id <runId> --save <cli-proof.json> -- <gtd-subcommand-and-args>
```

### 3. Full Automated Regression Suite (Pre-merge Gate)

Run from repo root (`e:\Antigravity\agennt_gtd`):

```powershell
$env:Path = "C:\Users\zongpc\AppData\Local\Programs\nodejs;$env:Path"
npm run typecheck
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm test
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build --workspace=@gtd/web
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$hits = Select-String -Path apps\web\dist\assets\*.js -Pattern "dev-calibrator-toggle|DevUiCalibrator|__dev-ui-calibrator"
if ($hits.Count -gt 0) { throw "Dev calibrator leaked into production bundle ($($hits.Count) hits)" }
node apps/web/scripts/live-web-e2e.mjs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node apps/web/scripts/live-web-mobile-e2e.mjs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node apps/web/scripts/perf-web-bench.mjs
```

Additional deeper live & perf harnesses:
- `node packages/domain/scripts/live-bfs.mjs`
- `node apps/daemon/scripts/live-daemon-alert.mjs`
- `node apps/cli/scripts/live-cli-e2e.mjs`
- `node apps/daemon/scripts/perf-daemon-bench.mjs`
- `node apps/cli/scripts/perf-cli-bench.mjs`

## Evidence

Capture all proof under the named `--evidence-dir` passed to `launch` (default `%TEMP%\gtd-verify-evidence-<runId>`):

- **Real user paths only**: Exercise Web UI controls and CLI subcommands; never patch SQLite directly to simulate UI actions.
- **Action + resulting state**: Capture both the mutation transcript and a verification readback (browser `reload` + `assertText`, or CLI `inbox`/`today` readback).
- **UI artifacts**: Save both a full-page `.png` screenshot and an `.aria.txt` ARIA snapshot, and require `consoleErrors: []` and `pageErrors: []`.
- **CLI artifacts**: Save `--save <file>.json` containing exact `command`, `exitCode`, `stdout`, and `stderr`.
- **Retention**: Cleanup removes only processes, temp data dirs, and the harness state file—never `--evidence-dir`.

## Cleanup

Always tear down the exact PIDs started by this run:

```powershell
$env:Path = "C:\Users\zongpc\AppData\Local\Programs\nodejs;$env:Path"
node .agents/skills/verify-gtd/scripts/verify-gtd-harness.mjs cleanup --run-id <runId>
```

- Stops ONLY `state.vitePid` and `state.daemonPid` (graceful HTTP `POST /shutdown`, fallback signal). Never kills by process name (`node.exe`).
- Deletes `state.dataDir` and `%TEMP%\gtd-verify-state-<runId>.json`.
- Leaves `state.evidenceDir` intact and prints `survivingEvidenceCount` and `survivingEvidence`.

## Helpers

- [`scripts/verify-gtd-harness.mjs`](./scripts/verify-gtd-harness.mjs): Lifecycle (`launch`, `doctor`, `cleanup`), headless Chrome runner (`browser`), and isolated CLI wrapper (`cli`).
- [`features/README.md`](./features/README.md): Index and baseline contract for the 6 core user-facing verification maps.

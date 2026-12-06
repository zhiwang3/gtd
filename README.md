# agennt_gtd

Local-first **GTD Commitment & Attention-Gating System** (`TypeScript` + `node:sqlite` + `React` + `Vite`).

Built around a deterministic domain core (`packages/domain`), ACID WAL SQLite storage (`packages/storage`), an always-on HTTP daemon with an escalation alert engine (`apps/daemon`), a thin terminal CLI (`apps/cli`), and a bilingual (`中文` / `English`) keyboard-friendly Web UI (`apps/web`).

## Requirements

- **Node.js `>= 22.0.0`** (uses built-in `node:sqlite`)
- **Google Chrome** (optional, required only for headless Chrome E2E & performance benchmarks)

On Windows PowerShell, if `node` is not on your default `PATH`, prepend it for the session:

```powershell
$env:Path = "C:\Users\zongpc\AppData\Local\Programs\nodejs;$env:Path"
```

## Quick Start

1. Install dependencies and compile all workspace packages:

```powershell
npm install
npm run typecheck
```

2. (Optional) Seed realistic Chinese demo data across Inbox, Today, Lookahead, Review, Closed, and Trash:

```powershell
node apps/web/scripts/seed-demo-data.mjs
```

3. Start the local daemon + Vite Web UI together:

```powershell
node apps/web/scripts/start-local-app.mjs
```

The script outputs a JSON object with `webUrl` (e.g. `http://127.0.0.1:5173`), `daemonUrl`, and `dataDir`. Open `webUrl` in your browser. Press `Ctrl+C` to cleanly stop Vite and any daemon spawned by the script.

> **Dev UI Calibrator (optional):** Hidden by default. To enable the local-only copy/visibility calibrator overlay, start with `$env:VITE_ENABLE_UI_CALIBRATOR = "true"` before running `start-local-app.mjs`. Production builds (`vite build`) never include it.

## Workspace Layout

- `packages/domain` — Pure deterministic state machine, MECE attention windows (`Today`, `Lookahead`, `Review`), recurrence advancement, and alert policy.
- `packages/storage` — `node:sqlite` WAL repository, Schema V1 → V2 migrations, conflict-safe tombstones, and lossless JSONL export/import.
- `packages/app` — Application service coordinating transactions, conflict recording, and multi-process serialization.
- `apps/daemon` — Localhost HTTP/JSON server (`daemon.port` bearer auth + CSRF/DNS-rebinding guards) and `AlertEngine` (`Silent`, `Nudge`, `Critical`).
- `apps/cli` — Thin terminal client (`gtd`) routing through `daemon.lock` / `daemon.port` or direct SQLite when offline.
- `apps/web` — React + Vite Web UI (`Create`, `Today`, `Lookahead`, `Browse`, `Review`, `Settings`) with Vite `/api` auth proxy.

## CLI Usage

After `npm run typecheck`, run CLI commands via `apps/cli/dist/bin.js`:

```powershell
node apps/cli/dist/bin.js add "Review quarterly tax checklist"
node apps/cli/dist/bin.js inbox
node apps/cli/dist/bin.js today
node apps/cli/dist/bin.js lookahead
node apps/cli/dist/bin.js review
node apps/cli/dist/bin.js done <task-id>
node apps/cli/dist/bin.js wait <task-id> --on "Alex" --follow-up 2026-12-10
node apps/cli/dist/bin.js drop <task-id> --reason cancelled
node apps/cli/dist/bin.js ack <task-id>
node apps/cli/dist/bin.js conflicts
```

## Data Directory & Backup

Default SQLite database locations:
- **Windows:** `%LOCALAPPDATA%\gtd\gtd.db`
- **Linux / macOS:** `$XDG_DATA_HOME/gtd/gtd.db` or `~/.gtd/gtd.db`
- **Override:** set `GTD_DATA_DIR=<dir>` or pass `--db <path>` to CLI/seed scripts.

Lossless JSONL export and import:

```powershell
node apps/cli/dist/bin.js export --out backup.jsonl
node apps/cli/dist/bin.js import --in backup.jsonl --replace
```

> `import --replace` refuses to overwrite a live database while the daemon is running; stop the daemon first.

## Verification & Benchmarks

```powershell
npm run typecheck
npm test
npm run build --workspace=@gtd/web
node apps/web/scripts/live-web-e2e.mjs
node apps/web/scripts/perf-web-bench.mjs
```

Additional deep harnesses:
- `node packages/domain/scripts/live-bfs.mjs` (state-space invariant explorer)
- `node apps/daemon/scripts/live-daemon-alert.mjs` & `perf-daemon-bench.mjs`
- `node apps/cli/scripts/live-cli-e2e.mjs` & `perf-cli-bench.mjs`
- Project-local agent verification skill: [verify-gtd](file:///e:/Antigravity/agennt_gtd/.agents/skills/verify-gtd/SKILL.md)

## Documentation

- [Product Brief (v1.0)](file:///e:/Antigravity/agennt_gtd/docs/brief.md)
- [Architecture](file:///e:/Antigravity/agennt_gtd/docs/architecture.md)
- [Implementation Plan](file:///e:/Antigravity/agennt_gtd/docs/implementation-plan.md)

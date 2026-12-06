# GTD Task Management System Architecture

[简体中文](../architecture.md) | **English**

This document defines the module boundaries, core domain contracts, state machine rules, concurrency & recovery mechanisms, and baseline thresholds for `agennt_gtd`.

## 1. Positioning & Locked Decisions

| Decision | Choice | Core Constraint |
| :--- | :--- | :--- |
| 1. Runtime shape | 1A | Local daemon exposing HTTP API & alert heartbeat, paired with keyboard-first Web UI and thin CLI |
| 2. Tech stack | 2A | Strict TypeScript across the stack: Node.js 22+ `node:sqlite` backend, React + Vite frontend |
| 3. Push channel | 3B | Phase 1 ships local OS desktop notifications behind an `AlertChannel` port; mobile push deferred to Phase 2 |
| 4. Domain guards | 4A | Full adoption of concurrency, timezone/DST, and state-machine invariants |
| 5. Delivery cadence | 5A | Phased PR-01 through PR-06 execution with explicit verification gates |

## 2. Workspace Structure & Module Boundaries

Two inner shared packages and four outer apps with strictly inward-pointing dependencies:

```mermaid
flowchart LR
	CLI["apps/cli"] --> Api["apps/daemon HTTP API"]
	CLI --> App["packages/app"]
	Web["apps/web"] --> Api
	Api --> App
	App --> Domain["packages/domain"]
	App --> Storage["packages/storage"]
	Api --> AlertPort["AlertChannel Port"]
	AlertPort --> OsToast["OsDesktopAlertChannel"]
```

- `packages/domain`: Zero-I/O pure functional core. Receives explicit `DomainSnapshot` and `ClockContext`.
- `packages/storage`: `node:sqlite` connection lifecycle (`busy_timeout = 5000`, `WAL`, `foreign_keys = ON`), versioned migrations, `BEGIN IMMEDIATE` transactions, append-only `domain_events`, `deleted_at` tombstones, and atomic JSONL export/import.
- `packages/app`: Acquires `BEGIN IMMEDIATE` write lock, reads snapshot + `ClockContext`, invokes domain core, persists mutations, and handles conflict copies (`conflict_of`) and `ResolveConflict`.
- `apps/daemon`: Listens on `127.0.0.1`, manages `daemon.lock` and `daemon.port` (per-run `authToken`), runs `AlertEngine` ticks, and dispatches via async non-blocking `OsDesktopAlertChannel`.
- `apps/cli`: Checks `daemon.lock` first; when daemon is alive, routes strictly over HTTP retries (never direct SQLite). Only writes SQLite via `packages/app` when offline.
- `apps/web`: React + Vite frontend communicating with daemon HTTP APIs via Vite's `/api` auth proxy.

## 3. Core Invariants (`INV-01` – `INV-10`)

| ID | Rule | Enforcement |
| :--- | :--- | :--- |
| INV-01 | Single Area source of truth | When `projectId` is non-null, `areaId` must be `null` (derived from parent project); soft-deleting an `Area` clears `user_settings.active_area_id` and standalone bindings |
| INV-02 | Non-empty `waitingOn` | `Waiting` tasks require `waitingOn.trim().length > 0` |
| INV-03 | `Skipped` for recurrences only | Only tasks with non-null `recurrenceRuleId` may transition to `Skipped` |
| INV-04 | `Dropped` requires reason | `Dropped` must carry `cancelled`, `handed_off`, or `superseded` |
| INV-05 | Acyclic dependencies | `TaskDependency` forms a strict DAG checked inside `BEGIN IMMEDIATE` |
| INV-06 | Execution & upstream guard | Transitions into `InProgress` require `Ready`; reopening an upstream task demotes downstream `InProgress` tasks to `Active` in the same transaction |
| INV-07 | Single open recurrence & monotonic index | At most 1 open non-deleted non-conflict instance per active `RecurrenceRule`; `occurrenceIndex` is monotonically allocated from `lastOccurrenceIndex` |
| INV-08 | Project target <= anchored deadline | `internalTargetDate <= hardDeadline` validated in the deadline's anchored timezone |
| INV-09 | AI mutation isolation | AI may only emit uncommitted `CommandProposal` objects; never bypasses explicit user confirmation |
| INV-10 | Conflict copy isolation | Records with non-null `conflictOf` are excluded from normal windows, `evaluateAlertTick`, recurrence advancement, and downstream unlocking until resolved in Review |

## 4. Timezones, Recurrence & Attention Windows

- **Floating dates (`PlainDate`)**: `deferUntil`, `scheduled`, `committedForDate`, and `internalTargetDate` are evaluated against `clock.localDate`.
- **Anchored deadlines (`AnchoredDeadline`)**: `kind: "instant"` uses absolute `utc`; `kind: "date"` breaches at `23:59:59` in `tz` and starts warning lead at `09:00:00` in `tz`, handling DST gaps/folds cleanly.
- **Three recurrence modes**: `StrictCalendar (+)`, `CatchUpCalendar (++)`, and `FromCompletion (.+)`.
- **MECE attention windows**: `Today`, `Lookahead`, and `Review` form a zero-overlap partition of open work.

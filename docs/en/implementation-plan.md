# GTD Phased Implementation Plan

[简体中文](../implementation-plan.md) | **English**

## 1. Delivery Order

Based on [brief.md](brief.md) and [architecture.md](architecture.md), the system was delivered across 6 independently verifiable PRs (`PR-01` through `PR-06`), all completed and merged into `main`:

1. `PR-01`: Workspace scaffolding & Node.js 22+ (`node:sqlite`) runtime setup.
2. `PR-02`: Phase 1 pure domain core & deterministic state-machine verification.
3. `PR-03`: Phase 2 SQLite WAL persistence, concurrent transactions, conflict recovery & lossless JSONL export/import.
4. `PR-04`: Phase 3 local daemon HTTP API & deterministic alert engine.
5. `PR-05`: Phase 4a thin CLI shell (human review gate passed).
6. `PR-06`: Phase 4b keyboard-first Web UI (human review gate passed).

## 2. PR Dependency Graph

```mermaid
flowchart LR
	PR01["PR-01 Scaffolding"] --> PR02["PR-02 Pure Domain"]
	PR02 --> PR03["PR-03 Storage & App"]
	PR03 --> PR04["PR-04 Daemon & Alerts"]
	PR04 --> PR05["PR-05 Thin CLI"]
	PR04 --> PR06["PR-06 Web UI"]
```

## 3. Completed Milestones & Verified Evidence

- [x] **PR-01**: Strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Node `v26.14.0` (`node:sqlite`), cold `tsc -b` in `231.5 ms`.
- [x] **PR-02**: Pure `packages/domain`, `live-bfs.mjs` exploring 775 reachable states and 4,152 edges (`0` deadlocks/violations), 10k-task window benchmark p95 `7.382 ms` (< `30 ms`).
- [x] **PR-03**: `node:sqlite` WAL + `BEGIN IMMEDIATE` + JSONL round-trip (`live-e2e-storage.mjs` 10/10 tables 100% match), 10k-task window queries p95 `36–38 ms` (< `50 ms`), 10k JSONL export p95 `109.282 ms` (< `1500 ms`).
- [x] **PR-04**: `127.0.0.1` HTTP daemon with bearer token + CSRF/DNS-rebinding guards, `daemon.lock`, `OsDesktopAlertChannel` (`live-daemon-alert.mjs` PASS), 5k-task `AlertEngine.runTick()` p95 `6.35 ms` (< `25 ms`).
- [x] **PR-05**: `gtd` CLI with `daemon.lock` routing, `401` token rotation retry, `live-cli-e2e.mjs` PASS, cold `gtd add` median `133.92 ms` online / `112.45 ms` offline (< `250 ms`), human review gate checked off.
- [x] **PR-06**: Bilingual (`ZH`/`EN`) React + Vite Web UI, Vite `/api` auth proxy, MECE Review, 3-tier `AlertColorBar` + `PopupAlertDotToggle`, `DevUiCalibrator` gated behind `VITE_ENABLE_UI_CALIBRATOR=true` (`PROD_BUNDLE_HITS=0`), `npm test` 13 files / 114 tests passing, `live-web-e2e.mjs` PASS (`0` console/page errors), 1k-task `perf-web-bench.mjs` PASS (Today p95 `120.54 ms`, Review p95 `120.22 ms`, < `200 ms`), human review gate checked off.

## 4. Phase 2 Backlog (Out of Scope for v1.0)

- Remote mobile `Break-Glass` push adapter (`AlertChannel` port ready; external provider selection deferred).
- Multi-device real-time incremental sync transport (conflict-safe foundation and lossless JSONL export/import already in place).

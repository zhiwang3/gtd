# GTD Task Management System (v1.0 Synced)

[简体中文](../brief.md) | **English**

## 1. Positioning

A **lightweight Commitment & Attention-Gating Workflow (GTD Actionability Engine)** built for deep personal use. It uses an orthogonal data model to support the full loop: zero-friction capture → batch triage → actionability gating → context-driven execution → periodic review and aging intervention.

## 2. Core Invariants & Red Lines

1. **Durability First**
   All tasks, projects, and recurrence rules use non-destructive persistence (`version` optimistic concurrency with `conflict_of` copies) and soft-delete tombstones (`deleted_at` Trash), with traceable change history and lossless JSONL export/import.
2. **Critical Alert Guarantee**
   A deterministic alert engine with Ack/Escalation ensures `Critical` alerts pierce `Area` focus filters and `vacationMode`, across time zones.
3. **Low Friction Budget & Deterministic Core**
   Capture and triage are strictly separated. State transitions, recurrence advancement, window membership, and alert triggers are 100% deterministic.

## 3. Core Domain Mechanisms & v1.0 Convergence

### 3.1 Orthogonal Classification (`Area` / `Project` / `Priority`)
- **`Area` (ongoing responsibility)**: Work, Study, Life, Other. Supports area focus filtering in `Today` and other views; `Critical` alerts pierce area filtering.
- **`Project` (finite multi-step outcome)**: Statuses `Active` / `OnHold` / `Completed` / `Dropped` (no nested sub-projects). Projects support alert level configuration (`Silent` / `Nudge` / `Critical`), deadline, and `warning_lead_days`; child tasks and recurrences inherit project alert settings (read-only).
  - *v1.0 UI trimming*: Dependency DAG visualization and `internal_target_date` are hidden in the v1.0 Web UI (preserved in domain compatibility structures).
- **`Priority`**: Simplified `High` / `Normal` / `Low` (with star toggle), used strictly for sorting and visual focus—never for auto-escalating alerts.

### 3.2 Streamlined State Machine & Soft-Delete Trash
- **Non-terminal storage states**:
  - `Inbox`: Raw capture buffer, shown and triaged exclusively in Create (`tab-inbox`).
  - `Active`: Clarified actionable state. Daily commitments stay `Active` with `committed_for_date = today` (v1.0 UI hides `InProgress` and derived `Ready` badges).
  - `Waiting`: External blockers and delegated follow-ups (`waiting_on` text + `follow_up_at`), with one-click activation back to `Active` or aging reset.
  - `Someday`: Incubation pool, grouped with `OnHold` in the Inactive Pool and excluded from Today and Lookahead.
- **Terminal states & UI semantics**:
  - `Done`, `Skipped` (recurrence instance skip), `Dropped` (mapped in UI to "Abandon" / "放弃", defaulting to `cancelled` while preserving `handed_off` / `superseded`).
- **Trash (Soft Delete / In-Place Restore)**:
  - Tasks, projects, and recurrence rules support single-confirm soft deletion and one-click in-place restoration from `Browse → Trash` (restoring tasks to their pre-deletion status and location rather than forcing them back into Inbox).

### 3.3 Time Semantics & Recurrence
- **Core date fields**:
  - `scheduled` (UI: "Start Date" / "开始日期"): Planned start date; surfaces in `Today` Due on arrival.
  - `hard_deadline` (UI: "Deadline" / "截止日期"): Final deadline, optionally paired with `warning_lead_days` for `Lookahead` early warnings.
  - `follow_up_at` (UI: "Follow-up Date"): Next check-in date for `Waiting` tasks.
  - *v1.0 UI trimming*: `timebox_cap` is hidden in both Web UI and CLI.
- **Recurrence**:
  - Domain and CLI retain `StrictCalendar (+)`, `CatchUpCalendar (++)`, and `FromCompletion (.+)` with per-occurrence history; v1.0 Web UI defaults creation/editing to `StrictCalendar` and hides mode selection.

### 3.4 Three Attention Windows, Create/Browse Hubs & Tiered Alerts
- **`Today`**:
  - Split into **Committed** (`committed_for_date = today`), **Due** (`scheduled` / `hard_deadline` / `follow_up_at` due today), and **Gentle Overdue Triage** (all overdue start dates, deadlines, and follow-ups, supporting batch/single commit-today, reschedule, wait, complete, or abandon).
  - Supports area filtering and `wip-warning-banner` (`.wip-meter` progress bar and gray timestamp subtitles removed).
- **`Lookahead`**:
  - Strictly excludes Today and Overdue items; previews **Upcoming Start Dates**, upcoming deadlines/warnings, future waiting follow-ups, and project deadline buffers (baseline timestamps and remaining-days legend hidden).
- **`Review` (MECE 4-Partition, Zero Overlap)**:
  - Strictly excludes items already in `Today` or `Lookahead`:
    1. **Exceptions**: Unresolved conflicts (3-way merge) and stalled projects (auto-hidden when empty).
    2. **Active Pool**: Standalone active tasks and active projects not on the timeline (7-day aging badge, 5 items per page with pagination, 2-click project expand/edit).
    3. **Waiting Pool**: Waiting tasks without today/future follow-up dates and waiting-only projects.
    4. **Inactive Pool**: `Someday` / `OnHold` tasks and projects (active tasks under `OnHold` projects belong here).
- **Create & Browse Hubs**:
  - **Create (`tab-inbox`)**: Unified 3-mode creator (`Task` / `Project` / `Recurrence`) + Inbox list (`c` hotkey modal removed).
  - **Browse (`tab-projects`)**: 5 subtabs (`Projects` / `Tasks` / `Recurrences` / `Closed` / `Trash`) with keyword search and created-at/name sorting.
- **Tiered Alerts**:
  - Dateless items are `Silent` (transparent/muted bar); dated items default to `Nudge`; toggling the popup alert dot sets `Critical` (red alert bar, piercing area/vacation filters with desktop notifications and an extensible external push interface).

## 4. Non-Goals

- No automatic AI/algorithmic calendar time-slot scheduling or heavy Gantt charts.
- No Personal CRM.
- No silent AI mutations of task status, deadlines, or deletions without explicit user confirmation.
- Remote mobile push adapters and multi-device real-time incremental sync are deferred to Phase 2.

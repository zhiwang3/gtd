import type { AckAlertOutcome } from "@gtd/daemon";
import type {
	AnchoredDeadline,
	Area,
	LookaheadWindow,
	Priority,
	Project,
	ReviewWindow,
	Task,
	TodayWindow,
} from "@gtd/domain";
import type { ExportJsonlResult, ImportJsonlResult } from "@gtd/storage";
import type {
	CliAreaResult,
	CliCaptureResult,
	CliDependencyResult,
	CliProjectResult,
	CliRecurrenceResult,
	CliResolveConflictResult,
	CliStatusResult,
	CliTaskMutationResult,
} from "./client.js";

export function formatPriorityLabel(priority: Priority): "High" | "Normal" | "Low" {
	switch (priority) {
		case "P1":
			return "High";
		case "P2":
			return "Normal";
		case "P3":
			return "Low";
	}
}

function formatTags(tags: readonly string[]): string {
	return tags.length > 0 ? ` [${tags.join(", ")}]` : "";
}

function formatDeadline(deadline: AnchoredDeadline | null): string {
	if (deadline === null) {
		return "";
	}
	if (deadline.kind === "date") {
		return `${deadline.date} (${deadline.tz})`;
	}
	return `${deadline.utc} (${deadline.originTz})`;
}

function formatTaskScheduleSuffix(task: Task): string {
	const parts: string[] = [];
	if (task.scheduled !== null) {
		parts.push(`sched=${task.scheduled}`);
	}
	if (task.deferUntil !== null) {
		parts.push(`defer=${task.deferUntil}`);
	}
	if (task.committedForDate !== null) {
		parts.push(`commit=${task.committedForDate}`);
	}
	if (task.hardDeadline !== null) {
		parts.push(`due=${formatDeadline(task.hardDeadline)}`);
	}
	if (task.projectId !== null) {
		parts.push(`proj=${task.projectId}`);
	}
	return parts.length > 0 ? ` (${parts.join(", ")})` : "";
}

function formatNextOccurrenceDate(nextTask: Task): string {
	if (nextTask.scheduled !== null) {
		return `scheduled=${nextTask.scheduled}`;
	}
	if (nextTask.hardDeadline !== null) {
		return `deadline=${formatDeadline(nextTask.hardDeadline)}`;
	}
	if (nextTask.deferUntil !== null) {
		return `defer=${nextTask.deferUntil}`;
	}
	return "date=none";
}

export function formatTaskMutationText(
	verb: string,
	outcome: CliTaskMutationResult,
): string {
	if (outcome.status === "conflict") {
		const lines = [
			`Conflict recorded for task ${outcome.originalTask.id} (expected v${outcome.expectedVersion}, actual v${outcome.originalVersion}).`,
			`  Conflict Copy ID: ${outcome.conflictId}`,
			`  Original: [${outcome.originalTask.lifecycle.status}] ${outcome.originalTask.title}`,
			`  Incoming: [${outcome.conflictTask.lifecycle.status}] ${outcome.conflictTask.title}`,
			`  Resolve with: gtd conflicts resolve ${outcome.originalTask.id} ${outcome.conflictId} --strategy keep_original|overwrite_original|merge`,
		];
		return `${lines.join("\n")}\n`;
	}

	const task = outcome.task;
	const lines = [
		`${verb}: ${task.id} [${task.lifecycle.status}] v${task.version} "${task.title}"${formatTags(task.tags)}${formatTaskScheduleSuffix(task)}`,
	];

	if (task.lifecycle.status === "Waiting") {
		lines.push(
			`  Waiting on: ${task.lifecycle.waitingOn}${task.lifecycle.followUpAt !== null ? ` (follow-up ${task.lifecycle.followUpAt})` : ""}`,
		);
	}
	if (task.lifecycle.status === "Dropped") {
		lines.push(`  Drop reason: ${task.lifecycle.dropReason}`);
	}

	const nextOcc = outcome.changedTasks.find(
		(t) => t.id !== task.id && t.recurrenceRuleId !== null && t.conflictOf === null,
	);
	if (nextOcc !== undefined) {
		lines.push(
			`  Next occurrence: ${nextOcc.id} (#${nextOcc.occurrenceIndex ?? "?"}) ${formatNextOccurrenceDate(nextOcc)}`,
		);
	}

	return `${lines.join("\n")}\n`;
}

export function formatCaptureText(result: CliCaptureResult): string {
	const t = result.task;
	return `Added ${t.id} [${t.lifecycle.status}] (${formatPriorityLabel(t.priority)}, ${t.alertLevel}) "${t.title}"${formatTags(t.tags)}${formatTaskScheduleSuffix(t)}\n`;
}

export function formatInboxText(tasks: readonly Task[]): string {
	if (tasks.length === 0) {
		return "Inbox (0 tasks)\n";
	}
	const lines: string[] = [`Inbox (${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}):`];
	for (const t of tasks) {
		lines.push(
			`  ${t.id} | ${formatPriorityLabel(t.priority)} | v${t.version} | ${t.title}${formatTags(t.tags)}${formatTaskScheduleSuffix(t)}`,
		);
	}
	return `${lines.join("\n")}\n`;
}

export function formatTodayText(
	window: TodayWindow,
	filters?: { readonly areaId?: string | undefined; readonly tag?: string | undefined },
): string {
	const wipWarn = window.wipExceeded
		? ` [WARNING: soft WIP cap exceeded (${window.wipCount} > ${window.wipCap})]`
		: "";
	const filterParts: string[] = [];
	if (filters?.areaId !== undefined) filterParts.push(`area=${filters.areaId}`);
	if (filters?.tag !== undefined) filterParts.push(`tag=${filters.tag}`);
	const filterSuffix = filterParts.length > 0 ? ` | Filter: ${filterParts.join(", ")}` : "";

	const lines: string[] = [
		`Today (${window.localDate}) | WIP: ${window.wipCount}/${window.wipCap}${wipWarn}${filterSuffix}`,
	];

	lines.push(`Committed & In-Progress (${window.items.length}):`);
	if (window.items.length === 0) {
		lines.push("  (none)");
	} else {
		for (const item of window.items) {
			const t = item.task;
			const tags: string[] = [];
			if (item.isAdvanceCommitment && t.committedForDate !== null) {
				tags.push(`ADVANCE ${t.committedForDate}`);
			}
			if (!item.matchesActiveArea) {
				tags.push("off-area");
			}
			const avail = item.availability ?? t.lifecycle.status;
			const meta = tags.length > 0 ? ` [${tags.join("; ")}]` : "";
			lines.push(
				`  ${t.id} | ${formatPriorityLabel(t.priority)} | ${t.lifecycle.status} (${avail})${meta} | ${t.title}${formatTags(t.tags)}`,
			);
		}
	}

	lines.push(`Scheduled Due (${window.scheduledDueItems.length}):`);
	if (window.scheduledDueItems.length === 0) {
		lines.push("  (none)");
	} else {
		for (const s of window.scheduledDueItems) {
			const pastDue = s.isPastDue ? ` [PAST DUE ${s.task.scheduled}]` : "";
			lines.push(
				`  ${s.task.id} | ${formatPriorityLabel(s.task.priority)}${pastDue} | ${s.task.title}${formatTags(s.task.tags)}`,
			);
		}
	}

	lines.push(`Overdue commitments: ${window.overdueTriageItems.length}`);
	for (const o of window.overdueTriageItems) {
		lines.push(
			`  ${o.task.id} | ${o.daysOverdue}d overdue (committed ${o.committedForDate}, ${o.availability ?? o.task.lifecycle.status}) | ${o.task.title}`,
		);
	}

	return `${lines.join("\n")}\n`;
}

export function formatLookaheadText(window: LookaheadWindow): string {
	const lines: string[] = [`Lookahead (${window.localDate} -> ${window.horizonEndDate}):`];

	lines.push(`Hard Deadlines (${window.hardDeadlineItems.length}):`);
	if (window.hardDeadlineItems.length === 0) {
		lines.push("  (none)");
	} else {
		for (const d of window.hardDeadlineItems) {
			lines.push(
				`  ${d.task.id} | ${d.anchorDate} (${d.breachUtc})${d.isOverdue ? " [OVERDUE]" : ""} | ${d.task.title}`,
			);
		}
	}

	lines.push(`Warning Lead (${window.warningLeadItems.length}):`);
	if (window.warningLeadItems.length === 0) {
		lines.push("  (none)");
	} else {
		for (const w of window.warningLeadItems) {
			lines.push(
				`  ${w.task.id} | warn=${w.warningStartUtc} due=${w.breachUtc}${w.isActiveNow ? " [ACTIVE]" : ""} | ${w.task.title}`,
			);
		}
	}

	lines.push(`Scheduled (${window.scheduledItems.length}):`);
	if (window.scheduledItems.length === 0) {
		lines.push("  (none)");
	} else {
		for (const s of window.scheduledItems) {
			lines.push(
				`  ${s.task.id} | ${s.scheduled}${s.isPastDue ? " [PAST DUE]" : ""} | ${s.task.title}`,
			);
		}
	}

	lines.push(`Waiting Follow-Ups (${window.waitingFollowUpItems.length}):`);
	if (window.waitingFollowUpItems.length === 0) {
		lines.push("  (none)");
	} else {
		for (const f of window.waitingFollowUpItems) {
			lines.push(
				`  ${f.task.id} | followUp=${f.followUpAt}${f.isDueNow ? " [DUE]" : ""} | ${f.task.title}`,
			);
		}
	}

	lines.push(`Project Buffers (${window.projectBuffers.length}):`);
	if (window.projectBuffers.length === 0) {
		lines.push("  (none)");
	} else {
		for (const b of window.projectBuffers) {
			const planned = b.plannedBufferDays !== null ? `/${b.plannedBufferDays}d` : "";
			const status = b.isOverdue ? " [OVERDUE]" : b.isBufferConsumed ? " [CONSUMED]" : "";
			lines.push(
				`  ${b.projectId} | ${b.remainingBufferDays}d${planned} remaining${status} | anchor ${b.referenceDateInAnchorTz} vs ${b.anchorDeadlineDate} (${b.anchorTz})`,
			);
		}
	}

	return `${lines.join("\n")}\n`;
}

export function formatAckText(outcome: AckAlertOutcome): string {
	if (outcome.ackedStates.length === 0) {
		return `No matching alerts found to acknowledge for task ${outcome.taskId} (at ${outcome.ackedAt}).\n`;
	}
	const lines = [
		`Acknowledged ${outcome.ackedStates.length} alert state(s) for ${outcome.taskId} at ${outcome.ackedAt}:`,
	];
	for (const s of outcome.ackedStates) {
		lines.push(`  trigger=${s.triggerKind} epoch=${s.alertEpoch} anchor=${s.anchorKey}`);
	}
	return `${lines.join("\n")}\n`;
}

export function formatReviewText(review: ReviewWindow): string {
	const lines: string[] = [`Review (${review.localDate}) | Inbox Count: ${review.inboxCount}`];

	lines.push(`1. Stalled Projects (${review.stalledProjects.length}):`);
	if (review.stalledProjects.length === 0) {
		lines.push("  (none)");
	} else {
		for (const p of review.stalledProjects) {
			lines.push(`  ${p.id} | ${p.title}`);
		}
	}

	lines.push(`2. Waiting-Only Projects (${review.waitingOnlyProjects.length}):`);
	if (review.waitingOnlyProjects.length === 0) {
		lines.push("  (none)");
	} else {
		for (const entry of review.waitingOnlyProjects) {
			lines.push(
				`  ${entry.project.id} | ${entry.project.title} (${entry.waitingTasks.length} waiting, earliest follow-up: ${entry.earliestFollowUpAt ?? "none"})`,
			);
		}
	}

	lines.push(`3. Dependency-Broken Tasks (${review.dependencyBrokenTasks.length}):`);
	if (review.dependencyBrokenTasks.length === 0) {
		lines.push("  (none)");
	} else {
		for (const t of review.dependencyBrokenTasks) {
			lines.push(`  ${t.id} | ${t.title}`);
		}
	}

	lines.push(`4. Blocked-by-Someday Tasks (${review.blockedBySomedayTasks.length}):`);
	if (review.blockedBySomedayTasks.length === 0) {
		lines.push("  (none)");
	} else {
		for (const t of review.blockedBySomedayTasks) {
			lines.push(`  ${t.id} | ${t.title}`);
		}
	}

	lines.push(`5. Aging In-Progress Tasks (${review.agingInProgressTasks.length}):`);
	if (review.agingInProgressTasks.length === 0) {
		lines.push("  (none)");
	} else {
		for (const entry of review.agingInProgressTasks) {
			lines.push(
				`  ${entry.task.id} | ${entry.ageDays}d (threshold ${entry.thresholdDays}d) | ${entry.task.title}`,
			);
		}
	}

	lines.push(`6. Aging Waiting Tasks (${review.agingWaitingTasks.length}):`);
	if (review.agingWaitingTasks.length === 0) {
		lines.push("  (none)");
	} else {
		for (const entry of review.agingWaitingTasks) {
			lines.push(
				`  ${entry.task.id} | ${entry.ageDays}d (threshold ${entry.thresholdDays}d) | ${entry.task.title}`,
			);
		}
	}

	lines.push(`7. Due Someday Tasks (${review.dueSomedayTasks.length}):`);
	if (review.dueSomedayTasks.length === 0) {
		lines.push("  (none)");
	} else {
		for (const entry of review.dueSomedayTasks) {
			lines.push(
				`  ${entry.task.id} | ${entry.ageDays}d (threshold ${entry.thresholdDays}d) | ${entry.task.title}`,
			);
		}
	}

	lines.push(`8. Unresolved Conflicts (${review.unresolvedConflicts.length}):`);
	if (review.unresolvedConflicts.length === 0) {
		lines.push("  (none)");
	} else {
		for (const t of review.unresolvedConflicts) {
			lines.push(
				`  ${t.id} (conflictOf=${t.conflictOf ?? "unknown"}) | [${t.lifecycle.status}] v${t.version} | ${t.title}`,
			);
		}
	}

	lines.push(`Inbox Count: ${review.inboxCount}`);
	return `${lines.join("\n")}\n`;
}

export interface ConflictPairView {
	readonly conflictTask: Task;
	readonly originalTask: Task | null;
}

export function formatConflictsText(pairs: readonly ConflictPairView[]): string {
	if (pairs.length === 0) {
		return "Unresolved conflicts (0)\n";
	}
	const lines = [`Unresolved conflicts (${pairs.length}):`];
	for (const pair of pairs) {
		const c = pair.conflictTask;
		const o = pair.originalTask;
		lines.push(`  Conflict ${c.id} -> Original ${c.conflictOf ?? "unknown"}`);
		if (o !== null) {
			lines.push(`    Original: [${o.lifecycle.status}] v${o.version} "${o.title}"${formatTags(o.tags)}`);
		}
		lines.push(`    Incoming: [${c.lifecycle.status}] v${c.version} "${c.title}"${formatTags(c.tags)}`);
	}
	return `${lines.join("\n")}\n`;
}

export function formatConflictResolvedText(result: CliResolveConflictResult, strategy: string): string {
	const o = result.originalTask;
	return `Resolved conflict ${result.conflictTask.id} into ${o.id} (${strategy}) -> [${o.lifecycle.status}] v${o.version} "${o.title}"${formatTags(o.tags)}\n`;
}

export function formatExportText(result: ExportJsonlResult): string {
	return `Exported ${result.lineCount} JSONL lines to ${result.targetPath} (tasks=${result.rowCounts.tasks}, projects=${result.rowCounts.projects}, events=${result.rowCounts.domain_events})\n`;
}

export function formatImportText(result: ImportJsonlResult): string {
	return `Imported ${result.lineCount} JSONL lines into ${result.dbPath} (tasks=${result.rowCounts.tasks}, projects=${result.rowCounts.projects}, backup=${result.backupPath ?? "none"})\n`;
}

export function formatProjectText(verb: string, result: CliProjectResult): string {
	const p = result.project;
	const deadline = p.hardDeadline !== null ? `, due=${formatDeadline(p.hardDeadline)}` : "";
	const target = p.internalTargetDate !== null ? `, target=${p.internalTargetDate}` : "";
	return `${verb} project ${p.id} [${p.status}] v${p.version} "${p.title}" (area=${p.areaId ?? "none"}${target}${deadline})\n`;
}

export function formatProjectListText(projects: readonly Project[]): string {
	if (projects.length === 0) {
		return "Projects (0)\n";
	}
	const lines = [`Projects (${projects.length}):`];
	for (const p of projects) {
		const target = p.internalTargetDate !== null ? ` target=${p.internalTargetDate}` : "";
		const due = p.hardDeadline !== null ? ` due=${formatDeadline(p.hardDeadline)}` : "";
		lines.push(`  ${p.id} | ${p.status} | v${p.version} | area=${p.areaId ?? "none"}${target}${due} | ${p.title}`);
	}
	return `${lines.join("\n")}\n`;
}

export function formatAreaText(result: CliAreaResult): string {
	return `Created area ${result.area.id} v${result.area.version} "${result.area.name}"\n`;
}

export function formatAreaListText(areas: readonly Area[]): string {
	if (areas.length === 0) {
		return "Areas (0)\n";
	}
	const lines = [`Areas (${areas.length}):`];
	for (const a of areas) {
		lines.push(`  ${a.id} | v${a.version} | ${a.name}${a.description ? ` - ${a.description}` : ""}`);
	}
	return `${lines.join("\n")}\n`;
}

export function formatDependencyText(verb: string, result: CliDependencyResult): string {
	return `${verb} dependency: ${result.dependency.upstreamTaskId} -> ${result.dependency.downstreamTaskId}\n`;
}

export function formatRecurrenceText(result: CliRecurrenceResult): string {
	const r = result.rule;
	const t = result.firstTask;
	return `Created recurrence ${r.id} (${r.mode}, every ${r.every} ${r.unit}, anchor=${r.anchorField}:${r.anchorDate}) -> first task ${t.id} (#${t.occurrenceIndex ?? 1})\n`;
}

export function formatStatusText(status: CliStatusResult): string {
	const lines = [
		`Mode: ${status.mode} (daemon ${status.discovery.status})`,
		`Data Dir: ${status.paths.dataDir}`,
		`DB Path: ${status.paths.dbPath} (exists=${status.dbExists})`,
	];
	if (status.discovery.lock !== null) {
		lines.push(
			`Daemon Lock: pid=${status.discovery.lock.pid} alive=${status.discovery.lockAlive} startedAt=${status.discovery.lock.startedAt}`,
		);
	}
	if (status.discovery.portInfo !== null) {
		lines.push(
			`Daemon HTTP: http://${status.discovery.portInfo.host}:${status.discovery.portInfo.port}`,
		);
	}
	if (status.health !== undefined) {
		lines.push(
			`Health: ${status.health.status} tz=${status.health.timeZone} tick=${status.health.alertTickIntervalMs}ms channel=${status.health.alertEngine.channelName}`,
		);
	}
	return `${lines.join("\n")}\n`;
}

export function formatHelpText(topic?: string): string {
	if (topic !== undefined) {
		return `GTD CLI help (${topic})\n\n${FULL_HELP_TEXT}`;
	}
	return FULL_HELP_TEXT;
}

const FULL_HELP_TEXT = `Usage: gtd [global options] <command> [args]

Global Options:
  --data-dir <dir>    Override GTD data directory (daemon.lock, daemon.port, gtd.db)
  --db <path>         Override SQLite database path
  --tz <IANA>         Override IANA time zone (also used for --deadline)
  --json              Output structured JSON
  -h, --help          Show help

Task & Window Commands:
  add "<title>" [--notes <text>] [--project <id>] [--area <id>] [--tag <slug>...]
                [--priority high|normal|low] [--alert Silent|Nudge|Critical]
                [--scheduled YYYY-MM-DD] [--defer YYYY-MM-DD]
                [--deadline <YYYY-MM-DD|ISO>] [--warn-days N] [--id <id>]
  inbox
  triage <taskId> [--status Active|Waiting|Someday|Dropped] [--project <id|null>]
                  [--area <id|null>] [--tag <slug>...] [--waiting-on <text>]
                  [--follow-up <ISO|null>] [--scheduled <date|null>] [--defer <date|null>]
                  [--commit <date|null>] [--drop-reason cancelled|handed_off|superseded]
                  [--expected-version N]
  today [--commit <taskId>] [--uncommit <taskId>] [--area <id>] [--tag <slug>]
  lookahead
  start <taskId> [--expected-version N]
  done <taskId> [--expected-version N] [--next-id <taskId>]
  skip <taskId> [--expected-version N] [--next-id <taskId>]
  drop <taskId> --reason cancelled|handed_off|superseded [--series advance_next|end_series]
  wait <taskId> --on "<text>" [--follow-up <ISO>]
  ack <taskId> [--trigger <kind>] [--epoch N] [--anchor <key>]
  review
  conflicts
  conflicts resolve <originalId> <conflictId> --strategy keep_original|overwrite_original|merge [--title <text>]

Backup & Organization Commands:
  export <targetPath>
  import <jsonlPath> [--replace]
  project create "<title>" [--id <id>] [--area <id>] [--target YYYY-MM-DD] [--deadline <YYYY-MM-DD|ISO>]
  project list
  project hold <id> | project activate <id>
  project complete <id> [--disposition complete_remaining|drop_remaining|detach] [--recurrence end_series|detach]
  project drop <id> [--disposition complete_remaining|drop_remaining|detach] [--recurrence end_series|detach]
  area create "<name>" [--id <id>] [--description <text>]
  area list
  dep add <upstreamId> <downstreamId>
  dep rm <upstreamId> <downstreamId>
  recur create "<title>" --mode StrictCalendar|CatchUpCalendar|FromCompletion
               --anchor-field scheduled|hardDeadline|deferUntil --anchor-date YYYY-MM-DD
               --unit day|week|month|year [--every N] [--project <id>] [--area <id>] [--tag <slug>...]
  status
`;

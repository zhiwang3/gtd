import {
	evaluateActiveAvailability,
	isOpenLifecycleStatus,
	wouldCreateDependencyCycle,
} from "./availability.js";
import { computeNextOccurrence } from "./recurrence.js";
import {
	diffCalendarDays,
	getDeadlineAnchorLocalDate,
	resolveLocalDateTimeInTz,
	utcToLocalDateTimeInTz,
} from "./time.js";
import {
	CONTROL_CHARS_RE,
	err,
	isPlainDate,
	ok,
	parseTaskId,
	type AlertLevel,
	type AnchoredDeadline,
	type Area,
	type AreaCommand,
	type AreaId,
	type ClockContext,
	type CommandProposal,
	type ConfirmedProposalResult,
	type DomainError,
	type DomainEventDraft,
	type DomainSnapshot,
	type DropReason,
	type MutationBundle,
	type NextOccurrenceSpec,
	type PlainDate,
	type Project,
	type ProjectCommand,
	type ProjectId,
	type ProjectStatus,
	type ProposalApproval,
	type ProposalCommand,
	type RecurrenceCommand,
	type RecurrenceRule,
	type RecurrenceRuleId,
	type Result,
	type SeriesEndAction,
	type SettingsCommand,
	type Task,
	type TaskCommand,
	type TaskDependency,
	type TaskEditableFields,
	type TaskId,
	type TaskLifecycle,
	type TaskStatus,
	type UserSettings,
} from "./types.js";

const ALLOWED_TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
	Inbox: ["Active", "Waiting", "Someday", "Dropped"],
	Active: ["InProgress", "Waiting", "Someday", "Done", "Skipped", "Dropped"],
	InProgress: ["Active", "Waiting", "Done", "Skipped", "Dropped"],
	Waiting: ["Active", "InProgress", "Someday", "Done", "Skipped", "Dropped"],
	Someday: ["Active", "Dropped"],
	Done: ["Active"],
	Skipped: ["Active"],
	Dropped: ["Active"],
};

const ALLOWED_PROJECT_TRANSITIONS: Readonly<Record<ProjectStatus, readonly ProjectStatus[]>> = {
	Active: ["OnHold", "Completed", "Dropped"],
	OnHold: ["Active", "Completed", "Dropped"],
	Completed: ["Active"],
	Dropped: ["Active"],
};

function deadlinesEqual(a: AnchoredDeadline | null, b: AnchoredDeadline | null): boolean {
	if (a === null && b === null) {
		return true;
	}
	if (a === null || b === null) {
		return false;
	}
	if (a.kind !== b.kind) {
		return false;
	}
	if (a.kind === "date" && b.kind === "date") {
		return a.date === b.date && a.tz === b.tz;
	}
	if (a.kind === "instant" && b.kind === "instant") {
		return a.utc === b.utc && a.originTz === b.originTz;
	}
	return false;
}

function validateTitle(raw: unknown, field = "title"): Result<string, DomainError> {
	if (typeof raw !== "string") {
		return err({ code: "INVALID_INPUT", field, message: "Title must be a string." });
	}
	if (CONTROL_CHARS_RE.test(raw)) {
		return err({
			code: "INVALID_INPUT",
			field,
			message: "Title must not contain control characters.",
		});
	}
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return err({ code: "INVALID_INPUT", field, message: "Title cannot be empty." });
	}
	return ok(trimmed);
}

function emptyBundle(snapshot: DomainSnapshot): MutationBundle {
	return {
		snapshot,
		events: [],
		changedTasks: [],
		changedProjects: [],
		changedAreas: [],
		changedRecurrenceRules: [],
		addedDependencies: [],
		removedDependencies: [],
		settingsChanged: false,
	};
}

function validateWarningLeadDays(warningLeadDays: number | null | undefined): DomainError | null {
	if (warningLeadDays !== undefined && warningLeadDays !== null) {
		if (!Number.isInteger(warningLeadDays) || warningLeadDays < 0) {
			return {
				code: "INVALID_INPUT",
				field: "warningLeadDays",
				message: "warningLeadDays must be a non-negative integer.",
			};
		}
	}
	return null;
}

function validateAlertLevel(alertLevel: AlertLevel | undefined): DomainError | null {
	if (
		alertLevel !== undefined &&
		alertLevel !== "Silent" &&
		alertLevel !== "Nudge" &&
		alertLevel !== "Critical"
	) {
		return {
			code: "INVALID_INPUT",
			field: "alertLevel",
			message: "Invalid alertLevel.",
		};
	}
	return null;
}

function validateTaskNumbers(
	estimatedMinutes: number | null | undefined,
	timeboxCapMinutes: number | null | undefined,
	warningLeadDays: number | null | undefined,
): DomainError | null {
	if (estimatedMinutes !== undefined && estimatedMinutes !== null) {
		if (!Number.isFinite(estimatedMinutes) || estimatedMinutes < 0) {
			return {
				code: "INVALID_INPUT",
				field: "estimatedMinutes",
				message: "estimatedMinutes must be a non-negative finite number.",
			};
		}
	}
	if (timeboxCapMinutes !== undefined && timeboxCapMinutes !== null) {
		if (!Number.isFinite(timeboxCapMinutes) || timeboxCapMinutes <= 0) {
			return {
				code: "INVALID_INPUT",
				field: "timeboxCapMinutes",
				message: "timeboxCapMinutes must be a positive finite number.",
			};
		}
	}
	return validateWarningLeadDays(warningLeadDays);
}

function findProject(snapshot: DomainSnapshot, projectId: ProjectId): Project | undefined {
	return snapshot.projects.find((p) => p.id === projectId);
}

function findArea(snapshot: DomainSnapshot, areaId: AreaId): Area | undefined {
	return snapshot.areas.find((a) => a.id === areaId);
}

function findTaskIndex(tasks: readonly Task[], taskId: TaskId): number {
	return tasks.findIndex((t) => t.id === taskId);
}

function validateProjectForTaskAttachment(
	snapshot: DomainSnapshot,
	projectId: ProjectId | null,
): Result<Project | null, DomainError> {
	if (projectId === null) {
		return ok(null);
	}
	const project = findProject(snapshot, projectId);
	if (project === undefined || project.deletedAt !== null || project.conflictOf !== null) {
		return err({
			code: "NOT_FOUND",
			field: "projectId",
			message: `Project ${projectId} does not exist or is deleted.`,
		});
	}
	if (project.status === "Completed" || project.status === "Dropped") {
		return err({
			code: "ILLEGAL_TRANSITION",
			field: "projectId",
			message: `Cannot attach or reopen task inside ${project.status} project ${projectId}.`,
		});
	}
	return ok(project);
}

function validateAreaExists(
	snapshot: DomainSnapshot,
	areaId: AreaId | null,
): Result<Area | null, DomainError> {
	if (areaId === null) {
		return ok(null);
	}
	const area = findArea(snapshot, areaId);
	if (area === undefined || area.deletedAt !== null || area.conflictOf !== null) {
		return err({
			code: "NOT_FOUND",
			field: "areaId",
			message: `Area ${areaId} does not exist or is deleted.`,
		});
	}
	return ok(area);
}

function collectUpstreams(snapshot: DomainSnapshot, taskId: TaskId): Task[] {
	const taskById = new Map<TaskId, Task>();
	for (let i = 0; i < snapshot.tasks.length; i += 1) {
		const t = snapshot.tasks[i];
		if (t !== undefined) {
			taskById.set(t.id, t);
		}
	}
	const result: Task[] = [];
	for (let i = 0; i < snapshot.dependencies.length; i += 1) {
		const dep = snapshot.dependencies[i];
		if (dep !== undefined && dep.downstreamTaskId === taskId) {
			const up = taskById.get(dep.upstreamTaskId);
			if (up !== undefined) {
				result.push(up);
			}
		}
	}
	return result;
}

function findOtherOpenRecurringTaskIndex(
	tasks: readonly Task[],
	ruleId: RecurrenceRuleId,
	excludeTaskId: TaskId,
): number {
	return tasks.findIndex(
		(t) =>
			t.id !== excludeTaskId &&
			t.recurrenceRuleId === ruleId &&
			t.deletedAt === null &&
			t.conflictOf === null &&
			isOpenLifecycleStatus(t.lifecycle.status),
	);
}

function resolveNextOccurrenceTaskId(
	tasks: readonly Task[],
	ruleId: RecurrenceRuleId,
	occurrenceIndex: number,
	explicitId?: TaskId | undefined,
): Result<TaskId, DomainError> {
	if (explicitId !== undefined) {
		if (findTaskIndex(tasks, explicitId) !== -1) {
			return err({
				code: "CONFLICT",
				field: "nextOccurrenceTaskId",
				message: `TaskId ${explicitId} already exists.`,
			});
		}
		return ok(explicitId);
	}
	let suffix = 0;
	while (true) {
		const raw =
			suffix === 0
				? `${ruleId}__occ_${occurrenceIndex}`
				: `${ruleId}__occ_${occurrenceIndex}_${suffix}`;
		const parsed = parseTaskId(raw, "nextOccurrenceTaskId");
		if (!parsed.ok) {
			return parsed;
		}
		if (findTaskIndex(tasks, parsed.value) === -1) {
			return ok(parsed.value);
		}
		suffix += 1;
	}
}

function createTaskFromOccurrenceSpec(
	id: TaskId,
	spec: NextOccurrenceSpec,
	clock: ClockContext,
): Task {
	return {
		id,
		title: spec.title,
		notes: spec.notes,
		lifecycle: { status: "Active" },
		projectId: spec.projectId,
		areaId: spec.projectId !== null ? null : spec.areaId,
		tags: [...spec.tags],
		priority: spec.priority,
		estimatedMinutes: spec.estimatedMinutes,
		timeboxCapMinutes: spec.timeboxCapMinutes,
		deferUntil: spec.deferUntil,
		scheduled: spec.scheduled,
		committedForDate: null,
		hardDeadline: spec.hardDeadline,
		warningLeadDays: spec.warningLeadDays,
		alertLevel: spec.alertLevel,
		alertEpoch: 0,
		firstStartedAt: null,
		recurrenceRuleId: spec.ruleId,
		occurrenceIndex: spec.occurrenceIndex,
		waitingProjectHoldPaused: false,
		version: 1,
		conflictOf: null,
		deletedAt: null,
		createdAt: clock.nowUtc,
		updatedAt: clock.nowUtc,
	};
}

function demoteInProgressDownstreams(
	tasks: Task[],
	dependencies: readonly TaskDependency[],
	upstreamId: TaskId,
	clock: ClockContext,
	changedTasks: Task[],
	events: DomainEventDraft[],
	reason: string,
): void {
	const downstreamIds = new Set<TaskId>();
	for (let i = 0; i < dependencies.length; i += 1) {
		const dep = dependencies[i];
		if (dep !== undefined && dep.upstreamTaskId === upstreamId) {
			downstreamIds.add(dep.downstreamTaskId);
		}
	}
	if (downstreamIds.size === 0) {
		return;
	}
	for (let i = 0; i < tasks.length; i += 1) {
		const task = tasks[i];
		if (
			task !== undefined &&
			downstreamIds.has(task.id) &&
			task.deletedAt === null &&
			task.conflictOf === null &&
			task.lifecycle.status === "InProgress"
		) {
			const demoted: Task = {
				...task,
				lifecycle: { status: "Active" },
				version: task.version + 1,
				updatedAt: clock.nowUtc,
			};
			tasks[i] = demoted;
			changedTasks.push(demoted);
			events.push({
				entityType: "task",
				entityId: demoted.id,
				eventType: "TaskDemotedToActive",
				payload: { reason, upstreamTaskId: upstreamId },
				occurredAt: clock.nowUtc,
			});
		}
	}
}

function recordChangedTask(changedTasks: Task[], updated: Task): void {
	const idx = changedTasks.findIndex((t) => t.id === updated.id);
	if (idx >= 0) {
		changedTasks[idx] = updated;
	} else {
		changedTasks.push(updated);
	}
}

function applyTaskEditableFields(
	base: Task,
	patch: TaskEditableFields,
	snapshot: DomainSnapshot,
): Result<{ readonly next: Task; readonly anchorChanged: boolean; readonly project: Project | null }, DomainError> {
	const title = patch.title !== undefined ? patch.title.trim() : base.title;
	if (title.length === 0) {
		return err({ code: "INVALID_INPUT", field: "title", message: "Task title cannot be empty." });
	}
	const numErr = validateTaskNumbers(
		patch.estimatedMinutes,
		patch.timeboxCapMinutes,
		patch.warningLeadDays,
	);
	if (numErr !== null) {
		return err(numErr);
	}
	const alertErr = validateAlertLevel(patch.alertLevel);
	if (alertErr !== null) {
		return err(alertErr);
	}

	const nextProjectId = patch.projectId !== undefined ? patch.projectId : base.projectId;
	const projectCheck = validateProjectForTaskAttachment(snapshot, nextProjectId);
	if (!projectCheck.ok) {
		return projectCheck;
	}

	// INV-01: areaId is forced null whenever projectId is non-null.
	let nextAreaId: AreaId | null;
	if (nextProjectId !== null) {
		nextAreaId = null;
	} else if (patch.areaId !== undefined) {
		const areaCheck = validateAreaExists(snapshot, patch.areaId);
		if (!areaCheck.ok) {
			return areaCheck;
		}
		nextAreaId = patch.areaId;
	} else {
		nextAreaId = base.areaId;
	}

	const nextDeferUntil = patch.deferUntil !== undefined ? patch.deferUntil : base.deferUntil;
	const nextScheduled = patch.scheduled !== undefined ? patch.scheduled : base.scheduled;
	const nextCommittedForDate =
		patch.committedForDate !== undefined ? patch.committedForDate : base.committedForDate;
	const nextHardDeadline = patch.hardDeadline !== undefined ? patch.hardDeadline : base.hardDeadline;
	const nextWarningLeadDays =
		patch.warningLeadDays !== undefined ? patch.warningLeadDays : base.warningLeadDays;

	const anchorChanged =
		nextDeferUntil !== base.deferUntil ||
		nextScheduled !== base.scheduled ||
		nextCommittedForDate !== base.committedForDate ||
		!deadlinesEqual(nextHardDeadline, base.hardDeadline) ||
		nextWarningLeadDays !== base.warningLeadDays;

	const next: Task = {
		...base,
		title,
		notes: patch.notes !== undefined ? patch.notes : base.notes,
		projectId: nextProjectId,
		areaId: nextAreaId,
		tags: patch.tags !== undefined ? [...patch.tags] : base.tags,
		priority: patch.priority !== undefined ? patch.priority : base.priority,
		estimatedMinutes:
			patch.estimatedMinutes !== undefined ? patch.estimatedMinutes : base.estimatedMinutes,
		timeboxCapMinutes:
			patch.timeboxCapMinutes !== undefined ? patch.timeboxCapMinutes : base.timeboxCapMinutes,
		deferUntil: nextDeferUntil,
		scheduled: nextScheduled,
		committedForDate: nextCommittedForDate,
		hardDeadline: nextHardDeadline,
		warningLeadDays: nextWarningLeadDays,
		alertLevel:
			patch.alertLevel !== undefined
				? patch.alertLevel
				: patch.projectId !== undefined && projectCheck.value !== null
					? projectCheck.value.alertLevel
					: base.alertLevel,
	};

	return ok({ next, anchorChanged, project: projectCheck.value });
}

function advanceRecurringSeries(
	tasks: Task[],
	rules: RecurrenceRule[],
	resolvedTask: Task,
	resolution: "Done" | "Skipped",
	clock: ClockContext,
	explicitNextTaskId: TaskId | undefined,
	changedTasks: Task[],
	changedRules: RecurrenceRule[],
	events: DomainEventDraft[],
): Result<void, DomainError> {
	if (resolvedTask.recurrenceRuleId === null) {
		return ok(undefined);
	}
	const ruleIdx = rules.findIndex((r) => r.id === resolvedTask.recurrenceRuleId);
	if (ruleIdx === -1) {
		return err({
			code: "NOT_FOUND",
			message: `RecurrenceRule ${resolvedTask.recurrenceRuleId} not found.`,
		});
	}
	const rule = rules[ruleIdx];
	if (rule === undefined || rule.deletedAt !== null || rule.conflictOf !== null || !rule.active) {
		return ok(undefined);
	}

	const nextSpec = computeNextOccurrence(rule, resolvedTask, resolution, clock.localDate, {
		completionLocalDate: clock.localDate,
	});
	const nextIdRes = resolveNextOccurrenceTaskId(
		tasks,
		rule.id,
		nextSpec.occurrenceIndex,
		explicitNextTaskId,
	);
	if (!nextIdRes.ok) {
		return nextIdRes;
	}

	const updatedRule: RecurrenceRule = {
		...rule,
		lastOccurrenceIndex: nextSpec.occurrenceIndex,
		version: rule.version + 1,
		updatedAt: clock.nowUtc,
	};
	rules[ruleIdx] = updatedRule;
	changedRules.push(updatedRule);

	const nextTask = createTaskFromOccurrenceSpec(nextIdRes.value, nextSpec, clock);
	tasks.push(nextTask);
	changedTasks.push(nextTask);
	events.push({
		entityType: "task",
		entityId: nextTask.id,
		eventType: "RecurringOccurrenceGenerated",
		payload: {
			ruleId: rule.id,
			occurrenceIndex: nextTask.occurrenceIndex,
			fromTaskId: resolvedTask.id,
			resolution,
		},
		occurredAt: clock.nowUtc,
	});
	return ok(undefined);
}

export function applyTaskCommand(
	snapshot: DomainSnapshot,
	cmd: TaskCommand,
	clock: ClockContext,
): Result<MutationBundle, DomainError> {
	switch (cmd.kind) {
		case "CaptureTask": {
			const title = cmd.title.trim();
			if (title.length === 0) {
				return err({ code: "INVALID_INPUT", field: "title", message: "Task title cannot be empty." });
			}
			if (findTaskIndex(snapshot.tasks, cmd.id) !== -1) {
				return err({ code: "CONFLICT", field: "id", message: `Task ${cmd.id} already exists.` });
			}
			const numErr = validateTaskNumbers(
				cmd.estimatedMinutes,
				cmd.timeboxCapMinutes,
				cmd.warningLeadDays,
			);
			if (numErr !== null) {
				return err(numErr);
			}
			if (
				cmd.priority !== undefined &&
				cmd.priority !== "P1" &&
				cmd.priority !== "P2" &&
				cmd.priority !== "P3"
			) {
				return err({
					code: "INVALID_INPUT",
					field: "priority",
					message: "Invalid recurrence priority.",
				});
			}
			const alertErr = validateAlertLevel(cmd.alertLevel);
			if (alertErr !== null) {
				return err(alertErr);
			}
			const projectId = cmd.projectId ?? null;
			const projCheck = validateProjectForTaskAttachment(snapshot, projectId);
			if (!projCheck.ok) {
				return projCheck;
			}
			const areaId = projectId !== null ? null : (cmd.areaId ?? null);
			const areaCheck = validateAreaExists(snapshot, areaId);
			if (!areaCheck.ok) {
				return areaCheck;
			}

			const recurrenceRuleId = cmd.recurrenceRuleId ?? null;
			const occurrenceIndex = cmd.occurrenceIndex ?? null;
			if ((recurrenceRuleId === null) !== (occurrenceIndex === null)) {
				return err({
					code: "INVARIANT_VIOLATION",
					message: "recurrenceRuleId and occurrenceIndex must both be null or both be set.",
				});
			}
			if (recurrenceRuleId !== null && occurrenceIndex !== null) {
				const rule = snapshot.recurrenceRules.find((r) => r.id === recurrenceRuleId);
				if (rule === undefined || rule.deletedAt !== null || rule.conflictOf !== null) {
					return err({
						code: "NOT_FOUND",
						field: "recurrenceRuleId",
						message: `RecurrenceRule ${recurrenceRuleId} not found.`,
					});
				}
				if (!Number.isInteger(occurrenceIndex) || occurrenceIndex < 1 || occurrenceIndex > rule.lastOccurrenceIndex) {
					return err({
						code: "INVARIANT_VIOLATION",
						field: "occurrenceIndex",
						message: "occurrenceIndex out of bounds for rule.lastOccurrenceIndex.",
					});
				}
				if (findOtherOpenRecurringTaskIndex(snapshot.tasks, recurrenceRuleId, cmd.id) !== -1) {
					return err({
						code: "INVARIANT_VIOLATION",
						message: `RecurrenceRule ${recurrenceRuleId} already has an open task instance.`,
					});
				}
			}

			const created: Task = {
				id: cmd.id,
				title,
				notes: cmd.notes ?? "",
				lifecycle: { status: "Inbox" },
				projectId,
				areaId,
				tags: cmd.tags !== undefined ? [...cmd.tags] : [],
				priority: cmd.priority ?? "P2",
				estimatedMinutes: cmd.estimatedMinutes ?? null,
				timeboxCapMinutes: cmd.timeboxCapMinutes ?? null,
				deferUntil: cmd.deferUntil ?? null,
				scheduled: cmd.scheduled ?? null,
				committedForDate: cmd.committedForDate ?? null,
				hardDeadline: cmd.hardDeadline ?? null,
				warningLeadDays: cmd.warningLeadDays ?? null,
				alertLevel:
					cmd.alertLevel !== undefined
						? cmd.alertLevel
						: projCheck.value !== null
							? projCheck.value.alertLevel
							: snapshot.settings.defaultAlertLevel,
				alertEpoch: 0,
				firstStartedAt: null,
				recurrenceRuleId,
				occurrenceIndex,
				waitingProjectHoldPaused: false,
				version: 1,
				conflictOf: null,
				deletedAt: null,
				createdAt: clock.nowUtc,
				updatedAt: clock.nowUtc,
			};

			const nextTasks = snapshot.tasks.slice();
			nextTasks.push(created);
			const nextSnapshot: DomainSnapshot = { ...snapshot, tasks: nextTasks };
			return ok({
				snapshot: nextSnapshot,
				events: [
					{
						entityType: "task",
						entityId: created.id,
						eventType: "TaskCaptured",
						payload: { title: created.title },
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [created],
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "UpdateTask": {
			const idx = findTaskIndex(snapshot.tasks, cmd.taskId);
			if (idx === -1) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} not found.` });
			}
			const existing = snapshot.tasks[idx];
			if (existing === undefined || existing.deletedAt !== null) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} is deleted.` });
			}
			if (existing.conflictOf !== null) {
				return err({
					code: "CONFLICT",
					message: `Conflict copy ${cmd.taskId} can only be handled via ResolveConflict.`,
				});
			}

			const patchRes = applyTaskEditableFields(existing, cmd, snapshot);
			if (!patchRes.ok) {
				return patchRes;
			}

			let nextTask = patchRes.value.next;
			let anchorChanged = patchRes.value.anchorChanged;
			let nextLifecycle: TaskLifecycle = nextTask.lifecycle;
			let waitingPaused = nextTask.waitingProjectHoldPaused;

			if (
				cmd.waitingOn !== undefined ||
				cmd.followUpAt !== undefined ||
				(cmd.resetWaitingSince === true && nextLifecycle.status === "Waiting")
			) {
				if (nextLifecycle.status !== "Waiting") {
					return err({
						code: "ILLEGAL_TRANSITION",
						message: "waitingOn and followUpAt can only be updated while task is in Waiting status.",
					});
				}
				const nextWaitingOn =
					cmd.waitingOn !== undefined ? cmd.waitingOn.trim() : nextLifecycle.waitingOn;
				if (nextWaitingOn.length === 0) {
					return err({
						code: "INVARIANT_VIOLATION",
						field: "waitingOn",
						message: "Waiting task must have non-empty waitingOn.",
					});
				}
				const nextFollowUpAt =
					cmd.followUpAt !== undefined ? cmd.followUpAt : nextLifecycle.followUpAt;
				if (nextFollowUpAt !== nextLifecycle.followUpAt) {
					anchorChanged = true;
				}
				const nextWaitingSince =
					cmd.resetWaitingSince === true ? clock.nowUtc : nextLifecycle.waitingSince;
				nextLifecycle = {
					status: "Waiting",
					waitingOn: nextWaitingOn,
					waitingSince: nextWaitingSince,
					followUpAt: nextFollowUpAt,
				};
			}

			const events: DomainEventDraft[] = [];
			if (nextLifecycle.status === "InProgress" && patchRes.value.project?.status === "OnHold") {
				nextLifecycle = { status: "Active" };
				events.push({
					entityType: "task",
					entityId: nextTask.id,
					eventType: "TaskDemotedToActive",
					payload: { reason: "attached_to_on_hold_project" },
					occurredAt: clock.nowUtc,
				});
			} else if (nextLifecycle.status === "Waiting") {
				waitingPaused = patchRes.value.project?.status === "OnHold";
			} else {
				waitingPaused = false;
			}

			nextTask = {
				...nextTask,
				lifecycle: nextLifecycle,
				waitingProjectHoldPaused: waitingPaused,
				alertEpoch: anchorChanged ? existing.alertEpoch + 1 : existing.alertEpoch,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};

			const nextTasks = snapshot.tasks.slice();
			nextTasks[idx] = nextTask;
			events.push({
				entityType: "task",
				entityId: nextTask.id,
				eventType: "TaskUpdated",
				payload: { anchorChanged },
				occurredAt: clock.nowUtc,
			});

			return ok({
				snapshot: { ...snapshot, tasks: nextTasks },
				events,
				changedTasks: [nextTask],
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "TransitionTask": {
			const idx = findTaskIndex(snapshot.tasks, cmd.taskId);
			if (idx === -1) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} not found.` });
			}
			const existing = snapshot.tasks[idx];
			if (existing === undefined || existing.deletedAt !== null) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} is deleted.` });
			}
			if (existing.conflictOf !== null) {
				return err({
					code: "CONFLICT",
					message: `Conflict copy ${cmd.taskId} cannot transition; use ResolveConflict.`,
				});
			}

			const fromStatus = existing.lifecycle.status;
			const toStatus = cmd.targetStatus;
			const allowed = ALLOWED_TASK_TRANSITIONS[fromStatus];
			if (!allowed.includes(toStatus)) {
				return err({
					code: "ILLEGAL_TRANSITION",
					message: `Transition ${fromStatus} -> ${toStatus} is not allowed.`,
				});
			}

			const project =
				existing.projectId !== null
					? (findProject(snapshot, existing.projectId) ?? null)
					: null;
			const nextTasks = snapshot.tasks.slice();
			const nextRules = snapshot.recurrenceRules.slice();
			const changedTasks: Task[] = [];
			const changedRules: RecurrenceRule[] = [];
			const events: DomainEventDraft[] = [];

			let nextLifecycle: TaskLifecycle;
			let nextAlertEpoch = existing.alertEpoch;
			let nextFirstStartedAt = existing.firstStartedAt;
			let nextWaitingPaused = false;

			switch (toStatus) {
				case "InProgress": {
					const upstreams = collectUpstreams(snapshot, existing.id);
					const availability = evaluateActiveAvailability(
						existing,
						project,
						upstreams,
						clock.localDate,
					);
					if (availability !== "Ready") {
						return err({
							code: "ILLEGAL_TRANSITION",
							message: `Cannot enter InProgress from ${fromStatus} while availability is ${availability}.`,
							details: { availability },
						});
					}
					nextFirstStartedAt = existing.firstStartedAt ?? clock.nowUtc;
					nextLifecycle = {
						status: "InProgress",
						stateEnteredAt: clock.nowUtc,
						timeboxBaselineAt: clock.nowUtc,
					};
					break;
				}
				case "Waiting": {
					const waitingOn = cmd.waitingOn !== undefined ? cmd.waitingOn.trim() : "";
					if (waitingOn.length === 0) {
						return err({
							code: "INVARIANT_VIOLATION",
							field: "waitingOn",
							message: "Waiting state requires non-empty waitingOn (INV-02).",
						});
					}
					nextLifecycle = {
						status: "Waiting",
						waitingOn,
						waitingSince: clock.nowUtc,
						followUpAt: cmd.followUpAt ?? null,
					};
					nextWaitingPaused = project !== null && project.status === "OnHold";
					break;
				}
				case "Someday": {
					nextLifecycle = {
						status: "Someday",
						parkedAt: clock.nowUtc,
						lastReviewedAt: null,
					};
					break;
				}
				case "Active": {
					const isReopen =
						fromStatus === "Done" || fromStatus === "Skipped" || fromStatus === "Dropped";
					if (isReopen) {
						if (
							project !== null &&
							(project.status === "Completed" || project.status === "Dropped")
						) {
							return err({
								code: "ILLEGAL_TRANSITION",
								message: `Cannot reopen task inside ${project.status} project ${project.id}.`,
							});
						}
						if (existing.recurrenceRuleId !== null) {
							const openIdx = findOtherOpenRecurringTaskIndex(
								nextTasks,
								existing.recurrenceRuleId,
								existing.id,
							);
							if (openIdx !== -1) {
								if (cmd.supersedeOpenSuccessor !== true) {
									return err({
										code: "SUCCESSOR_CONFLICT",
										message:
											"Open successor instance exists for recurrence rule; pass supersedeOpenSuccessor: true to reopen.",
									});
								}
								const successor = nextTasks[openIdx];
								if (successor !== undefined) {
									const superseded: Task = {
										...successor,
										lifecycle: {
											status: "Dropped",
											droppedAt: clock.nowUtc,
											dropReason: "superseded",
										},
										waitingProjectHoldPaused: false,
										version: successor.version + 1,
										updatedAt: clock.nowUtc,
									};
									nextTasks[openIdx] = superseded;
									recordChangedTask(changedTasks, superseded);
									events.push({
										entityType: "task",
										entityId: superseded.id,
										eventType: "RecurringSuccessorSuperseded",
										payload: { reopenedTaskId: existing.id, ruleId: existing.recurrenceRuleId },
										occurredAt: clock.nowUtc,
									});
								}
							}
						}
						nextAlertEpoch += 1;
						demoteInProgressDownstreams(
							nextTasks,
							snapshot.dependencies,
							existing.id,
							clock,
							changedTasks,
							events,
							"upstream_reopened",
						);
					}
					nextLifecycle = { status: "Active" };
					break;
				}
				case "Done": {
					nextLifecycle = { status: "Done", completedAt: clock.nowUtc };
					break;
				}
				case "Skipped": {
					if (existing.recurrenceRuleId === null) {
						return err({
							code: "INVARIANT_VIOLATION",
							message: "Non-recurring task cannot transition to Skipped (INV-03).",
						});
					}
					nextLifecycle = { status: "Skipped", skippedAt: clock.nowUtc };
					break;
				}
				case "Dropped": {
					if (cmd.dropReason === undefined) {
						return err({
							code: "INVARIANT_VIOLATION",
							field: "dropReason",
							message: "Dropped state requires dropReason (INV-04).",
						});
					}
					if (existing.recurrenceRuleId !== null) {
						const ruleIdx = nextRules.findIndex((r) => r.id === existing.recurrenceRuleId);
						const rule = ruleIdx !== -1 ? nextRules[ruleIdx] : undefined;
						if (
							rule !== undefined &&
							rule.deletedAt === null &&
							rule.conflictOf === null &&
							rule.active &&
							isOpenLifecycleStatus(fromStatus)
						) {
							if (cmd.seriesAction === undefined) {
								return err({
									code: "SERIES_ACTION_REQUIRED",
									field: "seriesAction",
									message:
										"Dropping an active recurring task requires seriesAction: 'advance_next' | 'end_series'.",
								});
							}
							if (cmd.seriesAction === "end_series") {
								const endedRule: RecurrenceRule = {
									...rule,
									active: false,
									version: rule.version + 1,
									updatedAt: clock.nowUtc,
								};
								nextRules[ruleIdx] = endedRule;
								changedRules.push(endedRule);
								events.push({
									entityType: "recurrence_rule",
									entityId: endedRule.id,
									eventType: "RecurrenceSeriesEnded",
									payload: { taskId: existing.id },
									occurredAt: clock.nowUtc,
								});
							}
						}
					}
					nextLifecycle = {
						status: "Dropped",
						droppedAt: clock.nowUtc,
						dropReason: cmd.dropReason,
					};
					break;
				}
				case "Inbox": {
					return err({
						code: "ILLEGAL_TRANSITION",
						message: `Cannot transition into Inbox from ${fromStatus}.`,
					});
				}
			}

			const updatedTask: Task = {
				...existing,
				lifecycle: nextLifecycle,
				alertEpoch: nextAlertEpoch,
				firstStartedAt: nextFirstStartedAt,
				waitingProjectHoldPaused: nextWaitingPaused,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			nextTasks[idx] = updatedTask;
			recordChangedTask(changedTasks, updatedTask);
			events.push({
				entityType: "task",
				entityId: updatedTask.id,
				eventType: "TaskTransitioned",
				payload: { from: fromStatus, to: toStatus },
				occurredAt: clock.nowUtc,
			});

			// Trigger next recurrence occurrence for Done, Skipped, or Dropped(advance_next).
			if (toStatus === "Done" || toStatus === "Skipped") {
				const advRes = advanceRecurringSeries(
					nextTasks,
					nextRules,
					updatedTask,
					toStatus,
					clock,
					cmd.nextOccurrenceTaskId,
					changedTasks,
					changedRules,
					events,
				);
				if (!advRes.ok) {
					return advRes;
				}
			} else if (toStatus === "Dropped" && cmd.seriesAction === "advance_next") {
				const advRes = advanceRecurringSeries(
					nextTasks,
					nextRules,
					updatedTask,
					"Skipped",
					clock,
					cmd.nextOccurrenceTaskId,
					changedTasks,
					changedRules,
					events,
				);
				if (!advRes.ok) {
					return advRes;
				}
			}

			return ok({
				snapshot: { ...snapshot, tasks: nextTasks, recurrenceRules: nextRules },
				events,
				changedTasks,
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: changedRules,
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "ExtendTimebox": {
			const idx = findTaskIndex(snapshot.tasks, cmd.taskId);
			if (idx === -1) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} not found.` });
			}
			const existing = snapshot.tasks[idx];
			if (existing === undefined || existing.deletedAt !== null) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} is deleted.` });
			}
			if (existing.conflictOf !== null) {
				return err({ code: "CONFLICT", message: "Cannot extend timebox on a conflict copy." });
			}
			if (existing.lifecycle.status !== "InProgress") {
				return err({
					code: "ILLEGAL_TRANSITION",
					message: "ExtendTimebox requires task to be in InProgress status.",
				});
			}
			const numErr = validateTaskNumbers(undefined, cmd.newTimeboxCapMinutes, undefined);
			if (numErr !== null) {
				return err(numErr);
			}
			const updated: Task = {
				...existing,
				lifecycle: {
					status: "InProgress",
					stateEnteredAt: existing.lifecycle.stateEnteredAt,
					timeboxBaselineAt: clock.nowUtc,
				},
				timeboxCapMinutes:
					cmd.newTimeboxCapMinutes !== undefined
						? cmd.newTimeboxCapMinutes
						: existing.timeboxCapMinutes,
				alertEpoch: existing.alertEpoch + 1,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			const nextTasks = snapshot.tasks.slice();
			nextTasks[idx] = updated;
			return ok({
				snapshot: { ...snapshot, tasks: nextTasks },
				events: [
					{
						entityType: "task",
						entityId: updated.id,
						eventType: "TaskTimeboxExtended",
						payload: {
							timeboxBaselineAt: clock.nowUtc,
							timeboxCapMinutes: updated.timeboxCapMinutes,
						},
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [updated],
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "CommitForToday": {
			const idx = findTaskIndex(snapshot.tasks, cmd.taskId);
			if (idx === -1) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} not found.` });
			}
			const existing = snapshot.tasks[idx];
			if (existing === undefined || existing.deletedAt !== null) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} is deleted.` });
			}
			if (existing.conflictOf !== null) {
				return err({ code: "CONFLICT", message: "Cannot commit conflict copy for Today." });
			}
			const status = existing.lifecycle.status;
			if (status !== "Active" && status !== "InProgress" && status !== "Waiting") {
				return err({
					code: "ILLEGAL_TRANSITION",
					message: `Cannot commit task in ${status} status for Today.`,
				});
			}
			const targetDate =
				cmd.committedForDate !== undefined ? cmd.committedForDate : clock.localDate;
			const dateChanged = targetDate !== existing.committedForDate;
			const updated: Task = {
				...existing,
				committedForDate: targetDate,
				alertEpoch: dateChanged ? existing.alertEpoch + 1 : existing.alertEpoch,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			const nextTasks = snapshot.tasks.slice();
			nextTasks[idx] = updated;
			return ok({
				snapshot: { ...snapshot, tasks: nextTasks },
				events: [
					{
						entityType: "task",
						entityId: updated.id,
						eventType: "TaskCommittedForDate",
						payload: { committedForDate: targetDate },
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [updated],
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "BatchOverdueTriage": {
			const seen = new Set<TaskId>();
			let currentSnapshot = snapshot;
			const allEvents: DomainEventDraft[] = [];
			const changedTaskMap = new Map<TaskId, Task>();
			const changedRuleMap = new Map<RecurrenceRuleId, RecurrenceRule>();

			for (let i = 0; i < cmd.items.length; i += 1) {
				const item = cmd.items[i];
				if (item === undefined) {
					continue;
				}
				if (seen.has(item.taskId)) {
					return err({
						code: "INVALID_INPUT",
						message: `Duplicate taskId ${item.taskId} in BatchOverdueTriage.`,
					});
				}
				seen.add(item.taskId);

				let subRes: Result<MutationBundle, DomainError>;
				switch (item.action.kind) {
					case "reschedule": {
						const curTask = currentSnapshot.tasks.find((t) => t.id === item.taskId);
						const targetCommit =
							item.action.committedForDate !== undefined ? item.action.committedForDate : null;
						let activatedToActive = false;
						if (
							targetCommit !== null &&
							curTask !== undefined &&
							curTask.lifecycle.status === "Waiting" &&
							item.action.activateIfWaiting !== false
						) {
							const activateRes = applyTaskCommand(
								currentSnapshot,
								{ kind: "TransitionTask", taskId: item.taskId, targetStatus: "Active" },
								clock,
							);
							if (!activateRes.ok) {
								return activateRes;
							}
							activatedToActive = true;
							currentSnapshot = activateRes.value.snapshot;
							allEvents.push(...activateRes.value.events);
							for (const t of activateRes.value.changedTasks) {
								changedTaskMap.set(t.id, t);
							}
						}
						const latestTask = currentSnapshot.tasks.find((t) => t.id === item.taskId);
						const nextScheduled =
							item.action.scheduled !== undefined
								? item.action.scheduled
								: targetCommit !== null &&
									  latestTask !== undefined &&
									  latestTask.scheduled !== null &&
									  latestTask.scheduled < clock.localDate
									? null
									: undefined;
						const nextFollowUpAt =
							activatedToActive && item.action.followUpAt === null
								? undefined
								: item.action.followUpAt;
						subRes = applyTaskCommand(
							currentSnapshot,
							{
								kind: "UpdateTask",
								taskId: item.taskId,
								committedForDate: targetCommit,
								scheduled: nextScheduled,
								deferUntil: item.action.deferUntil,
								...(item.action.hardDeadline !== undefined
									? { hardDeadline: item.action.hardDeadline }
									: {}),
								...(nextFollowUpAt !== undefined ? { followUpAt: nextFollowUpAt } : {}),
							},
							clock,
						);
						break;
					}
					case "defer": {
						const curTask = currentSnapshot.tasks.find((t) => t.id === item.taskId);
						if (curTask !== undefined && curTask.lifecycle.status === "InProgress") {
							const pauseRes = applyTaskCommand(
								currentSnapshot,
								{ kind: "TransitionTask", taskId: item.taskId, targetStatus: "Active" },
								clock,
							);
							if (!pauseRes.ok) {
								return pauseRes;
							}
							currentSnapshot = pauseRes.value.snapshot;
							allEvents.push(...pauseRes.value.events);
							for (const t of pauseRes.value.changedTasks) {
								changedTaskMap.set(t.id, t);
							}
						}
						subRes = applyTaskCommand(
							currentSnapshot,
							{
								kind: "UpdateTask",
								taskId: item.taskId,
								committedForDate: null,
								deferUntil: item.action.deferUntil,
							},
							clock,
						);
						break;
					}
					case "wait": {
						const curTask = currentSnapshot.tasks.find((t) => t.id === item.taskId);
						if (curTask !== undefined && curTask.lifecycle.status === "Waiting") {
							subRes = applyTaskCommand(
								currentSnapshot,
								{
									kind: "UpdateTask",
									taskId: item.taskId,
									committedForDate: null,
									waitingOn: item.action.waitingOn,
									followUpAt: item.action.followUpAt ?? null,
								},
								clock,
							);
							break;
						}
						const clearCommit = applyTaskCommand(
							currentSnapshot,
							{ kind: "UpdateTask", taskId: item.taskId, committedForDate: null },
							clock,
						);
						if (!clearCommit.ok) {
							return clearCommit;
						}
						currentSnapshot = clearCommit.value.snapshot;
						allEvents.push(...clearCommit.value.events);
						for (const t of clearCommit.value.changedTasks) {
							changedTaskMap.set(t.id, t);
						}
						subRes = applyTaskCommand(
							currentSnapshot,
							{
								kind: "TransitionTask",
								taskId: item.taskId,
								targetStatus: "Waiting",
								waitingOn: item.action.waitingOn,
								followUpAt: item.action.followUpAt,
							},
							clock,
						);
						break;
					}
					case "someday": {
						const curTask = currentSnapshot.tasks.find((t) => t.id === item.taskId);
						if (curTask !== undefined && curTask.lifecycle.status === "InProgress") {
							const pauseRes = applyTaskCommand(
								currentSnapshot,
								{ kind: "TransitionTask", taskId: item.taskId, targetStatus: "Active" },
								clock,
							);
							if (!pauseRes.ok) {
								return pauseRes;
							}
							currentSnapshot = pauseRes.value.snapshot;
							allEvents.push(...pauseRes.value.events);
							for (const t of pauseRes.value.changedTasks) {
								changedTaskMap.set(t.id, t);
							}
						}
						const clearCommit = applyTaskCommand(
							currentSnapshot,
							{ kind: "UpdateTask", taskId: item.taskId, committedForDate: null },
							clock,
						);
						if (!clearCommit.ok) {
							return clearCommit;
						}
						currentSnapshot = clearCommit.value.snapshot;
						allEvents.push(...clearCommit.value.events);
						for (const t of clearCommit.value.changedTasks) {
							changedTaskMap.set(t.id, t);
						}
						subRes = applyTaskCommand(
							currentSnapshot,
							{ kind: "TransitionTask", taskId: item.taskId, targetStatus: "Someday" },
							clock,
						);
						break;
					}
					case "done":
						subRes = applyTaskCommand(
							currentSnapshot,
							{
								kind: "TransitionTask",
								taskId: item.taskId,
								targetStatus: "Done",
								nextOccurrenceTaskId: item.action.nextOccurrenceTaskId,
							},
							clock,
						);
						break;
					case "skip":
						subRes = applyTaskCommand(
							currentSnapshot,
							{
								kind: "TransitionTask",
								taskId: item.taskId,
								targetStatus: "Skipped",
								nextOccurrenceTaskId: item.action.nextOccurrenceTaskId,
							},
							clock,
						);
						break;
					case "drop":
						subRes = applyTaskCommand(
							currentSnapshot,
							{
								kind: "TransitionTask",
								taskId: item.taskId,
								targetStatus: "Dropped",
								dropReason: item.action.dropReason,
								seriesAction: item.action.seriesAction,
								nextOccurrenceTaskId: item.action.nextOccurrenceTaskId,
							},
							clock,
						);
						break;
				}
				if (!subRes.ok) {
					return subRes;
				}
				currentSnapshot = subRes.value.snapshot;
				allEvents.push(...subRes.value.events);
				for (const t of subRes.value.changedTasks) {
					changedTaskMap.set(t.id, t);
				}
				for (const r of subRes.value.changedRecurrenceRules) {
					changedRuleMap.set(r.id, r);
				}
			}

			return ok({
				snapshot: currentSnapshot,
				events: allEvents,
				changedTasks: [...changedTaskMap.values()],
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [...changedRuleMap.values()],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "AddDependency": {
			const upIdx = findTaskIndex(snapshot.tasks, cmd.upstreamTaskId);
			const downIdx = findTaskIndex(snapshot.tasks, cmd.downstreamTaskId);
			const upstream = upIdx !== -1 ? snapshot.tasks[upIdx] : undefined;
			const downstream = downIdx !== -1 ? snapshot.tasks[downIdx] : undefined;
			if (upstream === undefined || upstream.deletedAt !== null || upstream.conflictOf !== null) {
				return err({
					code: "NOT_FOUND",
					field: "upstreamTaskId",
					message: `Upstream task ${cmd.upstreamTaskId} not found, deleted, or is a conflict copy.`,
				});
			}
			if (
				downstream === undefined ||
				downstream.deletedAt !== null ||
				downstream.conflictOf !== null
			) {
				return err({
					code: "NOT_FOUND",
					field: "downstreamTaskId",
					message: `Downstream task ${cmd.downstreamTaskId} not found, deleted, or is a conflict copy.`,
				});
			}

			const existsAlready = snapshot.dependencies.some(
				(d) =>
					d.upstreamTaskId === cmd.upstreamTaskId &&
					d.downstreamTaskId === cmd.downstreamTaskId,
			);
			if (existsAlready) {
				return ok(emptyBundle(snapshot));
			}

			if (
				wouldCreateDependencyCycle(
					snapshot.dependencies,
					cmd.upstreamTaskId,
					cmd.downstreamTaskId,
				)
			) {
				return err({
					code: "CYCLE_DETECTED",
					message: `Adding dependency ${cmd.upstreamTaskId} -> ${cmd.downstreamTaskId} creates a cycle (INV-05).`,
				});
			}

			const newDep: TaskDependency = {
				upstreamTaskId: cmd.upstreamTaskId,
				downstreamTaskId: cmd.downstreamTaskId,
			};
			const nextDeps = snapshot.dependencies.slice();
			nextDeps.push(newDep);

			const nextTasks = snapshot.tasks.slice();
			const changedTasks: Task[] = [];
			const events: DomainEventDraft[] = [
				{
					entityType: "dependency",
					entityId: `${newDep.upstreamTaskId}->${newDep.downstreamTaskId}`,
					eventType: "DependencyAdded",
					payload: {
						upstreamTaskId: newDep.upstreamTaskId,
						downstreamTaskId: newDep.downstreamTaskId,
					},
					occurredAt: clock.nowUtc,
				},
			];

			if (upstream.lifecycle.status !== "Done" && downstream.lifecycle.status === "InProgress") {
				const demoted: Task = {
					...downstream,
					lifecycle: { status: "Active" },
					version: downstream.version + 1,
					updatedAt: clock.nowUtc,
				};
				nextTasks[downIdx] = demoted;
				changedTasks.push(demoted);
				events.push({
					entityType: "task",
					entityId: demoted.id,
					eventType: "TaskDemotedToActive",
					payload: { reason: "incomplete_upstream_added", upstreamTaskId: upstream.id },
					occurredAt: clock.nowUtc,
				});
			}

			return ok({
				snapshot: { ...snapshot, tasks: nextTasks, dependencies: nextDeps },
				events,
				changedTasks,
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [newDep],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "RemoveDependency": {
			const idx = snapshot.dependencies.findIndex(
				(d) =>
					d.upstreamTaskId === cmd.upstreamTaskId &&
					d.downstreamTaskId === cmd.downstreamTaskId,
			);
			if (idx === -1) {
				return ok(emptyBundle(snapshot));
			}
			const removed = snapshot.dependencies[idx];
			if (removed === undefined) {
				return ok(emptyBundle(snapshot));
			}
			const nextDeps = snapshot.dependencies.slice();
			nextDeps.splice(idx, 1);
			return ok({
				snapshot: { ...snapshot, dependencies: nextDeps },
				events: [
					{
						entityType: "dependency",
						entityId: `${removed.upstreamTaskId}->${removed.downstreamTaskId}`,
						eventType: "DependencyRemoved",
						payload: {
							upstreamTaskId: removed.upstreamTaskId,
							downstreamTaskId: removed.downstreamTaskId,
						},
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [],
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [removed],
				settingsChanged: false,
			});
		}

		case "ReviewSomedayTask": {
			const idx = findTaskIndex(snapshot.tasks, cmd.taskId);
			if (idx === -1) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} not found.` });
			}
			const existing = snapshot.tasks[idx];
			if (existing === undefined || existing.deletedAt !== null || existing.conflictOf !== null) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} is deleted or a conflict.` });
			}
			if (existing.lifecycle.status !== "Someday") {
				return err({
					code: "ILLEGAL_TRANSITION",
					message: "ReviewSomedayTask only applies to tasks in Someday status.",
				});
			}
			const updated: Task = {
				...existing,
				lifecycle: {
					status: "Someday",
					parkedAt: existing.lifecycle.parkedAt,
					lastReviewedAt: clock.nowUtc,
				},
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			const nextTasks = snapshot.tasks.slice();
			nextTasks[idx] = updated;
			return ok({
				snapshot: { ...snapshot, tasks: nextTasks },
				events: [
					{
						entityType: "task",
						entityId: updated.id,
						eventType: "SomedayTaskReviewed",
						payload: { lastReviewedAt: clock.nowUtc },
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [updated],
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "SoftDeleteTask": {
			const idx = findTaskIndex(snapshot.tasks, cmd.taskId);
			if (idx === -1) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} not found.` });
			}
			const existing = snapshot.tasks[idx];
			if (existing === undefined) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} not found.` });
			}
			if (existing.conflictOf !== null) {
				return err({
					code: "CONFLICT",
					message: "Conflict copy should be deleted via ResolveConflict.",
				});
			}
			if (existing.deletedAt !== null) {
				return ok(emptyBundle(snapshot));
			}

			const nextTasks = snapshot.tasks.slice();
			const nextRules = snapshot.recurrenceRules.slice();
			const changedTasks: Task[] = [];
			const changedRules: RecurrenceRule[] = [];
			const events: DomainEventDraft[] = [];

			let shouldAdvance = false;
			if (
				existing.recurrenceRuleId !== null &&
				isOpenLifecycleStatus(existing.lifecycle.status)
			) {
				const ruleIdx = nextRules.findIndex((r) => r.id === existing.recurrenceRuleId);
				const rule = ruleIdx !== -1 ? nextRules[ruleIdx] : undefined;
				if (rule !== undefined && rule.deletedAt === null && rule.conflictOf === null && rule.active) {
					if (cmd.seriesAction === undefined) {
						return err({
							code: "SERIES_ACTION_REQUIRED",
							field: "seriesAction",
							message:
								"Soft-deleting an active recurring task requires seriesAction: 'advance_next' | 'end_series'.",
						});
					}
					if (cmd.seriesAction === "end_series") {
						const endedRule: RecurrenceRule = {
							...rule,
							active: false,
							version: rule.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextRules[ruleIdx] = endedRule;
						changedRules.push(endedRule);
						events.push({
							entityType: "recurrence_rule",
							entityId: endedRule.id,
							eventType: "RecurrenceSeriesEnded",
							payload: { taskId: existing.id },
							occurredAt: clock.nowUtc,
						});
					} else {
						shouldAdvance = true;
					}
				}
			}

			const deletedTask: Task = {
				...existing,
				deletedAt: clock.nowUtc,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			nextTasks[idx] = deletedTask;
			recordChangedTask(changedTasks, deletedTask);
			events.push({
				entityType: "task",
				entityId: deletedTask.id,
				eventType: "TaskSoftDeleted",
				payload: {},
				occurredAt: clock.nowUtc,
			});

			demoteInProgressDownstreams(
				nextTasks,
				snapshot.dependencies,
				deletedTask.id,
				clock,
				changedTasks,
				events,
				"upstream_soft_deleted",
			);

			if (shouldAdvance) {
				const advRes = advanceRecurringSeries(
					nextTasks,
					nextRules,
					deletedTask,
					"Skipped",
					clock,
					cmd.nextOccurrenceTaskId,
					changedTasks,
					changedRules,
					events,
				);
				if (!advRes.ok) {
					return advRes;
				}
			}

			return ok({
				snapshot: { ...snapshot, tasks: nextTasks, recurrenceRules: nextRules },
				events,
				changedTasks,
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: changedRules,
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "RestoreTask": {
			const idx = findTaskIndex(snapshot.tasks, cmd.taskId);
			if (idx === -1) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} not found.` });
			}
			const existing = snapshot.tasks[idx];
			if (existing === undefined || existing.conflictOf !== null) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} not found or is conflict.` });
			}
			if (existing.deletedAt === null) {
				return ok(emptyBundle(snapshot));
			}

			const rawProj =
				existing.projectId !== null ? findProject(snapshot, existing.projectId) : undefined;
			const projectDeleted =
				existing.projectId !== null &&
				(rawProj === undefined || rawProj.deletedAt !== null || rawProj.conflictOf !== null);
			let effectiveProjectId = projectDeleted ? null : existing.projectId;
			let projCheck = validateProjectForTaskAttachment(snapshot, effectiveProjectId);
			if (!projCheck.ok) {
				if (cmd.restoreToInbox === true) {
					effectiveProjectId = null;
					projCheck = ok(null);
				} else if (isOpenLifecycleStatus(existing.lifecycle.status)) {
					return projCheck;
				}
			}
			let effectiveAreaId: AreaId | null = effectiveProjectId !== null ? null : existing.areaId;
			if (effectiveAreaId !== null && !validateAreaExists(snapshot, effectiveAreaId).ok) {
				effectiveAreaId = null;
			}

			const nextTasks = snapshot.tasks.slice();
			const changedTasks: Task[] = [];
			const events: DomainEventDraft[] = [];

			const targetIsOpen =
				cmd.restoreToInbox === true || isOpenLifecycleStatus(existing.lifecycle.status);
			if (existing.recurrenceRuleId !== null && targetIsOpen) {
				const openIdx = findOtherOpenRecurringTaskIndex(
					nextTasks,
					existing.recurrenceRuleId,
					existing.id,
				);
				if (openIdx !== -1) {
					if (cmd.supersedeOpenSuccessor !== true) {
						return err({
							code: "SUCCESSOR_CONFLICT",
							message:
								"Open recurrence successor exists; pass supersedeOpenSuccessor: true to restore.",
						});
					}
					const successor = nextTasks[openIdx];
					if (successor !== undefined) {
						const superseded: Task = {
							...successor,
							lifecycle: {
								status: "Dropped",
								droppedAt: clock.nowUtc,
								dropReason: "superseded",
							},
							waitingProjectHoldPaused: false,
							version: successor.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextTasks[openIdx] = superseded;
						recordChangedTask(changedTasks, superseded);
						events.push({
							entityType: "task",
							entityId: superseded.id,
							eventType: "RecurringSuccessorSuperseded",
							payload: { restoredTaskId: existing.id, ruleId: existing.recurrenceRuleId },
							occurredAt: clock.nowUtc,
						});
					}
				}
			}

			let restoredLifecycle: TaskLifecycle =
				cmd.restoreToInbox === true ? { status: "Inbox" } : existing.lifecycle;
			if (restoredLifecycle.status === "InProgress") {
				const candidateRestored: Task = {
					...existing,
					projectId: effectiveProjectId,
					areaId: effectiveAreaId,
					deletedAt: null,
				};
				const upstreams = collectUpstreams({ ...snapshot, tasks: nextTasks }, existing.id);
				const avail = evaluateActiveAvailability(
					candidateRestored,
					projCheck.ok ? projCheck.value : null,
					upstreams,
					clock.localDate,
				);
				if (avail !== "Ready") {
					restoredLifecycle = { status: "Active" };
				}
			}
			const restoredOpen = isOpenLifecycleStatus(restoredLifecycle.status);
			if (restoredOpen) {
				demoteInProgressDownstreams(
					nextTasks,
					snapshot.dependencies,
					existing.id,
					clock,
					changedTasks,
					events,
					"open_upstream_restored",
				);
			}

			const restored: Task = {
				...existing,
				projectId: effectiveProjectId,
				areaId: effectiveAreaId,
				lifecycle: restoredLifecycle,
				committedForDate: cmd.restoreToInbox === true ? null : existing.committedForDate,
				deletedAt: null,
				deletedByProjectId: null,
				alertEpoch: restoredOpen ? existing.alertEpoch + 1 : existing.alertEpoch,
				waitingProjectHoldPaused:
					restoredLifecycle.status === "Waiting" &&
					projCheck.ok &&
					projCheck.value?.status === "OnHold",
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			nextTasks[idx] = restored;
			recordChangedTask(changedTasks, restored);
			events.push({
				entityType: "task",
				entityId: restored.id,
				eventType: "TaskRestored",
				payload: cmd.restoreToInbox === true ? { restoreToInbox: true } : {},
				occurredAt: clock.nowUtc,
			});

			return ok({
				snapshot: { ...snapshot, tasks: nextTasks },
				events,
				changedTasks,
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "HardDeleteTask": {
			const idx = findTaskIndex(snapshot.tasks, cmd.taskId);
			if (idx === -1) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} not found.` });
			}
			const existing = snapshot.tasks[idx];
			if (existing === undefined || existing.conflictOf !== null) {
				return err({ code: "NOT_FOUND", message: `Task ${cmd.taskId} not found or is conflict.` });
			}
			if (existing.deletedAt === null) {
				return err({
					code: "ILLEGAL_TRANSITION",
					message: "Only soft-deleted tasks in Trash can be permanently deleted.",
				});
			}

			const nextTasks = snapshot.tasks.filter(
				(t) => t.id !== existing.id && t.conflictOf !== existing.id,
			);
			const removedDependencies = snapshot.dependencies.filter(
				(d) => d.upstreamTaskId === existing.id || d.downstreamTaskId === existing.id,
			);
			const nextDeps = snapshot.dependencies.filter(
				(d) => d.upstreamTaskId !== existing.id && d.downstreamTaskId !== existing.id,
			);

			return ok({
				snapshot: { ...snapshot, tasks: nextTasks, dependencies: nextDeps },
				events: [
					{
						entityType: "task",
						entityId: existing.id,
						eventType: "TaskHardDeleted",
						payload: {},
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [],
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies,
				hardDeletedTaskIds: [existing.id],
				settingsChanged: false,
			});
		}

		case "RecordTaskConflict": {
			const origIdx = findTaskIndex(snapshot.tasks, cmd.originalTaskId);
			if (origIdx === -1) {
				return err({
					code: "NOT_FOUND",
					field: "originalTaskId",
					message: `Original task ${cmd.originalTaskId} not found.`,
				});
			}
			const original = snapshot.tasks[origIdx];
			if (original === undefined || original.conflictOf !== null) {
				return err({
					code: "CONFLICT",
					message: "Cannot attach conflict copy to another conflict copy.",
				});
			}
			if (cmd.conflictTaskId === cmd.originalTaskId) {
				return err({
					code: "INVARIANT_VIOLATION",
					message: "conflictTaskId cannot equal originalTaskId (INV-10).",
				});
			}
			if (findTaskIndex(snapshot.tasks, cmd.conflictTaskId) !== -1) {
				return err({
					code: "CONFLICT",
					field: "conflictTaskId",
					message: `TaskId ${cmd.conflictTaskId} already exists.`,
				});
			}

			const nextTitle =
				cmd.incoming.title !== undefined ? cmd.incoming.title.trim() : original.title;
			if (nextTitle.length === 0) {
				return err({ code: "INVALID_INPUT", field: "title", message: "Conflict title empty." });
			}
			const nextProjectId =
				cmd.incoming.projectId !== undefined ? cmd.incoming.projectId : original.projectId;
			const nextAreaId =
				nextProjectId !== null
					? null
					: cmd.incoming.areaId !== undefined
						? cmd.incoming.areaId
						: original.areaId;

			const conflictCopy: Task = {
				...original,
				id: cmd.conflictTaskId,
				title: nextTitle,
				notes: cmd.incoming.notes !== undefined ? cmd.incoming.notes : original.notes,
				lifecycle:
					cmd.incoming.lifecycle !== undefined ? cmd.incoming.lifecycle : original.lifecycle,
				projectId: nextProjectId,
				areaId: nextAreaId,
				tags: cmd.incoming.tags !== undefined ? [...cmd.incoming.tags] : original.tags,
				priority:
					cmd.incoming.priority !== undefined ? cmd.incoming.priority : original.priority,
				estimatedMinutes:
					cmd.incoming.estimatedMinutes !== undefined
						? cmd.incoming.estimatedMinutes
						: original.estimatedMinutes,
				timeboxCapMinutes:
					cmd.incoming.timeboxCapMinutes !== undefined
						? cmd.incoming.timeboxCapMinutes
						: original.timeboxCapMinutes,
				deferUntil:
					cmd.incoming.deferUntil !== undefined ? cmd.incoming.deferUntil : original.deferUntil,
				scheduled:
					cmd.incoming.scheduled !== undefined ? cmd.incoming.scheduled : original.scheduled,
				committedForDate:
					cmd.incoming.committedForDate !== undefined
						? cmd.incoming.committedForDate
						: original.committedForDate,
				hardDeadline:
					cmd.incoming.hardDeadline !== undefined
						? cmd.incoming.hardDeadline
						: original.hardDeadline,
				warningLeadDays:
					cmd.incoming.warningLeadDays !== undefined
						? cmd.incoming.warningLeadDays
						: original.warningLeadDays,
				alertLevel:
					cmd.incoming.alertLevel !== undefined ? cmd.incoming.alertLevel : original.alertLevel,
				waitingProjectHoldPaused:
					cmd.incoming.waitingProjectHoldPaused !== undefined
						? cmd.incoming.waitingProjectHoldPaused
						: original.waitingProjectHoldPaused,
				conflictOf: original.id,
				deletedAt: null,
				version: 1,
				createdAt: clock.nowUtc,
				updatedAt: clock.nowUtc,
			};

			const nextTasks = snapshot.tasks.slice();
			nextTasks.push(conflictCopy);
			return ok({
				snapshot: { ...snapshot, tasks: nextTasks },
				events: [
					{
						entityType: "task",
						entityId: conflictCopy.id,
						eventType: "ConflictRecorded",
						payload: { originalTaskId: original.id },
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [conflictCopy],
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "ResolveConflict": {
			const origIdx = findTaskIndex(snapshot.tasks, cmd.originalTaskId);
			const confIdx = findTaskIndex(snapshot.tasks, cmd.conflictTaskId);
			const original = origIdx !== -1 ? snapshot.tasks[origIdx] : undefined;
			const conflict = confIdx !== -1 ? snapshot.tasks[confIdx] : undefined;
			if (original === undefined || original.conflictOf !== null) {
				return err({
					code: "NOT_FOUND",
					field: "originalTaskId",
					message: `Original task ${cmd.originalTaskId} not found.`,
				});
			}
			if (
				conflict === undefined ||
				conflict.conflictOf !== original.id ||
				conflict.deletedAt !== null
			) {
				return err({
					code: "NOT_FOUND",
					field: "conflictTaskId",
					message: `Active conflict copy ${cmd.conflictTaskId} for ${original.id} not found.`,
				});
			}

			const nextTasks = snapshot.tasks.slice();
			const changedTasks: Task[] = [];
			const events: DomainEventDraft[] = [];

			const deletedConflict: Task = {
				...conflict,
				deletedAt: clock.nowUtc,
				version: conflict.version + 1,
				updatedAt: clock.nowUtc,
			};
			nextTasks[confIdx] = deletedConflict;
			recordChangedTask(changedTasks, deletedConflict);

			if (cmd.resolution === "keep_original") {
				events.push({
					entityType: "task",
					entityId: original.id,
					eventType: "ConflictResolved",
					payload: { resolution: "keep_original", conflictTaskId: conflict.id },
					occurredAt: clock.nowUtc,
				});
				return ok({
					snapshot: { ...snapshot, tasks: nextTasks },
					events,
					changedTasks,
					changedProjects: [],
					changedAreas: [],
					changedRecurrenceRules: [],
					addedDependencies: [],
					removedDependencies: [],
					settingsChanged: false,
				});
			}

			const patchSource: TaskEditableFields & { readonly lifecycle?: TaskLifecycle | undefined } =
				cmd.resolution === "overwrite_original"
					? {
							title: conflict.title,
							notes: conflict.notes,
							projectId: conflict.projectId,
							areaId: conflict.areaId,
							tags: conflict.tags,
							priority: conflict.priority,
							estimatedMinutes: conflict.estimatedMinutes,
							timeboxCapMinutes: conflict.timeboxCapMinutes,
							deferUntil: conflict.deferUntil,
							scheduled: conflict.scheduled,
							committedForDate: conflict.committedForDate,
							hardDeadline: conflict.hardDeadline,
							warningLeadDays: conflict.warningLeadDays,
							alertLevel: conflict.alertLevel,
							lifecycle: conflict.lifecycle,
						}
					: (cmd.mergedFields ?? {});

			const fieldRes = applyTaskEditableFields(original, patchSource, snapshot);
			if (!fieldRes.ok) {
				return fieldRes;
			}

			let nextLifecycle = patchSource.lifecycle ?? original.lifecycle;
			if (nextLifecycle.status === "Waiting" && nextLifecycle.waitingOn.trim().length === 0) {
				return err({
					code: "INVARIANT_VIOLATION",
					message: "Resolved Waiting state requires non-empty waitingOn (INV-02).",
				});
			}
			if (nextLifecycle.status === "Skipped" && original.recurrenceRuleId === null) {
				return err({
					code: "INVARIANT_VIOLATION",
					message: "Non-recurring task cannot resolve into Skipped state (INV-03).",
				});
			}

			let nextFirstStartedAt = original.firstStartedAt;
			if (nextLifecycle.status === "InProgress") {
				const upstreams = collectUpstreams(snapshot, original.id);
				const avail = evaluateActiveAvailability(
					fieldRes.value.next,
					fieldRes.value.project,
					upstreams,
					clock.localDate,
				);
				if (avail !== "Ready") {
					nextLifecycle = { status: "Active" };
				} else {
					nextFirstStartedAt = original.firstStartedAt ?? clock.nowUtc;
				}
			}

			const wasClosed = !isOpenLifecycleStatus(original.lifecycle.status);
			const nowOpen = isOpenLifecycleStatus(nextLifecycle.status);
			const reopened = wasClosed && nowOpen;
			if (reopened) {
				if (original.recurrenceRuleId !== null) {
					const openIdx = findOtherOpenRecurringTaskIndex(
						nextTasks,
						original.recurrenceRuleId,
						original.id,
					);
					if (openIdx !== -1) {
						return err({
							code: "SUCCESSOR_CONFLICT",
							message: "Resolving conflict cannot create duplicate open recurrence instance.",
						});
					}
				}
				demoteInProgressDownstreams(
					nextTasks,
					snapshot.dependencies,
					original.id,
					clock,
					changedTasks,
					events,
					"upstream_reopened_on_conflict_resolve",
				);
			}

			const updatedOriginal: Task = {
				...fieldRes.value.next,
				lifecycle: nextLifecycle,
				firstStartedAt: nextFirstStartedAt,
				waitingProjectHoldPaused:
					nextLifecycle.status === "Waiting" && fieldRes.value.project?.status === "OnHold",
				alertEpoch:
					reopened || fieldRes.value.anchorChanged ? original.alertEpoch + 1 : original.alertEpoch,
				version: original.version + 1,
				updatedAt: clock.nowUtc,
			};
			nextTasks[origIdx] = updatedOriginal;
			recordChangedTask(changedTasks, updatedOriginal);
			events.push({
				entityType: "task",
				entityId: updatedOriginal.id,
				eventType: "ConflictResolved",
				payload: { resolution: cmd.resolution, conflictTaskId: conflict.id },
				occurredAt: clock.nowUtc,
			});

			return ok({
				snapshot: { ...snapshot, tasks: nextTasks },
				events,
				changedTasks,
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}
	}
}

function validateProjectInternalTarget(
	internalTargetDate: PlainDate | null,
	hardDeadline: AnchoredDeadline | null,
): DomainError | null {
	if (internalTargetDate === null || hardDeadline === null) {
		return null;
	}
	const anchorDate = getDeadlineAnchorLocalDate(hardDeadline);
	if (internalTargetDate > anchorDate) {
		return {
			code: "INVARIANT_VIOLATION",
			field: "internalTargetDate",
			message: `Project internalTargetDate (${internalTargetDate}) must be <= hardDeadline anchor date (${anchorDate}) (INV-08).`,
		};
	}
	return null;
}

export function applyProjectCommand(
	snapshot: DomainSnapshot,
	cmd: ProjectCommand,
	clock: ClockContext,
): Result<MutationBundle, DomainError> {
	switch (cmd.kind) {
		case "CreateProject": {
			const title = cmd.title.trim();
			if (title.length === 0) {
				return err({ code: "INVALID_INPUT", field: "title", message: "Project title empty." });
			}
			if (findProject(snapshot, cmd.id) !== undefined) {
				return err({ code: "CONFLICT", field: "id", message: `Project ${cmd.id} exists.` });
			}
			const areaId = cmd.areaId ?? null;
			const areaCheck = validateAreaExists(snapshot, areaId);
			if (!areaCheck.ok) {
				return areaCheck;
			}
			const internalTargetDate = cmd.internalTargetDate ?? null;
			const hardDeadline = cmd.hardDeadline ?? null;
			const inv08Err = validateProjectInternalTarget(internalTargetDate, hardDeadline);
			if (inv08Err !== null) {
				return err(inv08Err);
			}
			const leadErr = validateWarningLeadDays(cmd.warningLeadDays);
			if (leadErr !== null) {
				return err(leadErr);
			}
			const alertErr = validateAlertLevel(cmd.alertLevel);
			if (alertErr !== null) {
				return err(alertErr);
			}
			const created: Project = {
				id: cmd.id,
				title,
				notes: cmd.notes ?? "",
				status: cmd.status ?? "Active",
				areaId,
				internalTargetDate,
				hardDeadline,
				warningLeadDays: cmd.warningLeadDays ?? null,
				alertLevel: cmd.alertLevel ?? snapshot.settings.defaultAlertLevel,
				completedAt: null,
				droppedAt: null,
				version: 1,
				conflictOf: null,
				deletedAt: null,
				createdAt: clock.nowUtc,
				updatedAt: clock.nowUtc,
			};
			const nextProjects = snapshot.projects.slice();
			nextProjects.push(created);
			return ok({
				snapshot: { ...snapshot, projects: nextProjects },
				events: [
					{
						entityType: "project",
						entityId: created.id,
						eventType: "ProjectCreated",
						payload: { title: created.title, status: created.status },
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [],
				changedProjects: [created],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "UpdateProject": {
			const idx = snapshot.projects.findIndex((p) => p.id === cmd.projectId);
			const existing = idx !== -1 ? snapshot.projects[idx] : undefined;
			if (existing === undefined || existing.deletedAt !== null || existing.conflictOf !== null) {
				return err({ code: "NOT_FOUND", message: `Project ${cmd.projectId} not found.` });
			}
			const title = cmd.title !== undefined ? cmd.title.trim() : existing.title;
			if (title.length === 0) {
				return err({ code: "INVALID_INPUT", field: "title", message: "Project title empty." });
			}
			const areaId = cmd.areaId !== undefined ? cmd.areaId : existing.areaId;
			const areaCheck = validateAreaExists(snapshot, areaId);
			if (!areaCheck.ok) {
				return areaCheck;
			}
			const internalTargetDate =
				cmd.internalTargetDate !== undefined ? cmd.internalTargetDate : existing.internalTargetDate;
			const hardDeadline =
				cmd.hardDeadline !== undefined ? cmd.hardDeadline : existing.hardDeadline;
			const inv08Err = validateProjectInternalTarget(internalTargetDate, hardDeadline);
			if (inv08Err !== null) {
				return err(inv08Err);
			}
			const leadErr = validateWarningLeadDays(cmd.warningLeadDays);
			if (leadErr !== null) {
				return err(leadErr);
			}
			const alertErr = validateAlertLevel(cmd.alertLevel);
			if (alertErr !== null) {
				return err(alertErr);
			}
			const warningLeadDays =
				cmd.warningLeadDays !== undefined ? cmd.warningLeadDays : existing.warningLeadDays;
			const alertLevel = cmd.alertLevel !== undefined ? cmd.alertLevel : existing.alertLevel;
			const updated: Project = {
				...existing,
				title,
				notes: cmd.notes !== undefined ? cmd.notes : existing.notes,
				areaId,
				internalTargetDate,
				hardDeadline,
				warningLeadDays,
				alertLevel,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			const nextProjects = snapshot.projects.slice();
			nextProjects[idx] = updated;
			const nextTasks = snapshot.tasks.slice();
			const nextRules = snapshot.recurrenceRules.slice();
			const changedTasks: Task[] = [];
			const changedRecurrenceRules: RecurrenceRule[] = [];
			if (cmd.alertLevel !== undefined) {
				for (let i = 0; i < nextTasks.length; i += 1) {
					const task = nextTasks[i];
					if (
						task !== undefined &&
						task.projectId === existing.id &&
						task.deletedAt === null &&
						task.conflictOf === null &&
						isOpenLifecycleStatus(task.lifecycle.status) &&
						task.alertLevel !== updated.alertLevel
					) {
						const propagatedTask: Task = {
							...task,
							alertLevel: updated.alertLevel,
							version: task.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextTasks[i] = propagatedTask;
						changedTasks.push(propagatedTask);
					}
				}
				for (let i = 0; i < nextRules.length; i += 1) {
					const rule = nextRules[i];
					if (
						rule !== undefined &&
						rule.projectId === existing.id &&
						rule.deletedAt === null &&
						rule.conflictOf === null &&
						rule.alertLevel !== updated.alertLevel
					) {
						const propagatedRule: RecurrenceRule = {
							...rule,
							alertLevel: updated.alertLevel,
							version: rule.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextRules[i] = propagatedRule;
						changedRecurrenceRules.push(propagatedRule);
					}
				}
			}
			return ok({
				snapshot: {
					...snapshot,
					projects: nextProjects,
					tasks: nextTasks,
					recurrenceRules: nextRules,
				},
				events: [
					{
						entityType: "project",
						entityId: updated.id,
						eventType: "ProjectUpdated",
						payload: {},
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks,
				changedProjects: [updated],
				changedAreas: [],
				changedRecurrenceRules,
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "TransitionProject": {
			const idx = snapshot.projects.findIndex((p) => p.id === cmd.projectId);
			const existing = idx !== -1 ? snapshot.projects[idx] : undefined;
			if (existing === undefined || existing.deletedAt !== null || existing.conflictOf !== null) {
				return err({ code: "NOT_FOUND", message: `Project ${cmd.projectId} not found.` });
			}
			const allowed = ALLOWED_PROJECT_TRANSITIONS[existing.status];
			if (!allowed.includes(cmd.targetStatus)) {
				return err({
					code: "ILLEGAL_TRANSITION",
					message: `Project transition ${existing.status} -> ${cmd.targetStatus} is not allowed.`,
				});
			}

			const nextProjects = snapshot.projects.slice();
			const nextTasks = snapshot.tasks.slice();
			const nextRules = snapshot.recurrenceRules.slice();
			const changedTasks: Task[] = [];
			const changedRules: RecurrenceRule[] = [];
			const events: DomainEventDraft[] = [];

			if (cmd.targetStatus === "OnHold") {
				for (let i = 0; i < nextTasks.length; i += 1) {
					const task = nextTasks[i];
					if (
						task === undefined ||
						task.projectId !== existing.id ||
						task.deletedAt !== null ||
						task.conflictOf !== null
					) {
						continue;
					}
					if (task.lifecycle.status === "InProgress") {
						const demoted: Task = {
							...task,
							lifecycle: { status: "Active" },
							version: task.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextTasks[i] = demoted;
						recordChangedTask(changedTasks, demoted);
						events.push({
							entityType: "task",
							entityId: demoted.id,
							eventType: "TaskDemotedToActive",
							payload: { reason: "project_on_hold", projectId: existing.id },
							occurredAt: clock.nowUtc,
						});
					} else if (task.lifecycle.status === "Waiting" && !task.waitingProjectHoldPaused) {
						const paused: Task = {
							...task,
							waitingProjectHoldPaused: true,
							version: task.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextTasks[i] = paused;
						recordChangedTask(changedTasks, paused);
						events.push({
							entityType: "task",
							entityId: paused.id,
							eventType: "WaitingTaskPausedByProjectHold",
							payload: { projectId: existing.id },
							occurredAt: clock.nowUtc,
						});
					}
				}
			} else if (cmd.targetStatus === "Active") {
				for (let i = 0; i < nextTasks.length; i += 1) {
					const task = nextTasks[i];
					if (
						task !== undefined &&
						task.projectId === existing.id &&
						task.deletedAt === null &&
						task.conflictOf === null &&
						task.lifecycle.status === "Waiting" &&
						task.waitingProjectHoldPaused
					) {
						const resumed: Task = {
							...task,
							waitingProjectHoldPaused: false,
							version: task.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextTasks[i] = resumed;
						recordChangedTask(changedTasks, resumed);
					}
				}
			} else if (cmd.targetStatus === "Completed" || cmd.targetStatus === "Dropped") {
				const openChildIndices: number[] = [];
				for (let i = 0; i < nextTasks.length; i += 1) {
					const task = nextTasks[i];
					if (
						task !== undefined &&
						task.projectId === existing.id &&
						task.deletedAt === null &&
						task.conflictOf === null &&
						isOpenLifecycleStatus(task.lifecycle.status)
					) {
						openChildIndices.push(i);
					}
				}
				const activeRuleIndices: number[] = [];
				for (let i = 0; i < nextRules.length; i += 1) {
					const rule = nextRules[i];
					if (
						rule !== undefined &&
						rule.projectId === existing.id &&
						rule.deletedAt === null &&
						rule.conflictOf === null &&
						rule.active
					) {
						activeRuleIndices.push(i);
					}
				}

				if (openChildIndices.length > 0 && cmd.childDisposition === undefined) {
					return err({
						code: "DISPOSITION_REQUIRED",
						field: "childDisposition",
						message: `Closing project ${existing.id} with ${openChildIndices.length} open child tasks requires childDisposition.`,
					});
				}
				if (activeRuleIndices.length > 0 && cmd.recurrenceDisposition === undefined) {
					return err({
						code: "DISPOSITION_REQUIRED",
						field: "recurrenceDisposition",
						message: `Closing project ${existing.id} with ${activeRuleIndices.length} active recurrence rules requires recurrenceDisposition.`,
					});
				}

				// Apply recurrenceDisposition BEFORE closing child tasks so ending a series won't spawn a new open task inside a closed project.
				const detachedRuleIds = new Set<RecurrenceRuleId>();
				for (const ruleIdx of activeRuleIndices) {
					const rule = nextRules[ruleIdx];
					if (rule === undefined) {
						continue;
					}
					if (cmd.recurrenceDisposition === "end_series") {
						const endedRule: RecurrenceRule = {
							...rule,
							active: false,
							version: rule.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextRules[ruleIdx] = endedRule;
						changedRules.push(endedRule);
						events.push({
							entityType: "recurrence_rule",
							entityId: endedRule.id,
							eventType: "RecurrenceSeriesEnded",
							payload: { projectId: existing.id },
							occurredAt: clock.nowUtc,
						});
					} else {
						detachedRuleIds.add(rule.id);
						const detachedRule: RecurrenceRule = {
							...rule,
							projectId: null,
							areaId: existing.areaId,
							version: rule.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextRules[ruleIdx] = detachedRule;
						changedRules.push(detachedRule);
						events.push({
							entityType: "recurrence_rule",
							entityId: detachedRule.id,
							eventType: "RecurrenceRuleDetached",
							payload: { fromProjectId: existing.id },
							occurredAt: clock.nowUtc,
						});
					}
				}

				for (const taskIdx of openChildIndices) {
					const child = nextTasks[taskIdx];
					if (child === undefined) {
						continue;
					}
					if (cmd.childDisposition === "detach") {
						const detached: Task = {
							...child,
							projectId: null,
							areaId: existing.areaId,
							waitingProjectHoldPaused: false,
							version: child.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextTasks[taskIdx] = detached;
						recordChangedTask(changedTasks, detached);
						events.push({
							entityType: "task",
							entityId: detached.id,
							eventType: "TaskDetachedFromProject",
							payload: { fromProjectId: existing.id },
							occurredAt: clock.nowUtc,
						});
					} else if (cmd.childDisposition === "complete_remaining") {
						const completedChild: Task = {
							...child,
							lifecycle: { status: "Done", completedAt: clock.nowUtc },
							waitingProjectHoldPaused: false,
							version: child.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextTasks[taskIdx] = completedChild;
						recordChangedTask(changedTasks, completedChild);
						events.push({
							entityType: "task",
							entityId: completedChild.id,
							eventType: "TaskTransitioned",
							payload: { from: child.lifecycle.status, to: "Done", reason: "project_disposition" },
							occurredAt: clock.nowUtc,
						});
						if (
							completedChild.recurrenceRuleId !== null &&
							detachedRuleIds.has(completedChild.recurrenceRuleId)
						) {
							const advRes = advanceRecurringSeries(
								nextTasks,
								nextRules,
								completedChild,
								"Done",
								clock,
								undefined,
								changedTasks,
								changedRules,
								events,
							);
							if (!advRes.ok) {
								return advRes;
							}
						}
					} else {
						const droppedChild: Task = {
							...child,
							lifecycle: {
								status: "Dropped",
								droppedAt: clock.nowUtc,
								dropReason: "cancelled",
							},
							waitingProjectHoldPaused: false,
							version: child.version + 1,
							updatedAt: clock.nowUtc,
						};
						nextTasks[taskIdx] = droppedChild;
						recordChangedTask(changedTasks, droppedChild);
						events.push({
							entityType: "task",
							entityId: droppedChild.id,
							eventType: "TaskTransitioned",
							payload: {
								from: child.lifecycle.status,
								to: "Dropped",
								reason: "project_disposition",
							},
							occurredAt: clock.nowUtc,
						});
					}
				}
			}

			const updatedProject: Project = {
				...existing,
				status: cmd.targetStatus,
				completedAt:
					cmd.targetStatus === "Completed"
						? clock.nowUtc
						: cmd.targetStatus === "Active"
							? null
							: existing.completedAt,
				droppedAt:
					cmd.targetStatus === "Dropped"
						? clock.nowUtc
						: cmd.targetStatus === "Active"
							? null
							: existing.droppedAt,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			nextProjects[idx] = updatedProject;
			events.push({
				entityType: "project",
				entityId: updatedProject.id,
				eventType: "ProjectTransitioned",
				payload: { from: existing.status, to: cmd.targetStatus },
				occurredAt: clock.nowUtc,
			});

			return ok({
				snapshot: {
					...snapshot,
					projects: nextProjects,
					tasks: nextTasks,
					recurrenceRules: nextRules,
				},
				events,
				changedTasks,
				changedProjects: [updatedProject],
				changedAreas: [],
				changedRecurrenceRules: changedRules,
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "SoftDeleteProject": {
			const idx = snapshot.projects.findIndex((p) => p.id === cmd.projectId);
			const existing = idx !== -1 ? snapshot.projects[idx] : undefined;
			if (existing === undefined || existing.conflictOf !== null) {
				return err({ code: "NOT_FOUND", message: `Project ${cmd.projectId} not found.` });
			}
			if (existing.deletedAt !== null) {
				return ok(emptyBundle(snapshot));
			}

			const events: DomainEventDraft[] = [];
			const changedTasks: Task[] = [];
			const changedRules: RecurrenceRule[] = [];
			const nextTasks = snapshot.tasks.slice();
			const nextRules = snapshot.recurrenceRules.slice();
			const nextProjects = snapshot.projects.slice();

			for (let i = 0; i < nextRules.length; i += 1) {
				const rule = nextRules[i];
				if (
					rule !== undefined &&
					rule.projectId === existing.id &&
					rule.deletedAt === null &&
					rule.conflictOf === null
				) {
					const deletedRule: RecurrenceRule = {
						...rule,
						deletedAt: clock.nowUtc,
						deletedByProjectId: existing.id,
						version: rule.version + 1,
						updatedAt: clock.nowUtc,
					};
					nextRules[i] = deletedRule;
					changedRules.push(deletedRule);
					events.push({
						entityType: "recurrence_rule",
						entityId: deletedRule.id,
						eventType: "RecurrenceRuleSoftDeleted",
						payload: { cascadeByProjectId: existing.id },
						occurredAt: clock.nowUtc,
					});
				}
			}

			const deletedTaskIds: TaskId[] = [];
			for (let i = 0; i < nextTasks.length; i += 1) {
				const task = nextTasks[i];
				if (
					task !== undefined &&
					task.projectId === existing.id &&
					task.deletedAt === null &&
					task.conflictOf === null
				) {
					const deletedTask: Task = {
						...task,
						deletedAt: clock.nowUtc,
						deletedByProjectId: existing.id,
						version: task.version + 1,
						updatedAt: clock.nowUtc,
					};
					nextTasks[i] = deletedTask;
					recordChangedTask(changedTasks, deletedTask);
					deletedTaskIds.push(deletedTask.id);
					events.push({
						entityType: "task",
						entityId: deletedTask.id,
						eventType: "TaskSoftDeleted",
						payload: { cascadeByProjectId: existing.id },
						occurredAt: clock.nowUtc,
					});
				}
			}

			for (const taskId of deletedTaskIds) {
				demoteInProgressDownstreams(
					nextTasks,
					snapshot.dependencies,
					taskId,
					clock,
					changedTasks,
					events,
					"upstream_soft_deleted",
				);
			}

			const deletedProj: Project = {
				...existing,
				deletedAt: clock.nowUtc,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			nextProjects[idx] = deletedProj;
			events.push({
				entityType: "project",
				entityId: deletedProj.id,
				eventType: "ProjectSoftDeleted",
				payload: {
					cascadeTasks: deletedTaskIds.length,
					cascadeRules: changedRules.length,
				},
				occurredAt: clock.nowUtc,
			});

			return ok({
				snapshot: {
					...snapshot,
					projects: nextProjects,
					recurrenceRules: nextRules,
					tasks: nextTasks,
				},
				events,
				changedTasks,
				changedProjects: [deletedProj],
				changedAreas: [],
				changedRecurrenceRules: changedRules,
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "RestoreProject": {
			const idx = snapshot.projects.findIndex((p) => p.id === cmd.projectId);
			const existing = idx !== -1 ? snapshot.projects[idx] : undefined;
			if (existing === undefined || existing.conflictOf !== null) {
				return err({ code: "NOT_FOUND", message: `Project ${cmd.projectId} not found.` });
			}
			if (existing.deletedAt === null) {
				return ok(emptyBundle(snapshot));
			}

			let effectiveAreaId = existing.areaId;
			if (effectiveAreaId !== null && !validateAreaExists(snapshot, effectiveAreaId).ok) {
				effectiveAreaId = null;
			}

			const restored: Project = {
				...existing,
				status: "Active",
				areaId: effectiveAreaId,
				completedAt: null,
				droppedAt: null,
				deletedAt: null,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			const nextProjects = snapshot.projects.slice();
			nextProjects[idx] = restored;

			const nextRules = snapshot.recurrenceRules.slice();
			const nextTasks = snapshot.tasks.slice();
			const changedRules: RecurrenceRule[] = [];
			const changedTasks: Task[] = [];
			const events: DomainEventDraft[] = [
				{
					entityType: "project",
					entityId: restored.id,
					eventType: "ProjectRestored",
					payload: {},
					occurredAt: clock.nowUtc,
				},
			];

			for (let i = 0; i < nextRules.length; i += 1) {
				const rule = nextRules[i];
				if (
					rule !== undefined &&
					rule.conflictOf === null &&
					rule.deletedAt !== null &&
					rule.projectId === restored.id &&
					rule.deletedByProjectId === restored.id
				) {
					const restoredRule: RecurrenceRule = {
						...rule,
						areaId: null,
						deletedAt: null,
						deletedByProjectId: null,
						version: rule.version + 1,
						updatedAt: clock.nowUtc,
					};
					nextRules[i] = restoredRule;
					changedRules.push(restoredRule);
					events.push({
						entityType: "recurrence_rule",
						entityId: restoredRule.id,
						eventType: "RecurrenceRuleRestored",
						payload: { cascadeByProjectId: restored.id },
						occurredAt: clock.nowUtc,
					});
				}
			}

			// First pass: restore non-InProgress and check INV-07 against already-live tasks.
			const restoredTaskIndices: number[] = [];
			for (let i = 0; i < nextTasks.length; i += 1) {
				const task = nextTasks[i];
				if (
					task !== undefined &&
					task.conflictOf === null &&
					task.deletedAt !== null &&
					task.projectId === restored.id &&
					task.deletedByProjectId === restored.id
				) {
					let nextLifecycle = task.lifecycle;
					if (
						task.recurrenceRuleId !== null &&
						isOpenLifecycleStatus(nextLifecycle.status) &&
						findOtherOpenRecurringTaskIndex(nextTasks, task.recurrenceRuleId, task.id) !== -1
					) {
						nextLifecycle = {
							status: "Dropped",
							droppedAt: clock.nowUtc,
							dropReason: "superseded",
						};
					}
					const nextOpen = isOpenLifecycleStatus(nextLifecycle.status);
					const restoredTask: Task = {
						...task,
						areaId: null,
						lifecycle: nextLifecycle,
						waitingProjectHoldPaused: false,
						deletedAt: null,
						deletedByProjectId: null,
						alertEpoch: nextOpen ? task.alertEpoch + 1 : task.alertEpoch,
						version: task.version + 1,
						updatedAt: clock.nowUtc,
					};
					nextTasks[i] = restoredTask;
					restoredTaskIndices.push(i);
				}
			}

			// Second pass: validate InProgress readiness and external downstreams against full restored snapshot.
			const restoredSnapshot: DomainSnapshot = {
				...snapshot,
				projects: nextProjects,
				recurrenceRules: nextRules,
				tasks: nextTasks,
			};
			for (const taskIdx of restoredTaskIndices) {
				let task = nextTasks[taskIdx]!;
				if (task.lifecycle.status === "InProgress") {
					const upstreams = collectUpstreams(restoredSnapshot, task.id);
					const avail = evaluateActiveAvailability(task, restored, upstreams, clock.localDate);
					if (avail !== "Ready") {
						task = {
							...task,
							lifecycle: { status: "Active" },
						};
						nextTasks[taskIdx] = task;
						events.push({
							entityType: "task",
							entityId: task.id,
							eventType: "TaskDemotedToActive",
							payload: { reason: "restored_project_not_ready" },
							occurredAt: clock.nowUtc,
						});
					}
				}
				recordChangedTask(changedTasks, task);
				events.push({
					entityType: "task",
					entityId: task.id,
					eventType: "TaskRestored",
					payload: { cascadeByProjectId: restored.id },
					occurredAt: clock.nowUtc,
				});
				if (isOpenLifecycleStatus(task.lifecycle.status)) {
					demoteInProgressDownstreams(
						nextTasks,
						snapshot.dependencies,
						task.id,
						clock,
						changedTasks,
						events,
						"open_upstream_restored",
					);
				}
			}

			return ok({
				snapshot: {
					...snapshot,
					projects: nextProjects,
					recurrenceRules: nextRules,
					tasks: nextTasks,
				},
				events,
				changedTasks,
				changedProjects: [restored],
				changedAreas: [],
				changedRecurrenceRules: changedRules,
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "HardDeleteProject": {
			const idx = snapshot.projects.findIndex((p) => p.id === cmd.projectId);
			const existing = idx !== -1 ? snapshot.projects[idx] : undefined;
			if (existing === undefined || existing.conflictOf !== null) {
				return err({ code: "NOT_FOUND", message: `Project ${cmd.projectId} not found.` });
			}
			if (existing.deletedAt === null) {
				return err({
					code: "ILLEGAL_TRANSITION",
					message: "Only soft-deleted projects in Trash can be permanently deleted.",
				});
			}

			const nextProjects = snapshot.projects.filter(
				(p) => p.id !== existing.id && p.conflictOf !== existing.id,
			);
			const changedRules: RecurrenceRule[] = [];
			const nextRules: RecurrenceRule[] = [];
			const purgedRuleIds = new Set<RecurrenceRuleId>();
			for (const r of snapshot.recurrenceRules) {
				if (r.projectId === existing.id) {
					if (r.deletedAt !== null) {
						purgedRuleIds.add(r.id);
						continue;
					}
					const detachedRule: RecurrenceRule = {
						...r,
						projectId: null,
						areaId: r.areaId ?? existing.areaId,
						version: r.version + 1,
						updatedAt: clock.nowUtc,
					};
					nextRules.push(detachedRule);
					changedRules.push(detachedRule);
					continue;
				}
				nextRules.push(r);
			}

			const changedTasks: Task[] = [];
			const nextTasks: Task[] = [];
			const purgedTaskIds = new Set<TaskId>();
			for (const t of snapshot.tasks) {
				const purgeForRule = t.recurrenceRuleId !== null && purgedRuleIds.has(t.recurrenceRuleId);
				if ((t.projectId === existing.id && t.deletedAt !== null) || (purgeForRule && (t.deletedAt !== null || t.lifecycle.status === "Skipped"))) {
					purgedTaskIds.add(t.id);
					continue;
				}
				if (t.projectId === existing.id || purgeForRule) {
					const detachedTask: Task = {
						...t,
						projectId: t.projectId === existing.id ? null : t.projectId,
						areaId:
							t.projectId === existing.id
								? (t.areaId ?? existing.areaId)
								: t.areaId,
						recurrenceRuleId: purgeForRule ? null : t.recurrenceRuleId,
						occurrenceIndex: purgeForRule ? null : t.occurrenceIndex,
						waitingProjectHoldPaused:
							t.projectId === existing.id ? false : t.waitingProjectHoldPaused,
						deletedByProjectId:
							t.deletedByProjectId === existing.id ? null : t.deletedByProjectId,
						version: t.version + 1,
						updatedAt: clock.nowUtc,
					};
					nextTasks.push(detachedTask);
					changedTasks.push(detachedTask);
					continue;
				}
				nextTasks.push(t);
			}

			const removedDependencies = snapshot.dependencies.filter(
				(d) => purgedTaskIds.has(d.upstreamTaskId) || purgedTaskIds.has(d.downstreamTaskId),
			);
			const nextDeps = snapshot.dependencies.filter(
				(d) => !purgedTaskIds.has(d.upstreamTaskId) && !purgedTaskIds.has(d.downstreamTaskId),
			);

			return ok({
				snapshot: {
					...snapshot,
					projects: nextProjects,
					recurrenceRules: nextRules,
					tasks: nextTasks,
					dependencies: nextDeps,
				},
				events: [
					{
						entityType: "project",
						entityId: existing.id,
						eventType: "ProjectHardDeleted",
						payload: {},
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks,
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: changedRules,
				addedDependencies: [],
				removedDependencies,
				hardDeletedProjectIds: [existing.id],
				settingsChanged: false,
			});
		}
	}
}

export function applyAreaCommand(
	snapshot: DomainSnapshot,
	cmd: AreaCommand,
	clock: ClockContext,
): Result<MutationBundle, DomainError> {
	switch (cmd.kind) {
		case "CreateArea": {
			const name = cmd.name.trim();
			if (name.length === 0) {
				return err({ code: "INVALID_INPUT", field: "name", message: "Area name cannot be empty." });
			}
			if (findArea(snapshot, cmd.id) !== undefined) {
				return err({ code: "CONFLICT", field: "id", message: `Area ${cmd.id} already exists.` });
			}
			const created: Area = {
				id: cmd.id,
				name,
				description: cmd.description ?? "",
				version: 1,
				conflictOf: null,
				deletedAt: null,
				createdAt: clock.nowUtc,
				updatedAt: clock.nowUtc,
			};
			const nextAreas = snapshot.areas.slice();
			nextAreas.push(created);
			return ok({
				snapshot: { ...snapshot, areas: nextAreas },
				events: [
					{
						entityType: "area",
						entityId: created.id,
						eventType: "AreaCreated",
						payload: { name: created.name },
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [],
				changedProjects: [],
				changedAreas: [created],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "UpdateArea": {
			const idx = snapshot.areas.findIndex((a) => a.id === cmd.areaId);
			const existing = idx !== -1 ? snapshot.areas[idx] : undefined;
			if (existing === undefined || existing.deletedAt !== null || existing.conflictOf !== null) {
				return err({ code: "NOT_FOUND", message: `Area ${cmd.areaId} not found.` });
			}
			const name = cmd.name !== undefined ? cmd.name.trim() : existing.name;
			if (name.length === 0) {
				return err({ code: "INVALID_INPUT", field: "name", message: "Area name cannot be empty." });
			}
			const updated: Area = {
				...existing,
				name,
				description: cmd.description !== undefined ? cmd.description : existing.description,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			const nextAreas = snapshot.areas.slice();
			nextAreas[idx] = updated;
			return ok({
				snapshot: { ...snapshot, areas: nextAreas },
				events: [
					{
						entityType: "area",
						entityId: updated.id,
						eventType: "AreaUpdated",
						payload: { name: updated.name },
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [],
				changedProjects: [],
				changedAreas: [updated],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "SoftDeleteArea": {
			const idx = snapshot.areas.findIndex((a) => a.id === cmd.areaId);
			const existing = idx !== -1 ? snapshot.areas[idx] : undefined;
			if (existing === undefined || existing.conflictOf !== null) {
				return err({ code: "NOT_FOUND", message: `Area ${cmd.areaId} not found.` });
			}
			if (existing.deletedAt !== null) {
				return ok(emptyBundle(snapshot));
			}

			const deletedArea: Area = {
				...existing,
				deletedAt: clock.nowUtc,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			const nextAreas = snapshot.areas.slice();
			nextAreas[idx] = deletedArea;

			const nextTasks = snapshot.tasks.slice();
			const changedTasks: Task[] = [];
			for (let i = 0; i < nextTasks.length; i += 1) {
				const t = nextTasks[i];
				if (t !== undefined && t.deletedAt === null && t.areaId === existing.id) {
					const cleared: Task = {
						...t,
						areaId: null,
						version: t.version + 1,
						updatedAt: clock.nowUtc,
					};
					nextTasks[i] = cleared;
					changedTasks.push(cleared);
				}
			}

			const nextProjects = snapshot.projects.slice();
			const changedProjects: Project[] = [];
			for (let i = 0; i < nextProjects.length; i += 1) {
				const p = nextProjects[i];
				if (p !== undefined && p.deletedAt === null && p.areaId === existing.id) {
					const cleared: Project = {
						...p,
						areaId: null,
						version: p.version + 1,
						updatedAt: clock.nowUtc,
					};
					nextProjects[i] = cleared;
					changedProjects.push(cleared);
				}
			}

			const nextRules = snapshot.recurrenceRules.slice();
			const changedRules: RecurrenceRule[] = [];
			for (let i = 0; i < nextRules.length; i += 1) {
				const r = nextRules[i];
				if (r !== undefined && r.deletedAt === null && r.areaId === existing.id) {
					const cleared: RecurrenceRule = {
						...r,
						areaId: null,
						version: r.version + 1,
						updatedAt: clock.nowUtc,
					};
					nextRules[i] = cleared;
					changedRules.push(cleared);
				}
			}

			const settingsChanged = snapshot.settings.activeAreaId === existing.id;
			const nextSettings: UserSettings = settingsChanged
				? { ...snapshot.settings, activeAreaId: null }
				: snapshot.settings;

			return ok({
				snapshot: {
					...snapshot,
					areas: nextAreas,
					tasks: nextTasks,
					projects: nextProjects,
					recurrenceRules: nextRules,
					settings: nextSettings,
				},
				events: [
					{
						entityType: "area",
						entityId: deletedArea.id,
						eventType: "AreaSoftDeleted",
						payload: {
							clearedActiveAreaId: settingsChanged,
							clearedTaskCount: changedTasks.length,
							clearedProjectCount: changedProjects.length,
						},
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks,
				changedProjects,
				changedAreas: [deletedArea],
				changedRecurrenceRules: changedRules,
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged,
			});
		}
	}
}

export function applySettingsCommand(
	snapshot: DomainSnapshot,
	cmd: SettingsCommand,
	clock: ClockContext,
): Result<MutationBundle, DomainError> {
	if (cmd.activeAreaId !== undefined && cmd.activeAreaId !== null) {
		const areaCheck = validateAreaExists(snapshot, cmd.activeAreaId);
		if (!areaCheck.ok) {
			return areaCheck;
		}
	}

	const nextSettings: UserSettings = {
		singletonId: 1,
		activeAreaId:
			cmd.activeAreaId !== undefined ? cmd.activeAreaId : snapshot.settings.activeAreaId,
		vacationMode:
			cmd.vacationMode !== undefined ? cmd.vacationMode : snapshot.settings.vacationMode,
		todayWipCap: cmd.todayWipCap !== undefined ? cmd.todayWipCap : snapshot.settings.todayWipCap,
		lookaheadHorizonDays:
			cmd.lookaheadHorizonDays !== undefined
				? cmd.lookaheadHorizonDays
				: snapshot.settings.lookaheadHorizonDays,
		inProgressAgingDays:
			cmd.inProgressAgingDays !== undefined
				? cmd.inProgressAgingDays
				: snapshot.settings.inProgressAgingDays,
		waitingAgingDays:
			cmd.waitingAgingDays !== undefined
				? cmd.waitingAgingDays
				: snapshot.settings.waitingAgingDays,
		somedayReviewDays:
			cmd.somedayReviewDays !== undefined
				? cmd.somedayReviewDays
				: snapshot.settings.somedayReviewDays,
		nudgeWindowStart:
			cmd.nudgeWindowStart !== undefined
				? cmd.nudgeWindowStart
				: snapshot.settings.nudgeWindowStart,
		nudgeWindowEnd:
			cmd.nudgeWindowEnd !== undefined ? cmd.nudgeWindowEnd : snapshot.settings.nudgeWindowEnd,
		defaultAlertLevel:
			cmd.defaultAlertLevel !== undefined
				? cmd.defaultAlertLevel
				: snapshot.settings.defaultAlertLevel,
		alertTickIntervalMs:
			cmd.alertTickIntervalMs !== undefined
				? cmd.alertTickIntervalMs
				: snapshot.settings.alertTickIntervalMs,
	};

	if (!Number.isInteger(nextSettings.todayWipCap) || nextSettings.todayWipCap < 1) {
		return err({ code: "INVALID_INPUT", field: "todayWipCap", message: "todayWipCap must be >= 1." });
	}
	if (
		!Number.isInteger(nextSettings.lookaheadHorizonDays) ||
		nextSettings.lookaheadHorizonDays < 1
	) {
		return err({
			code: "INVALID_INPUT",
			field: "lookaheadHorizonDays",
			message: "lookaheadHorizonDays must be >= 1.",
		});
	}
	if (
		!Number.isInteger(nextSettings.inProgressAgingDays) ||
		nextSettings.inProgressAgingDays < 1
	) {
		return err({
			code: "INVALID_INPUT",
			field: "inProgressAgingDays",
			message: "inProgressAgingDays must be >= 1.",
		});
	}
	if (!Number.isInteger(nextSettings.waitingAgingDays) || nextSettings.waitingAgingDays < 1) {
		return err({
			code: "INVALID_INPUT",
			field: "waitingAgingDays",
			message: "waitingAgingDays must be >= 1.",
		});
	}
	if (!Number.isInteger(nextSettings.somedayReviewDays) || nextSettings.somedayReviewDays < 1) {
		return err({
			code: "INVALID_INPUT",
			field: "somedayReviewDays",
			message: "somedayReviewDays must be >= 1.",
		});
	}
	if (!Number.isInteger(nextSettings.alertTickIntervalMs) || nextSettings.alertTickIntervalMs < 100) {
		return err({
			code: "INVALID_INPUT",
			field: "alertTickIntervalMs",
			message: "alertTickIntervalMs must be >= 100.",
		});
	}

	return ok({
		snapshot: { ...snapshot, settings: nextSettings },
		events: [
			{
				entityType: "settings",
				entityId: "1",
				eventType: "SettingsUpdated",
				payload: { activeAreaId: nextSettings.activeAreaId, vacationMode: nextSettings.vacationMode },
				occurredAt: clock.nowUtc,
			},
		],
		changedTasks: [],
		changedProjects: [],
		changedAreas: [],
		changedRecurrenceRules: [],
		addedDependencies: [],
		removedDependencies: [],
		settingsChanged: true,
	});
}

export function applyRecurrenceCommand(
	snapshot: DomainSnapshot,
	cmd: RecurrenceCommand,
	clock: ClockContext,
): Result<MutationBundle, DomainError> {
	switch (cmd.kind) {
		case "UpdateRecurrenceRule": {
			const idx = snapshot.recurrenceRules.findIndex((r) => r.id === cmd.ruleId);
			const existing = idx !== -1 ? snapshot.recurrenceRules[idx] : undefined;
			if (
				existing === undefined ||
				existing.deletedAt !== null ||
				existing.conflictOf !== null
			) {
				return err({
					code: "NOT_FOUND",
					field: "ruleId",
					message: `RecurrenceRule ${cmd.ruleId} not found.`,
				});
			}
			if (
				cmd.title === undefined &&
				cmd.notes === undefined &&
				cmd.mode === undefined &&
				cmd.anchorField === undefined &&
				cmd.anchorDate === undefined &&
				cmd.every === undefined &&
				cmd.unit === undefined &&
				cmd.projectId === undefined &&
				cmd.areaId === undefined &&
				cmd.priority === undefined &&
				cmd.alertLevel === undefined &&
				cmd.active === undefined
			) {
				return ok(emptyBundle(snapshot));
			}

			let nextTitle = existing.title;
			if (cmd.title !== undefined) {
				const titleRes = validateTitle(cmd.title, "title");
				if (!titleRes.ok) {
					return titleRes;
				}
				nextTitle = titleRes.value;
			}
			if (cmd.notes !== undefined && typeof cmd.notes !== "string") {
				return err({
					code: "INVALID_INPUT",
					field: "notes",
					message: "Recurrence notes must be a string.",
				});
			}
			if (
				cmd.mode !== undefined &&
				cmd.mode !== "StrictCalendar" &&
				cmd.mode !== "CatchUpCalendar" &&
				cmd.mode !== "FromCompletion"
			) {
				return err({
					code: "INVALID_INPUT",
					field: "mode",
					message: "Invalid recurrence mode.",
				});
			}
			if (
				cmd.anchorField !== undefined &&
				cmd.anchorField !== "scheduled" &&
				cmd.anchorField !== "hardDeadline" &&
				cmd.anchorField !== "deferUntil"
			) {
				return err({
					code: "INVALID_INPUT",
					field: "anchorField",
					message: "Invalid recurrence anchorField.",
				});
			}
			if (cmd.anchorDate !== undefined && !isPlainDate(cmd.anchorDate)) {
				return err({
					code: "INVALID_DATE",
					field: "anchorDate",
					message: "PlainDate must be a valid calendar date in YYYY-MM-DD format.",
				});
			}
			if (cmd.every !== undefined && (!Number.isInteger(cmd.every) || cmd.every < 1)) {
				return err({
					code: "INVALID_INPUT",
					field: "every",
					message: "every must be an integer >= 1.",
				});
			}
			if (
				cmd.unit !== undefined &&
				cmd.unit !== "day" &&
				cmd.unit !== "week" &&
				cmd.unit !== "month" &&
				cmd.unit !== "year"
			) {
				return err({
					code: "INVALID_INPUT",
					field: "unit",
					message: "Invalid recurrence unit.",
				});
			}
			if (
				cmd.priority !== undefined &&
				cmd.priority !== "P1" &&
				cmd.priority !== "P2" &&
				cmd.priority !== "P3"
			) {
				return err({
					code: "INVALID_INPUT",
					field: "priority",
					message: "Invalid recurrence priority.",
				});
			}
			const alertErr = validateAlertLevel(cmd.alertLevel);
			if (alertErr !== null) {
				return err(alertErr);
			}
			if (cmd.active !== undefined && typeof cmd.active !== "boolean") {
				return err({
					code: "INVALID_INPUT",
					field: "active",
					message: "active must be a boolean.",
				});
			}

			let nextProjectId: ProjectId | null = existing.projectId;
			let attachedProject: Project | null = null;
			if (cmd.projectId !== undefined) {
				const projCheck = validateProjectForTaskAttachment(snapshot, cmd.projectId);
				if (!projCheck.ok) {
					return projCheck;
				}
				nextProjectId = cmd.projectId;
				attachedProject = projCheck.value;
			} else if (nextProjectId !== null) {
				if (cmd.active === true) {
					const projCheck = validateProjectForTaskAttachment(snapshot, nextProjectId);
					if (!projCheck.ok) {
						return projCheck;
					}
					attachedProject = projCheck.value;
				} else {
					attachedProject = findProject(snapshot, nextProjectId) ?? null;
				}
			}

			// INV-01: areaId is forced null whenever projectId is non-null (mirrors UpdateTask).
			let nextAreaId: AreaId | null;
			if (nextProjectId !== null) {
				nextAreaId = null;
			} else if (cmd.areaId !== undefined) {
				const areaCheck = validateAreaExists(snapshot, cmd.areaId);
				if (!areaCheck.ok) {
					return areaCheck;
				}
				nextAreaId = cmd.areaId;
			} else {
				nextAreaId = existing.areaId;
			}

			const nextAlertLevel =
				cmd.alertLevel !== undefined
					? cmd.alertLevel
					: cmd.projectId !== undefined && nextProjectId !== null && attachedProject !== null
						? attachedProject.alertLevel
						: existing.alertLevel;

			const updated: RecurrenceRule = {
				...existing,
				title: nextTitle,
				notes: cmd.notes !== undefined ? cmd.notes : existing.notes,
				mode: cmd.mode !== undefined ? cmd.mode : existing.mode,
				anchorField: cmd.anchorField !== undefined ? cmd.anchorField : existing.anchorField,
				anchorDate: cmd.anchorDate !== undefined ? cmd.anchorDate : existing.anchorDate,
				every: cmd.every !== undefined ? cmd.every : existing.every,
				unit: cmd.unit !== undefined ? cmd.unit : existing.unit,
				projectId: nextProjectId,
				areaId: nextAreaId,
				priority: cmd.priority !== undefined ? cmd.priority : existing.priority,
				alertLevel: nextAlertLevel,
				active: cmd.active !== undefined ? cmd.active : existing.active,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			const nextRules = snapshot.recurrenceRules.slice();
			nextRules[idx] = updated;

			const nextTasks = snapshot.tasks.slice();
			const changedTasks: Task[] = [];
			const events: DomainEventDraft[] = [
				{
					entityType: "recurrence_rule",
					entityId: updated.id,
					eventType: "RecurrenceRuleUpdated",
					payload: { active: updated.active },
					occurredAt: clock.nowUtc,
				},
			];

			const shouldSyncTaskFields =
				cmd.title !== undefined ||
				cmd.notes !== undefined ||
				cmd.anchorField !== undefined ||
				cmd.anchorDate !== undefined ||
				cmd.projectId !== undefined ||
				cmd.areaId !== undefined ||
				cmd.priority !== undefined ||
				cmd.alertLevel !== undefined;

			if (shouldSyncTaskFields) {
				const syncAnchor = cmd.anchorField !== undefined || cmd.anchorDate !== undefined;
				for (let ti = 0; ti < nextTasks.length; ti += 1) {
					const t = nextTasks[ti];
					if (
						t === undefined ||
						t.recurrenceRuleId !== existing.id ||
						t.deletedAt !== null ||
						t.conflictOf !== null ||
						!isOpenLifecycleStatus(t.lifecycle.status)
					) {
						continue;
					}

					let nextScheduled = t.scheduled;
					let nextHardDeadline = t.hardDeadline;
					let nextDeferUntil = t.deferUntil;
					if (syncAnchor) {
						if (updated.anchorField === "scheduled") {
							nextScheduled = updated.anchorDate;
							if (existing.anchorField === "hardDeadline") nextHardDeadline = null;
							if (existing.anchorField === "deferUntil") nextDeferUntil = null;
						} else if (updated.anchorField === "hardDeadline") {
							if (t.hardDeadline !== null && t.hardDeadline.kind === "instant") {
								const localParts = utcToLocalDateTimeInTz(
									t.hardDeadline.utc,
									t.hardDeadline.originTz,
								);
								nextHardDeadline = {
									kind: "instant",
									utc: resolveLocalDateTimeInTz(
										updated.anchorDate,
										localParts.timeHMS,
										t.hardDeadline.originTz,
									),
									originTz: t.hardDeadline.originTz,
								};
							} else if (updated.deadlineSpec?.kind === "instant") {
								nextHardDeadline = {
									kind: "instant",
									utc: resolveLocalDateTimeInTz(
										updated.anchorDate,
										updated.deadlineSpec.localTimeHMS,
										updated.deadlineSpec.originTz,
									),
									originTz: updated.deadlineSpec.originTz,
								};
							} else {
								const tz =
									(t.hardDeadline?.kind === "date" ? t.hardDeadline.tz : updated.anchorTz) ??
									clock.tz;
								nextHardDeadline = { kind: "date", date: updated.anchorDate, tz };
							}
							if (existing.anchorField === "scheduled") nextScheduled = null;
							if (existing.anchorField === "deferUntil") nextDeferUntil = null;
						} else if (updated.anchorField === "deferUntil") {
							nextDeferUntil = updated.anchorDate;
							if (existing.anchorField === "scheduled") nextScheduled = null;
							if (existing.anchorField === "hardDeadline") nextHardDeadline = null;
						}
					}

					const anchorDatesChanged =
						nextScheduled !== t.scheduled ||
						!deadlinesEqual(t.hardDeadline, nextHardDeadline) ||
						nextDeferUntil !== t.deferUntil;

					let nextTaskLifecycle = t.lifecycle;
					let nextWaitingPaused = t.waitingProjectHoldPaused;
					if (
						nextTaskLifecycle.status === "InProgress" &&
						updated.projectId !== null &&
						attachedProject?.status === "OnHold"
					) {
						nextTaskLifecycle = { status: "Active" };
						events.push({
							entityType: "task",
							entityId: t.id,
							eventType: "TaskDemotedToActive",
							payload: { reason: "recurrence_moved_to_onhold_project" },
							occurredAt: clock.nowUtc,
						});
					} else if (nextTaskLifecycle.status === "Waiting") {
						nextWaitingPaused = updated.projectId !== null && attachedProject?.status === "OnHold";
					}

					const syncedTask: Task = {
						...t,
						title: updated.title,
						notes: updated.notes,
						projectId: updated.projectId,
						areaId: updated.projectId !== null ? null : updated.areaId,
						priority: updated.priority,
						alertLevel: updated.alertLevel,
						scheduled: nextScheduled,
						hardDeadline: nextHardDeadline,
						deferUntil: nextDeferUntil,
						alertEpoch: anchorDatesChanged ? t.alertEpoch + 1 : t.alertEpoch,
						lifecycle: nextTaskLifecycle,
						waitingProjectHoldPaused: nextWaitingPaused,
						version: t.version + 1,
						updatedAt: clock.nowUtc,
					};
					nextTasks[ti] = syncedTask;
					recordChangedTask(changedTasks, syncedTask);
					events.push({
						entityType: "task",
						entityId: syncedTask.id,
						eventType: "TaskUpdated",
						payload: { syncedFromRecurrenceRuleId: updated.id },
						occurredAt: clock.nowUtc,
					});
				}
			}

			return ok({
				snapshot: { ...snapshot, recurrenceRules: nextRules, tasks: nextTasks },
				events,
				changedTasks,
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [updated],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "SoftDeleteRecurrenceRule": {
			const idx = snapshot.recurrenceRules.findIndex((r) => r.id === cmd.ruleId);
			const existing = idx !== -1 ? snapshot.recurrenceRules[idx] : undefined;
			if (existing === undefined || existing.conflictOf !== null) {
				return err({
					code: "NOT_FOUND",
					field: "ruleId",
					message: `RecurrenceRule ${cmd.ruleId} not found.`,
				});
			}
			if (existing.deletedAt !== null) {
				return ok(emptyBundle(snapshot));
			}
			const deletedRule: RecurrenceRule = {
				...existing,
				active: false,
				deletedAt: clock.nowUtc,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			const nextRules = snapshot.recurrenceRules.slice();
			nextRules[idx] = deletedRule;
			return ok({
				snapshot: { ...snapshot, recurrenceRules: nextRules },
				events: [
					{
						entityType: "recurrence_rule",
						entityId: deletedRule.id,
						eventType: "RecurrenceRuleSoftDeleted",
						payload: {},
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [],
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [deletedRule],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "RestoreRecurrenceRule": {
			const idx = snapshot.recurrenceRules.findIndex((r) => r.id === cmd.ruleId);
			const existing = idx !== -1 ? snapshot.recurrenceRules[idx] : undefined;
			if (existing === undefined || existing.conflictOf !== null) {
				return err({
					code: "NOT_FOUND",
					field: "ruleId",
					message: `RecurrenceRule ${cmd.ruleId} not found.`,
				});
			}
			if (existing.deletedAt === null) {
				return ok(emptyBundle(snapshot));
			}

			let effectiveProjectId = existing.projectId;
			let effectiveProject: Project | null = null;
			if (effectiveProjectId !== null) {
				const projCheck = validateProjectForTaskAttachment(snapshot, effectiveProjectId);
				if (projCheck.ok) {
					effectiveProject = projCheck.value;
				} else {
					effectiveProjectId = null;
				}
			}

			// INV-01: areaId is forced null whenever projectId is non-null; otherwise validate existing areaId.
			let effectiveAreaId: AreaId | null = effectiveProjectId !== null ? null : existing.areaId;
			if (effectiveAreaId !== null && !validateAreaExists(snapshot, effectiveAreaId).ok) {
				effectiveAreaId = null;
			}

			const restored: RecurrenceRule = {
				...existing,
				projectId: effectiveProjectId,
				areaId: effectiveAreaId,
				alertLevel: effectiveProject?.alertLevel ?? existing.alertLevel,
				active: true,
				deletedAt: null,
				deletedByProjectId: null,
				version: existing.version + 1,
				updatedAt: clock.nowUtc,
			};
			const nextRules = snapshot.recurrenceRules.slice();
			nextRules[idx] = restored;

			return ok({
				snapshot: { ...snapshot, recurrenceRules: nextRules },
				events: [
					{
						entityType: "recurrence_rule",
						entityId: restored.id,
						eventType: "RecurrenceRuleRestored",
						payload: {},
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks: [],
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [restored],
				addedDependencies: [],
				removedDependencies: [],
				settingsChanged: false,
			});
		}

		case "HardDeleteRecurrenceRule": {
			const idx = snapshot.recurrenceRules.findIndex((r) => r.id === cmd.ruleId);
			const existing = idx !== -1 ? snapshot.recurrenceRules[idx] : undefined;
			if (existing === undefined || existing.conflictOf !== null) {
				return err({
					code: "NOT_FOUND",
					field: "ruleId",
					message: `RecurrenceRule ${cmd.ruleId} not found.`,
				});
			}
			if (existing.deletedAt === null) {
				return err({
					code: "ILLEGAL_TRANSITION",
					message: "Only soft-deleted recurrence rules in Trash can be permanently deleted.",
				});
			}

			const nextRules = snapshot.recurrenceRules.filter(
				(r) => r.id !== existing.id && r.conflictOf !== existing.id,
			);
			const changedTasks: Task[] = [];
			const nextTasks: Task[] = [];
			const purgedTaskIds = new Set<TaskId>();
			for (const t of snapshot.tasks) {
				if (t.recurrenceRuleId === existing.id) {
					if (t.deletedAt !== null || t.lifecycle.status === "Skipped") {
						purgedTaskIds.add(t.id);
						continue;
					}
					const detachedTask: Task = {
						...t,
						recurrenceRuleId: null,
						occurrenceIndex: null,
						version: t.version + 1,
						updatedAt: clock.nowUtc,
					};
					nextTasks.push(detachedTask);
					changedTasks.push(detachedTask);
					continue;
				}
				nextTasks.push(t);
			}

			const removedDependencies = snapshot.dependencies.filter(
				(d) => purgedTaskIds.has(d.upstreamTaskId) || purgedTaskIds.has(d.downstreamTaskId),
			);
			const nextDeps = snapshot.dependencies.filter(
				(d) => !purgedTaskIds.has(d.upstreamTaskId) && !purgedTaskIds.has(d.downstreamTaskId),
			);

			return ok({
				snapshot: {
					...snapshot,
					recurrenceRules: nextRules,
					tasks: nextTasks,
					dependencies: nextDeps,
				},
				events: [
					{
						entityType: "recurrence_rule",
						entityId: existing.id,
						eventType: "RecurrenceRuleHardDeleted",
						payload: {},
						occurredAt: clock.nowUtc,
					},
				],
				changedTasks,
				changedProjects: [],
				changedAreas: [],
				changedRecurrenceRules: [],
				addedDependencies: [],
				removedDependencies,
				hardDeletedRecurrenceRuleIds: [existing.id],
				settingsChanged: false,
			});
		}

		case "CreateRecurrenceSeries":
			break;
	}

	const title = cmd.title.trim();
	if (title.length === 0) {
		return err({ code: "INVALID_INPUT", field: "title", message: "Recurrence title empty." });
	}
	if (!Number.isInteger(cmd.every) || cmd.every < 1) {
		return err({ code: "INVALID_INPUT", field: "every", message: "every must be an integer >= 1." });
	}
	if (snapshot.recurrenceRules.some((r) => r.id === cmd.ruleId)) {
		return err({ code: "CONFLICT", field: "ruleId", message: `RecurrenceRule ${cmd.ruleId} exists.` });
	}
	if (findTaskIndex(snapshot.tasks, cmd.firstTaskId) !== -1) {
		return err({ code: "CONFLICT", field: "firstTaskId", message: `Task ${cmd.firstTaskId} exists.` });
	}
	const numErr = validateTaskNumbers(
		cmd.estimatedMinutes,
		cmd.timeboxCapMinutes,
		cmd.warningLeadDays,
	);
	if (numErr !== null) {
		return err(numErr);
	}
	const alertErr = validateAlertLevel(cmd.alertLevel);
	if (alertErr !== null) {
		return err(alertErr);
	}

	const projectId = cmd.projectId ?? null;
	const projCheck = validateProjectForTaskAttachment(snapshot, projectId);
	if (!projCheck.ok) {
		return projCheck;
	}
	const areaId = projectId !== null ? null : (cmd.areaId ?? null);
	const areaCheck = validateAreaExists(snapshot, areaId);
	if (!areaCheck.ok) {
		return areaCheck;
	}

	const initialDefer =
		cmd.anchorField === "deferUntil" ? (cmd.deferUntil ?? cmd.anchorDate) : (cmd.deferUntil ?? null);
	const initialScheduled =
		cmd.anchorField === "scheduled" ? (cmd.scheduled ?? cmd.anchorDate) : (cmd.scheduled ?? null);
	let initialDeadline: AnchoredDeadline | null = cmd.hardDeadline ?? null;
	if (cmd.anchorField === "hardDeadline" && initialDeadline === null) {
		initialDeadline = {
			kind: "date",
			date: cmd.anchorDate,
			tz: cmd.anchorTz ?? clock.tz,
		};
	}

	const deferOffsetDays =
		cmd.relativeOffsets?.deferOffsetDays !== undefined
			? cmd.relativeOffsets.deferOffsetDays
			: cmd.anchorField !== "deferUntil" && initialDefer !== null
				? diffCalendarDays(initialDefer, cmd.anchorDate)
				: null;
	const scheduledOffsetDays =
		cmd.relativeOffsets?.scheduledOffsetDays !== undefined
			? cmd.relativeOffsets.scheduledOffsetDays
			: cmd.anchorField !== "scheduled" && initialScheduled !== null
				? diffCalendarDays(initialScheduled, cmd.anchorDate)
				: null;
	const deadlineOffsetDays =
		cmd.relativeOffsets?.deadlineOffsetDays !== undefined
			? cmd.relativeOffsets.deadlineOffsetDays
			: cmd.anchorField !== "hardDeadline" && initialDeadline !== null
				? diffCalendarDays(getDeadlineAnchorLocalDate(initialDeadline), cmd.anchorDate)
				: null;

	const rule: RecurrenceRule = {
		id: cmd.ruleId,
		title,
		notes: cmd.notes ?? "",
		mode: cmd.mode,
		anchorField: cmd.anchorField,
		anchorDate: cmd.anchorDate,
		every: cmd.every,
		unit: cmd.unit,
		relativeOffsets: { deferOffsetDays, scheduledOffsetDays, deadlineOffsetDays },
		deadlineSpec: cmd.deadlineSpec ?? null,
		anchorTz: cmd.anchorTz ?? clock.tz,
		projectId,
		areaId,
		tags: cmd.tags !== undefined ? [...cmd.tags] : [],
		priority: cmd.priority ?? "P2",
		estimatedMinutes: cmd.estimatedMinutes ?? null,
		timeboxCapMinutes: cmd.timeboxCapMinutes ?? null,
		warningLeadDays: cmd.warningLeadDays ?? null,
		alertLevel:
			cmd.alertLevel !== undefined
				? cmd.alertLevel
				: projCheck.value !== null
					? projCheck.value.alertLevel
					: snapshot.settings.defaultAlertLevel,
		lastOccurrenceIndex: 1,
		active: true,
		version: 1,
		conflictOf: null,
		deletedAt: null,
		createdAt: clock.nowUtc,
		updatedAt: clock.nowUtc,
	};

	const firstTask: Task = {
		id: cmd.firstTaskId,
		title,
		notes: rule.notes,
		lifecycle: { status: "Active" },
		projectId,
		areaId,
		tags: [...rule.tags],
		priority: rule.priority,
		estimatedMinutes: rule.estimatedMinutes,
		timeboxCapMinutes: rule.timeboxCapMinutes,
		deferUntil: initialDefer,
		scheduled: initialScheduled,
		committedForDate: null,
		hardDeadline: initialDeadline,
		warningLeadDays: rule.warningLeadDays,
		alertLevel: rule.alertLevel,
		alertEpoch: 0,
		firstStartedAt: null,
		recurrenceRuleId: rule.id,
		occurrenceIndex: 1,
		waitingProjectHoldPaused: false,
		version: 1,
		conflictOf: null,
		deletedAt: null,
		createdAt: clock.nowUtc,
		updatedAt: clock.nowUtc,
	};

	const nextRules = snapshot.recurrenceRules.slice();
	nextRules.push(rule);
	const nextTasks = snapshot.tasks.slice();
	nextTasks.push(firstTask);

	return ok({
		snapshot: { ...snapshot, recurrenceRules: nextRules, tasks: nextTasks },
		events: [
			{
				entityType: "recurrence_rule",
				entityId: rule.id,
				eventType: "RecurrenceSeriesCreated",
				payload: { firstTaskId: firstTask.id, mode: rule.mode, anchorField: rule.anchorField },
				occurredAt: clock.nowUtc,
			},
		],
		changedTasks: [firstTask],
		changedProjects: [],
		changedAreas: [],
		changedRecurrenceRules: [rule],
		addedDependencies: [],
		removedDependencies: [],
		settingsChanged: false,
	});
}

export function createCommandProposal(params: {
	readonly id: string;
	readonly proposedBy: "ai" | "automation";
	readonly summary: string;
	readonly command: ProposalCommand;
	readonly clock: ClockContext;
}): CommandProposal {
	return {
		id: params.id,
		proposedBy: params.proposedBy,
		summary: params.summary,
		proposedAt: params.clock.nowUtc,
		command: params.command,
		status: "pending",
	};
}

export function rejectProposal(proposal: CommandProposal): CommandProposal {
	return { ...proposal, status: "rejected" };
}

export function confirmProposal(
	snapshot: DomainSnapshot,
	proposal: CommandProposal,
	approval: ProposalApproval,
	clock: ClockContext,
): Result<ConfirmedProposalResult, DomainError> {
	if (proposal.status !== "pending") {
		return err({
			code: "ILLEGAL_TRANSITION",
			message: `Proposal ${proposal.id} is already ${proposal.status}.`,
		});
	}
	if (approval.confirmedByUser !== true) {
		return err({
			code: "PROPOSAL_NOT_CONFIRMED",
			message: "AI/automation CommandProposal requires confirmedByUser: true (INV-09).",
		});
	}

	let res: Result<MutationBundle, DomainError>;
	switch (proposal.command.target) {
		case "task":
			res = applyTaskCommand(snapshot, proposal.command.command, clock);
			break;
		case "project":
			res = applyProjectCommand(snapshot, proposal.command.command, clock);
			break;
		case "area":
			res = applyAreaCommand(snapshot, proposal.command.command, clock);
			break;
		case "settings":
			res = applySettingsCommand(snapshot, proposal.command.command, clock);
			break;
		case "recurrence":
			res = applyRecurrenceCommand(snapshot, proposal.command.command, clock);
			break;
	}
	if (!res.ok) {
		return res;
	}

	const confirmedProposal: CommandProposal = { ...proposal, status: "confirmed" };
	const events = res.value.events.slice();
	events.push({
		entityType: "proposal",
		entityId: proposal.id,
		eventType: "ProposalConfirmed",
		payload: { proposedBy: proposal.proposedBy, confirmedAt: approval.confirmedAt },
		occurredAt: clock.nowUtc,
	});

	return ok({
		proposal: confirmedProposal,
		bundle: { ...res.value, events },
	});
}

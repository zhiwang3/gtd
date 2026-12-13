import {
	computeAvailability,
	getEffectiveAreaId,
	isOpenLifecycleStatus,
} from "./availability.js";
import {
	addCalendarDays,
	computeProjectBuffer,
	deadlineBreachEntry,
	deadlineBreachUtc,
	deadlineWarningStartEntry,
	diffCalendarDays,
	getDeadlineAnchorLocalDate,
	resolveLocalDateTimeInTz,
	utcToLocalDateTimeInTz,
} from "./time.js";
import type {
	AgingTaskEntry,
	AnchoredDeadline,
	ClockContext,
	DerivedAvailability,
	DomainSnapshot,
	IanaTimeZone,
	IsoUtc,
	LookaheadDeadlineItem,
	LookaheadFollowUpItem,
	LookaheadScheduledItem,
	LookaheadWarningItem,
	LookaheadWindow,
	PlainDate,
	Priority,
	Project,
	ProjectBuffer,
	ProjectId,
	RecurrenceRule,
	ReviewActiveProjectEntry,
	ReviewActiveTaskEntry,
	ReviewWaitingTaskEntry,
	ReviewWindow,
	Task,
	TaskId,
	TodayOverdueItem,
	TodayScheduledSuggestion,
	TodayWindow,
	TodayWindowItem,
	WaitingOnlyProjectEntry,
} from "./types.js";

const EMPTY_TASKS: readonly Task[] = [];

export function formatPriorityRank(priority: Priority): number {
	switch (priority) {
		case "P1":
			return 1;
		case "P2":
			return 2;
		case "P3":
			return 3;
	}
}

export function formatAvailabilityLabel(availability: DerivedAvailability): string {
	switch (availability) {
		case "Ready":
			return "Ready";
		case "Deferred":
			return "Deferred";
		case "Blocked":
			return "Blocked";
		case "DependencyBroken":
			return "Dependency Broken";
		case "ProjectOnHold":
			return "Project On Hold";
	}
}

export function formatDeadlineSummary(deadline: AnchoredDeadline, clock: ClockContext): string {
	const breachUtc = deadlineBreachUtc(deadline);
	const anchorDate = getDeadlineAnchorLocalDate(deadline);
	const tz = deadline.kind === "date" ? deadline.tz : deadline.originTz;
	const localInClock = utcToLocalDateTimeInTz(breachUtc, clock.tz);
	if (deadline.kind === "date") {
		return `${anchorDate} (${tz})`;
	}
	return `${localInClock.date} ${localInClock.timeHM} (${clock.tz}, origin ${tz})`;
}

export function formatProjectBufferSummary(buffer: ProjectBuffer): string {
	if (buffer.isOverdue) {
		return `Overdue (${buffer.remainingBufferDays}d, anchor ${buffer.referenceDateInAnchorTz} vs ${buffer.anchorDeadlineDate} ${buffer.anchorTz})`;
	}
	if (buffer.plannedBufferDays !== null) {
		return `${buffer.remainingBufferDays}d/${buffer.plannedBufferDays}d remaining (anchor ${buffer.referenceDateInAnchorTz} ${buffer.anchorTz})`;
	}
	return `${buffer.remainingBufferDays}d remaining (anchor ${buffer.referenceDateInAnchorTz} ${buffer.anchorTz})`;
}

interface SnapshotMaps {
	readonly projectById: Map<ProjectId, Project>;
	readonly taskById: Map<TaskId, Task>;
	readonly upstreamsByTaskId: Map<TaskId, Task[]>;
}

function buildSnapshotMaps(snapshot: DomainSnapshot): SnapshotMaps {
	const projectById = new Map<ProjectId, Project>();
	for (let i = 0; i < snapshot.projects.length; i += 1) {
		const p = snapshot.projects[i];
		if (p !== undefined) {
			projectById.set(p.id, p);
		}
	}

	const taskById = new Map<TaskId, Task>();
	for (let i = 0; i < snapshot.tasks.length; i += 1) {
		const t = snapshot.tasks[i];
		if (t !== undefined) {
			taskById.set(t.id, t);
		}
	}

	const upstreamsByTaskId = new Map<TaskId, Task[]>();
	for (let i = 0; i < snapshot.dependencies.length; i += 1) {
		const dep = snapshot.dependencies[i];
		if (dep === undefined) {
			continue;
		}
		const up = taskById.get(dep.upstreamTaskId);
		if (up === undefined) {
			continue;
		}
		let list = upstreamsByTaskId.get(dep.downstreamTaskId);
		if (list === undefined) {
			list = [];
			upstreamsByTaskId.set(dep.downstreamTaskId, list);
		}
		list.push(up);
	}

	return { projectById, taskById, upstreamsByTaskId };
}

function getEffectiveDeadlineDateInClockTz(
	deadline: AnchoredDeadline,
	breachUtc: IsoUtc,
	clockTz: IanaTimeZone,
): PlainDate {
	return deadline.kind === "date"
		? deadline.date
		: utcToLocalDateTimeInTz(breachUtc, clockTz).date;
}

export function buildTodayWindow(snapshot: DomainSnapshot, clock: ClockContext): TodayWindow {
	const todayLocal = clock.localDate;
	const nowMs = Date.parse(clock.nowUtc);
	const { projectById, upstreamsByTaskId } = buildSnapshotMaps(snapshot);

	const items: TodayWindowItem[] = [];
	const scheduledDueItems: TodayScheduledSuggestion[] = [];
	const overdueTriageItems: TodayOverdueItem[] = [];

	for (let i = 0; i < snapshot.tasks.length; i += 1) {
		const task = snapshot.tasks[i];
		if (
			task === undefined ||
			task.deletedAt !== null ||
			task.conflictOf !== null ||
			!isOpenLifecycleStatus(task.lifecycle.status) ||
			task.lifecycle.status === "Inbox" ||
			task.lifecycle.status === "Someday"
		) {
			continue;
		}

		const project = task.projectId !== null ? (projectById.get(task.projectId) ?? null) : null;
		const effectiveAreaId = getEffectiveAreaId(task, project);
		const matchesActiveArea =
			snapshot.settings.activeAreaId === null ||
			effectiveAreaId === snapshot.settings.activeAreaId;

		let cachedAvail: DerivedAvailability | null | undefined;
		const getAvailability = (): DerivedAvailability | null => {
			if (cachedAvail === undefined) {
				const upstreams = upstreamsByTaskId.get(task.id) ?? EMPTY_TASKS;
				cachedAvail = computeAvailability(task, project, upstreams, todayLocal);
			}
			return cachedAvail;
		};

		const isCommittedTodayOrFuture =
			task.committedForDate !== null && task.committedForDate >= todayLocal;
		const isInProgress = task.lifecycle.status === "InProgress";
		const inToday = isInProgress || isCommittedTodayOrFuture;

		if (inToday) {
			items.push({
				task,
				availability: getAvailability(),
				effectiveAreaId,
				matchesActiveArea,
				isAdvanceCommitment: task.committedForDate !== null && task.committedForDate > todayLocal,
			});
			continue;
		}

		// Gentle Overdue Triage: waitingFollowUp -> hardDeadline -> scheduled (at most one entry per task).
		let isOverdue = false;
		if (
			task.lifecycle.status === "Waiting" &&
			!task.waitingProjectHoldPaused &&
			task.lifecycle.followUpAt !== null
		) {
			const followUpMs = Date.parse(task.lifecycle.followUpAt);
			const followUpLocalDate = utcToLocalDateTimeInTz(task.lifecycle.followUpAt, clock.tz).date;
			if (followUpLocalDate < todayLocal || followUpMs < nowMs) {
				isOverdue = true;
				overdueTriageItems.push({
					task,
					committedForDate: followUpLocalDate,
					daysOverdue: Math.max(1, diffCalendarDays(todayLocal, followUpLocalDate)),
					availability: getAvailability(),
					effectiveAreaId,
					overdueKind: "waitingFollowUp",
				});
			}
		}

		let deadlineBreach: ReturnType<typeof deadlineBreachEntry> | undefined;
		let deadlineEffectiveDate: PlainDate | undefined;
		if (!isOverdue && task.hardDeadline !== null) {
			if (task.hardDeadline.kind === "date") {
				if (task.hardDeadline.date < todayLocal) {
					isOverdue = true;
					overdueTriageItems.push({
						task,
						committedForDate: task.hardDeadline.date,
						daysOverdue: Math.max(1, diffCalendarDays(todayLocal, task.hardDeadline.date)),
						availability: getAvailability(),
						effectiveAreaId,
						overdueKind: "hardDeadline",
					});
				} else if (diffCalendarDays(task.hardDeadline.date, todayLocal) <= 1) {
					deadlineBreach = deadlineBreachEntry(task.hardDeadline);
					deadlineEffectiveDate = task.hardDeadline.date;
					if (deadlineBreach.ms < nowMs) {
						isOverdue = true;
						overdueTriageItems.push({
							task,
							committedForDate: deadlineEffectiveDate,
							daysOverdue: Math.max(1, diffCalendarDays(todayLocal, deadlineEffectiveDate)),
							availability: getAvailability(),
							effectiveAreaId,
							overdueKind: "hardDeadline",
						});
					}
				}
			} else {
				deadlineBreach = deadlineBreachEntry(task.hardDeadline);
				if (deadlineBreach.ms < nowMs) {
					deadlineEffectiveDate = getEffectiveDeadlineDateInClockTz(
						task.hardDeadline,
						deadlineBreach.utc,
						clock.tz,
					);
					isOverdue = true;
					overdueTriageItems.push({
						task,
						committedForDate: deadlineEffectiveDate,
						daysOverdue: Math.max(1, diffCalendarDays(todayLocal, deadlineEffectiveDate)),
						availability: getAvailability(),
						effectiveAreaId,
						overdueKind: "hardDeadline",
					});
				}
			}
		}

		const hasOverdueCommit =
			task.committedForDate !== null && task.committedForDate < todayLocal;
		const hasOverdueScheduled =
			task.lifecycle.status === "Active" &&
			task.scheduled !== null &&
			task.scheduled < todayLocal &&
			(task.deferUntil === null || task.deferUntil <= todayLocal);
		if (!isOverdue && (hasOverdueCommit || hasOverdueScheduled)) {
			const refDate = hasOverdueCommit ? task.committedForDate! : task.scheduled!;
			isOverdue = true;
			overdueTriageItems.push({
				task,
				committedForDate: refDate,
				daysOverdue: Math.max(1, diffCalendarDays(todayLocal, refDate)),
				availability: getAvailability(),
				effectiveAreaId,
				overdueKind: "scheduled",
			});
		}

		if (isOverdue) {
			continue;
		}

		// Due Today (deduplicated: hardDeadline > waitingFollowUp > scheduled).
		let dueKind: "scheduled" | "hardDeadline" | "waitingFollowUp" | undefined;
		if (task.hardDeadline !== null && deadlineBreach !== undefined) {
			if (deadlineEffectiveDate === undefined) {
				deadlineEffectiveDate = getEffectiveDeadlineDateInClockTz(
					task.hardDeadline,
					deadlineBreach.utc,
					clock.tz,
				);
			}
			if (deadlineBreach.ms >= nowMs && deadlineEffectiveDate === todayLocal) {
				dueKind = "hardDeadline";
			}
		}
		if (
			dueKind === undefined &&
			task.lifecycle.status === "Waiting" &&
			!task.waitingProjectHoldPaused &&
			task.lifecycle.followUpAt !== null
		) {
			const followUpMs = Date.parse(task.lifecycle.followUpAt);
			if (followUpMs >= nowMs) {
				const followUpLocalDate = utcToLocalDateTimeInTz(task.lifecycle.followUpAt, clock.tz).date;
				if (followUpLocalDate === todayLocal) {
					dueKind = "waitingFollowUp";
				}
			}
		}
		if (
			dueKind === undefined &&
			task.lifecycle.status === "Active" &&
			task.scheduled === todayLocal &&
			getAvailability() === "Ready"
		) {
			dueKind = "scheduled";
		}

		if (dueKind !== undefined) {
			scheduledDueItems.push({
				task,
				effectiveAreaId,
				matchesActiveArea,
				isPastDue: false,
				dueKind,
			});
		}
	}

	items.sort((a, b) => {
		const aIp = a.task.lifecycle.status === "InProgress" ? 0 : 1;
		const bIp = b.task.lifecycle.status === "InProgress" ? 0 : 1;
		if (aIp !== bIp) {
			return aIp - bIp;
		}
		const pDiff = formatPriorityRank(a.task.priority) - formatPriorityRank(b.task.priority);
		if (pDiff !== 0) {
			return pDiff;
		}
		return a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
	});

	scheduledDueItems.sort((a, b) => {
		const pDiff = formatPriorityRank(a.task.priority) - formatPriorityRank(b.task.priority);
		if (pDiff !== 0) {
			return pDiff;
		}
		return a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
	});

	overdueTriageItems.sort((a, b) => {
		if (a.daysOverdue !== b.daysOverdue) {
			return b.daysOverdue - a.daysOverdue;
		}
		return a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
	});

	const wipCount = items.length;
	const wipCap = snapshot.settings.todayWipCap;

	return {
		localDate: todayLocal,
		activeAreaId: snapshot.settings.activeAreaId,
		items,
		scheduledDueItems,
		overdueTriageItems,
		wipCount,
		wipCap,
		wipExceeded: wipCount > wipCap,
	};
}

export function buildLookaheadWindow(
	snapshot: DomainSnapshot,
	clock: ClockContext,
): LookaheadWindow {
	const nowMs = Date.parse(clock.nowUtc);
	const horizonEndDate = addCalendarDays(clock.localDate, snapshot.settings.lookaheadHorizonDays);
	const horizonEndMs = Date.parse(resolveLocalDateTimeInTz(horizonEndDate, "23:59:59", clock.tz));
	const projectById = new Map<ProjectId, Project>();
	for (let i = 0; i < snapshot.projects.length; i += 1) {
		const proj = snapshot.projects[i];
		if (proj !== undefined) {
			projectById.set(proj.id, proj);
		}
	}

	const warningLeadItems: LookaheadWarningItem[] = [];
	const scheduledItems: LookaheadScheduledItem[] = [];
	const hardDeadlineItems: LookaheadDeadlineItem[] = [];
	const waitingFollowUpItems: LookaheadFollowUpItem[] = [];
	const projectBuffers: ProjectBuffer[] = [];

	for (let i = 0; i < snapshot.tasks.length; i += 1) {
		const task = snapshot.tasks[i];
		if (
			task === undefined ||
			task.deletedAt !== null ||
			task.conflictOf !== null ||
			!isOpenLifecycleStatus(task.lifecycle.status) ||
			task.lifecycle.status === "Inbox" ||
			task.lifecycle.status === "Someday"
		) {
			continue;
		}
		if (task.projectId !== null) {
			const proj = projectById.get(task.projectId);
			if (proj === undefined || proj.deletedAt !== null || proj.status !== "Active") {
				continue;
			}
		}

		if (task.committedForDate === clock.localDate) {
			continue;
		}

		if (task.lifecycle.status === "Waiting") {
			if (!task.waitingProjectHoldPaused && task.lifecycle.followUpAt !== null) {
				const followUpMs = Date.parse(task.lifecycle.followUpAt);
				if (followUpMs <= horizonEndMs && followUpMs >= nowMs) {
					const followUpLocalDate = utcToLocalDateTimeInTz(
						task.lifecycle.followUpAt,
						clock.tz,
					).date;
					if (followUpLocalDate > clock.localDate) {
						waitingFollowUpItems.push({
							task,
							followUpAt: task.lifecycle.followUpAt,
							isDueNow: false,
						});
					}
				}
			}
			continue;
		}

		if (task.hardDeadline !== null) {
			const leadDays = task.warningLeadDays !== null && task.warningLeadDays > 0 ? task.warningLeadDays : 0;
			const skipFarDate =
				task.hardDeadline.kind === "date" &&
				diffCalendarDays(task.hardDeadline.date, horizonEndDate) > leadDays + 2;
			if (!skipFarDate) {
				const breach = deadlineBreachEntry(task.hardDeadline);
				const effectiveBreachDate = getEffectiveDeadlineDateInClockTz(
					task.hardDeadline,
					breach.utc,
					clock.tz,
				);
				if (breach.ms >= nowMs && effectiveBreachDate > clock.localDate) {
					if (breach.ms <= horizonEndMs) {
						hardDeadlineItems.push({
							task,
							breachUtc: breach.utc,
							anchorDate: getDeadlineAnchorLocalDate(task.hardDeadline),
							isOverdue: false,
						});
					}
					if (leadDays > 0) {
						const warn = deadlineWarningStartEntry(task.hardDeadline, leadDays, breach);
						if (warn.ms <= horizonEndMs) {
							warningLeadItems.push({
								task,
								warningStartUtc: warn.utc,
								breachUtc: breach.utc,
								isActiveNow: nowMs >= warn.ms,
							});
						}
					}
				}
			}
		}

		if (
			task.scheduled !== null &&
			task.scheduled > clock.localDate &&
			task.scheduled <= horizonEndDate
		) {
			scheduledItems.push({
				task,
				scheduled: task.scheduled,
				isPastDue: false,
			});
		}
	}

	for (let i = 0; i < snapshot.projects.length; i += 1) {
		const project = snapshot.projects[i];
		if (
			project === undefined ||
			project.deletedAt !== null ||
			project.conflictOf !== null ||
			project.status !== "Active" ||
			project.hardDeadline === null
		) {
			continue;
		}
		const buffer = computeProjectBuffer(project, clock);
		if (buffer !== null) {
			projectBuffers.push(buffer);
		}
	}

	warningLeadItems.sort((a, b) =>
		a.warningStartUtc < b.warningStartUtc ? -1 : a.warningStartUtc > b.warningStartUtc ? 1 : 0,
	);
	scheduledItems.sort((a, b) =>
		a.scheduled < b.scheduled ? -1 : a.scheduled > b.scheduled ? 1 : 0,
	);
	hardDeadlineItems.sort((a, b) =>
		a.breachUtc < b.breachUtc ? -1 : a.breachUtc > b.breachUtc ? 1 : 0,
	);
	waitingFollowUpItems.sort((a, b) =>
		a.followUpAt < b.followUpAt ? -1 : a.followUpAt > b.followUpAt ? 1 : 0,
	);
	projectBuffers.sort((a, b) => a.remainingMs - b.remainingMs);

	return {
		localDate: clock.localDate,
		horizonEndDate,
		warningLeadItems,
		scheduledItems,
		hardDeadlineItems,
		waitingFollowUpItems,
		projectBuffers,
	};
}

function compareIsoAsc(a: IsoUtc, b: IsoUtc): number {
	const msDiff = Date.parse(a) - Date.parse(b);
	if (msDiff !== 0) {
		return msDiff;
	}
	return a < b ? -1 : a > b ? 1 : 0;
}

export function buildReviewWindow(snapshot: DomainSnapshot, clock: ClockContext): ReviewWindow {
	const todayWin = buildTodayWindow(snapshot, clock);
	const lookaheadWin = buildLookaheadWindow(snapshot, clock);
	const timelineTaskIds = new Set<TaskId>();
	for (let i = 0; i < todayWin.items.length; i += 1) {
		const item = todayWin.items[i];
		if (item !== undefined) {
			timelineTaskIds.add(item.task.id);
		}
	}
	for (let i = 0; i < todayWin.scheduledDueItems.length; i += 1) {
		const item = todayWin.scheduledDueItems[i];
		if (item !== undefined) {
			timelineTaskIds.add(item.task.id);
		}
	}
	for (let i = 0; i < todayWin.overdueTriageItems.length; i += 1) {
		const item = todayWin.overdueTriageItems[i];
		if (item !== undefined) {
			timelineTaskIds.add(item.task.id);
		}
	}
	for (let i = 0; i < lookaheadWin.warningLeadItems.length; i += 1) {
		const item = lookaheadWin.warningLeadItems[i];
		if (item !== undefined) {
			timelineTaskIds.add(item.task.id);
		}
	}
	for (let i = 0; i < lookaheadWin.scheduledItems.length; i += 1) {
		const item = lookaheadWin.scheduledItems[i];
		if (item !== undefined) {
			timelineTaskIds.add(item.task.id);
		}
	}
	for (let i = 0; i < lookaheadWin.hardDeadlineItems.length; i += 1) {
		const item = lookaheadWin.hardDeadlineItems[i];
		if (item !== undefined) {
			timelineTaskIds.add(item.task.id);
		}
	}
	for (let i = 0; i < lookaheadWin.waitingFollowUpItems.length; i += 1) {
		const item = lookaheadWin.waitingFollowUpItems[i];
		if (item !== undefined) {
			timelineTaskIds.add(item.task.id);
		}
	}

	const nowMs = Date.parse(clock.nowUtc);
	const { projectById, upstreamsByTaskId } = buildSnapshotMaps(snapshot);

	const tasksByProjectId = new Map<ProjectId, Task[]>();
	const readyTaskIds = new Set<TaskId>();

	const stalledProjects: Project[] = [];
	const waitingOnlyProjects: WaitingOnlyProjectEntry[] = [];
	const dependencyBrokenTasks: Task[] = [];
	const blockedBySomedayTasks: Task[] = [];
	const agingInProgressTasks: AgingTaskEntry[] = [];
	const agingWaitingTasks: AgingTaskEntry[] = [];
	const dueSomedayTasks: AgingTaskEntry[] = [];
	const unresolvedConflicts: Task[] = [];
	const activePoolTasks: ReviewActiveTaskEntry[] = [];
	const activePoolProjects: ReviewActiveProjectEntry[] = [];
	const waitingPoolTasks: ReviewWaitingTaskEntry[] = [];
	const inactivePoolTasks: Task[] = [];
	const inactivePoolProjects: Project[] = [];
	const inactivePoolRecurrences: RecurrenceRule[] = [];
	let inboxCount = 0;

	const inProgressThresholdMs = snapshot.settings.inProgressAgingDays * 86_400_000;
	const waitingThresholdMs = snapshot.settings.waitingAgingDays * 86_400_000;
	const somedayThresholdMs = snapshot.settings.somedayReviewDays * 86_400_000;

	for (let i = 0; i < snapshot.tasks.length; i += 1) {
		const task = snapshot.tasks[i];
		if (task === undefined || task.deletedAt !== null) {
			continue;
		}

		// INV-10: conflict copies go exclusively to unresolvedConflicts.
		if (task.conflictOf !== null) {
			unresolvedConflicts.push(task);
			continue;
		}

		if (task.projectId !== null) {
			let list = tasksByProjectId.get(task.projectId);
			if (list === undefined) {
				list = [];
				tasksByProjectId.set(task.projectId, list);
			}
			list.push(task);
		}

		const status = task.lifecycle.status;
		if (status === "Inbox") {
			inboxCount += 1;
			continue;
		}

		if (isOpenLifecycleStatus(status)) {
			const upstreams = upstreamsByTaskId.get(task.id);
			if (upstreams !== undefined) {
				for (let u = 0; u < upstreams.length; u += 1) {
					const up = upstreams[u];
					if (
						up !== undefined &&
						up.deletedAt === null &&
						up.conflictOf === null &&
						up.lifecycle.status === "Someday"
					) {
						blockedBySomedayTasks.push(task);
						break;
					}
				}
			}
		}

		if (status === "Active") {
			const project = task.projectId !== null ? (projectById.get(task.projectId) ?? null) : null;
			const upstreams = upstreamsByTaskId.get(task.id) ?? EMPTY_TASKS;
			const avail = computeAvailability(task, project, upstreams, clock.localDate);
			if (avail === "DependencyBroken") {
				dependencyBrokenTasks.push(task);
			} else if (avail === "Ready") {
				readyTaskIds.add(task.id);
			}
			if (task.projectId === null && !timelineTaskIds.has(task.id)) {
				const elapsedMs = nowMs - Date.parse(task.updatedAt);
				const ageDays = Math.max(0, Math.floor(elapsedMs / 86_400_000));
				activePoolTasks.push({
					task,
					ageDays,
					thresholdDays: snapshot.settings.inProgressAgingDays,
					isAging: elapsedMs >= inProgressThresholdMs,
				});
			}
		} else if (status === "InProgress") {
			const startedAt = task.firstStartedAt ?? task.lifecycle.stateEnteredAt;
			const elapsedIpMs = nowMs - Date.parse(startedAt);
			if (elapsedIpMs >= inProgressThresholdMs) {
				agingInProgressTasks.push({
					task,
					ageDays: Math.floor(elapsedIpMs / 86_400_000),
					thresholdDays: snapshot.settings.inProgressAgingDays,
				});
			}
			if (task.projectId === null && !timelineTaskIds.has(task.id)) {
				const elapsedMs = nowMs - Date.parse(task.updatedAt);
				const ageDays = Math.max(0, Math.floor(elapsedMs / 86_400_000));
				activePoolTasks.push({
					task,
					ageDays,
					thresholdDays: snapshot.settings.inProgressAgingDays,
					isAging: elapsedMs >= inProgressThresholdMs,
				});
			}
		} else if (status === "Waiting") {
			const project = task.projectId !== null ? (projectById.get(task.projectId) ?? null) : null;
			const projectPaused =
				task.waitingProjectHoldPaused || (project !== null && project.status !== "Active");
			const elapsedWaitMs = nowMs - Date.parse(task.lifecycle.waitingSince);
			if (!projectPaused && elapsedWaitMs >= waitingThresholdMs) {
				agingWaitingTasks.push({
					task,
					ageDays: Math.floor(elapsedWaitMs / 86_400_000),
					thresholdDays: snapshot.settings.waitingAgingDays,
				});
			}
			if (task.projectId === null && !timelineTaskIds.has(task.id)) {
				const ageDays = Math.max(0, Math.floor(elapsedWaitMs / 86_400_000));
				waitingPoolTasks.push({
					task,
					ageDays,
					thresholdDays: snapshot.settings.waitingAgingDays,
					isAging: elapsedWaitMs >= waitingThresholdMs,
				});
			}
		} else if (status === "Someday") {
			inactivePoolTasks.push(task);
			const refAt = task.lifecycle.lastReviewedAt ?? task.lifecycle.parkedAt;
			const elapsedMs = nowMs - Date.parse(refAt);
			if (elapsedMs >= somedayThresholdMs) {
				dueSomedayTasks.push({
					task,
					ageDays: Math.floor(elapsedMs / 86_400_000),
					thresholdDays: snapshot.settings.somedayReviewDays,
				});
			}
		}
	}

	for (let i = 0; i < snapshot.projects.length; i += 1) {
		const project = snapshot.projects[i];
		if (
			project === undefined ||
			project.deletedAt !== null ||
			project.conflictOf !== null
		) {
			continue;
		}
		if (project.status === "OnHold") {
			inactivePoolProjects.push(project);
			continue;
		}
		if (project.status !== "Active") {
			continue;
		}
		const children = tasksByProjectId.get(project.id) ?? EMPTY_TASKS;
		let hasInProgressOrReady = false;
		const waitingTasks: Task[] = [];
		let earliestFollowUpAt: IsoUtc | null = null;
		let oldestWaitingSinceMs = Number.POSITIVE_INFINITY;
		let latestActivityMs = Date.parse(project.updatedAt);
		let latestActivityAt: IsoUtc = project.updatedAt;

		for (let c = 0; c < children.length; c += 1) {
			const child = children[c];
			if (child === undefined) {
				continue;
			}
			const childUpdatedMs = Date.parse(child.updatedAt);
			if (childUpdatedMs > latestActivityMs) {
				latestActivityMs = childUpdatedMs;
				latestActivityAt = child.updatedAt;
			}
			if (child.lifecycle.status === "InProgress" || readyTaskIds.has(child.id)) {
				hasInProgressOrReady = true;
			} else if (!hasInProgressOrReady && child.lifecycle.status === "Waiting") {
				waitingTasks.push(child);
				const wsMs = Date.parse(child.lifecycle.waitingSince);
				if (wsMs < oldestWaitingSinceMs) {
					oldestWaitingSinceMs = wsMs;
				}
				const followUpAt = child.lifecycle.followUpAt;
				if (
					followUpAt !== null &&
					(earliestFollowUpAt === null || compareIsoAsc(followUpAt, earliestFollowUpAt) < 0)
				) {
					earliestFollowUpAt = followUpAt;
				}
			}
		}

		if (hasInProgressOrReady) {
			const elapsedMs = nowMs - latestActivityMs;
			const ageDays = Math.max(0, Math.floor(elapsedMs / 86_400_000));
			activePoolProjects.push({
				project,
				latestActivityAt,
				ageDays,
				thresholdDays: snapshot.settings.inProgressAgingDays,
				isAging: elapsedMs >= inProgressThresholdMs,
			});
		} else if (waitingTasks.length > 0) {
			const elapsedMs = nowMs - oldestWaitingSinceMs;
			const ageDays = Math.max(0, Math.floor(elapsedMs / 86_400_000));
			waitingOnlyProjects.push({
				project,
				waitingTasks,
				earliestFollowUpAt,
				ageDays,
				thresholdDays: snapshot.settings.waitingAgingDays,
				isAging: elapsedMs >= waitingThresholdMs,
			});
		} else {
			stalledProjects.push(project);
		}
	}

	for (let i = 0; i < snapshot.recurrenceRules.length; i += 1) {
		const rule = snapshot.recurrenceRules[i];
		if (
			rule !== undefined &&
			rule.deletedAt === null &&
			rule.conflictOf === null &&
			rule.active === false
		) {
			inactivePoolRecurrences.push(rule);
		}
	}

	activePoolTasks.sort((a, b) => {
		if (a.isAging !== b.isAging) {
			return a.isAging ? -1 : 1;
		}
		if (a.ageDays !== b.ageDays) {
			return b.ageDays - a.ageDays;
		}
		const pDiff = formatPriorityRank(a.task.priority) - formatPriorityRank(b.task.priority);
		if (pDiff !== 0) {
			return pDiff;
		}
		const tsDiff = compareIsoAsc(a.task.updatedAt, b.task.updatedAt);
		if (tsDiff !== 0) {
			return tsDiff;
		}
		return a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
	});

	activePoolProjects.sort((a, b) => {
		if (a.isAging !== b.isAging) {
			return a.isAging ? -1 : 1;
		}
		if (a.ageDays !== b.ageDays) {
			return b.ageDays - a.ageDays;
		}
		const tsDiff = compareIsoAsc(a.latestActivityAt, b.latestActivityAt);
		if (tsDiff !== 0) {
			return tsDiff;
		}
		return a.project.id < b.project.id ? -1 : a.project.id > b.project.id ? 1 : 0;
	});

	waitingPoolTasks.sort((a, b) => {
		if (a.isAging !== b.isAging) {
			return a.isAging ? -1 : 1;
		}
		if (a.ageDays !== b.ageDays) {
			return b.ageDays - a.ageDays;
		}
		const aWaitSince =
			a.task.lifecycle.status === "Waiting" ? a.task.lifecycle.waitingSince : a.task.updatedAt;
		const bWaitSince =
			b.task.lifecycle.status === "Waiting" ? b.task.lifecycle.waitingSince : b.task.updatedAt;
		const tsDiff = compareIsoAsc(aWaitSince, bWaitSince);
		if (tsDiff !== 0) {
			return tsDiff;
		}
		return a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
	});

	inactivePoolTasks.sort((a, b) => {
		const tsDiff = compareIsoAsc(b.updatedAt, a.updatedAt);
		if (tsDiff !== 0) {
			return tsDiff;
		}
		return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
	});

	return {
		localDate: clock.localDate,
		stalledProjects,
		waitingOnlyProjects,
		dependencyBrokenTasks,
		blockedBySomedayTasks,
		agingInProgressTasks,
		agingWaitingTasks,
		dueSomedayTasks,
		unresolvedConflicts,
		inboxCount,
		activePoolTasks,
		activePoolProjects,
		waitingPoolTasks,
		inactivePoolTasks,
		inactivePoolProjects,
		inactivePoolRecurrences,
	};
}

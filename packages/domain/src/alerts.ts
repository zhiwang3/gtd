import { getEffectiveAreaId, isOpenLifecycleStatus } from "./availability.js";
import {
	deadlineBreachEntry,
	deadlineWarningStartEntry,
	isWithinNudgeWindow,
	msToIsoUtc,
} from "./time.js";
import type {
	AlertDelivery,
	AlertDispatch,
	AlertState,
	AlertTriggerKind,
	ClockContext,
	DomainSnapshot,
	Project,
	ProjectId,
	Task,
} from "./types.js";

const ESCALATION_LADDER_MINUTES = [0, 5, 15, 30, 60] as const;

export function escalationMinutesAtStep(step: number): number {
	if (step <= 0) {
		return 0;
	}
	const fixed = ESCALATION_LADDER_MINUTES[step];
	if (fixed !== undefined) {
		return fixed;
	}
	return 60 + (step - 4) * 60;
}

function highestDueCriticalStep(baseOffsetMin: number, elapsedMin: number): number | null {
	if (elapsedMin < 0) {
		return null;
	}
	const targetTotal = baseOffsetMin + elapsedMin;
	if (targetTotal < 0) {
		return null;
	}
	let step = 0;
	if (targetTotal >= 60) {
		step = 4 + Math.floor((targetTotal - 60) / 60);
	} else {
		for (let i = ESCALATION_LADDER_MINUTES.length - 1; i >= 0; i -= 1) {
			const val = ESCALATION_LADDER_MINUTES[i];
			if (val !== undefined && val <= targetTotal) {
				step = i;
				break;
			}
		}
	}
	return step;
}

function alertStateKey(
	taskId: string,
	triggerKind: AlertTriggerKind,
	alertEpoch: number,
	anchorKey: string,
): string {
	return `${taskId}\0${triggerKind}\0${alertEpoch}\0${anchorKey}`;
}

function deliveryGroupKey(
	taskId: string,
	triggerKind: AlertTriggerKind,
	alertEpoch: number,
	anchorKey: string,
	snoozeCount: number,
): string {
	return `${taskId}\0${triggerKind}\0${alertEpoch}\0${anchorKey}\0${snoozeCount}`;
}

function evaluateTrigger(
	task: Task,
	triggerKind: AlertTriggerKind,
	level: "Nudge" | "Critical",
	anchorKey: string,
	triggerMs: number,
	piercesSuppression: boolean,
	nowMs: number,
	stateMap: ReadonlyMap<string, AlertState>,
	deliveryMap: ReadonlyMap<string, readonly AlertDelivery[]>,
): AlertDispatch | null {
	const state = stateMap.get(alertStateKey(task.id, triggerKind, task.alertEpoch, anchorKey));
	if (state !== undefined) {
		if (state.ackedAt !== null) {
			return null;
		}
		if (state.snoozedUntil !== null && nowMs < Date.parse(state.snoozedUntil)) {
			return null;
		}
	}

	const snoozeCount = state?.snoozeCount ?? 0;
	const anchorStartMs =
		state?.snoozedUntil !== null && state?.snoozedUntil !== undefined
			? Date.parse(state.snoozedUntil)
			: triggerMs;
	if (nowMs < anchorStartMs) {
		return null;
	}

	const deliveries =
		deliveryMap.get(
			deliveryGroupKey(task.id, triggerKind, task.alertEpoch, anchorKey, snoozeCount),
		) ?? [];

	let lastSent: AlertDelivery | undefined;
	for (let i = 0; i < deliveries.length; i += 1) {
		const d = deliveries[i];
		if (d === undefined) {
			continue;
		}
		if (d.deliveryStatus === "pending") {
			return null;
		}
		if (
			d.deliveryStatus === "sent" &&
			(lastSent === undefined || d.escalationStep > lastSent.escalationStep)
		) {
			lastSent = d;
		}
	}

	if (level === "Nudge") {
		if (lastSent !== undefined) {
			return null;
		}
		return {
			taskId: task.id,
			taskTitle: task.title,
			triggerKind,
			level: "Nudge",
			alertEpoch: task.alertEpoch,
			anchorKey,
			snoozeCount,
			escalationStep: 0,
			coalescedSteps: [],
			triggeredAtUtc: msToIsoUtc(anchorStartMs),
			nextStepDueAtUtc: null,
			piercesSuppression,
		};
	}

	if (lastSent === undefined) {
		const elapsedMin = (nowMs - anchorStartMs) / 60_000;
		const targetStep = highestDueCriticalStep(0, elapsedMin);
		if (targetStep === null) {
			return null;
		}
		const coalescedSteps: number[] = [];
		for (let s = 0; s < targetStep; s += 1) {
			coalescedSteps.push(s);
		}
		const nextDeltaMin =
			escalationMinutesAtStep(targetStep + 1) - escalationMinutesAtStep(targetStep);
		return {
			taskId: task.id,
			taskTitle: task.title,
			triggerKind,
			level: "Critical",
			alertEpoch: task.alertEpoch,
			anchorKey,
			snoozeCount,
			escalationStep: targetStep,
			coalescedSteps,
			triggeredAtUtc: msToIsoUtc(anchorStartMs),
			nextStepDueAtUtc: msToIsoUtc(nowMs + nextDeltaMin * 60_000),
			piercesSuppression,
		};
	}

	const lastStep = lastSent.escalationStep;
	const baseSentMs =
		lastSent.sentAt !== null
			? Date.parse(lastSent.sentAt)
			: anchorStartMs + escalationMinutesAtStep(lastStep) * 60_000;
	const elapsedSinceSentMin = (nowMs - baseSentMs) / 60_000;
	if (elapsedSinceSentMin < 0) {
		return null;
	}

	const baseOffsetMin = escalationMinutesAtStep(lastStep);
	const targetStep = highestDueCriticalStep(baseOffsetMin, elapsedSinceSentMin);
	if (targetStep === null || targetStep <= lastStep) {
		return null;
	}

	const coalescedSteps: number[] = [];
	for (let s = lastStep + 1; s < targetStep; s += 1) {
		coalescedSteps.push(s);
	}
	const nextDeltaMin =
		escalationMinutesAtStep(targetStep + 1) - escalationMinutesAtStep(targetStep);

	return {
		taskId: task.id,
		taskTitle: task.title,
		triggerKind,
		level: "Critical",
		alertEpoch: task.alertEpoch,
		anchorKey,
		snoozeCount,
		escalationStep: targetStep,
		coalescedSteps,
		triggeredAtUtc: msToIsoUtc(anchorStartMs),
		nextStepDueAtUtc: msToIsoUtc(nowMs + nextDeltaMin * 60_000),
		piercesSuppression,
	};
}

export function evaluateAlertTick(
	snapshot: DomainSnapshot,
	alertStates: readonly AlertState[],
	clock: ClockContext,
	alertDeliveries: readonly AlertDelivery[] = [],
): readonly AlertDispatch[] {
	const nowMs = Date.parse(clock.nowUtc);
	const projectById = new Map<ProjectId, Project>();
	for (let i = 0; i < snapshot.projects.length; i += 1) {
		const p = snapshot.projects[i];
		if (p !== undefined) {
			projectById.set(p.id, p);
		}
	}

	const stateMap = new Map<string, AlertState>();
	for (let i = 0; i < alertStates.length; i += 1) {
		const s = alertStates[i];
		if (s !== undefined) {
			stateMap.set(alertStateKey(s.taskId, s.triggerKind, s.alertEpoch, s.anchorKey), s);
		}
	}

	const deliveryMap = new Map<string, AlertDelivery[]>();
	for (let i = 0; i < alertDeliveries.length; i += 1) {
		const d = alertDeliveries[i];
		if (d === undefined) {
			continue;
		}
		const key = deliveryGroupKey(
			d.taskId,
			d.triggerKind,
			d.alertEpoch,
			d.anchorKey,
			d.snoozeCount,
		);
		let list = deliveryMap.get(key);
		if (list === undefined) {
			list = [];
			deliveryMap.set(key, list);
		}
		list.push(d);
	}

	const inNudgeWindow = isWithinNudgeWindow(
		clock.localTimeHM,
		snapshot.settings.nudgeWindowStart,
		snapshot.settings.nudgeWindowEnd,
	);
	const dispatches: AlertDispatch[] = [];

	for (let i = 0; i < snapshot.tasks.length; i += 1) {
		const task = snapshot.tasks[i];
		if (
			task === undefined ||
			task.deletedAt !== null ||
			task.conflictOf !== null ||
			!isOpenLifecycleStatus(task.lifecycle.status) ||
			task.alertLevel === "Silent"
		) {
			continue;
		}

		const project = task.projectId !== null ? (projectById.get(task.projectId) ?? null) : null;
		const effectiveAreaId = getEffectiveAreaId(task, project);
		const isProjectOnHold =
			task.projectId !== null &&
			(project === null ||
				project.deletedAt !== null ||
				project.status === "OnHold" ||
				project.status === "Completed" ||
				project.status === "Dropped");
		const isSomeday = task.lifecycle.status === "Someday";
		const areaSuppressed =
			snapshot.settings.activeAreaId !== null &&
			effectiveAreaId !== snapshot.settings.activeAreaId;
		const nudgeSuppressed =
			snapshot.settings.vacationMode ||
			areaSuppressed ||
			!inNudgeWindow ||
			isSomeday ||
			isProjectOnHold;

		// 1. HardDeadline (Critical pierces vacation, activeAreaId, nudgeWindow, Someday, and ProjectOnHold)
		if (task.hardDeadline !== null) {
			const breach = deadlineBreachEntry(task.hardDeadline);
			if (nowMs >= breach.ms) {
				const level = task.alertLevel === "Critical" ? "Critical" : "Nudge";
				if (level === "Critical" || !nudgeSuppressed) {
					const dispatch = evaluateTrigger(
						task,
						"HardDeadline",
						level,
						`hard_deadline:${breach.utc}`,
						breach.ms,
						level === "Critical",
						nowMs,
						stateMap,
						deliveryMap,
					);
					if (dispatch !== null) {
						dispatches.push(dispatch);
					}
				}
			}

			// 2. WarningLead (always Nudge, suppressed by vacation/area/nudgeWindow/Someday/ProjectOnHold)
			if (!nudgeSuppressed && task.warningLeadDays !== null && task.warningLeadDays > 0) {
				const warn = deadlineWarningStartEntry(task.hardDeadline, task.warningLeadDays, breach);
				if (nowMs >= warn.ms && nowMs < breach.ms) {
					const dispatch = evaluateTrigger(
						task,
						"WarningLead",
						"Nudge",
						`warning_lead:${warn.utc}`,
						warn.ms,
						false,
						nowMs,
						stateMap,
						deliveryMap,
					);
					if (dispatch !== null) {
						dispatches.push(dispatch);
					}
				}
			}
		}

		if (nudgeSuppressed) {
			continue;
		}

		// 3. WaitingFollowUp
		if (
			task.lifecycle.status === "Waiting" &&
			!task.waitingProjectHoldPaused &&
			task.lifecycle.followUpAt !== null
		) {
			const followUpMs = Date.parse(task.lifecycle.followUpAt);
			if (nowMs >= followUpMs) {
				const dispatch = evaluateTrigger(
					task,
					"WaitingFollowUp",
					"Nudge",
					`waiting_followup:${task.lifecycle.followUpAt}`,
					followUpMs,
					false,
					nowMs,
					stateMap,
					deliveryMap,
				);
				if (dispatch !== null) {
					dispatches.push(dispatch);
				}
			}
		}

		// 4. ScheduledDue
		if (
			task.lifecycle.status === "Active" &&
			task.scheduled !== null &&
			task.scheduled <= clock.localDate &&
			(task.deferUntil === null || task.deferUntil <= clock.localDate)
		) {
			const dispatch = evaluateTrigger(
				task,
				"ScheduledDue",
				"Nudge",
				`scheduled:${task.scheduled}`,
				nowMs,
				false,
				nowMs,
				stateMap,
				deliveryMap,
			);
			if (dispatch !== null) {
				dispatches.push(dispatch);
			}
		}

		// 5. TimeboxExceeded
		if (task.lifecycle.status === "InProgress" && task.timeboxCapMinutes !== null) {
			const dueMs =
				Date.parse(task.lifecycle.timeboxBaselineAt) + task.timeboxCapMinutes * 60_000;
			if (nowMs >= dueMs) {
				const dispatch = evaluateTrigger(
					task,
					"TimeboxExceeded",
					"Nudge",
					`timebox:${task.lifecycle.timeboxBaselineAt}:${task.timeboxCapMinutes}`,
					dueMs,
					false,
					nowMs,
					stateMap,
					deliveryMap,
				);
				if (dispatch !== null) {
					dispatches.push(dispatch);
				}
			}
		}
	}

	dispatches.sort((a, b) => {
		if (a.level !== b.level) {
			return a.level === "Critical" ? -1 : 1;
		}
		if (a.triggeredAtUtc !== b.triggeredAtUtc) {
			return a.triggeredAtUtc < b.triggeredAtUtc ? -1 : 1;
		}
		if (a.taskId !== b.taskId) {
			return a.taskId < b.taskId ? -1 : 1;
		}
		return a.triggerKind < b.triggerKind ? -1 : a.triggerKind > b.triggerKind ? 1 : 0;
	});

	return dispatches;
}

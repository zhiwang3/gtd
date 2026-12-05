import {
	isOpenLifecycleStatus,
	type AlertDeliveryStatus,
	type AlertDispatch,
	type AlertState,
	type AlertTriggerKind,
	type DomainSnapshot,
	type IsoUtc,
	type Task,
	type TaskId,
} from "@gtd/domain";
import type { AlertsOverview } from "./api.js";

export interface ActiveAlertEntry {
	readonly key: string;
	readonly taskId: TaskId;
	readonly taskTitle: string;
	readonly triggerKind: AlertTriggerKind;
	readonly level: "Nudge" | "Critical";
	readonly alertEpoch: number;
	readonly anchorKey: string;
	readonly snoozeCount: number;
	readonly deliveryStatus: AlertDeliveryStatus | "pending_evaluation";
	readonly triggeredAtUtc: IsoUtc | null;
}

function makeAlertKey(
	taskId: string,
	triggerKind: AlertTriggerKind,
	alertEpoch: number,
	anchorKey: string,
): string {
	return `${taskId}\0${triggerKind}\0${alertEpoch}\0${anchorKey}`;
}

export function buildActiveAlertEntries(
	alerts: AlertsOverview | null,
	snapshot: DomainSnapshot | null,
): readonly ActiveAlertEntry[] {
	if (alerts === null) {
		return [];
	}

	const taskById = new Map<TaskId, Task>();
	if (snapshot !== null) {
		for (const task of snapshot.tasks) {
			taskById.set(task.id, task);
		}
	}

	const deliveryStatusByStateKey = new Map<string, AlertDeliveryStatus>();
	for (const d of alerts.deliveries) {
		const k = `${makeAlertKey(d.taskId, d.triggerKind, d.alertEpoch, d.anchorKey)}\0${d.snoozeCount}`;
		deliveryStatusByStateKey.set(k, d.deliveryStatus);
	}

	const byKey = new Map<string, ActiveAlertEntry>();

	for (const dispatch of alerts.activeDispatches) {
		const key = makeAlertKey(
			dispatch.taskId,
			dispatch.triggerKind,
			dispatch.alertEpoch,
			dispatch.anchorKey,
		);
		const delKey = `${key}\0${dispatch.snoozeCount}`;
		byKey.set(key, {
			key,
			taskId: dispatch.taskId,
			taskTitle: dispatch.taskTitle,
			triggerKind: dispatch.triggerKind,
			level: dispatch.level,
			alertEpoch: dispatch.alertEpoch,
			anchorKey: dispatch.anchorKey,
			snoozeCount: dispatch.snoozeCount,
			deliveryStatus: deliveryStatusByStateKey.get(delKey) ?? "pending_evaluation",
			triggeredAtUtc: dispatch.triggeredAtUtc,
		});
	}

	for (const state of alerts.states) {
		if (state.ackedAt !== null) {
			continue;
		}
		if (state.snoozedUntil !== null && state.snoozedUntil > alerts.nowUtc) {
			continue;
		}
		const task = taskById.get(state.taskId);
		if (
			task === undefined ||
			task.deletedAt !== null ||
			task.conflictOf !== null ||
			!isOpenLifecycleStatus(task.lifecycle.status) ||
			task.alertLevel === "Silent" ||
			task.alertEpoch !== state.alertEpoch
		) {
			continue;
		}
		const key = makeAlertKey(state.taskId, state.triggerKind, state.alertEpoch, state.anchorKey);
		if (byKey.has(key)) {
			continue;
		}
		const delKey = `${key}\0${state.snoozeCount}`;
		byKey.set(key, {
			key,
			taskId: state.taskId,
			taskTitle: task.title,
			triggerKind: state.triggerKind,
			level: task.alertLevel,
			alertEpoch: state.alertEpoch,
			anchorKey: state.anchorKey,
			snoozeCount: state.snoozeCount,
			deliveryStatus: deliveryStatusByStateKey.get(delKey) ?? "pending_evaluation",
			triggeredAtUtc: null,
		});
	}

	return [...byKey.values()].sort((a, b) => {
		if (a.level !== b.level) {
			return a.level === "Critical" ? -1 : 1;
		}
		return a.taskTitle.localeCompare(b.taskTitle);
	});
}

export type { AlertDispatch, AlertState };

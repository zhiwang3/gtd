import {
	DEFAULT_USER_SETTINGS,
	createEmptySnapshot,
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parsePlainDate,
	parseProjectId,
	parseTagSlug,
	parseTaskId,
	type AreaId,
	type DomainSnapshot,
	type IanaTimeZone,
	type IsoUtc,
	type LookaheadWindow,
	type PlainDate,
	type Project,
	type ProjectId,
	type ReviewWindow,
	type TagSlug,
	type Task,
	type TaskId,
	type TodayWindow,
} from "@gtd/domain";
import type { AlertsOverview, DaemonHealthSnapshot, GtdApiClient } from "../src/api.js";

function must<T>(res: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly message: string } }): T {
	if (!res.ok) {
		throw new Error(res.error.message);
	}
	return res.value;
}

export const TEST_TZ: IanaTimeZone = must(parseIanaTimeZone("America/New_York"));
export const TEST_DATE: PlainDate = must(parsePlainDate("2026-04-10"));
export const TEST_NOW_UTC: IsoUtc = must(parseIsoUtc("2026-04-10T14:00:00.000Z"));
export const TEST_EARLIER_UTC: IsoUtc = must(parseIsoUtc("2026-04-01T10:00:00.000Z"));

export function tid(raw: string): TaskId {
	return must(parseTaskId(raw));
}

export function pid(raw: string): ProjectId {
	return must(parseProjectId(raw));
}

export function aid(raw: string): AreaId {
	return must(parseAreaId(raw));
}

export function tag(raw: string): TagSlug {
	return must(parseTagSlug(raw));
}

export function makeTask(overrides: Partial<Task> & { readonly id: TaskId; readonly title: string }): Task {
	return {
		notes: "",
		lifecycle: { status: "Active" },
		projectId: null,
		areaId: null,
		tags: [],
		priority: "P2",
		estimatedMinutes: null,
		timeboxCapMinutes: null,
		deferUntil: null,
		scheduled: null,
		committedForDate: null,
		hardDeadline: null,
		warningLeadDays: null,
		alertLevel: "Silent",
		alertEpoch: 0,
		firstStartedAt: null,
		recurrenceRuleId: null,
		occurrenceIndex: null,
		waitingProjectHoldPaused: false,
		version: 1,
		conflictOf: null,
		deletedAt: null,
		createdAt: TEST_EARLIER_UTC,
		updatedAt: TEST_EARLIER_UTC,
		...overrides,
	};
}

export function makeProject(
	overrides: Partial<Project> & { readonly id: ProjectId; readonly title: string },
): Project {
	return {
		notes: "",
		status: "Active",
		areaId: null,
		internalTargetDate: null,
		hardDeadline: null,
		warningLeadDays: null,
		alertLevel: "Silent",
		completedAt: null,
		droppedAt: null,
		version: 1,
		conflictOf: null,
		deletedAt: null,
		createdAt: TEST_EARLIER_UTC,
		updatedAt: TEST_EARLIER_UTC,
		...overrides,
	};
}

export function createStubApi(overrides?: Partial<GtdApiClient>): GtdApiClient {
	const health: DaemonHealthSnapshot = {
		ok: true,
		status: "healthy",
		pid: 12345,
		host: "127.0.0.1",
		port: 47831,
		dbPath: ":memory:",
		timeZone: TEST_TZ,
		alertTickIntervalMs: 15000,
		startedAt: TEST_EARLIER_UTC,
		nowUtc: TEST_NOW_UTC,
		alertEngine: {
			channelName: "stub",
			pendingQueueSize: 0,
			activeDeliveries: 0,
			tickInFlight: false,
		},
	};

	const snapshot: DomainSnapshot = createEmptySnapshot({
		...DEFAULT_USER_SETTINGS,
		defaultAlertLevel: "Silent",
	});

	const todayWindow: TodayWindow = {
		localDate: TEST_DATE,
		activeAreaId: null,
		items: [],
		scheduledDueItems: [],
		overdueTriageItems: [],
		wipCount: 0,
		wipCap: 5,
		wipExceeded: false,
	};

	const lookaheadWindow: LookaheadWindow = {
		localDate: TEST_DATE,
		horizonEndDate: must(parsePlainDate("2026-04-24")),
		warningLeadItems: [],
		scheduledItems: [],
		hardDeadlineItems: [],
		waitingFollowUpItems: [],
		projectBuffers: [],
	};

	const reviewWindow: ReviewWindow = {
		localDate: TEST_DATE,
		stalledProjects: [],
		waitingOnlyProjects: [],
		dependencyBrokenTasks: [],
		blockedBySomedayTasks: [],
		agingInProgressTasks: [],
		agingWaitingTasks: [],
		dueSomedayTasks: [],
		unresolvedConflicts: [],
		inboxCount: 0,
		activePoolTasks: [],
		activePoolProjects: [],
		waitingPoolTasks: [],
		inactivePoolTasks: [],
		inactivePoolProjects: [],
		inactivePoolRecurrences: [],
	};

	const alerts: AlertsOverview = {
		nowUtc: TEST_NOW_UTC,
		states: [],
		deliveries: [],
		activeDispatches: [],
	};

	const okTask = makeTask({ id: tid("stub-t1"), title: "Stub task" });

	return {
		getHealth: async () => health,
		getSnapshot: async () => snapshot,
		getTodayWindow: async () => todayWindow,
		getLookaheadWindow: async () => lookaheadWindow,
		getReviewWindow: async () => reviewWindow,
		getAlerts: async () => alerts,
		captureTask: async () => ({ task: okTask }),
		triageTask: async () => ({ status: "applied", task: okTask, changedTasks: [okTask] }),
		updateTask: async () => ({ status: "applied", task: okTask, changedTasks: [okTask] }),
		transitionTask: async () => ({ status: "applied", task: okTask, changedTasks: [okTask] }),
		extendTimebox: async () => ({ status: "applied", task: okTask, changedTasks: [okTask] }),
		commitForToday: async () => ({ status: "applied", task: okTask, changedTasks: [okTask] }),
		batchOverdueTriage: async () => ({ changedTasks: [] }),
		reviewSomedayTask: async () => ({ status: "applied", task: okTask, changedTasks: [okTask] }),
		softDeleteTask: async () => ({ status: "applied", task: okTask, changedTasks: [okTask] }),
		restoreTask: async () => ({ status: "applied", task: okTask, changedTasks: [okTask] }),
		resolveConflict: async () => ({ originalTask: okTask, conflictTask: okTask }),
		addDependency: async (u, d) => ({ dependency: { upstreamTaskId: u, downstreamTaskId: d } }),
		removeDependency: async (u, d) => ({ dependency: { upstreamTaskId: u, downstreamTaskId: d } }),
		createProject: async () => ({ project: makeProject({ id: pid("stub-p1"), title: "P" }) }),
		updateProject: async () => ({ project: makeProject({ id: pid("stub-p1"), title: "P" }) }),
		transitionProject: async () => ({ project: makeProject({ id: pid("stub-p1"), title: "P" }) }),
		softDeleteProject: async () => ({ project: makeProject({ id: pid("stub-p1"), title: "P" }) }),
		restoreProject: async () => ({ project: makeProject({ id: pid("stub-p1"), title: "P" }) }),
		createRecurrence: async () => {
			throw new Error("not stubbed");
		},
		updateRecurrence: async () => {
			throw new Error("not stubbed");
		},
		softDeleteRecurrence: async () => {
			throw new Error("not stubbed");
		},
		restoreRecurrence: async () => {
			throw new Error("not stubbed");
		},
		createArea: async () => {
			throw new Error("not stubbed");
		},
		deleteArea: async () => {
			throw new Error("not stubbed");
		},
		updateSettings: async () => ({
			settings: { ...DEFAULT_USER_SETTINGS, defaultAlertLevel: "Silent" },
		}),
		ackAlert: async () => ({}),
		snoozeAlert: async () => ({}),
		exportData: async () => ({
			jsonl: "{\"kind\":\"header\",\"formatVersion\":1}\n",
			exportedAt: TEST_NOW_UTC,
			lineCount: 1,
			rowCounts: {
				areas: 4,
				projects: 0,
				recurrence_rules: 0,
				tasks: 0,
				task_tags: 0,
				task_dependencies: 0,
				domain_events: 0,
				alert_states: 0,
				alert_deliveries: 0,
				user_settings: 1,
			},
		}),
		importData: async () => ({
			ok: true,
			exportedAt: TEST_NOW_UTC,
			lineCount: 1,
			rowCounts: {
				areas: 4,
				projects: 0,
				recurrence_rules: 0,
				tasks: 0,
				task_tags: 0,
				task_dependencies: 0,
				domain_events: 0,
				alert_states: 0,
				alert_deliveries: 0,
				user_settings: 1,
			},
		}),
		...overrides,
	};
}

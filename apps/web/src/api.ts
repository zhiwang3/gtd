import type {
	AlertDelivery,
	AlertDispatch,
	AlertLevel,
	AlertState,
	AlertTriggerKind,
	AnchoredDeadline,
	Area,
	AreaId,
	DomainSnapshot,
	DropReason,
	IanaTimeZone,
	IsoUtc,
	LocalTimeHM,
	LookaheadWindow,
	OverdueTriageAction,
	PlainDate,
	Priority,
	Project,
	ProjectChildDisposition,
	ProjectId,
	ProjectRecurrenceDisposition,
	ProjectStatus,
	RecurrenceAnchorField,
	RecurrenceMode,
	RecurrenceRule,
	RecurrenceRuleId,
	RecurrenceUnit,
	ReviewWindow,
	SeriesEndAction,
	TagSlug,
	Task,
	TaskConflictResolution,
	TaskDependency,
	TaskId,
	TaskLifecycle,
	TaskStatus,
	TodayWindow,
	UserSettings,
} from "@gtd/domain";

export interface DaemonHealthSnapshot {
	readonly ok: boolean;
	readonly status: "healthy";
	readonly pid: number;
	readonly host: "127.0.0.1";
	readonly port: number;
	readonly dbPath: string;
	readonly timeZone: IanaTimeZone;
	readonly alertTickIntervalMs: number;
	readonly startedAt: string;
	readonly nowUtc: IsoUtc;
	readonly dataRevision?: string | undefined;
	readonly alertEngine: {
		readonly channelName: string;
		readonly pendingQueueSize: number;
		readonly activeDeliveries: number;
		readonly tickInFlight: boolean;
	};
}

export interface AlertsOverview {
	readonly nowUtc: IsoUtc;
	readonly dataRevision?: string | undefined;
	readonly states: readonly AlertState[];
	readonly deliveries: readonly AlertDelivery[];
	readonly activeDispatches: readonly AlertDispatch[];
}

export interface TaskConflictPayload {
	readonly status: "conflict";
	readonly conflictId: TaskId;
	readonly conflictTask: Task;
	readonly originalTask: Task;
	readonly originalVersion: number;
	readonly expectedVersion: number;
}

export type TaskMutationResponse =
	| {
			readonly status: "applied";
			readonly task: Task;
			readonly changedTasks: readonly Task[];
	  }
	| TaskConflictPayload;

export class DaemonOfflineError extends Error {
	readonly code = "DAEMON_OFFLINE";

	constructor(message: string) {
		super(message);
		this.name = "DaemonOfflineError";
	}
}

export class TaskConflictError extends Error {
	readonly conflict: TaskConflictPayload;

	constructor(conflict: TaskConflictPayload) {
		super(
			`Version conflict recorded on task ${conflict.originalTask.id} (expected v${conflict.expectedVersion}, actual v${conflict.originalVersion}). Conflict copy ${conflict.conflictId} saved to Review.`,
		);
		this.name = "TaskConflictError";
		this.conflict = conflict;
	}
}

export class ApiError extends Error {
	readonly statusCode: number;
	readonly code: string;
	readonly field?: string | undefined;

	constructor(statusCode: number, code: string, message: string, field?: string | undefined) {
		super(message);
		this.name = "ApiError";
		this.statusCode = statusCode;
		this.code = code;
		this.field = field;
	}
}

export interface CaptureTaskPayload {
	readonly title: string;
	readonly notes?: string | undefined;
	readonly projectId?: ProjectId | null | undefined;
	readonly areaId?: AreaId | null | undefined;
	readonly tags?: readonly TagSlug[] | undefined;
	readonly priority?: Priority | undefined;
	readonly estimatedMinutes?: number | null | undefined;
	readonly timeboxCapMinutes?: number | null | undefined;
	readonly deferUntil?: PlainDate | null | undefined;
	readonly scheduled?: PlainDate | null | undefined;
	readonly committedForDate?: PlainDate | null | undefined;
	readonly hardDeadline?: AnchoredDeadline | null | undefined;
	readonly warningLeadDays?: number | null | undefined;
	readonly alertLevel?: AlertLevel | undefined;
}

export interface TriageTaskPayload {
	readonly expectedVersion?: number | undefined;
	readonly targetStatus?: TaskStatus | undefined;
	readonly waitingOn?: string | undefined;
	readonly followUpAt?: IsoUtc | null | undefined;
	readonly dropReason?: DropReason | undefined;
	readonly seriesAction?: SeriesEndAction | undefined;
	readonly title?: string | undefined;
	readonly notes?: string | undefined;
	readonly projectId?: ProjectId | null | undefined;
	readonly areaId?: AreaId | null | undefined;
	readonly tags?: readonly TagSlug[] | undefined;
	readonly priority?: Priority | undefined;
	readonly estimatedMinutes?: number | null | undefined;
	readonly timeboxCapMinutes?: number | null | undefined;
	readonly deferUntil?: PlainDate | null | undefined;
	readonly scheduled?: PlainDate | null | undefined;
	readonly committedForDate?: PlainDate | null | undefined;
	readonly hardDeadline?: AnchoredDeadline | null | undefined;
	readonly warningLeadDays?: number | null | undefined;
	readonly alertLevel?: AlertLevel | undefined;
	readonly resetWaitingSince?: boolean | undefined;
}

export interface TransitionTaskPayload {
	readonly targetStatus: TaskStatus;
	readonly expectedVersion?: number | undefined;
	readonly waitingOn?: string | undefined;
	readonly followUpAt?: IsoUtc | null | undefined;
	readonly dropReason?: DropReason | undefined;
	readonly seriesAction?: SeriesEndAction | undefined;
	readonly supersedeOpenSuccessor?: boolean | undefined;
}

export interface BatchOverdueTriagePayloadItem {
	readonly taskId: TaskId;
	readonly expectedVersion?: number | undefined;
	readonly action: OverdueTriageAction;
}

export interface ResolveConflictPayload {
	readonly conflictTaskId: TaskId;
	readonly resolution: TaskConflictResolution;
	readonly expectedOriginalVersion?: number | undefined;
	readonly mergedFields?: {
		readonly title?: string | undefined;
		readonly notes?: string | undefined;
		readonly projectId?: ProjectId | null | undefined;
		readonly areaId?: AreaId | null | undefined;
		readonly tags?: readonly TagSlug[] | undefined;
		readonly priority?: Priority | undefined;
		readonly deferUntil?: PlainDate | null | undefined;
		readonly scheduled?: PlainDate | null | undefined;
		readonly committedForDate?: PlainDate | null | undefined;
		readonly hardDeadline?: AnchoredDeadline | null | undefined;
		readonly warningLeadDays?: number | null | undefined;
		readonly alertLevel?: AlertLevel | undefined;
		readonly lifecycle?: TaskLifecycle | undefined;
	} | undefined;
}

export interface CreateProjectPayload {
	readonly title: string;
	readonly notes?: string | undefined;
	readonly status?: "Active" | "OnHold" | undefined;
	readonly areaId?: AreaId | null | undefined;
	readonly internalTargetDate?: PlainDate | null | undefined;
	readonly hardDeadline?: AnchoredDeadline | null | undefined;
	readonly warningLeadDays?: number | null | undefined;
	readonly alertLevel?: AlertLevel | undefined;
}

export interface UpdateProjectPayload {
	readonly expectedVersion?: number | undefined;
	readonly title?: string | undefined;
	readonly notes?: string | undefined;
	readonly areaId?: AreaId | null | undefined;
	readonly internalTargetDate?: PlainDate | null | undefined;
	readonly hardDeadline?: AnchoredDeadline | null | undefined;
	readonly warningLeadDays?: number | null | undefined;
	readonly alertLevel?: AlertLevel | undefined;
}

export interface TransitionProjectPayload {
	readonly targetStatus: ProjectStatus;
	readonly expectedVersion?: number | undefined;
	readonly childDisposition?: ProjectChildDisposition | undefined;
	readonly recurrenceDisposition?: ProjectRecurrenceDisposition | undefined;
}

export interface RestoreTaskPayload {
	readonly expectedVersion?: number | undefined;
	readonly restoreToInbox?: boolean | undefined;
	readonly supersedeOpenSuccessor?: boolean | undefined;
}

export interface SoftDeleteProjectPayload {
	readonly expectedVersion?: number | undefined;
	readonly childDisposition?: ProjectChildDisposition | undefined;
	readonly recurrenceDisposition?: ProjectRecurrenceDisposition | undefined;
}

export interface UpdateRecurrencePayload {
	readonly expectedVersion?: number | undefined;
	readonly title?: string | undefined;
	readonly notes?: string | undefined;
	readonly mode?: RecurrenceMode | undefined;
	readonly anchorField?: RecurrenceAnchorField | undefined;
	readonly anchorDate?: PlainDate | undefined;
	readonly every?: number | undefined;
	readonly unit?: RecurrenceUnit | undefined;
	readonly projectId?: ProjectId | null | undefined;
	readonly areaId?: AreaId | null | undefined;
	readonly priority?: Priority | undefined;
	readonly alertLevel?: AlertLevel | undefined;
	readonly active?: boolean | undefined;
}

export interface CreateRecurrencePayload {
	readonly title: string;
	readonly notes?: string | undefined;
	readonly mode: RecurrenceMode;
	readonly anchorField: RecurrenceAnchorField;
	readonly anchorDate: PlainDate;
	readonly every: number;
	readonly unit: RecurrenceUnit;
	readonly projectId?: ProjectId | null | undefined;
	readonly areaId?: AreaId | null | undefined;
	readonly tags?: readonly TagSlug[] | undefined;
	readonly priority?: Priority | undefined;
	readonly alertLevel?: AlertLevel | undefined;
}

export interface UpdateSettingsPayload {
	readonly activeAreaId?: AreaId | null | undefined;
	readonly vacationMode?: boolean | undefined;
	readonly todayWipCap?: number | undefined;
	readonly lookaheadHorizonDays?: number | undefined;
	readonly inProgressAgingDays?: number | undefined;
	readonly waitingAgingDays?: number | undefined;
	readonly somedayReviewDays?: number | undefined;
	readonly nudgeWindowStart?: LocalTimeHM | undefined;
	readonly nudgeWindowEnd?: LocalTimeHM | undefined;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly alertTickIntervalMs?: number | undefined;
}

export interface AckAlertPayload {
	readonly taskId: TaskId;
	readonly triggerKind?: AlertTriggerKind | undefined;
	readonly alertEpoch?: number | undefined;
	readonly anchorKey?: string | undefined;
}

export interface SnoozeAlertPayload {
	readonly taskId: TaskId;
	readonly triggerKind: AlertTriggerKind;
	readonly alertEpoch: number;
	readonly anchorKey: string;
	readonly snoozedUntil: IsoUtc;
}

export interface BackupRowCounts {
	readonly areas: number;
	readonly projects: number;
	readonly recurrence_rules: number;
	readonly tasks: number;
	readonly task_tags: number;
	readonly task_dependencies: number;
	readonly user_settings: number;
	readonly alert_states: number;
	readonly alert_deliveries: number;
	readonly domain_events: number;
}

export interface ExportDataResponse {
	readonly jsonl: string;
	readonly exportedAt: IsoUtc;
	readonly lineCount: number;
	readonly rowCounts: BackupRowCounts;
}

export interface ImportDataResponse {
	readonly ok: boolean;
	readonly exportedAt: IsoUtc;
	readonly lineCount: number;
	readonly rowCounts: BackupRowCounts;
}

export interface GtdApiClient {
	getHealth(): Promise<DaemonHealthSnapshot>;
	getSnapshot(): Promise<DomainSnapshot>;
	getTodayWindow(): Promise<TodayWindow>;
	getLookaheadWindow(): Promise<LookaheadWindow>;
	getReviewWindow(): Promise<ReviewWindow>;
	getAlerts(): Promise<AlertsOverview>;
	captureTask(payload: CaptureTaskPayload): Promise<{ readonly task: Task }>;
	triageTask(taskId: TaskId, payload: TriageTaskPayload): Promise<TaskMutationResponse>;
	updateTask(taskId: TaskId, payload: TriageTaskPayload): Promise<TaskMutationResponse>;
	transitionTask(taskId: TaskId, payload: TransitionTaskPayload): Promise<TaskMutationResponse>;
	extendTimebox(
		taskId: TaskId,
		payload: { readonly expectedVersion?: number | undefined; readonly newTimeboxCapMinutes?: number | null | undefined },
	): Promise<TaskMutationResponse>;
	commitForToday(
		taskId: TaskId,
		payload: { readonly expectedVersion?: number | undefined; readonly committedForDate?: PlainDate | null | undefined },
	): Promise<TaskMutationResponse>;
	batchOverdueTriage(items: readonly BatchOverdueTriagePayloadItem[]): Promise<{ readonly changedTasks: readonly Task[] }>;
	reviewSomedayTask(taskId: TaskId, expectedVersion?: number): Promise<TaskMutationResponse>;
	softDeleteTask(
		taskId: TaskId,
		payload?: { readonly expectedVersion?: number | undefined; readonly seriesAction?: SeriesEndAction | undefined },
	): Promise<TaskMutationResponse>;
	restoreTask(taskId: TaskId, payload?: RestoreTaskPayload): Promise<TaskMutationResponse>;
	hardDeleteTask(taskId: TaskId, expectedVersion?: number): Promise<{ readonly deletedId: string }>;
	resolveConflict(originalTaskId: TaskId, payload: ResolveConflictPayload): Promise<{ readonly originalTask: Task; readonly conflictTask: Task }>;
	addDependency(upstreamTaskId: TaskId, downstreamTaskId: TaskId): Promise<{ readonly dependency: TaskDependency }>;
	removeDependency(upstreamTaskId: TaskId, downstreamTaskId: TaskId): Promise<{ readonly dependency: TaskDependency }>;
	createProject(payload: CreateProjectPayload): Promise<{ readonly project: Project }>;
	updateProject(projectId: ProjectId, payload: UpdateProjectPayload): Promise<{ readonly project: Project }>;
	transitionProject(projectId: ProjectId, payload: TransitionProjectPayload): Promise<{ readonly project: Project }>;
	softDeleteProject(
		projectId: ProjectId,
		payload?: SoftDeleteProjectPayload,
	): Promise<{ readonly project: Project }>;
	restoreProject(
		projectId: ProjectId,
		expectedVersion?: number,
	): Promise<{ readonly project: Project }>;
	hardDeleteProject(
		projectId: ProjectId,
		expectedVersion?: number,
	): Promise<{ readonly deletedId: string }>;
	createRecurrence(payload: CreateRecurrencePayload): Promise<{ readonly rule: RecurrenceRule; readonly firstTask: Task }>;
	updateRecurrence(
		ruleId: RecurrenceRuleId,
		payload: UpdateRecurrencePayload,
	): Promise<{ readonly rule: RecurrenceRule }>;
	softDeleteRecurrence(
		ruleId: RecurrenceRuleId,
		expectedVersion?: number,
	): Promise<{ readonly rule: RecurrenceRule }>;
	restoreRecurrence(
		ruleId: RecurrenceRuleId,
		expectedVersion?: number,
	): Promise<{ readonly rule: RecurrenceRule }>;
	hardDeleteRecurrence(
		ruleId: RecurrenceRuleId,
		expectedVersion?: number,
	): Promise<{ readonly deletedId: string }>;
	createArea(payload: {
		readonly id?: string | undefined;
		readonly name: string;
		readonly description?: string | undefined;
	}): Promise<{ readonly area: Area }>;
	deleteArea(areaId: AreaId, expectedVersion?: number): Promise<{ readonly area: Area }>;
	updateSettings(payload: UpdateSettingsPayload): Promise<{ readonly settings: UserSettings }>;
	ackAlert(payload: AckAlertPayload): Promise<unknown>;
	snoozeAlert(payload: SnoozeAlertPayload): Promise<unknown>;
	exportData(): Promise<ExportDataResponse>;
	importData(jsonl: string): Promise<ImportDataResponse>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createGtdApiClient(
	fetchFn: typeof fetch = (input, init) => globalThis.fetch(input, init),
	basePrefix = "/api",
): GtdApiClient {
	async function request<T>(method: string, route: string, body?: unknown): Promise<T> {
		let res: Response;
		try {
			const init: RequestInit =
				body !== undefined
					? {
							method,
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify(body),
						}
					: { method };
			res = await fetchFn(`${basePrefix}${route}`, init);
		} catch (error) {
			const msg = error instanceof Error ? error.message : "Failed to reach GTD Vite proxy.";
			throw new DaemonOfflineError(msg);
		}

		let parsed: unknown = null;
		const text = await res.text();
		if (text.trim().length > 0) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = null;
			}
		}

		if (res.status === 503 && isRecord(parsed) && isRecord(parsed["error"]) && parsed["error"]["code"] === "DAEMON_OFFLINE") {
			const msg =
				typeof parsed["error"]["message"] === "string"
					? parsed["error"]["message"]
					: "GTD daemon is offline.";
			throw new DaemonOfflineError(msg);
		}

		if (res.status === 409 && isRecord(parsed) && parsed["status"] === "conflict") {
			throw new TaskConflictError(parsed as unknown as TaskConflictPayload);
		}

		if (!res.ok) {
			if (isRecord(parsed) && isRecord(parsed["error"])) {
				const errObj = parsed["error"];
				const code = typeof errObj["code"] === "string" ? errObj["code"] : `HTTP_${res.status}`;
				const message =
					typeof errObj["message"] === "string" ? errObj["message"] : `HTTP ${res.status}`;
				const field = typeof errObj["field"] === "string" ? errObj["field"] : undefined;
				throw new ApiError(res.status, code, message, field);
			}
			throw new ApiError(res.status, `HTTP_${res.status}`, `Request failed with status ${res.status}.`);
		}

		return parsed as T;
	}

	return {
		getHealth: () => request("GET", "/health"),
		getSnapshot: () => request("GET", "/snapshot"),
		getTodayWindow: () => request("GET", "/windows/today"),
		getLookaheadWindow: () => request("GET", "/windows/lookahead"),
		getReviewWindow: () => request("GET", "/windows/review"),
		getAlerts: () => request("GET", "/alerts"),
		captureTask: (payload) => request("POST", "/tasks", payload),
		triageTask: (taskId, payload) =>
			request("POST", `/tasks/${encodeURIComponent(taskId)}/triage`, payload),
		updateTask: (taskId, payload) =>
			request("PATCH", `/tasks/${encodeURIComponent(taskId)}`, payload),
		transitionTask: (taskId, payload) =>
			request("POST", `/tasks/${encodeURIComponent(taskId)}/transition`, payload),
		extendTimebox: (taskId, payload) =>
			request("POST", `/tasks/${encodeURIComponent(taskId)}/extend-timebox`, payload),
		commitForToday: (taskId, payload) =>
			request("POST", `/tasks/${encodeURIComponent(taskId)}/commit`, payload),
		batchOverdueTriage: (items) => request("POST", "/tasks/overdue-triage", { items }),
		reviewSomedayTask: (taskId, expectedVersion) =>
			request(
				"POST",
				`/tasks/${encodeURIComponent(taskId)}/review-someday`,
				expectedVersion !== undefined ? { expectedVersion } : {},
			),
		softDeleteTask: (taskId, payload) =>
			request("DELETE", `/tasks/${encodeURIComponent(taskId)}`, payload ?? {}),
		restoreTask: (taskId, payload) =>
			request("POST", `/tasks/${encodeURIComponent(taskId)}/restore`, payload ?? {}),
		hardDeleteTask: (taskId, expectedVersion) =>
			request(
				"DELETE",
				`/tasks/${encodeURIComponent(taskId)}/permanent`,
				expectedVersion !== undefined ? { expectedVersion } : {},
			),
		resolveConflict: (originalTaskId, payload) =>
			request("POST", `/tasks/${encodeURIComponent(originalTaskId)}/resolve-conflict`, payload),
		addDependency: (upstreamTaskId, downstreamTaskId) =>
			request("POST", "/dependencies", { upstreamTaskId, downstreamTaskId }),
		removeDependency: (upstreamTaskId, downstreamTaskId) =>
			request("DELETE", "/dependencies", { upstreamTaskId, downstreamTaskId }),
		createProject: (payload) => request("POST", "/projects", payload),
		updateProject: (projectId, payload) =>
			request("PATCH", `/projects/${encodeURIComponent(projectId)}`, payload),
		transitionProject: (projectId, payload) =>
			request("POST", `/projects/${encodeURIComponent(projectId)}/transition`, payload),
		softDeleteProject: (projectId, payload) =>
			request("DELETE", `/projects/${encodeURIComponent(projectId)}`, payload ?? {}),
		restoreProject: (projectId, expectedVersion) =>
			request(
				"POST",
				`/projects/${encodeURIComponent(projectId)}/restore`,
				expectedVersion !== undefined ? { expectedVersion } : {},
			),
		hardDeleteProject: (projectId, expectedVersion) =>
			request(
				"DELETE",
				`/projects/${encodeURIComponent(projectId)}/permanent`,
				expectedVersion !== undefined ? { expectedVersion } : {},
			),
		createRecurrence: (payload) => request("POST", "/recurrence", payload),
		updateRecurrence: (ruleId, payload) =>
			request("PATCH", `/recurrence/${encodeURIComponent(ruleId)}`, payload),
		softDeleteRecurrence: (ruleId, expectedVersion) =>
			request(
				"DELETE",
				`/recurrence/${encodeURIComponent(ruleId)}`,
				expectedVersion !== undefined ? { expectedVersion } : {},
			),
		restoreRecurrence: (ruleId, expectedVersion) =>
			request(
				"POST",
				`/recurrence/${encodeURIComponent(ruleId)}/restore`,
				expectedVersion !== undefined ? { expectedVersion } : {},
			),
		hardDeleteRecurrence: (ruleId, expectedVersion) =>
			request(
				"DELETE",
				`/recurrence/${encodeURIComponent(ruleId)}/permanent`,
				expectedVersion !== undefined ? { expectedVersion } : {},
			),
		createArea: (payload) => request("POST", "/areas", payload),
		deleteArea: (areaId, expectedVersion) =>
			request(
				"DELETE",
				`/areas/${encodeURIComponent(areaId)}`,
				expectedVersion !== undefined ? { expectedVersion } : {},
			),
		updateSettings: (payload) => request("PATCH", "/settings", payload),
		ackAlert: (payload) => request("POST", "/alerts/ack", payload),
		snoozeAlert: (payload) => request("POST", "/alerts/snooze", payload),
		exportData: () => request("GET", "/export-data"),
		importData: (jsonl) => request("POST", "/import-data", { jsonl }),
	};
}

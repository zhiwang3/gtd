import crypto from "node:crypto";
import path from "node:path";
import {
	applyAreaCommand,
	applyProjectCommand,
	applyRecurrenceCommand,
	applySettingsCommand,
	applyTaskCommand,
	buildLookaheadWindow,
	buildReviewWindow,
	buildTodayWindow,
	confirmProposal,
	createClockContext,
	err,
	ok,
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parseLocalTimeHM,
	parsePlainDate,
	parseProjectId,
	parseRecurrenceRuleId,
	parseTagSlug,
	parseTaskId,
	type AlertLevel,
	type AnchoredDeadline,
	type Area,
	type AreaId,
	type ClockContext,
	type CommandProposal,
	type ConfirmedProposalResult,
	type ConflictIncomingPayload,
	type DomainError,
	type DomainEventDraft,
	type DomainSnapshot,
	type DropReason,
	type IanaTimeZone,
	type IsoUtc,
	type LookaheadWindow,
	type MutationBundle,
	type OverdueTriageAction,
	type OverdueTriageItem,
	type PlainDate,
	type Priority,
	type Project,
	type ProjectChildDisposition,
	type ProjectId,
	type ProjectRecurrenceDisposition,
	type ProjectStatus,
	type RecurrenceAnchorField,
	type RecurrenceDeadlineSpec,
	type RecurrenceMode,
	type RecurrenceRelativeOffsets,
	type RecurrenceRule,
	type RecurrenceRuleId,
	type RecurrenceUnit,
	type Result,
	type ReviewWindow,
	type SeriesEndAction,
	type TagSlug,
	type Task,
	type TaskConflictResolution,
	type TaskDependency,
	type TaskEditableFields,
	type TaskId,
	type TaskLifecycle,
	type TaskMergePatch,
	type TaskStatus,
	type TodayWindow,
	type UserSettings,
} from "@gtd/domain";
import {
	StorageError,
	configureDatabaseConnection,
	exportDatabaseToJsonl,
	getLatestDomainEventSeq,
	importJsonlToDatabaseFile,
	listDomainEvents,
	loadDomainSnapshot,
	persistMutationBundle,
	withImmediateTransaction,
	withReadTransaction,
	type ExportJsonlOptions,
	type ExportJsonlResult,
	type ImportJsonlOptions,
	type ImportJsonlResult,
	type ListDomainEventsOptions,
	type StoredDomainEvent,
} from "@gtd/storage";
import type { DatabaseSync } from "node:sqlite";
import type { AppError } from "./errors.js";

export interface GtdAppServiceOptions {
	readonly db: DatabaseSync;
	readonly clockProvider?: (() => ClockContext) | undefined;
	readonly idGenerator?: (() => string) | undefined;
}

export interface AnchoredDeadlineInput {
	readonly kind: "date" | "instant";
	readonly date?: string | undefined;
	readonly tz?: string | undefined;
	readonly utc?: string | undefined;
	readonly originTz?: string | undefined;
}

export type RecurrenceDeadlineSpecInput =
	| { readonly kind: "date"; readonly tz: string }
	| { readonly kind: "instant"; readonly localTimeHMS: string; readonly originTz: string };

export interface TaskFieldsInput {
	readonly title?: string | undefined;
	readonly notes?: string | undefined;
	readonly projectId?: string | null | undefined;
	readonly areaId?: string | null | undefined;
	readonly tags?: readonly string[] | undefined;
	readonly priority?: Priority | undefined;
	readonly estimatedMinutes?: number | null | undefined;
	readonly timeboxCapMinutes?: number | null | undefined;
	readonly deferUntil?: string | null | undefined;
	readonly scheduled?: string | null | undefined;
	readonly committedForDate?: string | null | undefined;
	readonly hardDeadline?: AnchoredDeadlineInput | null | undefined;
	readonly warningLeadDays?: number | null | undefined;
	readonly alertLevel?: AlertLevel | undefined;
}

export interface CaptureInboxTaskInput extends Omit<TaskFieldsInput, "title"> {
	readonly id?: string | undefined;
	readonly title: string;
	readonly recurrenceRuleId?: string | null | undefined;
	readonly occurrenceIndex?: number | null | undefined;
}

export interface UpdateTaskInput extends TaskFieldsInput {
	readonly taskId: string;
	readonly expectedVersion?: number | undefined;
	readonly waitingOn?: string | undefined;
	readonly followUpAt?: string | null | undefined;
	readonly resetWaitingSince?: boolean | undefined;
}

export interface TransitionTaskInput {
	readonly taskId: string;
	readonly targetStatus: TaskStatus;
	readonly expectedVersion?: number | undefined;
	readonly waitingOn?: string | undefined;
	readonly followUpAt?: string | null | undefined;
	readonly dropReason?: DropReason | undefined;
	readonly seriesAction?: SeriesEndAction | undefined;
	readonly supersedeOpenSuccessor?: boolean | undefined;
	readonly nextOccurrenceTaskId?: string | undefined;
}

export interface TriageTaskInput extends TaskFieldsInput {
	readonly taskId: string;
	readonly expectedVersion?: number | undefined;
	readonly targetStatus?: TaskStatus | undefined;
	readonly waitingOn?: string | undefined;
	readonly followUpAt?: string | null | undefined;
	readonly dropReason?: DropReason | undefined;
	readonly seriesAction?: SeriesEndAction | undefined;
	readonly supersedeOpenSuccessor?: boolean | undefined;
	readonly nextOccurrenceTaskId?: string | undefined;
}

export interface ExtendTimeboxInput {
	readonly taskId: string;
	readonly expectedVersion?: number | undefined;
	readonly newTimeboxCapMinutes?: number | null | undefined;
}

export interface CommitForTodayInput {
	readonly taskId: string;
	readonly expectedVersion?: number | undefined;
	readonly committedForDate?: string | null | undefined;
}

export type OverdueTriageActionInput =
	| {
			readonly kind: "reschedule";
			readonly committedForDate?: string | null | undefined;
			readonly scheduled?: string | null | undefined;
			readonly deferUntil?: string | null | undefined;
			readonly hardDeadline?: AnchoredDeadlineInput | null | undefined;
			readonly followUpAt?: string | null | undefined;
			readonly activateIfWaiting?: boolean | undefined;
	  }
	| { readonly kind: "defer"; readonly deferUntil: string }
	| { readonly kind: "wait"; readonly waitingOn: string; readonly followUpAt?: string | null | undefined }
	| { readonly kind: "someday" }
	| { readonly kind: "done"; readonly nextOccurrenceTaskId?: string | undefined }
	| { readonly kind: "skip"; readonly nextOccurrenceTaskId?: string | undefined }
	| {
			readonly kind: "drop";
			readonly dropReason: DropReason;
			readonly seriesAction?: SeriesEndAction | undefined;
			readonly nextOccurrenceTaskId?: string | undefined;
	  };

export interface OverdueTriageItemInput {
	readonly taskId: string;
	readonly expectedVersion?: number | undefined;
	readonly action: OverdueTriageActionInput;
}

export interface BatchOverdueTriageInput {
	readonly items: readonly OverdueTriageItemInput[];
}

export interface ReviewSomedayTaskInput {
	readonly taskId: string;
	readonly expectedVersion?: number | undefined;
}

export interface SoftDeleteTaskInput {
	readonly taskId: string;
	readonly expectedVersion?: number | undefined;
	readonly seriesAction?: SeriesEndAction | undefined;
	readonly nextOccurrenceTaskId?: string | undefined;
}

export interface RestoreTaskInput {
	readonly taskId: string;
	readonly expectedVersion?: number | undefined;
	readonly supersedeOpenSuccessor?: boolean | undefined;
	readonly restoreToInbox?: boolean | undefined;
}

export interface HardDeleteTaskInput {
	readonly taskId: string;
	readonly expectedVersion?: number | undefined;
}

export interface TaskMergePatchInput extends TaskFieldsInput {
	readonly lifecycle?: TaskLifecycle | undefined;
}

export interface ResolveTaskConflictInput {
	readonly originalTaskId: string;
	readonly conflictTaskId: string;
	readonly resolution: TaskConflictResolution;
	readonly mergedFields?: TaskMergePatchInput | undefined;
	readonly expectedOriginalVersion?: number | undefined;
}

export interface DependencyMutationInput {
	readonly upstreamTaskId: string;
	readonly downstreamTaskId: string;
}

export interface CreateProjectInput {
	readonly id?: string | undefined;
	readonly title: string;
	readonly notes?: string | undefined;
	readonly status?: "Active" | "OnHold" | undefined;
	readonly areaId?: string | null | undefined;
	readonly internalTargetDate?: string | null | undefined;
	readonly hardDeadline?: AnchoredDeadlineInput | null | undefined;
	readonly warningLeadDays?: number | null | undefined;
	readonly alertLevel?: AlertLevel | undefined;
}

export interface UpdateProjectInput {
	readonly projectId: string;
	readonly expectedVersion?: number | undefined;
	readonly title?: string | undefined;
	readonly notes?: string | undefined;
	readonly areaId?: string | null | undefined;
	readonly internalTargetDate?: string | null | undefined;
	readonly hardDeadline?: AnchoredDeadlineInput | null | undefined;
	readonly warningLeadDays?: number | null | undefined;
	readonly alertLevel?: AlertLevel | undefined;
}

export interface TransitionProjectInput {
	readonly projectId: string;
	readonly targetStatus: ProjectStatus;
	readonly expectedVersion?: number | undefined;
	readonly childDisposition?: ProjectChildDisposition | undefined;
	readonly recurrenceDisposition?: ProjectRecurrenceDisposition | undefined;
}

export interface SoftDeleteProjectInput {
	readonly projectId: string;
	readonly expectedVersion?: number | undefined;
	readonly childDisposition?: ProjectChildDisposition | undefined;
	readonly recurrenceDisposition?: ProjectRecurrenceDisposition | undefined;
}

export interface RestoreProjectInput {
	readonly projectId: string;
	readonly expectedVersion?: number | undefined;
}

export interface HardDeleteProjectInput {
	readonly projectId: string;
	readonly expectedVersion?: number | undefined;
}

export interface CreateAreaInput {
	readonly id?: string | undefined;
	readonly name: string;
	readonly description?: string | undefined;
}

export interface UpdateAreaInput {
	readonly areaId: string;
	readonly expectedVersion?: number | undefined;
	readonly name?: string | undefined;
	readonly description?: string | undefined;
}

export interface SoftDeleteAreaInput {
	readonly areaId: string;
	readonly expectedVersion?: number | undefined;
}

export interface CreateRecurrenceSeriesInput {
	readonly ruleId?: string | undefined;
	readonly firstTaskId?: string | undefined;
	readonly title: string;
	readonly notes?: string | undefined;
	readonly mode: RecurrenceMode;
	readonly anchorField: RecurrenceAnchorField;
	readonly anchorDate: string;
	readonly every: number;
	readonly unit: RecurrenceUnit;
	readonly relativeOffsets?: Partial<RecurrenceRelativeOffsets> | undefined;
	readonly deadlineSpec?: RecurrenceDeadlineSpecInput | null | undefined;
	readonly anchorTz?: string | null | undefined;
	readonly projectId?: string | null | undefined;
	readonly areaId?: string | null | undefined;
	readonly tags?: readonly string[] | undefined;
	readonly priority?: Priority | undefined;
	readonly estimatedMinutes?: number | null | undefined;
	readonly timeboxCapMinutes?: number | null | undefined;
	readonly warningLeadDays?: number | null | undefined;
	readonly alertLevel?: AlertLevel | undefined;
	readonly deferUntil?: string | null | undefined;
	readonly scheduled?: string | null | undefined;
	readonly hardDeadline?: AnchoredDeadlineInput | null | undefined;
}

export interface UpdateRecurrenceRuleInput {
	readonly ruleId: string;
	readonly expectedVersion?: number | undefined;
	readonly title?: string | undefined;
	readonly notes?: string | undefined;
	readonly mode?: RecurrenceMode | undefined;
	readonly anchorField?: RecurrenceAnchorField | undefined;
	readonly anchorDate?: string | undefined;
	readonly every?: number | undefined;
	readonly unit?: RecurrenceUnit | undefined;
	readonly projectId?: string | null | undefined;
	readonly areaId?: string | null | undefined;
	readonly priority?: Priority | undefined;
	readonly alertLevel?: AlertLevel | undefined;
	readonly active?: boolean | undefined;
}

export interface SoftDeleteRecurrenceRuleInput {
	readonly ruleId: string;
	readonly expectedVersion?: number | undefined;
}

export interface RestoreRecurrenceRuleInput {
	readonly ruleId: string;
	readonly expectedVersion?: number | undefined;
}

export interface HardDeleteRecurrenceRuleInput {
	readonly ruleId: string;
	readonly expectedVersion?: number | undefined;
}

export interface UpdateSettingsInput {
	readonly activeAreaId?: string | null | undefined;
	readonly vacationMode?: boolean | undefined;
	readonly todayWipCap?: number | undefined;
	readonly lookaheadHorizonDays?: number | undefined;
	readonly inProgressAgingDays?: number | undefined;
	readonly waitingAgingDays?: number | undefined;
	readonly somedayReviewDays?: number | undefined;
	readonly nudgeWindowStart?: string | undefined;
	readonly nudgeWindowEnd?: string | undefined;
	readonly defaultAlertLevel?: AlertLevel | undefined;
	readonly alertTickIntervalMs?: number | undefined;
}

export interface ConfirmProposalInput {
	readonly proposal: CommandProposal;
	readonly approval: {
		readonly confirmedByUser: boolean;
		readonly confirmedAt?: string | undefined;
	};
}

export interface AppImportJsonlOptions extends ImportJsonlOptions {
	readonly targetDbPath?: string | undefined;
}

export type TaskMutationOutcome =
	| {
			readonly status: "applied";
			readonly task: Task;
			readonly snapshot: DomainSnapshot;
			readonly bundle: MutationBundle;
	  }
	| {
			readonly status: "conflict";
			readonly conflictId: TaskId;
			readonly conflictTask: Task;
			readonly originalTask: Task;
			readonly originalVersion: number;
			readonly expectedVersion: number;
			readonly snapshot: DomainSnapshot;
			readonly bundle: MutationBundle;
	  };

export interface ResolveConflictOutcome {
	readonly originalTask: Task;
	readonly conflictTask: Task;
	readonly snapshot: DomainSnapshot;
	readonly bundle: MutationBundle;
}

export interface BatchTriageOutcome {
	readonly snapshot: DomainSnapshot;
	readonly bundle: MutationBundle;
}

export interface DependencyOutcome {
	readonly dependency: TaskDependency;
	readonly snapshot: DomainSnapshot;
	readonly bundle: MutationBundle;
}

export interface ProjectOutcome {
	readonly project: Project;
	readonly snapshot: DomainSnapshot;
	readonly bundle: MutationBundle;
}

export interface AreaOutcome {
	readonly area: Area;
	readonly snapshot: DomainSnapshot;
	readonly bundle: MutationBundle;
}

export interface RecurrenceSeriesOutcome {
	readonly rule: RecurrenceRule;
	readonly firstTask: Task;
	readonly snapshot: DomainSnapshot;
	readonly bundle: MutationBundle;
}

export interface RecurrenceRuleOutcome {
	readonly rule: RecurrenceRule;
	readonly snapshot: DomainSnapshot;
	readonly bundle: MutationBundle;
}

export interface HardDeleteOutcome {
	readonly deletedId: string;
	readonly snapshot: DomainSnapshot;
	readonly bundle: MutationBundle;
}

export interface SettingsOutcome {
	readonly settings: UserSettings;
	readonly snapshot: DomainSnapshot;
	readonly bundle: MutationBundle;
}

export interface ResolveTimeZoneOptions {
	readonly timeZone?: string | undefined;
	readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface CreateClockProviderOptions extends ResolveTimeZoneOptions {
	readonly now?: (() => Date) | undefined;
}

function pickNonBlankString(value: string | undefined): string | undefined {
	if (value === undefined) {
		return undefined;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

export function resolveConfiguredTimeZone(options?: ResolveTimeZoneOptions): IanaTimeZone {
	const env = options?.env ?? process.env;
	const candidate =
		pickNonBlankString(options?.timeZone) ??
		pickNonBlankString(env["GTD_TZ"]) ??
		pickNonBlankString(env["TZ"]) ??
		pickNonBlankString(Intl.DateTimeFormat().resolvedOptions().timeZone);

	if (candidate === undefined) {
		throw new StorageError(
			"INVALID_DATABASE_STATE",
			"No configured or system IANA time zone is available. Set GTD_TZ to a valid IANA time zone (for example, \"UTC\" or \"America/New_York\").",
		);
	}

	const tzRes = parseIanaTimeZone(candidate, "clock.tz");
	if (!tzRes.ok) {
		throw new StorageError(
			"INVALID_DATABASE_STATE",
			`Invalid configured time zone "${candidate}". Set GTD_TZ to a valid IANA time zone (for example, "UTC" or "America/New_York").`,
		);
	}
	return tzRes.value;
}

export function createClockProvider(options?: CreateClockProviderOptions): () => ClockContext {
	const tz = resolveConfiguredTimeZone(options);
	const nowFn = options?.now ?? (() => new Date());
	return () => {
		const rawIso = nowFn().toISOString();
		const nowRes = parseIsoUtc(rawIso, "clock.nowUtc");
		if (!nowRes.ok) {
			throw new StorageError("INVALID_DATABASE_STATE", nowRes.error.message);
		}
		return createClockContext(nowRes.value, tz);
	};
}

export function defaultClockProvider(): ClockContext {
	const rawIso = new Date().toISOString();
	const nowRes = parseIsoUtc(rawIso, "clock.nowUtc");
	if (!nowRes.ok) {
		throw new StorageError("INVALID_DATABASE_STATE", nowRes.error.message);
	}
	const tz = resolveConfiguredTimeZone();
	return createClockContext(nowRes.value, tz);
}

function validateExpectedVersion(
	expectedVersion: number | undefined,
): Result<number | undefined, DomainError> {
	if (expectedVersion === undefined) {
		return ok(undefined);
	}
	if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
		return err({
			code: "INVALID_INPUT",
			field: "expectedVersion",
			message: "expectedVersion must be a positive integer.",
		});
	}
	return ok(expectedVersion);
}

function checkExpectedEntityVersion(
	entityType: "project" | "recurrence_rule",
	entity: { readonly id: string; readonly version: number; readonly conflictOf: string | null } | undefined,
	expectedVersion: number | undefined,
): AppError | null {
	if (
		expectedVersion === undefined ||
		entity === undefined ||
		entity.conflictOf !== null ||
		entity.version === expectedVersion
	) {
		return null;
	}
	const label = entityType === "project" ? "Project" : "RecurrenceRule";
	return {
		code: "CONFLICT",
		field: "expectedVersion",
		message: `${label} ${entity.id} version mismatch: expected ${expectedVersion}, actual ${entity.version}.`,
		details: {
			entityType,
			entityId: entity.id,
			expectedVersion,
			actualVersion: entity.version,
		},
	};
}

function parseOptionalNullable<T>(
	raw: string | null | undefined,
	parser: (val: unknown, field: string) => Result<T, DomainError>,
	field: string,
): Result<T | null | undefined, DomainError> {
	if (raw === undefined) {
		return ok(undefined);
	}
	if (raw === null) {
		return ok(null);
	}
	return parser(raw, field);
}

function parseOptionalTags(
	tags: readonly string[] | undefined,
): Result<readonly TagSlug[] | undefined, DomainError> {
	if (tags === undefined) {
		return ok(undefined);
	}
	const parsed: TagSlug[] = [];
	const seen = new Set<TagSlug>();
	for (let i = 0; i < tags.length; i += 1) {
		const res = parseTagSlug(tags[i], `tags[${i}]`);
		if (!res.ok) {
			return res;
		}
		if (!seen.has(res.value)) {
			seen.add(res.value);
			parsed.push(res.value);
		}
	}
	return ok(parsed);
}

function parseAnchoredDeadlineInput(
	raw: AnchoredDeadlineInput | null | undefined,
	field = "hardDeadline",
): Result<AnchoredDeadline | null | undefined, DomainError> {
	if (raw === undefined) {
		return ok(undefined);
	}
	if (raw === null) {
		return ok(null);
	}
	if (raw.kind === "date") {
		const d = parsePlainDate(raw.date, `${field}.date`);
		if (!d.ok) {
			return d;
		}
		const tz = parseIanaTimeZone(raw.tz, `${field}.tz`);
		if (!tz.ok) {
			return tz;
		}
		return ok({ kind: "date", date: d.value, tz: tz.value });
	}
	if (raw.kind === "instant") {
		const u = parseIsoUtc(raw.utc, `${field}.utc`);
		if (!u.ok) {
			return u;
		}
		const tz = parseIanaTimeZone(raw.originTz, `${field}.originTz`);
		if (!tz.ok) {
			return tz;
		}
		return ok({ kind: "instant", utc: u.value, originTz: tz.value });
	}
	return err({
		code: "INVALID_INPUT",
		field,
		message: "hardDeadline.kind must be 'date' or 'instant'.",
	});
}

function parseRecurrenceDeadlineSpecInput(
	raw: RecurrenceDeadlineSpecInput | null | undefined,
): Result<RecurrenceDeadlineSpec | null | undefined, DomainError> {
	if (raw === undefined) {
		return ok(undefined);
	}
	if (raw === null) {
		return ok(null);
	}
	if (raw.kind === "date") {
		const tz = parseIanaTimeZone(raw.tz, "deadlineSpec.tz");
		if (!tz.ok) {
			return tz;
		}
		return ok({ kind: "date", tz: tz.value });
	}
	const tz = parseIanaTimeZone(raw.originTz, "deadlineSpec.originTz");
	if (!tz.ok) {
		return tz;
	}
	return ok({ kind: "instant", localTimeHMS: raw.localTimeHMS, originTz: tz.value });
}

function parseTaskFieldsInput(input: TaskFieldsInput): Result<TaskEditableFields, DomainError> {
	const projectIdRes = parseOptionalNullable(input.projectId, parseProjectId, "projectId");
	if (!projectIdRes.ok) {
		return projectIdRes;
	}
	const areaIdRes = parseOptionalNullable(input.areaId, parseAreaId, "areaId");
	if (!areaIdRes.ok) {
		return areaIdRes;
	}
	const tagsRes = parseOptionalTags(input.tags);
	if (!tagsRes.ok) {
		return tagsRes;
	}
	const deferRes = parseOptionalNullable(input.deferUntil, parsePlainDate, "deferUntil");
	if (!deferRes.ok) {
		return deferRes;
	}
	const schedRes = parseOptionalNullable(input.scheduled, parsePlainDate, "scheduled");
	if (!schedRes.ok) {
		return schedRes;
	}
	const commitRes = parseOptionalNullable(
		input.committedForDate,
		parsePlainDate,
		"committedForDate",
	);
	if (!commitRes.ok) {
		return commitRes;
	}
	const deadlineRes = parseAnchoredDeadlineInput(input.hardDeadline, "hardDeadline");
	if (!deadlineRes.ok) {
		return deadlineRes;
	}

	return ok({
		title: input.title,
		notes: input.notes,
		projectId: projectIdRes.value,
		areaId: areaIdRes.value,
		tags: tagsRes.value,
		priority: input.priority,
		estimatedMinutes: input.estimatedMinutes,
		timeboxCapMinutes: input.timeboxCapMinutes,
		deferUntil: deferRes.value,
		scheduled: schedRes.value,
		committedForDate: commitRes.value,
		hardDeadline: deadlineRes.value,
		warningLeadDays: input.warningLeadDays,
		alertLevel: input.alertLevel,
	});
}

function hasEditableTaskFields(fields: TaskEditableFields): boolean {
	return (
		fields.title !== undefined ||
		fields.notes !== undefined ||
		fields.projectId !== undefined ||
		fields.areaId !== undefined ||
		fields.tags !== undefined ||
		fields.priority !== undefined ||
		fields.estimatedMinutes !== undefined ||
		fields.timeboxCapMinutes !== undefined ||
		fields.deferUntil !== undefined ||
		fields.scheduled !== undefined ||
		fields.committedForDate !== undefined ||
		fields.hardDeadline !== undefined ||
		fields.warningLeadDays !== undefined ||
		fields.alertLevel !== undefined
	);
}

function mergeBundles(first: MutationBundle, second: MutationBundle): MutationBundle {
	const taskMap = new Map<TaskId, Task>();
	for (const t of first.changedTasks) {
		taskMap.set(t.id, t);
	}
	for (const t of second.changedTasks) {
		taskMap.set(t.id, t);
	}

	const ruleMap = new Map<RecurrenceRuleId, RecurrenceRule>();
	for (const r of first.changedRecurrenceRules) {
		ruleMap.set(r.id, r);
	}
	for (const r of second.changedRecurrenceRules) {
		ruleMap.set(r.id, r);
	}

	const events: DomainEventDraft[] = [...first.events, ...second.events];
	return {
		snapshot: second.snapshot,
		events,
		changedTasks: [...taskMap.values()],
		changedProjects: [...first.changedProjects, ...second.changedProjects],
		changedAreas: [...first.changedAreas, ...second.changedAreas],
		changedRecurrenceRules: [...ruleMap.values()],
		addedDependencies: [...first.addedDependencies, ...second.addedDependencies],
		removedDependencies: [...first.removedDependencies, ...second.removedDependencies],
		settingsChanged: first.settingsChanged || second.settingsChanged,
	};
}

function buildIncomingLifecycle(
	existing: Task,
	targetStatus: TaskStatus,
	waitingOn: string | undefined,
	followUpAt: IsoUtc | null | undefined,
	dropReason: DropReason | undefined,
	clock: ClockContext,
): Result<TaskLifecycle, DomainError> {
	switch (targetStatus) {
		case "Inbox":
			return err({
				code: "ILLEGAL_TRANSITION",
				message: `Cannot transition into Inbox from ${existing.lifecycle.status}.`,
			});
		case "Active":
			return ok({ status: "Active" });
		case "InProgress":
			return ok({
				status: "InProgress",
				stateEnteredAt: clock.nowUtc,
				timeboxBaselineAt: clock.nowUtc,
			});
		case "Waiting": {
			const trimmed = waitingOn !== undefined ? waitingOn.trim() : "";
			if (trimmed.length === 0) {
				return err({
					code: "INVARIANT_VIOLATION",
					field: "waitingOn",
					message: "Waiting state requires non-empty waitingOn (INV-02).",
				});
			}
			return ok({
				status: "Waiting",
				waitingOn: trimmed,
				waitingSince: clock.nowUtc,
				followUpAt: followUpAt ?? null,
			});
		}
		case "Someday":
			return ok({
				status: "Someday",
				parkedAt: clock.nowUtc,
				lastReviewedAt: null,
			});
		case "Done":
			return ok({ status: "Done", completedAt: clock.nowUtc });
		case "Skipped":
			return ok({ status: "Skipped", skippedAt: clock.nowUtc });
		case "Dropped":
			if (dropReason === undefined) {
				return err({
					code: "INVARIANT_VIOLATION",
					field: "dropReason",
					message: "Dropped state requires dropReason (INV-04).",
				});
			}
			return ok({
				status: "Dropped",
				droppedAt: clock.nowUtc,
				dropReason,
			});
	}
}

export class GtdAppService {
	private readonly db: DatabaseSync;
	private readonly clockProvider: () => ClockContext;
	private readonly idGenerator: () => string;

	constructor(options: GtdAppServiceOptions) {
		this.db = options.db;
		this.clockProvider = options.clockProvider ?? defaultClockProvider;
		this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID());
	}

	private nextTaskId(field = "id"): Result<TaskId, DomainError> {
		return parseTaskId(this.idGenerator(), field);
	}

	private validateConflictForeignKeys(
		snapshot: DomainSnapshot,
		incoming: ConflictIncomingPayload,
	): DomainError | null {
		if (incoming.projectId !== undefined && incoming.projectId !== null) {
			const proj = snapshot.projects.find((p) => p.id === incoming.projectId);
			if (proj === undefined) {
				return {
					code: "NOT_FOUND",
					field: "projectId",
					message: `Project ${incoming.projectId} does not exist.`,
				};
			}
		}
		const effectiveProjectId = incoming.projectId;
		if (
			(effectiveProjectId === undefined || effectiveProjectId === null) &&
			incoming.areaId !== undefined &&
			incoming.areaId !== null
		) {
			const area = snapshot.areas.find((a) => a.id === incoming.areaId);
			if (area === undefined) {
				return {
					code: "NOT_FOUND",
					field: "areaId",
					message: `Area ${incoming.areaId} does not exist.`,
				};
			}
		}
		return null;
	}

	private recordConflict(
		snapshot: DomainSnapshot,
		original: Task,
		expectedVersion: number,
		incoming: ConflictIncomingPayload,
		clock: ClockContext,
	): Result<TaskMutationOutcome, DomainError> {
		const fkErr = this.validateConflictForeignKeys(snapshot, incoming);
		if (fkErr !== null) {
			return err(fkErr);
		}
		const conflictIdRes = this.nextTaskId("conflictTaskId");
		if (!conflictIdRes.ok) {
			return conflictIdRes;
		}
		const res = applyTaskCommand(
			snapshot,
			{
				kind: "RecordTaskConflict",
				originalTaskId: original.id,
				conflictTaskId: conflictIdRes.value,
				incoming,
			},
			clock,
		);
		if (!res.ok) {
			return res;
		}
		persistMutationBundle(this.db, res.value, this.idGenerator);
		const conflictTask = res.value.changedTasks[0]!;
		return ok({
			status: "conflict",
			conflictId: conflictTask.id,
			conflictTask,
			originalTask: original,
			originalVersion: original.version,
			expectedVersion,
			snapshot: res.value.snapshot,
			bundle: res.value,
		});
	}

	private executeTaskLookup(
		snapshot: DomainSnapshot,
		taskId: TaskId,
	): Result<Task, DomainError> {
		const existing = snapshot.tasks.find((t) => t.id === taskId);
		if (existing === undefined) {
			return err({ code: "NOT_FOUND", message: `Task ${taskId} not found.` });
		}
		if (existing.conflictOf !== null) {
			return err({
				code: "CONFLICT",
				message: `Conflict copy ${taskId} can only be handled via ResolveConflict.`,
			});
		}
		return ok(existing);
	}

	captureInboxTask(
		input: CaptureInboxTaskInput,
	): Result<{ readonly task: Task; readonly snapshot: DomainSnapshot; readonly bundle: MutationBundle }, DomainError> {
		const idRes = input.id !== undefined ? parseTaskId(input.id, "id") : this.nextTaskId("id");
		if (!idRes.ok) {
			return idRes;
		}
		const fieldsRes = parseTaskFieldsInput(input);
		if (!fieldsRes.ok) {
			return fieldsRes;
		}
		const ruleIdRes = parseOptionalNullable(
			input.recurrenceRuleId,
			parseRecurrenceRuleId,
			"recurrenceRuleId",
		);
		if (!ruleIdRes.ok) {
			return ruleIdRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const res = applyTaskCommand(
				snapshot,
				{
					kind: "CaptureTask",
					...fieldsRes.value,
					id: idRes.value,
					title: input.title,
					recurrenceRuleId: ruleIdRes.value,
					occurrenceIndex: input.occurrenceIndex,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				task: res.value.changedTasks[0]!,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	updateTask(input: UpdateTaskInput): Result<TaskMutationOutcome, DomainError> {
		const taskIdRes = parseTaskId(input.taskId, "taskId");
		if (!taskIdRes.ok) {
			return taskIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}
		const fieldsRes = parseTaskFieldsInput(input);
		if (!fieldsRes.ok) {
			return fieldsRes;
		}
		const followUpRes = parseOptionalNullable(input.followUpAt, parseIsoUtc, "followUpAt");
		if (!followUpRes.ok) {
			return followUpRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const existingRes = this.executeTaskLookup(snapshot, taskIdRes.value);
			if (!existingRes.ok) {
				return existingRes;
			}
			const existing = existingRes.value;

			if (expRes.value !== undefined && existing.version !== expRes.value) {
				let incomingLifecycle: TaskLifecycle | undefined;
				if (
					input.waitingOn !== undefined ||
					followUpRes.value !== undefined ||
					input.resetWaitingSince === true
				) {
					if (existing.lifecycle.status === "Waiting") {
						incomingLifecycle = {
							status: "Waiting",
							waitingOn:
								input.waitingOn !== undefined && input.waitingOn.trim().length > 0
									? input.waitingOn.trim()
									: existing.lifecycle.waitingOn,
							waitingSince:
								input.resetWaitingSince === true
									? clock.nowUtc
									: existing.lifecycle.waitingSince,
							followUpAt:
								followUpRes.value !== undefined
									? followUpRes.value
									: existing.lifecycle.followUpAt,
						};
					}
				}
				return this.recordConflict(
					snapshot,
					existing,
					expRes.value,
					{ ...fieldsRes.value, lifecycle: incomingLifecycle },
					clock,
				);
			}

			const res = applyTaskCommand(
				snapshot,
				{
					kind: "UpdateTask",
					taskId: existing.id,
					...fieldsRes.value,
					waitingOn: input.waitingOn,
					followUpAt: followUpRes.value,
					resetWaitingSince: input.resetWaitingSince,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				status: "applied",
				task: res.value.changedTasks[0]!,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	transitionTask(input: TransitionTaskInput): Result<TaskMutationOutcome, DomainError> {
		const taskIdRes = parseTaskId(input.taskId, "taskId");
		if (!taskIdRes.ok) {
			return taskIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}
		const followUpRes = parseOptionalNullable(input.followUpAt, parseIsoUtc, "followUpAt");
		if (!followUpRes.ok) {
			return followUpRes;
		}
		const nextIdRes =
			input.nextOccurrenceTaskId !== undefined
				? parseTaskId(input.nextOccurrenceTaskId, "nextOccurrenceTaskId")
				: ok(undefined);
		if (!nextIdRes.ok) {
			return nextIdRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const existingRes = this.executeTaskLookup(snapshot, taskIdRes.value);
			if (!existingRes.ok) {
				return existingRes;
			}
			const existing = existingRes.value;

			if (expRes.value !== undefined && existing.version !== expRes.value) {
				const lifecycleRes = buildIncomingLifecycle(
					existing,
					input.targetStatus,
					input.waitingOn,
					followUpRes.value,
					input.dropReason,
					clock,
				);
				if (!lifecycleRes.ok) {
					return lifecycleRes;
				}
				return this.recordConflict(
					snapshot,
					existing,
					expRes.value,
					{ lifecycle: lifecycleRes.value },
					clock,
				);
			}

			const res = applyTaskCommand(
				snapshot,
				{
					kind: "TransitionTask",
					taskId: existing.id,
					targetStatus: input.targetStatus,
					waitingOn: input.waitingOn,
					followUpAt: followUpRes.value,
					dropReason: input.dropReason,
					seriesAction: input.seriesAction,
					supersedeOpenSuccessor: input.supersedeOpenSuccessor,
					nextOccurrenceTaskId: nextIdRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			const updated = res.value.snapshot.tasks.find((t) => t.id === existing.id)!;
			return ok({
				status: "applied",
				task: updated,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	triageTask(input: TriageTaskInput): Result<TaskMutationOutcome, DomainError> {
		const taskIdRes = parseTaskId(input.taskId, "taskId");
		if (!taskIdRes.ok) {
			return taskIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}
		const fieldsRes = parseTaskFieldsInput(input);
		if (!fieldsRes.ok) {
			return fieldsRes;
		}
		const followUpRes = parseOptionalNullable(input.followUpAt, parseIsoUtc, "followUpAt");
		if (!followUpRes.ok) {
			return followUpRes;
		}
		const nextIdRes =
			input.nextOccurrenceTaskId !== undefined
				? parseTaskId(input.nextOccurrenceTaskId, "nextOccurrenceTaskId")
				: ok(undefined);
		if (!nextIdRes.ok) {
			return nextIdRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const existingRes = this.executeTaskLookup(snapshot, taskIdRes.value);
			if (!existingRes.ok) {
				return existingRes;
			}
			const existing = existingRes.value;

			if (expRes.value !== undefined && existing.version !== expRes.value) {
				let incomingLifecycle: TaskLifecycle | undefined;
				if (input.targetStatus !== undefined) {
					const lcRes = buildIncomingLifecycle(
						existing,
						input.targetStatus,
						input.waitingOn,
						followUpRes.value,
						input.dropReason,
						clock,
					);
					if (!lcRes.ok) {
						return lcRes;
					}
					incomingLifecycle = lcRes.value;
				}
				return this.recordConflict(
					snapshot,
					existing,
					expRes.value,
					{ ...fieldsRes.value, lifecycle: incomingLifecycle },
					clock,
				);
			}

			let workingBundle: MutationBundle | null = null;
			let workingSnapshot = snapshot;
			const shouldUpdateFields =
				hasEditableTaskFields(fieldsRes.value) ||
				((input.targetStatus === undefined || input.targetStatus === existing.lifecycle.status) &&
					(input.waitingOn !== undefined || followUpRes.value !== undefined));

			if (shouldUpdateFields) {
				const updateRes = applyTaskCommand(
					workingSnapshot,
					{
						kind: "UpdateTask",
						taskId: existing.id,
						...fieldsRes.value,
						waitingOn:
							input.targetStatus === undefined || input.targetStatus === existing.lifecycle.status
								? input.waitingOn
								: undefined,
						followUpAt:
							input.targetStatus === undefined || input.targetStatus === existing.lifecycle.status
								? followUpRes.value
								: undefined,
					},
					clock,
				);
				if (!updateRes.ok) {
					return updateRes;
				}
				workingBundle = updateRes.value;
				workingSnapshot = updateRes.value.snapshot;
			}

			const currentAfterUpdate = workingSnapshot.tasks.find((t) => t.id === existing.id)!;
			if (input.targetStatus !== undefined && input.targetStatus !== currentAfterUpdate.lifecycle.status) {
				const transRes = applyTaskCommand(
					workingSnapshot,
					{
						kind: "TransitionTask",
						taskId: existing.id,
						targetStatus: input.targetStatus,
						waitingOn: input.waitingOn,
						followUpAt: followUpRes.value,
						dropReason: input.dropReason,
						seriesAction: input.seriesAction,
						supersedeOpenSuccessor: input.supersedeOpenSuccessor,
						nextOccurrenceTaskId: nextIdRes.value,
					},
					clock,
				);
				if (!transRes.ok) {
					return transRes;
				}
				workingBundle =
					workingBundle !== null ? mergeBundles(workingBundle, transRes.value) : transRes.value;
				workingSnapshot = transRes.value.snapshot;
			}

			if (workingBundle === null) {
				return ok({
					status: "applied",
					task: currentAfterUpdate,
					snapshot: workingSnapshot,
					bundle: {
						snapshot: workingSnapshot,
						events: [],
						changedTasks: [],
						changedProjects: [],
						changedAreas: [],
						changedRecurrenceRules: [],
						addedDependencies: [],
						removedDependencies: [],
						settingsChanged: false,
					},
				});
			}

			persistMutationBundle(this.db, workingBundle, this.idGenerator);
			const finalTask = workingSnapshot.tasks.find((t) => t.id === existing.id)!;
			return ok({
				status: "applied",
				task: finalTask,
				snapshot: workingSnapshot,
				bundle: workingBundle,
			});
		});
	}

	extendTimebox(input: ExtendTimeboxInput): Result<TaskMutationOutcome, DomainError> {
		const taskIdRes = parseTaskId(input.taskId, "taskId");
		if (!taskIdRes.ok) {
			return taskIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const existingRes = this.executeTaskLookup(snapshot, taskIdRes.value);
			if (!existingRes.ok) {
				return existingRes;
			}
			const existing = existingRes.value;

			if (expRes.value !== undefined && existing.version !== expRes.value) {
				const incoming: ConflictIncomingPayload = {
					timeboxCapMinutes: input.newTimeboxCapMinutes,
					lifecycle:
						existing.lifecycle.status === "InProgress"
							? {
									status: "InProgress",
									stateEnteredAt: existing.lifecycle.stateEnteredAt,
									timeboxBaselineAt: clock.nowUtc,
								}
							: existing.lifecycle,
				};
				return this.recordConflict(snapshot, existing, expRes.value, incoming, clock);
			}

			const res = applyTaskCommand(
				snapshot,
				{
					kind: "ExtendTimebox",
					taskId: existing.id,
					newTimeboxCapMinutes: input.newTimeboxCapMinutes,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				status: "applied",
				task: res.value.changedTasks[0]!,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	commitForToday(input: CommitForTodayInput): Result<TaskMutationOutcome, DomainError> {
		const taskIdRes = parseTaskId(input.taskId, "taskId");
		if (!taskIdRes.ok) {
			return taskIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}
		const dateRes = parseOptionalNullable(
			input.committedForDate,
			parsePlainDate,
			"committedForDate",
		);
		if (!dateRes.ok) {
			return dateRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const existingRes = this.executeTaskLookup(snapshot, taskIdRes.value);
			if (!existingRes.ok) {
				return existingRes;
			}
			const existing = existingRes.value;

			if (expRes.value !== undefined && existing.version !== expRes.value) {
				const targetDate = dateRes.value !== undefined ? dateRes.value : clock.localDate;
				return this.recordConflict(
					snapshot,
					existing,
					expRes.value,
					{ committedForDate: targetDate },
					clock,
				);
			}

			const res = applyTaskCommand(
				snapshot,
				{
					kind: "CommitForToday",
					taskId: existing.id,
					committedForDate: dateRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				status: "applied",
				task: res.value.changedTasks[0]!,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	batchOverdueTriage(input: BatchOverdueTriageInput): Result<BatchTriageOutcome, DomainError> {
		const parsedItems: { readonly item: OverdueTriageItem; readonly expectedVersion?: number | undefined }[] = [];

		for (let i = 0; i < input.items.length; i += 1) {
			const raw = input.items[i]!;
			const taskIdRes = parseTaskId(raw.taskId, `items[${i}].taskId`);
			if (!taskIdRes.ok) {
				return taskIdRes;
			}
			const expRes = validateExpectedVersion(raw.expectedVersion);
			if (!expRes.ok) {
				return expRes;
			}

			let parsedAction: OverdueTriageAction;
			switch (raw.action.kind) {
				case "reschedule": {
					const c = parseOptionalNullable(
						raw.action.committedForDate,
						parsePlainDate,
						`items[${i}].action.committedForDate`,
					);
					if (!c.ok) return c;
					const s = parseOptionalNullable(
						raw.action.scheduled,
						parsePlainDate,
						`items[${i}].action.scheduled`,
					);
					if (!s.ok) return s;
					const d = parseOptionalNullable(
						raw.action.deferUntil,
						parsePlainDate,
						`items[${i}].action.deferUntil`,
					);
					if (!d.ok) return d;
					const h = parseAnchoredDeadlineInput(
						raw.action.hardDeadline,
						`items[${i}].action.hardDeadline`,
					);
					if (!h.ok) return h;
					const f = parseOptionalNullable(
						raw.action.followUpAt,
						parseIsoUtc,
						`items[${i}].action.followUpAt`,
					);
					if (!f.ok) return f;
					parsedAction = {
						kind: "reschedule",
						committedForDate: c.value,
						scheduled: s.value,
						deferUntil: d.value,
						hardDeadline: h.value,
						followUpAt: f.value,
						activateIfWaiting: raw.action.activateIfWaiting,
					};
					break;
				}
				case "defer": {
					const d = parsePlainDate(raw.action.deferUntil, `items[${i}].action.deferUntil`);
					if (!d.ok) return d;
					parsedAction = { kind: "defer", deferUntil: d.value };
					break;
				}
				case "wait": {
					const f = parseOptionalNullable(
						raw.action.followUpAt,
						parseIsoUtc,
						`items[${i}].action.followUpAt`,
					);
					if (!f.ok) return f;
					parsedAction = { kind: "wait", waitingOn: raw.action.waitingOn, followUpAt: f.value };
					break;
				}
				case "someday":
					parsedAction = { kind: "someday" };
					break;
				case "done": {
					const n =
						raw.action.nextOccurrenceTaskId !== undefined
							? parseTaskId(raw.action.nextOccurrenceTaskId, `items[${i}].action.nextOccurrenceTaskId`)
							: ok(undefined);
					if (!n.ok) return n;
					parsedAction = { kind: "done", nextOccurrenceTaskId: n.value };
					break;
				}
				case "skip": {
					const n =
						raw.action.nextOccurrenceTaskId !== undefined
							? parseTaskId(raw.action.nextOccurrenceTaskId, `items[${i}].action.nextOccurrenceTaskId`)
							: ok(undefined);
					if (!n.ok) return n;
					parsedAction = { kind: "skip", nextOccurrenceTaskId: n.value };
					break;
				}
				case "drop": {
					const n =
						raw.action.nextOccurrenceTaskId !== undefined
							? parseTaskId(raw.action.nextOccurrenceTaskId, `items[${i}].action.nextOccurrenceTaskId`)
							: ok(undefined);
					if (!n.ok) return n;
					parsedAction = {
						kind: "drop",
						dropReason: raw.action.dropReason,
						seriesAction: raw.action.seriesAction,
						nextOccurrenceTaskId: n.value,
					};
					break;
				}
			}
			parsedItems.push({
				item: { taskId: taskIdRes.value, action: parsedAction },
				expectedVersion: expRes.value,
			});
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();

			for (const entry of parsedItems) {
				if (entry.expectedVersion !== undefined) {
					const existing = snapshot.tasks.find((t) => t.id === entry.item.taskId);
					if (existing !== undefined && existing.version !== entry.expectedVersion) {
						return err({
							code: "CONFLICT",
							field: "expectedVersion",
							message: `Task ${existing.id} version mismatch: expected ${entry.expectedVersion}, actual ${existing.version}.`,
							details: {
								taskId: existing.id,
								expectedVersion: entry.expectedVersion,
								actualVersion: existing.version,
							},
						});
					}
				}
			}

			const res = applyTaskCommand(
				snapshot,
				{ kind: "BatchOverdueTriage", items: parsedItems.map((p) => p.item) },
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({ snapshot: res.value.snapshot, bundle: res.value });
		});
	}

	reviewSomedayTask(input: ReviewSomedayTaskInput): Result<TaskMutationOutcome, DomainError> {
		const taskIdRes = parseTaskId(input.taskId, "taskId");
		if (!taskIdRes.ok) {
			return taskIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const existingRes = this.executeTaskLookup(snapshot, taskIdRes.value);
			if (!existingRes.ok) {
				return existingRes;
			}
			const existing = existingRes.value;

			if (expRes.value !== undefined && existing.version !== expRes.value) {
				const incoming: ConflictIncomingPayload = {
					lifecycle:
						existing.lifecycle.status === "Someday"
							? {
									status: "Someday",
									parkedAt: existing.lifecycle.parkedAt,
									lastReviewedAt: clock.nowUtc,
								}
							: existing.lifecycle,
				};
				return this.recordConflict(snapshot, existing, expRes.value, incoming, clock);
			}

			const res = applyTaskCommand(
				snapshot,
				{ kind: "ReviewSomedayTask", taskId: existing.id },
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				status: "applied",
				task: res.value.changedTasks[0]!,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	softDeleteTask(input: SoftDeleteTaskInput): Result<TaskMutationOutcome, DomainError> {
		const taskIdRes = parseTaskId(input.taskId, "taskId");
		if (!taskIdRes.ok) {
			return taskIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}
		const nextIdRes =
			input.nextOccurrenceTaskId !== undefined
				? parseTaskId(input.nextOccurrenceTaskId, "nextOccurrenceTaskId")
				: ok(undefined);
		if (!nextIdRes.ok) {
			return nextIdRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const existingRes = this.executeTaskLookup(snapshot, taskIdRes.value);
			if (!existingRes.ok) {
				return existingRes;
			}
			const existing = existingRes.value;

			if (expRes.value !== undefined && existing.version !== expRes.value) {
				return this.recordConflict(snapshot, existing, expRes.value, {}, clock);
			}

			const res = applyTaskCommand(
				snapshot,
				{
					kind: "SoftDeleteTask",
					taskId: existing.id,
					seriesAction: input.seriesAction,
					nextOccurrenceTaskId: nextIdRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			const updated = res.value.snapshot.tasks.find((t) => t.id === existing.id)!;
			return ok({
				status: "applied",
				task: updated,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	restoreTask(input: RestoreTaskInput): Result<TaskMutationOutcome, DomainError> {
		const taskIdRes = parseTaskId(input.taskId, "taskId");
		if (!taskIdRes.ok) {
			return taskIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const existingRes = this.executeTaskLookup(snapshot, taskIdRes.value);
			if (!existingRes.ok) {
				return existingRes;
			}
			const existing = existingRes.value;

			if (expRes.value !== undefined && existing.version !== expRes.value) {
				return this.recordConflict(
					snapshot,
					existing,
					expRes.value,
					{
						lifecycle:
							input.restoreToInbox === true ? { status: "Inbox" } : existing.lifecycle,
						...(input.restoreToInbox === true ? { committedForDate: null } : {}),
					},
					clock,
				);
			}

			const res = applyTaskCommand(
				snapshot,
				{
					kind: "RestoreTask",
					taskId: existing.id,
					supersedeOpenSuccessor: input.supersedeOpenSuccessor,
					restoreToInbox: input.restoreToInbox,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			const updated = res.value.snapshot.tasks.find((t) => t.id === existing.id)!;
			return ok({
				status: "applied",
				task: updated,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	hardDeleteTask(input: HardDeleteTaskInput): Result<HardDeleteOutcome, AppError> {
		const taskIdRes = parseTaskId(input.taskId, "taskId");
		if (!taskIdRes.ok) {
			return taskIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const existing = snapshot.tasks.find((t) => t.id === taskIdRes.value);
			if (existing !== undefined && expRes.value !== undefined && existing.version !== expRes.value) {
				return err({
					code: "CONFLICT",
					field: "expectedVersion",
					message: `Task ${existing.id} version mismatch: expected ${expRes.value}, actual ${existing.version}.`,
					details: {
						entityType: "task",
						entityId: existing.id,
						expectedVersion: expRes.value,
						actualVersion: existing.version,
					},
				});
			}

			const res = applyTaskCommand(
				snapshot,
				{
					kind: "HardDeleteTask",
					taskId: taskIdRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				deletedId: taskIdRes.value,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	resolveTaskConflict(
		input: ResolveTaskConflictInput,
	): Result<ResolveConflictOutcome, DomainError> {
		const origIdRes = parseTaskId(input.originalTaskId, "originalTaskId");
		if (!origIdRes.ok) {
			return origIdRes;
		}
		const confIdRes = parseTaskId(input.conflictTaskId, "conflictTaskId");
		if (!confIdRes.ok) {
			return confIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedOriginalVersion);
		if (!expRes.ok) {
			return expRes;
		}
		let parsedMergedFields: TaskMergePatch | undefined;
		if (input.mergedFields !== undefined) {
			const fieldsRes = parseTaskFieldsInput(input.mergedFields);
			if (!fieldsRes.ok) {
				return fieldsRes;
			}
			parsedMergedFields = {
				...fieldsRes.value,
				lifecycle: input.mergedFields.lifecycle,
			};
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();

			if (expRes.value !== undefined) {
				const original = snapshot.tasks.find((t) => t.id === origIdRes.value);
				if (original !== undefined && original.version !== expRes.value) {
					return err({
						code: "CONFLICT",
						field: "expectedOriginalVersion",
						message: `Original task ${original.id} version mismatch: expected ${expRes.value}, actual ${original.version}.`,
						details: {
							originalTaskId: original.id,
							expectedVersion: expRes.value,
							actualVersion: original.version,
						},
					});
				}
			}

			const res = applyTaskCommand(
				snapshot,
				{
					kind: "ResolveConflict",
					originalTaskId: origIdRes.value,
					conflictTaskId: confIdRes.value,
					resolution: input.resolution,
					mergedFields: parsedMergedFields,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			const originalTask = res.value.snapshot.tasks.find((t) => t.id === origIdRes.value)!;
			const conflictTask = res.value.snapshot.tasks.find((t) => t.id === confIdRes.value)!;
			return ok({
				originalTask,
				conflictTask,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	addDependency(input: DependencyMutationInput): Result<DependencyOutcome, DomainError> {
		const upRes = parseTaskId(input.upstreamTaskId, "upstreamTaskId");
		if (!upRes.ok) {
			return upRes;
		}
		const downRes = parseTaskId(input.downstreamTaskId, "downstreamTaskId");
		if (!downRes.ok) {
			return downRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const res = applyTaskCommand(
				snapshot,
				{
					kind: "AddDependency",
					upstreamTaskId: upRes.value,
					downstreamTaskId: downRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				dependency: { upstreamTaskId: upRes.value, downstreamTaskId: downRes.value },
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	removeDependency(input: DependencyMutationInput): Result<DependencyOutcome, DomainError> {
		const upRes = parseTaskId(input.upstreamTaskId, "upstreamTaskId");
		if (!upRes.ok) {
			return upRes;
		}
		const downRes = parseTaskId(input.downstreamTaskId, "downstreamTaskId");
		if (!downRes.ok) {
			return downRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const res = applyTaskCommand(
				snapshot,
				{
					kind: "RemoveDependency",
					upstreamTaskId: upRes.value,
					downstreamTaskId: downRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				dependency: { upstreamTaskId: upRes.value, downstreamTaskId: downRes.value },
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	createProject(input: CreateProjectInput): Result<ProjectOutcome, DomainError> {
		const idRes =
			input.id !== undefined
				? parseProjectId(input.id, "id")
				: parseProjectId(this.idGenerator(), "id");
		if (!idRes.ok) {
			return idRes;
		}
		const areaIdRes = parseOptionalNullable(input.areaId, parseAreaId, "areaId");
		if (!areaIdRes.ok) {
			return areaIdRes;
		}
		const targetDateRes = parseOptionalNullable(
			input.internalTargetDate,
			parsePlainDate,
			"internalTargetDate",
		);
		if (!targetDateRes.ok) {
			return targetDateRes;
		}
		const deadlineRes = parseAnchoredDeadlineInput(input.hardDeadline, "hardDeadline");
		if (!deadlineRes.ok) {
			return deadlineRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const res = applyProjectCommand(
				snapshot,
				{
					kind: "CreateProject",
					id: idRes.value,
					title: input.title,
					notes: input.notes,
					status: input.status,
					areaId: areaIdRes.value,
					internalTargetDate: targetDateRes.value,
					hardDeadline: deadlineRes.value,
					warningLeadDays: input.warningLeadDays,
					alertLevel: input.alertLevel,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				project: res.value.changedProjects[0]!,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	updateProject(input: UpdateProjectInput): Result<ProjectOutcome, DomainError> {
		const projectIdRes = parseProjectId(input.projectId, "projectId");
		if (!projectIdRes.ok) {
			return projectIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}
		const areaIdRes = parseOptionalNullable(input.areaId, parseAreaId, "areaId");
		if (!areaIdRes.ok) {
			return areaIdRes;
		}
		const targetDateRes = parseOptionalNullable(
			input.internalTargetDate,
			parsePlainDate,
			"internalTargetDate",
		);
		if (!targetDateRes.ok) {
			return targetDateRes;
		}
		const deadlineRes = parseAnchoredDeadlineInput(input.hardDeadline, "hardDeadline");
		if (!deadlineRes.ok) {
			return deadlineRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			if (expRes.value !== undefined) {
				const existing = snapshot.projects.find((p) => p.id === projectIdRes.value);
				if (existing !== undefined && existing.version !== expRes.value) {
					return err({
						code: "CONFLICT",
						field: "expectedVersion",
						message: `Project ${existing.id} version mismatch: expected ${expRes.value}, actual ${existing.version}.`,
						details: {
							entityType: "project",
							entityId: existing.id,
							expectedVersion: expRes.value,
							actualVersion: existing.version,
						},
					});
				}
			}

			const res = applyProjectCommand(
				snapshot,
				{
					kind: "UpdateProject",
					projectId: projectIdRes.value,
					title: input.title,
					notes: input.notes,
					areaId: areaIdRes.value,
					internalTargetDate: targetDateRes.value,
					hardDeadline: deadlineRes.value,
					warningLeadDays: input.warningLeadDays,
					alertLevel: input.alertLevel,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				project: res.value.changedProjects[0]!,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	transitionProject(input: TransitionProjectInput): Result<ProjectOutcome, DomainError> {
		const projectIdRes = parseProjectId(input.projectId, "projectId");
		if (!projectIdRes.ok) {
			return projectIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			if (expRes.value !== undefined) {
				const existing = snapshot.projects.find((p) => p.id === projectIdRes.value);
				if (existing !== undefined && existing.version !== expRes.value) {
					return err({
						code: "CONFLICT",
						field: "expectedVersion",
						message: `Project ${existing.id} version mismatch: expected ${expRes.value}, actual ${existing.version}.`,
						details: {
							entityType: "project",
							entityId: existing.id,
							expectedVersion: expRes.value,
							actualVersion: existing.version,
						},
					});
				}
			}

			const res = applyProjectCommand(
				snapshot,
				{
					kind: "TransitionProject",
					projectId: projectIdRes.value,
					targetStatus: input.targetStatus,
					childDisposition: input.childDisposition,
					recurrenceDisposition: input.recurrenceDisposition,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				project: res.value.changedProjects[0]!,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	softDeleteProject(input: SoftDeleteProjectInput): Result<ProjectOutcome, DomainError> {
		const projectIdRes = parseProjectId(input.projectId, "projectId");
		if (!projectIdRes.ok) {
			return projectIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			if (expRes.value !== undefined) {
				const existing = snapshot.projects.find((p) => p.id === projectIdRes.value);
				if (existing !== undefined && existing.version !== expRes.value) {
					return err({
						code: "CONFLICT",
						field: "expectedVersion",
						message: `Project ${existing.id} version mismatch: expected ${expRes.value}, actual ${existing.version}.`,
						details: {
							entityType: "project",
							entityId: existing.id,
							expectedVersion: expRes.value,
							actualVersion: existing.version,
						},
					});
				}
			}

			const res = applyProjectCommand(
				snapshot,
				{
					kind: "SoftDeleteProject",
					projectId: projectIdRes.value,
					childDisposition: input.childDisposition,
					recurrenceDisposition: input.recurrenceDisposition,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			const project = res.value.snapshot.projects.find((p) => p.id === projectIdRes.value)!;
			return ok({ project, snapshot: res.value.snapshot, bundle: res.value });
		});
	}

	restoreProject(input: RestoreProjectInput): Result<ProjectOutcome, AppError> {
		const projectIdRes = parseProjectId(input.projectId, "projectId");
		if (!projectIdRes.ok) {
			return projectIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const versionErr = checkExpectedEntityVersion(
				"project",
				snapshot.projects.find((p) => p.id === projectIdRes.value),
				expRes.value,
			);
			if (versionErr !== null) {
				return err(versionErr);
			}

			const res = applyProjectCommand(
				snapshot,
				{
					kind: "RestoreProject",
					projectId: projectIdRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			const project = res.value.snapshot.projects.find((p) => p.id === projectIdRes.value)!;
			return ok({ project, snapshot: res.value.snapshot, bundle: res.value });
		});
	}

	hardDeleteProject(input: HardDeleteProjectInput): Result<HardDeleteOutcome, AppError> {
		const projectIdRes = parseProjectId(input.projectId, "projectId");
		if (!projectIdRes.ok) {
			return projectIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const versionErr = checkExpectedEntityVersion(
				"project",
				snapshot.projects.find((p) => p.id === projectIdRes.value),
				expRes.value,
			);
			if (versionErr !== null) {
				return err(versionErr);
			}

			const res = applyProjectCommand(
				snapshot,
				{
					kind: "HardDeleteProject",
					projectId: projectIdRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				deletedId: projectIdRes.value,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	createArea(input: CreateAreaInput): Result<AreaOutcome, DomainError> {
		const idRes =
			input.id !== undefined ? parseAreaId(input.id, "id") : parseAreaId(this.idGenerator(), "id");
		if (!idRes.ok) {
			return idRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const res = applyAreaCommand(
				snapshot,
				{
					kind: "CreateArea",
					id: idRes.value,
					name: input.name,
					description: input.description,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				area: res.value.changedAreas[0]!,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	updateArea(input: UpdateAreaInput): Result<AreaOutcome, DomainError> {
		const areaIdRes = parseAreaId(input.areaId, "areaId");
		if (!areaIdRes.ok) {
			return areaIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			if (expRes.value !== undefined) {
				const existing = snapshot.areas.find((a) => a.id === areaIdRes.value);
				if (existing !== undefined && existing.version !== expRes.value) {
					return err({
						code: "CONFLICT",
						field: "expectedVersion",
						message: `Area ${existing.id} version mismatch: expected ${expRes.value}, actual ${existing.version}.`,
						details: {
							entityType: "area",
							entityId: existing.id,
							expectedVersion: expRes.value,
							actualVersion: existing.version,
						},
					});
				}
			}

			const res = applyAreaCommand(
				snapshot,
				{
					kind: "UpdateArea",
					areaId: areaIdRes.value,
					name: input.name,
					description: input.description,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				area: res.value.changedAreas[0]!,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	softDeleteArea(input: SoftDeleteAreaInput): Result<AreaOutcome, DomainError> {
		const areaIdRes = parseAreaId(input.areaId, "areaId");
		if (!areaIdRes.ok) {
			return areaIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			if (expRes.value !== undefined) {
				const existing = snapshot.areas.find((a) => a.id === areaIdRes.value);
				if (existing !== undefined && existing.version !== expRes.value) {
					return err({
						code: "CONFLICT",
						field: "expectedVersion",
						message: `Area ${existing.id} version mismatch: expected ${expRes.value}, actual ${existing.version}.`,
						details: {
							entityType: "area",
							entityId: existing.id,
							expectedVersion: expRes.value,
							actualVersion: existing.version,
						},
					});
				}
			}

			const res = applyAreaCommand(
				snapshot,
				{ kind: "SoftDeleteArea", areaId: areaIdRes.value },
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			const area = res.value.snapshot.areas.find((a) => a.id === areaIdRes.value)!;
			return ok({ area, snapshot: res.value.snapshot, bundle: res.value });
		});
	}

	createRecurrenceSeries(
		input: CreateRecurrenceSeriesInput,
	): Result<RecurrenceSeriesOutcome, DomainError> {
		const ruleIdRes =
			input.ruleId !== undefined
				? parseRecurrenceRuleId(input.ruleId, "ruleId")
				: parseRecurrenceRuleId(this.idGenerator(), "ruleId");
		if (!ruleIdRes.ok) {
			return ruleIdRes;
		}
		const firstTaskIdRes =
			input.firstTaskId !== undefined
				? parseTaskId(input.firstTaskId, "firstTaskId")
				: this.nextTaskId("firstTaskId");
		if (!firstTaskIdRes.ok) {
			return firstTaskIdRes;
		}
		const anchorDateRes = parsePlainDate(input.anchorDate, "anchorDate");
		if (!anchorDateRes.ok) {
			return anchorDateRes;
		}
		const deadlineSpecRes = parseRecurrenceDeadlineSpecInput(input.deadlineSpec);
		if (!deadlineSpecRes.ok) {
			return deadlineSpecRes;
		}
		const anchorTzRes = parseOptionalNullable(input.anchorTz, parseIanaTimeZone, "anchorTz");
		if (!anchorTzRes.ok) {
			return anchorTzRes;
		}
		const projectIdRes = parseOptionalNullable(input.projectId, parseProjectId, "projectId");
		if (!projectIdRes.ok) {
			return projectIdRes;
		}
		const areaIdRes = parseOptionalNullable(input.areaId, parseAreaId, "areaId");
		if (!areaIdRes.ok) {
			return areaIdRes;
		}
		const tagsRes = parseOptionalTags(input.tags);
		if (!tagsRes.ok) {
			return tagsRes;
		}
		const deferRes = parseOptionalNullable(input.deferUntil, parsePlainDate, "deferUntil");
		if (!deferRes.ok) {
			return deferRes;
		}
		const schedRes = parseOptionalNullable(input.scheduled, parsePlainDate, "scheduled");
		if (!schedRes.ok) {
			return schedRes;
		}
		const deadlineRes = parseAnchoredDeadlineInput(input.hardDeadline, "hardDeadline");
		if (!deadlineRes.ok) {
			return deadlineRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const res = applyRecurrenceCommand(
				snapshot,
				{
					kind: "CreateRecurrenceSeries",
					ruleId: ruleIdRes.value,
					firstTaskId: firstTaskIdRes.value,
					title: input.title,
					notes: input.notes,
					mode: input.mode,
					anchorField: input.anchorField,
					anchorDate: anchorDateRes.value,
					every: input.every,
					unit: input.unit,
					relativeOffsets: input.relativeOffsets,
					deadlineSpec: deadlineSpecRes.value,
					anchorTz: anchorTzRes.value,
					projectId: projectIdRes.value,
					areaId: areaIdRes.value,
					tags: tagsRes.value,
					priority: input.priority,
					estimatedMinutes: input.estimatedMinutes,
					timeboxCapMinutes: input.timeboxCapMinutes,
					warningLeadDays: input.warningLeadDays,
					alertLevel: input.alertLevel,
					deferUntil: deferRes.value,
					scheduled: schedRes.value,
					hardDeadline: deadlineRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				rule: res.value.changedRecurrenceRules[0]!,
				firstTask: res.value.changedTasks[0]!,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	updateRecurrenceRule(input: UpdateRecurrenceRuleInput): Result<RecurrenceRuleOutcome, DomainError> {
		const ruleIdRes = parseRecurrenceRuleId(input.ruleId, "ruleId");
		if (!ruleIdRes.ok) {
			return ruleIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}
		const anchorDateRes =
			input.anchorDate !== undefined
				? parsePlainDate(input.anchorDate, "anchorDate")
				: ok(undefined);
		if (!anchorDateRes.ok) {
			return anchorDateRes;
		}
		const projectIdRes = parseOptionalNullable(input.projectId, parseProjectId, "projectId");
		if (!projectIdRes.ok) {
			return projectIdRes;
		}
		const areaIdRes = parseOptionalNullable(input.areaId, parseAreaId, "areaId");
		if (!areaIdRes.ok) {
			return areaIdRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			if (expRes.value !== undefined) {
				const existing = snapshot.recurrenceRules.find((r) => r.id === ruleIdRes.value);
				if (existing !== undefined && existing.version !== expRes.value) {
					return err({
						code: "CONFLICT",
						field: "expectedVersion",
						message: `RecurrenceRule ${existing.id} version mismatch: expected ${expRes.value}, actual ${existing.version}.`,
						details: {
							entityType: "recurrence_rule",
							entityId: existing.id,
							expectedVersion: expRes.value,
							actualVersion: existing.version,
						},
					});
				}
			}

			const res = applyRecurrenceCommand(
				snapshot,
				{
					kind: "UpdateRecurrenceRule",
					ruleId: ruleIdRes.value,
					title: input.title,
					notes: input.notes,
					mode: input.mode,
					anchorField: input.anchorField,
					anchorDate: anchorDateRes.value,
					every: input.every,
					unit: input.unit,
					projectId: projectIdRes.value,
					areaId: areaIdRes.value,
					priority: input.priority,
					alertLevel: input.alertLevel,
					active: input.active,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			const rule = res.value.snapshot.recurrenceRules.find((r) => r.id === ruleIdRes.value)!;
			return ok({
				rule,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	softDeleteRecurrenceRule(
		input: SoftDeleteRecurrenceRuleInput,
	): Result<RecurrenceRuleOutcome, DomainError> {
		const ruleIdRes = parseRecurrenceRuleId(input.ruleId, "ruleId");
		if (!ruleIdRes.ok) {
			return ruleIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			if (expRes.value !== undefined) {
				const existing = snapshot.recurrenceRules.find((r) => r.id === ruleIdRes.value);
				if (existing !== undefined && existing.version !== expRes.value) {
					return err({
						code: "CONFLICT",
						field: "expectedVersion",
						message: `RecurrenceRule ${existing.id} version mismatch: expected ${expRes.value}, actual ${existing.version}.`,
						details: {
							entityType: "recurrence_rule",
							entityId: existing.id,
							expectedVersion: expRes.value,
							actualVersion: existing.version,
						},
					});
				}
			}

			const res = applyRecurrenceCommand(
				snapshot,
				{
					kind: "SoftDeleteRecurrenceRule",
					ruleId: ruleIdRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			const rule = res.value.snapshot.recurrenceRules.find((r) => r.id === ruleIdRes.value)!;
			return ok({
				rule,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	restoreRecurrenceRule(
		input: RestoreRecurrenceRuleInput,
	): Result<RecurrenceRuleOutcome, AppError> {
		const ruleIdRes = parseRecurrenceRuleId(input.ruleId, "ruleId");
		if (!ruleIdRes.ok) {
			return ruleIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const versionErr = checkExpectedEntityVersion(
				"recurrence_rule",
				snapshot.recurrenceRules.find((r) => r.id === ruleIdRes.value),
				expRes.value,
			);
			if (versionErr !== null) {
				return err(versionErr);
			}

			const res = applyRecurrenceCommand(
				snapshot,
				{
					kind: "RestoreRecurrenceRule",
					ruleId: ruleIdRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			const rule = res.value.snapshot.recurrenceRules.find((r) => r.id === ruleIdRes.value)!;
			return ok({
				rule,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	hardDeleteRecurrenceRule(
		input: HardDeleteRecurrenceRuleInput,
	): Result<HardDeleteOutcome, AppError> {
		const ruleIdRes = parseRecurrenceRuleId(input.ruleId, "ruleId");
		if (!ruleIdRes.ok) {
			return ruleIdRes;
		}
		const expRes = validateExpectedVersion(input.expectedVersion);
		if (!expRes.ok) {
			return expRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const versionErr = checkExpectedEntityVersion(
				"recurrence_rule",
				snapshot.recurrenceRules.find((r) => r.id === ruleIdRes.value),
				expRes.value,
			);
			if (versionErr !== null) {
				return err(versionErr);
			}

			const res = applyRecurrenceCommand(
				snapshot,
				{
					kind: "HardDeleteRecurrenceRule",
					ruleId: ruleIdRes.value,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				deletedId: ruleIdRes.value,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	updateSettings(input: UpdateSettingsInput): Result<SettingsOutcome, DomainError> {
		const activeAreaRes = parseOptionalNullable(input.activeAreaId, parseAreaId, "activeAreaId");
		if (!activeAreaRes.ok) {
			return activeAreaRes;
		}
		const nudgeStartRes =
			input.nudgeWindowStart !== undefined
				? parseLocalTimeHM(input.nudgeWindowStart, "nudgeWindowStart")
				: ok(undefined);
		if (!nudgeStartRes.ok) {
			return nudgeStartRes;
		}
		const nudgeEndRes =
			input.nudgeWindowEnd !== undefined
				? parseLocalTimeHM(input.nudgeWindowEnd, "nudgeWindowEnd")
				: ok(undefined);
		if (!nudgeEndRes.ok) {
			return nudgeEndRes;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const res = applySettingsCommand(
				snapshot,
				{
					kind: "UpdateSettings",
					activeAreaId: activeAreaRes.value,
					vacationMode: input.vacationMode,
					todayWipCap: input.todayWipCap,
					lookaheadHorizonDays: input.lookaheadHorizonDays,
					inProgressAgingDays: input.inProgressAgingDays,
					waitingAgingDays: input.waitingAgingDays,
					somedayReviewDays: input.somedayReviewDays,
					nudgeWindowStart: nudgeStartRes.value,
					nudgeWindowEnd: nudgeEndRes.value,
					defaultAlertLevel: input.defaultAlertLevel,
					alertTickIntervalMs: input.alertTickIntervalMs,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value, this.idGenerator);
			return ok({
				settings: res.value.snapshot.settings,
				snapshot: res.value.snapshot,
				bundle: res.value,
			});
		});
	}

	getSettings(): UserSettings {
		return withReadTransaction(this.db, () => loadDomainSnapshot(this.db).settings);
	}

	confirmProposal(input: ConfirmProposalInput): Result<ConfirmedProposalResult, DomainError> {
		let parsedConfirmedAt: IsoUtc | undefined;
		if (input.approval.confirmedAt !== undefined) {
			const atRes = parseIsoUtc(input.approval.confirmedAt, "approval.confirmedAt");
			if (!atRes.ok) {
				return atRes;
			}
			parsedConfirmedAt = atRes.value;
		}

		return withImmediateTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			const res = confirmProposal(
				snapshot,
				input.proposal,
				{
					confirmedByUser: input.approval.confirmedByUser,
					confirmedAt: parsedConfirmedAt ?? clock.nowUtc,
				},
				clock,
			);
			if (!res.ok) {
				return res;
			}
			persistMutationBundle(this.db, res.value.bundle, this.idGenerator);
			return res;
		});
	}

	getTodayWindow(): TodayWindow {
		return withReadTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			return buildTodayWindow(snapshot, clock);
		});
	}

	getLookaheadWindow(): LookaheadWindow {
		return withReadTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			return buildLookaheadWindow(snapshot, clock);
		});
	}

	getReviewWindow(): ReviewWindow {
		return withReadTransaction(this.db, () => {
			const snapshot = loadDomainSnapshot(this.db);
			const clock = this.clockProvider();
			return buildReviewWindow(snapshot, clock);
		});
	}

	getSnapshot(): DomainSnapshot {
		return withReadTransaction(this.db, () => loadDomainSnapshot(this.db));
	}

	listEvents(options?: ListDomainEventsOptions): StoredDomainEvent[] {
		return withReadTransaction(this.db, () => listDomainEvents(this.db, options));
	}

	getLatestEventSeq(): number {
		return withReadTransaction(this.db, () => getLatestDomainEventSeq(this.db));
	}

	exportJsonl(targetPath: string, options?: ExportJsonlOptions): ExportJsonlResult {
		return exportDatabaseToJsonl(this.db, targetPath, options);
	}

	importJsonl(jsonlPath: string, options?: AppImportJsonlOptions): ImportJsonlResult {
		if (this.db.isTransaction) {
			throw new StorageError(
				"INVALID_DATABASE_STATE",
				"Cannot import JSONL while a database transaction is active.",
			);
		}
		const currentLocation = this.db.location();
		const targetDbPath = options?.targetDbPath ?? currentLocation;
		if (targetDbPath === null) {
			throw new StorageError(
				"INVALID_DATABASE_STATE",
				"In-memory database requires explicit targetDbPath for importJsonl.",
			);
		}

		const replacingCurrentConnection =
			currentLocation !== null && path.resolve(targetDbPath) === path.resolve(currentLocation);

		if (!replacingCurrentConnection) {
			return importJsonlToDatabaseFile(jsonlPath, targetDbPath, options);
		}

		this.db.close();
		try {
			return importJsonlToDatabaseFile(jsonlPath, targetDbPath, options);
		} finally {
			if (!this.db.isOpen) {
				this.db.open();
				configureDatabaseConnection(this.db);
			}
		}
	}
}

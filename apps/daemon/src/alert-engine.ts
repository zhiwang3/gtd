import crypto from "node:crypto";
import { defaultClockProvider } from "@gtd/app";
import {
	DEFAULT_USER_SETTINGS,
	err,
	evaluateAlertTick,
	isAreaId,
	isIanaTimeZone,
	isIsoUtc,
	isLocalTimeHM,
	isOpenLifecycleStatus,
	isPlainDate,
	isProjectId,
	isTaskId,
	ok,
	parseIsoUtc,
	parseTaskId,
	type AlertDelivery,
	type AlertDeliveryStatus,
	type AlertDispatch,
	type AlertLevel,
	type AlertState,
	type AlertTriggerKind,
	type AnchoredDeadline,
	type AreaId,
	type ClockContext,
	type DomainError,
	type DomainSnapshot,
	type IanaTimeZone,
	type IsoUtc,
	type LocalTimeHM,
	type PlainDate,
	type Priority,
	type Project,
	type ProjectId,
	type ProjectStatus,
	type Result,
	type TagSlug,
	type Task,
	type TaskId,
	type TaskLifecycle,
	type TaskStatus,
	type UserSettings,
} from "@gtd/domain";
import {
	StorageError,
	loadAlertDeliveries,
	loadAlertStates,
	upsertAlertDelivery,
	withImmediateTransaction,
	withReadTransaction,
} from "@gtd/storage";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { AlertChannel, AlertChannelResult } from "./alert-channel.js";

export const DEFAULT_MAX_DELIVERY_ATTEMPTS = 5;
export const DEFAULT_RETRY_BACKOFF_MS: readonly number[] = [5_000, 15_000, 60_000, 300_000];
export const DEFAULT_DELIVERY_CONCURRENCY = 2;

const MAX_PARSE_CACHE_SIZE = 16_384;
const EPOCH_UTC = "1970-01-01T00:00:00.000Z" as IsoUtc;
const EMPTY_TAGS: readonly TagSlug[] = Object.freeze([]);
const INBOX_LIFECYCLE: TaskLifecycle = Object.freeze({ status: "Inbox" });
const ACTIVE_LIFECYCLE: TaskLifecycle = Object.freeze({ status: "Active" });

const PROJECT_STATUSES: readonly ProjectStatus[] = ["Active", "OnHold", "Completed", "Dropped"];
const OPEN_TASK_STATUSES: readonly TaskStatus[] = [
	"Inbox",
	"Active",
	"InProgress",
	"Waiting",
	"Someday",
];
const PRIORITIES: readonly Priority[] = ["P1", "P2", "P3"];
const ALERT_LEVELS: readonly AlertLevel[] = ["Silent", "Nudge", "Critical"];
const ALERT_TRIGGER_KINDS: readonly AlertTriggerKind[] = [
	"HardDeadline",
	"WarningLead",
	"WaitingFollowUp",
	"ScheduledDue",
	"TimeboxExceeded",
];
const ALERT_DELIVERY_STATUSES: readonly AlertDeliveryStatus[] = ["pending", "sent", "failed"];

export interface AlertEngineOptions {
	readonly db: DatabaseSync;
	readonly channel: AlertChannel;
	readonly clockProvider?: (() => ClockContext) | undefined;
	readonly idGenerator?: (() => string) | undefined;
	readonly maxDeliveryAttempts?: number | undefined;
	readonly retryBackoffMs?: readonly number[] | undefined;
	readonly deliveryConcurrency?: number | undefined;
	readonly onError?: ((error: unknown) => void) | undefined;
}

export interface AlertTickResult {
	readonly nowUtc: IsoUtc;
	readonly skippedOverlap: boolean;
	readonly evaluatedDispatches: readonly AlertDispatch[];
	readonly queuedDispatches: readonly AlertDispatch[];
	readonly queuedCount: number;
}

export interface AckAlertInput {
	readonly taskId: string;
	readonly triggerKind?: AlertTriggerKind | undefined;
	readonly alertEpoch?: number | undefined;
	readonly anchorKey?: string | undefined;
}

export interface AckAlertOutcome {
	readonly taskId: TaskId;
	readonly ackedStates: readonly AlertState[];
	readonly ackedAt: IsoUtc;
}

export interface SnoozeAlertInput {
	readonly taskId: string;
	readonly triggerKind: AlertTriggerKind;
	readonly alertEpoch: number;
	readonly anchorKey: string;
	readonly snoozedUntil: string;
}

export interface SnoozeAlertOutcome {
	readonly state: AlertState;
}

export interface AlertsOverview {
	readonly nowUtc: IsoUtc;
	readonly states: readonly AlertState[];
	readonly deliveries: readonly AlertDelivery[];
	readonly activeDispatches: readonly AlertDispatch[];
}

export interface AlertEngineStatus {
	readonly channelName: string;
	readonly pendingQueueSize: number;
	readonly activeDeliveries: number;
	readonly tickInFlight: boolean;
}

interface ProjectionStatements {
	readonly selectDataVersion: StatementSync;
	readonly selectTotalChanges: StatementSync;
	readonly selectTaskVersionDigest: StatementSync;
	readonly selectProjectVersionDigest: StatementSync;
	readonly selectOpenAlertTasksArr: StatementSync;
	readonly selectLiveProjectsArr: StatementSync;
	readonly selectSettingsArr: StatementSync;
	readonly selectAlertStatesArr: StatementSync;
	readonly selectAlertDeliveriesArr: StatementSync;
	readonly selectTaskGuard: StatementSync;
	readonly selectAlertStateSingle: StatementSync;
	readonly selectTaskAlertStates: StatementSync;
	readonly selectAlertDeliverySingle: StatementSync;
	readonly insertIgnoreAlertState: StatementSync;
	readonly upsertAlertState: StatementSync;
	readonly recoverPendingDeliveries: StatementSync;
	readonly insertSystemEvent: StatementSync;
}

interface BoundedParseCache {
	readonly taskIds: Set<string>;
	readonly projectIds: Set<string>;
	readonly areaIds: Set<string>;
	readonly plainDates: Set<string>;
	readonly isoUtcs: Set<string>;
	readonly deadlines: Map<string, AnchoredDeadline>;
	readonly lifecycles: Map<string, TaskLifecycle>;
}

interface ClaimedDeliveryJob {
	readonly dispatch: AlertDispatch;
	readonly attemptCount: number;
	readonly deliveryKey: string;
}

function createBoundedParseCache(): BoundedParseCache {
	return {
		taskIds: new Set<string>(),
		projectIds: new Set<string>(),
		areaIds: new Set<string>(),
		plainDates: new Set<string>(),
		isoUtcs: new Set<string>(),
		deadlines: new Map<string, AnchoredDeadline>(),
		lifecycles: new Map<string, TaskLifecycle>(),
	};
}

function addBoundedSet(set: Set<string>, value: string): void {
	if (set.size >= MAX_PARSE_CACHE_SIZE) {
		set.clear();
	}
	set.add(value);
}

function setBoundedMap<V>(map: Map<string, V>, key: string, value: V): void {
	if (map.size >= MAX_PARSE_CACHE_SIZE) {
		map.clear();
	}
	map.set(key, value);
}

function failCorrupt(field: string, detail: string): never {
	throw new StorageError("DATABASE_CORRUPT", `${field}: ${detail}`);
}

function expectEnum<const T extends readonly string[]>(
	value: unknown,
	allowed: T,
	field: string,
): T[number] {
	if (typeof value === "string") {
		for (let i = 0; i < allowed.length; i += 1) {
			if (allowed[i] === value) {
				return value as T[number];
			}
		}
	}
	failCorrupt(field, `unexpected value "${String(value)}".`);
}

function expectString(value: unknown, field: string): string {
	if (typeof value !== "string") {
		failCorrupt(field, `expected string, got ${typeof value}.`);
	}
	return value;
}

function expectOptionalString(value: unknown, field: string): string | null {
	if (value === null) {
		return null;
	}
	return expectString(value, field);
}

function expectInt(value: unknown, field: string): number {
	if (typeof value !== "number" || !Number.isInteger(value)) {
		failCorrupt(field, `expected integer, got ${String(value)}.`);
	}
	return value;
}

function expectOptionalInt(value: unknown, field: string): number | null {
	if (value === null) {
		return null;
	}
	return expectInt(value, field);
}

function expectBit(value: unknown, field: string): 0 | 1 {
	if (value !== 0 && value !== 1) {
		failCorrupt(field, `expected 0 or 1, got ${String(value)}.`);
	}
	return value;
}

function expectCachedTaskId(value: unknown, field: string, cache: BoundedParseCache): TaskId {
	if (typeof value === "string" && cache.taskIds.has(value)) {
		return value as TaskId;
	}
	if (!isTaskId(value)) {
		failCorrupt(field, `invalid TaskId "${String(value)}".`);
	}
	addBoundedSet(cache.taskIds, value);
	return value;
}

function expectCachedProjectId(
	value: unknown,
	field: string,
	cache: BoundedParseCache,
): ProjectId | null {
	if (value === null) {
		return null;
	}
	if (typeof value === "string" && cache.projectIds.has(value)) {
		return value as ProjectId;
	}
	if (!isProjectId(value)) {
		failCorrupt(field, `invalid ProjectId "${String(value)}".`);
	}
	addBoundedSet(cache.projectIds, value);
	return value;
}

function expectCachedAreaId(
	value: unknown,
	field: string,
	cache: BoundedParseCache,
): AreaId | null {
	if (value === null) {
		return null;
	}
	if (typeof value === "string" && cache.areaIds.has(value)) {
		return value as AreaId;
	}
	if (!isAreaId(value)) {
		failCorrupt(field, `invalid AreaId "${String(value)}".`);
	}
	addBoundedSet(cache.areaIds, value);
	return value;
}

function expectCachedPlainDate(
	value: unknown,
	field: string,
	cache: BoundedParseCache,
): PlainDate {
	if (typeof value === "string" && cache.plainDates.has(value)) {
		return value as PlainDate;
	}
	if (!isPlainDate(value)) {
		failCorrupt(field, `invalid PlainDate "${String(value)}".`);
	}
	addBoundedSet(cache.plainDates, value);
	return value;
}

function expectCachedOptionalPlainDate(
	value: unknown,
	field: string,
	cache: BoundedParseCache,
): PlainDate | null {
	if (value === null) {
		return null;
	}
	return expectCachedPlainDate(value, field, cache);
}

function expectCachedIsoUtc(value: unknown, field: string, cache: BoundedParseCache): IsoUtc {
	if (typeof value === "string" && cache.isoUtcs.has(value)) {
		return value as IsoUtc;
	}
	if (!isIsoUtc(value)) {
		failCorrupt(field, `invalid IsoUtc "${String(value)}".`);
	}
	addBoundedSet(cache.isoUtcs, value);
	return value;
}

function expectCachedOptionalIsoUtc(
	value: unknown,
	field: string,
	cache: BoundedParseCache,
): IsoUtc | null {
	if (value === null) {
		return null;
	}
	return expectCachedIsoUtc(value, field, cache);
}

function expectIanaTimeZone(value: unknown, field: string): IanaTimeZone {
	if (!isIanaTimeZone(value)) {
		failCorrupt(field, `invalid IanaTimeZone "${String(value)}".`);
	}
	return value;
}

function expectLocalTimeHM(value: unknown, field: string): LocalTimeHM {
	if (!isLocalTimeHM(value)) {
		failCorrupt(field, `invalid LocalTimeHM "${String(value)}".`);
	}
	return value;
}

function parseDeadlineJsonCached(
	rawJson: string,
	field: string,
	cache: BoundedParseCache,
): AnchoredDeadline {
	const cached = cache.deadlines.get(rawJson);
	if (cached !== undefined) {
		return cached;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch (error) {
		throw new StorageError("DATABASE_CORRUPT", `${field}: invalid JSON.`, undefined, {
			cause: error,
		});
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		failCorrupt(field, "expected JSON object.");
	}
	const record = parsed as Record<string, unknown>;
	let out: AnchoredDeadline;
	if (record["kind"] === "date") {
		out = {
			kind: "date",
			date: expectCachedPlainDate(record["date"], `${field}.date`, cache),
			tz: expectIanaTimeZone(record["tz"], `${field}.tz`),
		};
	} else if (record["kind"] === "instant") {
		out = {
			kind: "instant",
			utc: expectCachedIsoUtc(record["utc"], `${field}.utc`, cache),
			originTz: expectIanaTimeZone(record["originTz"], `${field}.originTz`),
		};
	} else {
		failCorrupt(field, `unknown AnchoredDeadline kind "${String(record["kind"])}".`);
	}
	setBoundedMap(cache.deadlines, rawJson, out);
	return out;
}

function parseLifecycleCached(
	status: TaskStatus,
	lifecycleJson: string,
	cache: BoundedParseCache,
): TaskLifecycle {
	if (status === "Inbox") {
		return INBOX_LIFECYCLE;
	}
	if (status === "Active") {
		return ACTIVE_LIFECYCLE;
	}
	const cacheKey = `${status}\0${lifecycleJson}`;
	const cached = cache.lifecycles.get(cacheKey);
	if (cached !== undefined) {
		return cached;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(lifecycleJson);
	} catch (error) {
		throw new StorageError("DATABASE_CORRUPT", "tasks.lifecycle_json: invalid JSON.", undefined, {
			cause: error,
		});
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		failCorrupt("tasks.lifecycle_json", "expected JSON object.");
	}
	const record = parsed as Record<string, unknown>;
	if (record["status"] !== status) {
		failCorrupt(
			"tasks.lifecycle_json",
			`lifecycle status "${String(record["status"])}" does not match column "${status}".`,
		);
	}
	let out: TaskLifecycle;
	switch (status) {
		case "InProgress":
			out = {
				status: "InProgress",
				stateEnteredAt: expectCachedIsoUtc(
					record["stateEnteredAt"],
					"lifecycle.stateEnteredAt",
					cache,
				),
				timeboxBaselineAt: expectCachedIsoUtc(
					record["timeboxBaselineAt"],
					"lifecycle.timeboxBaselineAt",
					cache,
				),
			};
			break;
		case "Waiting":
			out = {
				status: "Waiting",
				waitingOn: expectString(record["waitingOn"], "lifecycle.waitingOn"),
				waitingSince: expectCachedIsoUtc(record["waitingSince"], "lifecycle.waitingSince", cache),
				followUpAt: expectCachedOptionalIsoUtc(record["followUpAt"], "lifecycle.followUpAt", cache),
			};
			break;
		case "Someday":
			out = {
				status: "Someday",
				parkedAt: expectCachedIsoUtc(record["parkedAt"], "lifecycle.parkedAt", cache),
				lastReviewedAt: expectCachedOptionalIsoUtc(
					record["lastReviewedAt"],
					"lifecycle.lastReviewedAt",
					cache,
				),
			};
			break;
		default:
			failCorrupt("tasks.status", `unexpected status "${status}" in alert projection.`);
	}
	setBoundedMap(cache.lifecycles, cacheKey, out);
	return out;
}

function makeDeliveryKey(
	taskId: string,
	triggerKind: AlertTriggerKind,
	alertEpoch: number,
	anchorKey: string,
	snoozeCount: number,
	escalationStep: number,
): string {
	return `${taskId}\0${triggerKind}\0${alertEpoch}\0${anchorKey}\0${snoozeCount}\0${escalationStep}`;
}

function makeAlertStateKey(
	taskId: string,
	triggerKind: AlertTriggerKind,
	alertEpoch: number,
	anchorKey: string,
): string {
	return `${taskId}\0${triggerKind}\0${alertEpoch}\0${anchorKey}`;
}

function isValidTriggerKind(value: unknown): value is AlertTriggerKind {
	return typeof value === "string" && (ALERT_TRIGGER_KINDS as readonly string[]).includes(value);
}

const stmtCache = new WeakMap<DatabaseSync, ProjectionStatements>();

function getProjectionStatements(db: DatabaseSync): ProjectionStatements {
	const existing = stmtCache.get(db);
	if (existing !== undefined) {
		return existing;
	}
	const created: ProjectionStatements = {
		selectDataVersion: db.prepare("PRAGMA data_version", { returnArrays: true }),
		selectTotalChanges: db.prepare("SELECT total_changes()", { returnArrays: true }),
		selectTaskVersionDigest: db.prepare(
			`SELECT COUNT(*), COALESCE(SUM(version), 0), COALESCE(MAX(updated_at), ''), COALESCE(SUM(alert_epoch), 0)
			FROM tasks
			WHERE deleted_at IS NULL
			  AND conflict_of IS NULL
			  AND alert_level <> 'Silent'
			  AND status IN ('Inbox','Active','InProgress','Waiting','Someday')
			  AND (
				hard_deadline_json IS NOT NULL
				OR (status = 'Active' AND scheduled IS NOT NULL)
				OR (status = 'Waiting' AND waiting_project_hold_paused = 0)
				OR (status = 'InProgress' AND timebox_cap_minutes IS NOT NULL)
			  )`,
			{ returnArrays: true },
		),
		selectProjectVersionDigest: db.prepare(
			`SELECT COUNT(*), COALESCE(SUM(version), 0), COALESCE(MAX(updated_at), '')
			FROM projects
			WHERE deleted_at IS NULL AND conflict_of IS NULL`,
			{ returnArrays: true },
		),
		selectOpenAlertTasksArr: db.prepare(
			`SELECT
				id, title, status, lifecycle_json, project_id, area_id,
				priority, timebox_cap_minutes, defer_until, scheduled,
				hard_deadline_json, warning_lead_days, alert_level, alert_epoch,
				waiting_project_hold_paused
			FROM tasks
			WHERE deleted_at IS NULL
			  AND conflict_of IS NULL
			  AND alert_level <> 'Silent'
			  AND status IN ('Inbox','Active','InProgress','Waiting','Someday')
			  AND (
				hard_deadline_json IS NOT NULL
				OR (status = 'Active' AND scheduled IS NOT NULL)
				OR (status = 'Waiting' AND waiting_project_hold_paused = 0)
				OR (status = 'InProgress' AND timebox_cap_minutes IS NOT NULL)
			  )`,
			{ returnArrays: true },
		),
		selectLiveProjectsArr: db.prepare(
			`SELECT id, status, area_id, warning_lead_days, alert_level
			FROM projects
			WHERE deleted_at IS NULL AND conflict_of IS NULL`,
			{ returnArrays: true },
		),
		selectSettingsArr: db.prepare(
			`SELECT
				singleton_id, active_area_id, vacation_mode, today_wip_cap,
				lookahead_horizon_days, in_progress_aging_days, waiting_aging_days,
				someday_review_days, nudge_window_start, nudge_window_end,
				default_alert_level, alert_tick_interval_ms
			FROM user_settings
			WHERE singleton_id = 1`,
			{ returnArrays: true },
		),
		selectAlertStatesArr: db.prepare(
			`SELECT task_id, trigger_kind, alert_epoch, anchor_key, acked_at, snoozed_until, snooze_count
			FROM alert_states`,
			{ returnArrays: true },
		),
		selectAlertDeliveriesArr: db.prepare(
			`SELECT task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step,
				delivery_status, attempt_count, sent_at, last_error
			FROM alert_deliveries`,
			{ returnArrays: true },
		),
		selectTaskGuard: db.prepare(
			`SELECT id, status, alert_epoch, deleted_at, conflict_of
			FROM tasks
			WHERE id = ?`,
		),
		selectAlertStateSingle: db.prepare(
			`SELECT acked_at, snoozed_until, snooze_count
			FROM alert_states
			WHERE task_id = ? AND trigger_kind = ? AND alert_epoch = ? AND anchor_key = ?`,
		),
		selectTaskAlertStates: db.prepare(
			`SELECT task_id, trigger_kind, alert_epoch, anchor_key, acked_at, snoozed_until, snooze_count
			FROM alert_states
			WHERE task_id = ?`,
		),
		selectAlertDeliverySingle: db.prepare(
			`SELECT delivery_status, attempt_count
			FROM alert_deliveries
			WHERE task_id = ? AND trigger_kind = ? AND alert_epoch = ? AND anchor_key = ?
			  AND snooze_count = ? AND escalation_step = ?`,
		),
		insertIgnoreAlertState: db.prepare(
			`INSERT OR IGNORE INTO alert_states (
				task_id, trigger_kind, alert_epoch, anchor_key, acked_at, snoozed_until, snooze_count
			) VALUES (?, ?, ?, ?, NULL, NULL, ?)`,
		),
		upsertAlertState: db.prepare(
			`INSERT INTO alert_states (
				task_id, trigger_kind, alert_epoch, anchor_key, acked_at, snoozed_until, snooze_count
			) VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(task_id, trigger_kind, alert_epoch, anchor_key) DO UPDATE SET
				acked_at = excluded.acked_at,
				snoozed_until = excluded.snoozed_until,
				snooze_count = excluded.snooze_count`,
		),
		recoverPendingDeliveries: db.prepare(
			`UPDATE alert_deliveries
			SET delivery_status = 'failed',
			    last_error = 'daemon restarted before delivery completed'
			WHERE delivery_status = 'pending'`,
		),
		insertSystemEvent: db.prepare(
			`INSERT INTO domain_events (
				id, entity_type, entity_id, event_type, payload_json, occurred_at
			) VALUES (?, ?, ?, ?, ?, ?)`,
		),
	};
	stmtCache.set(db, created);
	return created;
}

export class AlertEngine {
	private readonly db: DatabaseSync;
	private readonly channel: AlertChannel;
	private readonly clockProvider: () => ClockContext;
	private readonly idGenerator: () => string;
	private readonly maxDeliveryAttempts: number;
	private readonly retryBackoffMs: readonly number[];
	private readonly deliveryConcurrency: number;
	private readonly onError: ((error: unknown) => void) | undefined;

	private readonly parseCache = createBoundedParseCache();
	private readonly inFlightDeliveryKeys = new Set<string>();
	private readonly lastFailureMsByKey = new Map<string, number>();
	private readonly pendingQueue: ClaimedDeliveryJob[] = [];
	private readonly drainWaiters: Array<() => void> = [];
	private activeWorkers = 0;
	private tickInFlight = false;
	private acceptingWork = true;
	private cachedSnapshot: DomainSnapshot | null = null;
	private cachedAlertStates: readonly AlertState[] = [];
	private cachedAlertDeliveries: readonly AlertDelivery[] = [];
	private cachedAlertsValid = false;
	private cachedDataVersion: number | null = null;
	private cachedTotalChanges: number | null = null;
	private cachedTaskDigest = "";
	private cachedProjectDigest = "";

	constructor(options: AlertEngineOptions) {
		this.db = options.db;
		this.channel = options.channel;
		this.clockProvider = options.clockProvider ?? defaultClockProvider;
		this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID());
		this.maxDeliveryAttempts = options.maxDeliveryAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS;
		this.retryBackoffMs = options.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
		this.deliveryConcurrency = Math.max(
			1,
			options.deliveryConcurrency ?? DEFAULT_DELIVERY_CONCURRENCY,
		);
		this.onError = options.onError;
	}

	private readDataVersion(stmts: ProjectionStatements): number {
		const row = stmts.selectDataVersion.get() as unknown as readonly unknown[] | undefined;
		return typeof row?.[0] === "number" ? row[0] : -1;
	}

	private readTotalChanges(stmts: ProjectionStatements): number {
		const row = stmts.selectTotalChanges.get() as unknown as readonly unknown[] | undefined;
		return typeof row?.[0] === "number" ? row[0] : -1;
	}

	private withSelfTrackedWrite<T>(fn: () => T): T {
		const stmts = getProjectionStatements(this.db);
		let committed = false;
		let wasClean = false;
		let afterChanges = -1;
		let afterDataVersion = -1;
		try {
			return withImmediateTransaction(this.db, () => {
				const beforeChanges = this.readTotalChanges(stmts);
				const beforeDataVersion = this.readDataVersion(stmts);
				wasClean =
					this.cachedSnapshot !== null &&
					this.cachedTotalChanges === beforeChanges &&
					this.cachedDataVersion === beforeDataVersion;
				const result = fn();
				if (wasClean) {
					afterChanges = this.readTotalChanges(stmts);
					afterDataVersion = this.readDataVersion(stmts);
				}
				committed = true;
				return result;
			});
		} finally {
			this.cachedAlertsValid = false;
			if (committed && wasClean) {
				this.cachedTotalChanges = afterChanges;
				this.cachedDataVersion = afterDataVersion;
			} else {
				this.cachedSnapshot = null;
			}
		}
	}

	recoverOnStartup(): number {
		const stmts = getProjectionStatements(this.db);
		return this.withSelfTrackedWrite(() => {
			const res = stmts.recoverPendingDeliveries.run();
			return Number(res.changes);
		});
	}

	getStatus(): AlertEngineStatus {
		return {
			channelName: this.channel.name,
			pendingQueueSize: this.pendingQueue.length,
			activeDeliveries: this.activeWorkers,
			tickInFlight: this.tickInFlight,
		};
	}

	getAlertsOverview(): AlertsOverview {
		return withReadTransaction(this.db, () => {
			const clock = this.clockProvider();
			const projection = this.loadProjection();
			const activeDispatches = evaluateAlertTick(
				projection.snapshot,
				projection.alertStates,
				clock,
				projection.alertDeliveries,
			);
			return {
				nowUtc: clock.nowUtc,
				states: loadAlertStates(this.db),
				deliveries: loadAlertDeliveries(this.db),
				activeDispatches,
			};
		});
	}

	runTick(): AlertTickResult {
		if (!this.acceptingWork || this.tickInFlight) {
			return {
				nowUtc: this.clockProvider().nowUtc,
				skippedOverlap: true,
				evaluatedDispatches: [],
				queuedDispatches: [],
				queuedCount: 0,
			};
		}

		this.tickInFlight = true;
		try {
			const { clock, dispatches, eligible } = withReadTransaction(this.db, () => {
				const tickClock = this.clockProvider();
				const nowMs = Date.parse(tickClock.nowUtc);
				const projection = this.loadProjection();
				const evaluated = evaluateAlertTick(
					projection.snapshot,
					projection.alertStates,
					tickClock,
					projection.alertDeliveries,
				);

				if (evaluated.length === 0) {
					return { clock: tickClock, dispatches: evaluated, eligible: [] as AlertDispatch[] };
				}

				const deliveryByKey = new Map<string, AlertDelivery>();
				for (let i = 0; i < projection.alertDeliveries.length; i += 1) {
					const d = projection.alertDeliveries[i]!;
					deliveryByKey.set(
						makeDeliveryKey(
							d.taskId,
							d.triggerKind,
							d.alertEpoch,
							d.anchorKey,
							d.snoozeCount,
							d.escalationStep,
						),
						d,
					);
				}

				const candidates: AlertDispatch[] = [];
				for (let i = 0; i < evaluated.length; i += 1) {
					const dispatch = evaluated[i]!;
					const key = makeDeliveryKey(
						dispatch.taskId,
						dispatch.triggerKind,
						dispatch.alertEpoch,
						dispatch.anchorKey,
						dispatch.snoozeCount,
						dispatch.escalationStep,
					);
					if (this.inFlightDeliveryKeys.has(key)) {
						continue;
					}
					const existing = deliveryByKey.get(key);
					if (existing !== undefined) {
						if (existing.deliveryStatus === "pending" || existing.deliveryStatus === "sent") {
							continue;
						}
						if (existing.attemptCount >= this.maxDeliveryAttempts) {
							continue;
						}
						const lastFailureMs = this.lastFailureMsByKey.get(key);
						if (lastFailureMs !== undefined && this.retryBackoffMs.length > 0) {
							const backoffIdx = Math.min(
								Math.max(0, existing.attemptCount - 1),
								this.retryBackoffMs.length - 1,
							);
							const backoffMs = this.retryBackoffMs[backoffIdx] ?? 0;
							if (nowMs - lastFailureMs < backoffMs) {
								continue;
							}
						}
					}
					candidates.push(dispatch);
				}

				return { clock: tickClock, dispatches: evaluated, eligible: candidates };
			});

			// Quiet ticks or backoff-only ticks take ZERO SQLite write locks.
			if (eligible.length === 0) {
				return {
					nowUtc: clock.nowUtc,
					skippedOverlap: false,
					evaluatedDispatches: dispatches,
					queuedDispatches: [],
					queuedCount: 0,
				};
			}

			const stmts = getProjectionStatements(this.db);
			const claimedJobs = this.withSelfTrackedWrite(() => {
				const writeClock = this.clockProvider();
				const writeNowMs = Date.parse(writeClock.nowUtc);
				const jobs: ClaimedDeliveryJob[] = [];

				for (let i = 0; i < eligible.length; i += 1) {
					const dispatch = eligible[i]!;
					const key = makeDeliveryKey(
						dispatch.taskId,
						dispatch.triggerKind,
						dispatch.alertEpoch,
						dispatch.anchorKey,
						dispatch.snoozeCount,
						dispatch.escalationStep,
					);
					if (this.inFlightDeliveryKeys.has(key)) {
						continue;
					}

					const taskRow = stmts.selectTaskGuard.get(dispatch.taskId) as
						| Record<string, unknown>
						| undefined;
					if (
						taskRow === undefined ||
						taskRow["deleted_at"] !== null ||
						taskRow["conflict_of"] !== null ||
						taskRow["alert_epoch"] !== dispatch.alertEpoch ||
						typeof taskRow["status"] !== "string" ||
						!isOpenLifecycleStatus(taskRow["status"] as TaskStatus)
					) {
						continue;
					}

					const stateRow = stmts.selectAlertStateSingle.get(
						dispatch.taskId,
						dispatch.triggerKind,
						dispatch.alertEpoch,
						dispatch.anchorKey,
					) as Record<string, unknown> | undefined;
					if (stateRow !== undefined) {
						if (stateRow["acked_at"] !== null) {
							continue;
						}
						if (
							typeof stateRow["snoozed_until"] === "string" &&
							writeNowMs < Date.parse(stateRow["snoozed_until"])
						) {
							continue;
						}
						if (stateRow["snooze_count"] !== dispatch.snoozeCount) {
							continue;
						}
					} else {
						stmts.insertIgnoreAlertState.run(
							dispatch.taskId,
							dispatch.triggerKind,
							dispatch.alertEpoch,
							dispatch.anchorKey,
							dispatch.snoozeCount,
						);
					}

					const deliveryRow = stmts.selectAlertDeliverySingle.get(
						dispatch.taskId,
						dispatch.triggerKind,
						dispatch.alertEpoch,
						dispatch.anchorKey,
						dispatch.snoozeCount,
						dispatch.escalationStep,
					) as Record<string, unknown> | undefined;

					let prevAttempt = 0;
					if (deliveryRow !== undefined) {
						const status = deliveryRow["delivery_status"];
						if (status === "pending" || status === "sent") {
							continue;
						}
						prevAttempt = expectInt(deliveryRow["attempt_count"], "alert_deliveries.attempt_count");
					}

					const nextAttempt = prevAttempt + 1;
					if (nextAttempt > this.maxDeliveryAttempts) {
						continue;
					}

					upsertAlertDelivery(this.db, {
						taskId: dispatch.taskId,
						triggerKind: dispatch.triggerKind,
						alertEpoch: dispatch.alertEpoch,
						anchorKey: dispatch.anchorKey,
						snoozeCount: dispatch.snoozeCount,
						escalationStep: dispatch.escalationStep,
						deliveryStatus: "pending",
						attemptCount: nextAttempt,
						sentAt: null,
						lastError: null,
					});

					jobs.push({
						dispatch,
						attemptCount: nextAttempt,
						deliveryKey: key,
					});
				}
				return jobs;
			});

			for (let i = 0; i < claimedJobs.length; i += 1) {
				const job = claimedJobs[i]!;
				this.inFlightDeliveryKeys.add(job.deliveryKey);
				this.pendingQueue.push(job);
			}
			this.pumpQueue();

			return {
				nowUtc: clock.nowUtc,
				skippedOverlap: false,
				evaluatedDispatches: dispatches,
				queuedDispatches: claimedJobs.map((j) => j.dispatch),
				queuedCount: claimedJobs.length,
			};
		} finally {
			this.tickInFlight = false;
		}
	}

	async drain(): Promise<void> {
		if (this.activeWorkers === 0 && this.pendingQueue.length === 0) {
			return;
		}
		await new Promise<void>((resolve) => {
			this.drainWaiters.push(resolve);
		});
	}

	async stop(): Promise<void> {
		this.acceptingWork = false;
		await this.drain();
	}

	ackAlert(input: AckAlertInput): Result<AckAlertOutcome, DomainError> {
		const taskIdRes = parseTaskId(input.taskId, "taskId");
		if (!taskIdRes.ok) {
			return taskIdRes;
		}
		if (input.triggerKind !== undefined && !isValidTriggerKind(input.triggerKind)) {
			return err({
				code: "INVALID_INPUT",
				field: "triggerKind",
				message: `Invalid alert triggerKind "${String(input.triggerKind)}".`,
			});
		}
		if (
			input.alertEpoch !== undefined &&
			(!Number.isInteger(input.alertEpoch) || input.alertEpoch < 0)
		) {
			return err({
				code: "INVALID_INPUT",
				field: "alertEpoch",
				message: "alertEpoch must be a non-negative integer.",
			});
		}
		if (input.anchorKey !== undefined && input.anchorKey.trim().length === 0) {
			return err({
				code: "INVALID_INPUT",
				field: "anchorKey",
				message: "anchorKey must be a non-empty string.",
			});
		}

		const stmts = getProjectionStatements(this.db);
		return this.withSelfTrackedWrite(() => {
			const clock = this.clockProvider();
			const taskRow = stmts.selectTaskGuard.get(taskIdRes.value) as
				| Record<string, unknown>
				| undefined;
			if (taskRow === undefined || taskRow["conflict_of"] !== null) {
				return err({
					code: "NOT_FOUND",
					message: `Task ${taskIdRes.value} not found.`,
				});
			}

			const existingRows = stmts.selectTaskAlertStates.all(taskIdRes.value) as unknown as readonly Record<
				string,
				unknown
			>[];
			const ackedMap = new Map<string, AlertState>();

			for (let i = 0; i < existingRows.length; i += 1) {
				const row = existingRows[i]!;
				const rowTriggerKind = expectEnum(
					row["trigger_kind"],
					ALERT_TRIGGER_KINDS,
					"alert_states.trigger_kind",
				);
				const rowEpoch = expectInt(row["alert_epoch"], "alert_states.alert_epoch");
				const rowAnchorKey = expectString(row["anchor_key"], "alert_states.anchor_key");
				const rowSnoozeCount = expectInt(row["snooze_count"], "alert_states.snooze_count");

				if (input.triggerKind !== undefined && rowTriggerKind !== input.triggerKind) {
					continue;
				}
				if (input.alertEpoch !== undefined && rowEpoch !== input.alertEpoch) {
					continue;
				}
				if (input.anchorKey !== undefined && rowAnchorKey !== input.anchorKey) {
					continue;
				}

				const updatedState: AlertState = {
					taskId: taskIdRes.value,
					triggerKind: rowTriggerKind,
					alertEpoch: rowEpoch,
					anchorKey: rowAnchorKey,
					ackedAt: clock.nowUtc,
					snoozedUntil: null,
					snoozeCount: rowSnoozeCount,
				};
				stmts.upsertAlertState.run(
					updatedState.taskId,
					updatedState.triggerKind,
					updatedState.alertEpoch,
					updatedState.anchorKey,
					updatedState.ackedAt,
					updatedState.snoozedUntil,
					updatedState.snoozeCount,
				);
				ackedMap.set(
					makeAlertStateKey(
						updatedState.taskId,
						updatedState.triggerKind,
						updatedState.alertEpoch,
						updatedState.anchorKey,
					),
					updatedState,
				);
			}

			if (
				input.triggerKind !== undefined &&
				input.alertEpoch !== undefined &&
				input.anchorKey !== undefined
			) {
				const key = makeAlertStateKey(
					taskIdRes.value,
					input.triggerKind,
					input.alertEpoch,
					input.anchorKey,
				);
				if (!ackedMap.has(key)) {
					const createdState: AlertState = {
						taskId: taskIdRes.value,
						triggerKind: input.triggerKind,
						alertEpoch: input.alertEpoch,
						anchorKey: input.anchorKey,
						ackedAt: clock.nowUtc,
						snoozedUntil: null,
						snoozeCount: 0,
					};
					stmts.upsertAlertState.run(
						createdState.taskId,
						createdState.triggerKind,
						createdState.alertEpoch,
						createdState.anchorKey,
						createdState.ackedAt,
						createdState.snoozedUntil,
						createdState.snoozeCount,
					);
					ackedMap.set(key, createdState);
				}
			} else {
				// Also ack any active dispatches for this task that don't have an alert_states row yet.
				const projection = this.loadProjection();
				const active = evaluateAlertTick(
					projection.snapshot,
					projection.alertStates,
					clock,
					projection.alertDeliveries,
				);
				for (let i = 0; i < active.length; i += 1) {
					const d = active[i]!;
					if (d.taskId !== taskIdRes.value) {
						continue;
					}
					if (input.triggerKind !== undefined && d.triggerKind !== input.triggerKind) {
						continue;
					}
					if (input.alertEpoch !== undefined && d.alertEpoch !== input.alertEpoch) {
						continue;
					}
					if (input.anchorKey !== undefined && d.anchorKey !== input.anchorKey) {
						continue;
					}
					const key = makeAlertStateKey(d.taskId, d.triggerKind, d.alertEpoch, d.anchorKey);
					if (!ackedMap.has(key)) {
						const createdState: AlertState = {
							taskId: d.taskId,
							triggerKind: d.triggerKind,
							alertEpoch: d.alertEpoch,
							anchorKey: d.anchorKey,
							ackedAt: clock.nowUtc,
							snoozedUntil: null,
							snoozeCount: d.snoozeCount,
						};
						stmts.upsertAlertState.run(
							createdState.taskId,
							createdState.triggerKind,
							createdState.alertEpoch,
							createdState.anchorKey,
							createdState.ackedAt,
							createdState.snoozedUntil,
							createdState.snoozeCount,
						);
						ackedMap.set(key, createdState);
					}
				}
			}

			const ackedStates = [...ackedMap.values()];
			stmts.insertSystemEvent.run(
				this.idGenerator(),
				"alert",
				taskIdRes.value,
				"AlertAcked",
				JSON.stringify({
					taskId: taskIdRes.value,
					ackedKeys: ackedStates.map((s) => ({
						triggerKind: s.triggerKind,
						alertEpoch: s.alertEpoch,
						anchorKey: s.anchorKey,
					})),
				}),
				clock.nowUtc,
			);

			return ok({
				taskId: taskIdRes.value,
				ackedStates,
				ackedAt: clock.nowUtc,
			});
		});
	}

	snoozeAlert(input: SnoozeAlertInput): Result<SnoozeAlertOutcome, DomainError> {
		const taskIdRes = parseTaskId(input.taskId, "taskId");
		if (!taskIdRes.ok) {
			return taskIdRes;
		}
		if (!isValidTriggerKind(input.triggerKind)) {
			return err({
				code: "INVALID_INPUT",
				field: "triggerKind",
				message: `Invalid alert triggerKind "${String(input.triggerKind)}".`,
			});
		}
		if (!Number.isInteger(input.alertEpoch) || input.alertEpoch < 0) {
			return err({
				code: "INVALID_INPUT",
				field: "alertEpoch",
				message: "alertEpoch must be a non-negative integer.",
			});
		}
		if (typeof input.anchorKey !== "string" || input.anchorKey.trim().length === 0) {
			return err({
				code: "INVALID_INPUT",
				field: "anchorKey",
				message: "anchorKey must be a non-empty string.",
			});
		}
		const snoozeRes = parseIsoUtc(input.snoozedUntil, "snoozedUntil");
		if (!snoozeRes.ok) {
			return snoozeRes;
		}

		const stmts = getProjectionStatements(this.db);
		return this.withSelfTrackedWrite(() => {
			const clock = this.clockProvider();
			const taskRow = stmts.selectTaskGuard.get(taskIdRes.value) as
				| Record<string, unknown>
				| undefined;
			if (
				taskRow === undefined ||
				taskRow["deleted_at"] !== null ||
				taskRow["conflict_of"] !== null
			) {
				return err({
					code: "NOT_FOUND",
					message: `Task ${taskIdRes.value} not found.`,
				});
			}

			if (Date.parse(snoozeRes.value) <= Date.parse(clock.nowUtc)) {
				return err({
					code: "INVALID_INPUT",
					field: "snoozedUntil",
					message: `snoozedUntil (${snoozeRes.value}) must be later than nowUtc (${clock.nowUtc}).`,
				});
			}

			const existing = stmts.selectAlertStateSingle.get(
				taskIdRes.value,
				input.triggerKind,
				input.alertEpoch,
				input.anchorKey,
			) as Record<string, unknown> | undefined;

			const prevSnoozeCount =
				existing !== undefined
					? expectInt(existing["snooze_count"], "alert_states.snooze_count")
					: 0;
			const nextSnoozeCount = prevSnoozeCount + 1;

			const nextState: AlertState = {
				taskId: taskIdRes.value,
				triggerKind: input.triggerKind,
				alertEpoch: input.alertEpoch,
				anchorKey: input.anchorKey,
				ackedAt: null,
				snoozedUntil: snoozeRes.value,
				snoozeCount: nextSnoozeCount,
			};

			stmts.upsertAlertState.run(
				nextState.taskId,
				nextState.triggerKind,
				nextState.alertEpoch,
				nextState.anchorKey,
				nextState.ackedAt,
				nextState.snoozedUntil,
				nextState.snoozeCount,
			);

			stmts.insertSystemEvent.run(
				this.idGenerator(),
				"alert",
				taskIdRes.value,
				"AlertSnoozed",
				JSON.stringify({
					triggerKind: nextState.triggerKind,
					alertEpoch: nextState.alertEpoch,
					anchorKey: nextState.anchorKey,
					snoozedUntil: nextState.snoozedUntil,
					snoozeCount: nextState.snoozeCount,
				}),
				clock.nowUtc,
			);

			return ok({ state: nextState });
		});
	}

	private pumpQueue(): void {
		while (this.activeWorkers < this.deliveryConcurrency && this.pendingQueue.length > 0) {
			const job = this.pendingQueue.shift()!;
			this.activeWorkers += 1;
			void this.executeDeliveryJob(job).finally(() => {
				this.activeWorkers -= 1;
				this.inFlightDeliveryKeys.delete(job.deliveryKey);
				this.pumpQueue();
				this.notifyDrainIfIdle();
			});
		}
	}

	private notifyDrainIfIdle(): void {
		if (this.activeWorkers === 0 && this.pendingQueue.length === 0) {
			while (this.drainWaiters.length > 0) {
				const waiter = this.drainWaiters.shift();
				waiter?.();
			}
		}
	}

	private async executeDeliveryJob(job: ClaimedDeliveryJob): Promise<void> {
		let result: AlertChannelResult;
		try {
			result = await this.channel.send(job.dispatch);
		} catch (error) {
			result = {
				ok: false,
				exitCode: null,
				stdout: "",
				stderr: "",
				errorMessage: error instanceof Error ? error.message : String(error),
			};
		}

		try {
			if (!this.db.isOpen) {
				return;
			}
			const stmts = getProjectionStatements(this.db);
			this.withSelfTrackedWrite(() => {
				const finishClock = this.clockProvider();
				if (result.ok) {
					this.lastFailureMsByKey.delete(job.deliveryKey);
					upsertAlertDelivery(this.db, {
						taskId: job.dispatch.taskId,
						triggerKind: job.dispatch.triggerKind,
						alertEpoch: job.dispatch.alertEpoch,
						anchorKey: job.dispatch.anchorKey,
						snoozeCount: job.dispatch.snoozeCount,
						escalationStep: job.dispatch.escalationStep,
						deliveryStatus: "sent",
						attemptCount: job.attemptCount,
						sentAt: finishClock.nowUtc,
						lastError: null,
					});
					return;
				}

				const errorMessage =
					result.errorMessage ??
					(result.stderr.trim().length > 0
						? result.stderr.trim()
						: `Alert channel "${this.channel.name}" failed with exit code ${String(result.exitCode)}.`);

				if (this.lastFailureMsByKey.size >= MAX_PARSE_CACHE_SIZE) {
					this.lastFailureMsByKey.clear();
				}
				this.lastFailureMsByKey.set(job.deliveryKey, Date.parse(finishClock.nowUtc));

				upsertAlertDelivery(this.db, {
					taskId: job.dispatch.taskId,
					triggerKind: job.dispatch.triggerKind,
					alertEpoch: job.dispatch.alertEpoch,
					anchorKey: job.dispatch.anchorKey,
					snoozeCount: job.dispatch.snoozeCount,
					escalationStep: job.dispatch.escalationStep,
					deliveryStatus: "failed",
					attemptCount: job.attemptCount,
					sentAt: null,
					lastError: errorMessage,
				});

				stmts.insertSystemEvent.run(
					this.idGenerator(),
					"system",
					job.dispatch.taskId,
					"system_alert",
					JSON.stringify({
						channel: this.channel.name,
						triggerKind: job.dispatch.triggerKind,
						level: job.dispatch.level,
						alertEpoch: job.dispatch.alertEpoch,
						anchorKey: job.dispatch.anchorKey,
						snoozeCount: job.dispatch.snoozeCount,
						escalationStep: job.dispatch.escalationStep,
						attemptCount: job.attemptCount,
						exitCode: result.exitCode,
						error: errorMessage,
					}),
					finishClock.nowUtc,
				);
			});
		} catch (error) {
			this.onError?.(error);
		}
	}

	private loadProjection(): {
		readonly snapshot: DomainSnapshot;
		readonly alertStates: readonly AlertState[];
		readonly alertDeliveries: readonly AlertDelivery[];
	} {
		const stmts = getProjectionStatements(this.db);
		const cache = this.parseCache;

		const dataVersion = this.readDataVersion(stmts);
		const totalChanges = this.readTotalChanges(stmts);
		const dbChanged =
			this.cachedSnapshot === null ||
			dataVersion !== this.cachedDataVersion ||
			totalChanges !== this.cachedTotalChanges;

		let snapshot: DomainSnapshot;
		if (!dbChanged && this.cachedSnapshot !== null) {
			snapshot = this.cachedSnapshot;
		} else {
			const pDigestRow = stmts.selectProjectVersionDigest.get() as unknown as readonly unknown[];
			const projectDigest = `${String(pDigestRow[0])}:${String(pDigestRow[1])}:${String(pDigestRow[2])}`;

			const tDigestRow = stmts.selectTaskVersionDigest.get() as unknown as readonly unknown[];
			const taskDigest = `${String(tDigestRow[0])}:${String(tDigestRow[1])}:${String(tDigestRow[2])}:${String(tDigestRow[3])}`;

			let projects: readonly Project[];
			if (
				this.cachedSnapshot !== null &&
				projectDigest === this.cachedProjectDigest &&
				dataVersion === this.cachedDataVersion &&
				totalChanges === this.cachedTotalChanges
			) {
				projects = this.cachedSnapshot.projects;
			} else {
				const loadedProjects: Project[] = [];
				for (const row of stmts.selectLiveProjectsArr.iterate() as IterableIterator<
					readonly unknown[]
				>) {
					const idRaw = row[0];
					const id =
						typeof idRaw === "string" && cache.projectIds.has(idRaw)
							? (idRaw as ProjectId)
							: (() => {
									if (!isProjectId(idRaw)) {
										failCorrupt("projects.id", `invalid ProjectId "${String(idRaw)}".`);
									}
									addBoundedSet(cache.projectIds, idRaw);
									return idRaw;
								})();
					loadedProjects.push({
						id,
						title: "",
						notes: "",
						status: expectEnum(row[1], PROJECT_STATUSES, "projects.status"),
						areaId: expectCachedAreaId(row[2], "projects.area_id", cache),
						internalTargetDate: null,
						hardDeadline: null,
						warningLeadDays: expectOptionalInt(row[3], "projects.warning_lead_days"),
						alertLevel: expectEnum(row[4], ALERT_LEVELS, "projects.alert_level"),
						completedAt: null,
						droppedAt: null,
						version: 1,
						conflictOf: null,
						deletedAt: null,
						createdAt: EPOCH_UTC,
						updatedAt: EPOCH_UTC,
					});
				}
				projects = loadedProjects;
			}

			let tasks: readonly Task[];
			if (
				this.cachedSnapshot !== null &&
				taskDigest === this.cachedTaskDigest &&
				dataVersion === this.cachedDataVersion &&
				totalChanges === this.cachedTotalChanges
			) {
				tasks = this.cachedSnapshot.tasks;
			} else {
				const loadedTasks: Task[] = [];
				for (const row of stmts.selectOpenAlertTasksArr.iterate() as IterableIterator<
					readonly unknown[]
				>) {
					const status = expectEnum(row[2], OPEN_TASK_STATUSES, "tasks.status");
					const lifecycle =
						status === "Inbox" || status === "Active"
							? parseLifecycleCached(status, "", cache)
							: parseLifecycleCached(
									status,
									expectString(row[3], "tasks.lifecycle_json"),
									cache,
								);
					const hardDeadlineRaw = row[10];
					loadedTasks.push({
						id: expectCachedTaskId(row[0], "tasks.id", cache),
						title: expectString(row[1], "tasks.title"),
						notes: "",
						lifecycle,
						projectId: expectCachedProjectId(row[4], "tasks.project_id", cache),
						areaId: expectCachedAreaId(row[5], "tasks.area_id", cache),
						tags: EMPTY_TAGS,
						priority: expectEnum(row[6], PRIORITIES, "tasks.priority"),
						estimatedMinutes: null,
						timeboxCapMinutes: expectOptionalInt(row[7], "tasks.timebox_cap_minutes"),
						deferUntil: expectCachedOptionalPlainDate(row[8], "tasks.defer_until", cache),
						scheduled: expectCachedOptionalPlainDate(row[9], "tasks.scheduled", cache),
						committedForDate: null,
						hardDeadline:
							hardDeadlineRaw === null
								? null
								: parseDeadlineJsonCached(
										expectString(hardDeadlineRaw, "tasks.hard_deadline_json"),
										"tasks.hard_deadline_json",
										cache,
									),
						warningLeadDays: expectOptionalInt(row[11], "tasks.warning_lead_days"),
						alertLevel: expectEnum(row[12], ALERT_LEVELS, "tasks.alert_level"),
						alertEpoch: expectInt(row[13], "tasks.alert_epoch"),
						firstStartedAt: null,
						recurrenceRuleId: null,
						occurrenceIndex: null,
						waitingProjectHoldPaused: expectBit(row[14], "tasks.waiting_project_hold_paused") === 1,
						version: 1,
						conflictOf: null,
						deletedAt: null,
						createdAt: EPOCH_UTC,
						updatedAt: EPOCH_UTC,
					});
				}
				tasks = loadedTasks;
			}

			const sRow = stmts.selectSettingsArr.get() as unknown as readonly unknown[] | undefined;
			let settings: UserSettings = DEFAULT_USER_SETTINGS;
			if (sRow !== undefined) {
				settings = {
					singletonId: 1,
					activeAreaId: expectCachedAreaId(sRow[1], "user_settings.active_area_id", cache),
					vacationMode: expectBit(sRow[2], "user_settings.vacation_mode") === 1,
					todayWipCap: expectInt(sRow[3], "user_settings.today_wip_cap"),
					lookaheadHorizonDays: expectInt(sRow[4], "user_settings.lookahead_horizon_days"),
					inProgressAgingDays: expectInt(sRow[5], "user_settings.in_progress_aging_days"),
					waitingAgingDays: expectInt(sRow[6], "user_settings.waiting_aging_days"),
					somedayReviewDays: expectInt(sRow[7], "user_settings.someday_review_days"),
					nudgeWindowStart: expectLocalTimeHM(sRow[8], "user_settings.nudge_window_start"),
					nudgeWindowEnd: expectLocalTimeHM(sRow[9], "user_settings.nudge_window_end"),
					defaultAlertLevel: expectEnum(
						sRow[10],
						ALERT_LEVELS,
						"user_settings.default_alert_level",
					),
					alertTickIntervalMs: expectInt(sRow[11], "user_settings.alert_tick_interval_ms"),
				};
			}

			snapshot = {
				areas: [],
				projects,
				recurrenceRules: [],
				tasks,
				dependencies: [],
				settings,
			};
			this.cachedSnapshot = snapshot;
			this.cachedDataVersion = dataVersion;
			this.cachedTotalChanges = totalChanges;
			this.cachedTaskDigest = taskDigest;
			this.cachedProjectDigest = projectDigest;
			this.cachedAlertsValid = false;
		}

		let alertStates: readonly AlertState[];
		let alertDeliveries: readonly AlertDelivery[];
		if (!dbChanged && this.cachedAlertsValid) {
			alertStates = this.cachedAlertStates;
			alertDeliveries = this.cachedAlertDeliveries;
		} else {
			const loadedStates: AlertState[] = [];
			for (const row of stmts.selectAlertStatesArr.iterate() as IterableIterator<
				readonly unknown[]
			>) {
				loadedStates.push({
					taskId: expectCachedTaskId(row[0], "alert_states.task_id", cache),
					triggerKind: expectEnum(row[1], ALERT_TRIGGER_KINDS, "alert_states.trigger_kind"),
					alertEpoch: expectInt(row[2], "alert_states.alert_epoch"),
					anchorKey: expectString(row[3], "alert_states.anchor_key"),
					ackedAt: expectCachedOptionalIsoUtc(row[4], "alert_states.acked_at", cache),
					snoozedUntil: expectCachedOptionalIsoUtc(row[5], "alert_states.snoozed_until", cache),
					snoozeCount: expectInt(row[6], "alert_states.snooze_count"),
				});
			}

			const loadedDeliveries: AlertDelivery[] = [];
			for (const row of stmts.selectAlertDeliveriesArr.iterate() as IterableIterator<
				readonly unknown[]
			>) {
				loadedDeliveries.push({
					taskId: expectCachedTaskId(row[0], "alert_deliveries.task_id", cache),
					triggerKind: expectEnum(row[1], ALERT_TRIGGER_KINDS, "alert_deliveries.trigger_kind"),
					alertEpoch: expectInt(row[2], "alert_deliveries.alert_epoch"),
					anchorKey: expectString(row[3], "alert_deliveries.anchor_key"),
					snoozeCount: expectInt(row[4], "alert_deliveries.snooze_count"),
					escalationStep: expectInt(row[5], "alert_deliveries.escalation_step"),
					deliveryStatus: expectEnum(
						row[6],
						ALERT_DELIVERY_STATUSES,
						"alert_deliveries.delivery_status",
					),
					attemptCount: expectInt(row[7], "alert_deliveries.attempt_count"),
					sentAt: expectCachedOptionalIsoUtc(row[8], "alert_deliveries.sent_at", cache),
					lastError: expectOptionalString(row[9], "alert_deliveries.last_error"),
				});
			}

			alertStates = loadedStates;
			alertDeliveries = loadedDeliveries;
			this.cachedAlertStates = alertStates;
			this.cachedAlertDeliveries = alertDeliveries;
			this.cachedAlertsValid = true;
		}

		return {
			snapshot,
			alertStates,
			alertDeliveries,
		};
	}
}

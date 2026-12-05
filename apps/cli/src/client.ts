import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
	CaptureInboxTaskInput,
	CommitForTodayInput,
	CreateAreaInput,
	CreateProjectInput,
	CreateRecurrenceSeriesInput,
	DependencyMutationInput,
	GtdAppService,
	ResolveTaskConflictInput,
	TaskMutationOutcome,
	TransitionProjectInput,
	TransitionTaskInput,
	TriageTaskInput,
} from "@gtd/app";
import type {
	AckAlertInput,
	AckAlertOutcome,
	AlertChannel,
	DaemonDiscoveryState,
	DaemonHealthSnapshot,
	DaemonPortInfo,
} from "@gtd/daemon";
import type {
	Area,
	DomainError,
	DomainEventDraft,
	DomainSnapshot,
	IanaTimeZone,
	LookaheadWindow,
	Project,
	RecurrenceRule,
	Result,
	ReviewWindow,
	Task,
	TaskDependency,
	TaskId,
	TodayWindow,
} from "@gtd/domain";
import type { ExportJsonlResult, ImportJsonlResult } from "@gtd/storage";
import type { DatabaseSync } from "node:sqlite";
import {
	DEFAULT_STARTING_GRACE_MS,
	isSameFilePath,
	isStartingLockFresh,
	probeDaemonLiveness,
	readDaemonDiscovery,
	resolveCliConfigPaths,
	type CliConfigPaths,
	type ProbeDaemonLivenessOptions,
} from "./discovery.js";
import { CliError, toCliError } from "./errors.js";

export type CliTaskMutationResult =
	| {
			readonly status: "applied";
			readonly task: Task;
			readonly changedTasks: readonly Task[];
			readonly events: readonly DomainEventDraft[];
	  }
	| {
			readonly status: "conflict";
			readonly conflictId: TaskId;
			readonly conflictTask: Task;
			readonly originalTask: Task;
			readonly originalVersion: number;
			readonly expectedVersion: number;
			readonly events: readonly DomainEventDraft[];
	  };

export interface CliCaptureResult {
	readonly task: Task;
	readonly events: readonly DomainEventDraft[];
}

export interface CliResolveConflictResult {
	readonly originalTask: Task;
	readonly conflictTask: Task;
	readonly events: readonly DomainEventDraft[];
}

export interface CliProjectResult {
	readonly project: Project;
	readonly changedTasks: readonly Task[];
	readonly changedRecurrenceRules: readonly RecurrenceRule[];
	readonly events: readonly DomainEventDraft[];
}

export interface CliAreaResult {
	readonly area: Area;
	readonly events: readonly DomainEventDraft[];
}

export interface CliDependencyResult {
	readonly dependency: TaskDependency;
	readonly events: readonly DomainEventDraft[];
}

export interface CliRecurrenceResult {
	readonly rule: RecurrenceRule;
	readonly firstTask: Task;
	readonly events: readonly DomainEventDraft[];
}

export interface CliStatusResult {
	readonly mode: "online" | "offline";
	readonly paths: CliConfigPaths;
	readonly discovery: DaemonDiscoveryState;
	readonly dbExists: boolean;
	readonly health?: DaemonHealthSnapshot | undefined;
}

export interface CliClientOptions {
	readonly dataDir?: string | undefined;
	readonly dbPath?: string | undefined;
	readonly timeZone?: IanaTimeZone | undefined;
	readonly env?: Readonly<Record<string, string | undefined>> | undefined;
	readonly now?: (() => Date) | undefined;
	readonly fetchImpl?: typeof fetch | undefined;
	readonly sleepImpl?: ((ms: number) => Promise<void>) | undefined;
	readonly portPollIntervalMs?: number | undefined;
	readonly portWaitTimeoutMs?: number | undefined;
	readonly retryDelaysMs?: readonly number[] | undefined;
	readonly requestTimeoutMs?: number | undefined;
	readonly initialPortInfo?: DaemonPortInfo | undefined;
	readonly livenessProbeOptions?: ProbeDaemonLivenessOptions | undefined;
}

export interface GtdCliClient {
	readonly mode: "online" | "offline";
	readonly paths: CliConfigPaths;
	readonly discovery: DaemonDiscoveryState;
	getStatus(): Promise<CliStatusResult>;
	captureTask(input: CaptureInboxTaskInput): Promise<CliCaptureResult>;
	getSnapshot(): Promise<DomainSnapshot>;
	triageTask(input: TriageTaskInput): Promise<CliTaskMutationResult>;
	commitForToday(input: CommitForTodayInput): Promise<CliTaskMutationResult>;
	getTodayWindow(): Promise<TodayWindow>;
	getLookaheadWindow(): Promise<LookaheadWindow>;
	transitionTask(input: TransitionTaskInput): Promise<CliTaskMutationResult>;
	ackAlert(input: AckAlertInput): Promise<AckAlertOutcome>;
	getReviewWindow(): Promise<ReviewWindow>;
	resolveConflict(input: ResolveTaskConflictInput): Promise<CliResolveConflictResult>;
	exportJsonl(targetPath: string): Promise<ExportJsonlResult>;
	importJsonl(jsonlPath: string, replace: boolean): Promise<ImportJsonlResult>;
	createProject(input: CreateProjectInput): Promise<CliProjectResult>;
	transitionProject(input: TransitionProjectInput): Promise<CliProjectResult>;
	createArea(input: CreateAreaInput): Promise<CliAreaResult>;
	addDependency(input: DependencyMutationInput): Promise<CliDependencyResult>;
	removeDependency(input: DependencyMutationInput): Promise<CliDependencyResult>;
	createRecurrenceSeries(input: CreateRecurrenceSeriesInput): Promise<CliRecurrenceResult>;
}

const DEFAULT_PORT_POLL_INTERVAL_MS = 25;
const DEFAULT_PORT_WAIT_TIMEOUT_MS = 2_000;
const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [40, 100, 200];
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const PRE_CONNECT_REFUSED_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH"]);

function isProvablyPreConnectError(error: unknown): boolean {
	const queue: Array<{ readonly node: unknown; readonly depth: number }> = [{ node: error, depth: 0 }];
	const seen = new Set<unknown>();
	let foundPreConnectCode = false;

	while (queue.length > 0) {
		const { node, depth } = queue.shift()!;
		if (node === null || typeof node !== "object" || seen.has(node) || depth > 5) {
			continue;
		}
		seen.add(node);
		const rec = node as Record<string, unknown>;
		const name = typeof rec["name"] === "string" ? rec["name"] : undefined;
		if (name === "TimeoutError" || name === "AbortError") {
			return false;
		}
		const code = typeof rec["code"] === "string" ? rec["code"] : undefined;
		if (code !== undefined) {
			if (PRE_CONNECT_REFUSED_CODES.has(code)) {
				foundPreConnectCode = true;
			} else {
				return false;
			}
		}
		if ("cause" in rec && rec["cause"] !== undefined) {
			queue.push({ node: rec["cause"], depth: depth + 1 });
		}
		if (Array.isArray(rec["errors"])) {
			for (const inner of rec["errors"]) {
				queue.push({ node: inner, depth: depth + 1 });
			}
		}
	}

	return foundPreConnectCode;
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

const NOOP_ALERT_CHANNEL: AlertChannel = {
	name: "cli-offline-noop",
	async send() {
		return {
			ok: true,
			exitCode: 0,
			stdout: "",
			stderr: "",
			errorMessage: null,
		};
	},
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unwrapDomainResult<T>(res: Result<T, DomainError>): T {
	if (!res.ok) {
		throw new CliError({
			category: "DOMAIN_ERROR",
			code: res.error.code,
			message: res.error.message,
			field: res.error.field,
			details: res.error.details,
		});
	}
	return res.value;
}

function normalizeTaskMutationOutcome(outcome: TaskMutationOutcome): CliTaskMutationResult {
	if (outcome.status === "conflict") {
		return {
			status: "conflict",
			conflictId: outcome.conflictId,
			conflictTask: outcome.conflictTask,
			originalTask: outcome.originalTask,
			originalVersion: outcome.originalVersion,
			expectedVersion: outcome.expectedVersion,
			events: outcome.bundle.events,
		};
	}
	return {
		status: "applied",
		task: outcome.task,
		changedTasks: outcome.bundle.changedTasks,
		events: outcome.bundle.events,
	};
}

export class DaemonHttpClient implements GtdCliClient {
	readonly mode = "online" as const;
	readonly paths: CliConfigPaths;
	readonly discovery: DaemonDiscoveryState;

	private readonly fetchImpl: typeof fetch;
	private readonly sleepImpl: (ms: number) => Promise<void>;
	private readonly portPollIntervalMs: number;
	private readonly portWaitTimeoutMs: number;
	private readonly retryDelaysMs: readonly number[];
	private readonly requestTimeoutMs: number;
	private cachedPortInfo: DaemonPortInfo | null;

	constructor(paths: CliConfigPaths, discovery: DaemonDiscoveryState, options?: CliClientOptions) {
		this.paths = paths;
		this.discovery = discovery;
		this.fetchImpl = options?.fetchImpl ?? fetch;
		this.sleepImpl = options?.sleepImpl ?? defaultSleep;
		this.portPollIntervalMs = options?.portPollIntervalMs ?? DEFAULT_PORT_POLL_INTERVAL_MS;
		this.portWaitTimeoutMs = options?.portWaitTimeoutMs ?? DEFAULT_PORT_WAIT_TIMEOUT_MS;
		this.retryDelaysMs = options?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
		this.requestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
		this.cachedPortInfo =
			options?.initialPortInfo ?? (discovery.status === "running" ? discovery.portInfo : null);
	}

	private async resolvePortInfo(forceRefresh: boolean): Promise<DaemonPortInfo> {
		if (!forceRefresh && this.cachedPortInfo !== null) {
			return this.cachedPortInfo;
		}

		const deadline = Date.now() + this.portWaitTimeoutMs;
		while (true) {
			const latest = readDaemonDiscovery(this.paths.dataDir);
			if (latest.status === "running" && latest.portInfo !== null) {
				this.cachedPortInfo = latest.portInfo;
				return latest.portInfo;
			}
			const expiredStarting =
				latest.status === "starting" &&
				(latest.lock === null || !isStartingLockFresh(latest.lock, Date.now(), DEFAULT_STARTING_GRACE_MS));
			if (latest.status === "stopped" || latest.status === "stale" || expiredStarting) {
				const reportedStatus = expiredStarting ? "stale" : latest.status;
				throw new CliError({
					category: "DAEMON_UNREACHABLE",
					code: "DAEMON_UNREACHABLE",
					message: `Daemon lock in ${this.paths.dataDir} is ${reportedStatus} before exposing HTTP discovery (${latest.portPath}).`,
					hint: "Check daemon logs or restart the daemon; refusing to fall back to direct SQLite.",
				});
			}
			if (Date.now() >= deadline) {
				throw new CliError({
					category: "DAEMON_UNREACHABLE",
					code: "DAEMON_STARTING_TIMEOUT",
					message: `Daemon (pid ${latest.lock?.pid ?? "unknown"}) is still starting and has not written ${latest.portPath} within ${this.portWaitTimeoutMs} ms.`,
					hint: "Retry shortly or verify the daemon is healthy.",
				});
			}
			await this.sleepImpl(this.portPollIntervalMs);
		}
	}

	private async sendOnce(
		portInfo: DaemonPortInfo,
		method: string,
		route: string,
		body?: unknown,
	): Promise<{ readonly status: number; readonly rawText: string }> {
		const headers: Record<string, string> = {
			Authorization: `Bearer ${portInfo.authToken}`,
		};
		if (body !== undefined) {
			headers["Content-Type"] = "application/json";
		}

		const init: RequestInit = {
			method,
			headers,
			signal: AbortSignal.timeout(this.requestTimeoutMs),
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		};
		const response = await this.fetchImpl(`http://${portInfo.host}:${portInfo.port}${route}`, init);
		const rawText = await response.text();
		return { status: response.status, rawText };
	}

	private parseResponseJson(rawText: string, status: number, route: string): unknown {
		const trimmed = rawText.trim();
		if (trimmed.length === 0) {
			return {};
		}
		try {
			return JSON.parse(trimmed);
		} catch (error) {
			throw new CliError({
				category: "HTTP_ERROR",
				code: "INVALID_RESPONSE",
				message: `Daemon returned non-JSON response (HTTP ${status}) for ${route}.`,
				cause: error,
			});
		}
	}

	private throwHttpErrorPayload(status: number, parsed: unknown, route: string): never {
		if (isRecord(parsed) && isRecord(parsed["error"])) {
			const errObj = parsed["error"];
			const code = typeof errObj["code"] === "string" ? errObj["code"] : `HTTP_${status}`;
			const message =
				typeof errObj["message"] === "string"
					? errObj["message"]
					: `HTTP ${status} error on ${route}.`;
			const field = typeof errObj["field"] === "string" ? errObj["field"] : undefined;
			const details = isRecord(errObj["details"]) ? errObj["details"] : undefined;
			throw new CliError({
				category: status === 401 ? "UNAUTHORIZED" : status === 409 ? "CONFLICT" : "DOMAIN_ERROR",
				code,
				message,
				field,
				details,
			});
		}
		throw new CliError({
			category: status === 401 ? "UNAUTHORIZED" : "HTTP_ERROR",
			code: `HTTP_${status}`,
			message: `Daemon HTTP request failed (${status}) on ${route}.`,
		});
	}

	private throwOrAllowRetry(
		error: unknown,
		isMutation: boolean,
		attempt: number,
		portInfo: DaemonPortInfo,
		method: string,
		route: string,
		afterUnauthorizedRefresh: boolean,
	): void {
		this.cachedPortInfo = null;
		const msg = error instanceof Error ? error.message : String(error);

		if (isMutation && !isProvablyPreConnectError(error)) {
			throw new CliError({
				category: "DAEMON_UNREACHABLE",
				code: "AMBIGUOUS_MUTATION_OUTCOME",
				message: `Mutation ${method} ${route} failed with an ambiguous outcome (${msg}); it may already have been applied by the daemon.`,
				hint: 'Do not blindly retry. Check "gtd inbox" or "gtd today" to verify whether the change was applied.',
				cause: error,
			});
		}

		if (attempt < this.retryDelaysMs.length) {
			return;
		}

		throw new CliError({
			category: "DAEMON_UNREACHABLE",
			code: "DAEMON_UNREACHABLE",
			message: afterUnauthorizedRefresh
				? `Failed to reach GTD daemon after refreshing daemon.port on 401: ${msg}`
				: `Failed to reach active GTD daemon (pid ${portInfo.pid}) at http://${portInfo.host}:${portInfo.port}${route}: ${msg}`,
			hint: "Daemon lock is active, so direct SQLite fallback is blocked. Verify the daemon process is responsive.",
			cause: error,
		});
	}

	private async requestJson<T>(
		method: string,
		route: string,
		body?: unknown,
		options?: { readonly allowConflictOutcome?: boolean },
	): Promise<T> {
		const isMutation = method.toUpperCase() !== "GET";
		let retriedUnauthorized = false;
		let lastNetworkError: unknown = null;

		for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt += 1) {
			let portInfo = await this.resolvePortInfo(attempt > 0);
			let res: { readonly status: number; readonly rawText: string };
			try {
				res = await this.sendOnce(portInfo, method, route, body);
			} catch (error) {
				lastNetworkError = error;
				this.throwOrAllowRetry(error, isMutation, attempt, portInfo, method, route, false);
				await this.sleepImpl(this.retryDelaysMs[attempt]!);
				continue;
			}

			if (res.status === 401 && !retriedUnauthorized) {
				retriedUnauthorized = true;
				this.cachedPortInfo = null;
				portInfo = await this.resolvePortInfo(true);
				try {
					res = await this.sendOnce(portInfo, method, route, body);
				} catch (error) {
					lastNetworkError = error;
					this.throwOrAllowRetry(error, isMutation, attempt, portInfo, method, route, true);
					await this.sleepImpl(this.retryDelaysMs[attempt]!);
					continue;
				}
			}

			if (res.status === 401) {
				throw new CliError({
					category: "UNAUTHORIZED",
					code: "UNAUTHORIZED",
					message: `Daemon rejected auth token for ${route} after refreshing ${this.paths.dataDir}\\daemon.port.`,
				});
			}

			if (res.status === 503) {
				this.cachedPortInfo = null;
				if (attempt < this.retryDelaysMs.length) {
					await this.sleepImpl(this.retryDelaysMs[attempt]!);
					continue;
				}
			}

			const parsed = this.parseResponseJson(res.rawText, res.status, route);
			if (
				options?.allowConflictOutcome === true &&
				res.status === 409 &&
				isRecord(parsed) &&
				parsed["status"] === "conflict"
			) {
				return parsed as T;
			}
			if (res.status >= 400) {
				this.throwHttpErrorPayload(res.status, parsed, route);
			}
			return parsed as T;
		}

		const msg = lastNetworkError instanceof Error ? lastNetworkError.message : "Unknown error";
		throw new CliError({
			category: "DAEMON_UNREACHABLE",
			code: "DAEMON_UNREACHABLE",
			message: `Failed to reach active GTD daemon on ${route}: ${msg}`,
		});
	}

	async getStatus(): Promise<CliStatusResult> {
		const health = await this.requestJson<DaemonHealthSnapshot>("GET", "/health");
		return {
			mode: this.mode,
			paths: this.paths,
			discovery: readDaemonDiscovery(this.paths.dataDir),
			dbExists: this.paths.dbPath !== ":memory:" && fs.existsSync(this.paths.dbPath),
			health,
		};
	}

	async captureTask(input: CaptureInboxTaskInput): Promise<CliCaptureResult> {
		const payload = input.id !== undefined ? input : { ...input, id: crypto.randomUUID() };
		return this.requestJson<CliCaptureResult>("POST", "/tasks", payload);
	}

	async getSnapshot(): Promise<DomainSnapshot> {
		return this.requestJson<DomainSnapshot>("GET", "/snapshot");
	}

	async triageTask(input: TriageTaskInput): Promise<CliTaskMutationResult> {
		const { taskId, ...body } = input;
		return this.requestJson<CliTaskMutationResult>(
			"POST",
			`/tasks/${encodeURIComponent(taskId)}/triage`,
			body,
			{ allowConflictOutcome: true },
		);
	}

	async commitForToday(input: CommitForTodayInput): Promise<CliTaskMutationResult> {
		const { taskId, ...body } = input;
		return this.requestJson<CliTaskMutationResult>(
			"POST",
			`/tasks/${encodeURIComponent(taskId)}/commit`,
			body,
			{ allowConflictOutcome: true },
		);
	}

	async getTodayWindow(): Promise<TodayWindow> {
		return this.requestJson<TodayWindow>("GET", "/windows/today");
	}

	async getLookaheadWindow(): Promise<LookaheadWindow> {
		return this.requestJson<LookaheadWindow>("GET", "/windows/lookahead");
	}

	async transitionTask(input: TransitionTaskInput): Promise<CliTaskMutationResult> {
		const { taskId, ...body } = input;
		return this.requestJson<CliTaskMutationResult>(
			"POST",
			`/tasks/${encodeURIComponent(taskId)}/transition`,
			body,
			{ allowConflictOutcome: true },
		);
	}

	async ackAlert(input: AckAlertInput): Promise<AckAlertOutcome> {
		return this.requestJson<AckAlertOutcome>("POST", "/alerts/ack", input);
	}

	async getReviewWindow(): Promise<ReviewWindow> {
		return this.requestJson<ReviewWindow>("GET", "/windows/review");
	}

	async resolveConflict(input: ResolveTaskConflictInput): Promise<CliResolveConflictResult> {
		const { originalTaskId, ...body } = input;
		return this.requestJson<CliResolveConflictResult>(
			"POST",
			`/tasks/${encodeURIComponent(originalTaskId)}/resolve-conflict`,
			body,
		);
	}

	async exportJsonl(targetPath: string): Promise<ExportJsonlResult> {
		return this.requestJson<ExportJsonlResult>("POST", "/export", {
			targetPath: path.resolve(targetPath),
		});
	}

	async importJsonl(_jsonlPath: string, replace: boolean): Promise<ImportJsonlResult> {
		const pid = this.discovery.lock?.pid ?? "unknown";
		throw new CliError({
			category: "DAEMON_ACTIVE",
			code: "DAEMON_ACTIVE",
			message: replace
				? `Refusing "import --replace" while GTD daemon is active (pid ${pid}). Stop the daemon first.`
				: `Cannot run "import" while GTD daemon is active (pid ${pid}). Stop the daemon first.`,
			hint: "Stop the running daemon before importing a JSONL backup into the SQLite file.",
		});
	}

	async createProject(input: CreateProjectInput): Promise<CliProjectResult> {
		const payload = input.id !== undefined ? input : { ...input, id: crypto.randomUUID() };
		const res = await this.requestJson<{ readonly project: Project; readonly events: readonly DomainEventDraft[] }>(
			"POST",
			"/projects",
			payload,
		);
		return {
			project: res.project,
			changedTasks: [],
			changedRecurrenceRules: [],
			events: res.events,
		};
	}

	async transitionProject(input: TransitionProjectInput): Promise<CliProjectResult> {
		const { projectId, ...body } = input;
		return this.requestJson<CliProjectResult>(
			"POST",
			`/projects/${encodeURIComponent(projectId)}/transition`,
			body,
		);
	}

	async createArea(input: CreateAreaInput): Promise<CliAreaResult> {
		const payload = input.id !== undefined ? input : { ...input, id: crypto.randomUUID() };
		return this.requestJson<CliAreaResult>("POST", "/areas", payload);
	}

	async addDependency(input: DependencyMutationInput): Promise<CliDependencyResult> {
		return this.requestJson<CliDependencyResult>("POST", "/dependencies", input);
	}

	async removeDependency(input: DependencyMutationInput): Promise<CliDependencyResult> {
		return this.requestJson<CliDependencyResult>("DELETE", "/dependencies", input);
	}

	async createRecurrenceSeries(input: CreateRecurrenceSeriesInput): Promise<CliRecurrenceResult> {
		const payload =
			input.ruleId !== undefined && input.firstTaskId !== undefined
				? input
				: {
						...input,
						ruleId: input.ruleId ?? crypto.randomUUID(),
						firstTaskId: input.firstTaskId ?? crypto.randomUUID(),
					};
		return this.requestJson<CliRecurrenceResult>("POST", "/recurrence", payload);
	}
}

export class OfflineSqliteClient implements GtdCliClient {
	readonly mode = "offline" as const;
	readonly paths: CliConfigPaths;
	readonly discovery: DaemonDiscoveryState;

	private readonly timeZone?: IanaTimeZone | undefined;
	private readonly env: Readonly<Record<string, string | undefined>>;
	private readonly now?: (() => Date) | undefined;

	constructor(paths: CliConfigPaths, discovery: DaemonDiscoveryState, options?: CliClientOptions) {
		this.paths = paths;
		this.discovery = discovery;
		this.timeZone = options?.timeZone;
		this.env = options?.env ?? process.env;
		this.now = options?.now;
	}

	private async withApp<T>(fn: (app: GtdAppService, db: DatabaseSync) => T | Promise<T>): Promise<T> {
		const [{ openDatabase }, { GtdAppService: AppService, createClockProvider }] = await Promise.all([
			import("@gtd/storage"),
			import("@gtd/app"),
		]);
		const db = openDatabase(this.paths.dbPath);
		try {
			const clockProvider = createClockProvider({
				timeZone: this.timeZone,
				env: this.env,
				now: this.now,
			});
			const app = new AppService({ db, clockProvider });
			return await fn(app, db);
		} catch (error) {
			throw toCliError(error);
		} finally {
			if (db.isOpen) {
				db.close();
			}
		}
	}

	async getStatus(): Promise<CliStatusResult> {
		return {
			mode: this.mode,
			paths: this.paths,
			discovery: await probeDaemonLiveness(this.paths.dataDir),
			dbExists: this.paths.dbPath !== ":memory:" && fs.existsSync(this.paths.dbPath),
		};
	}

	async captureTask(input: CaptureInboxTaskInput): Promise<CliCaptureResult> {
		const payload = input.id !== undefined ? input : { ...input, id: crypto.randomUUID() };
		return this.withApp((app) => {
			const outcome = unwrapDomainResult(app.captureInboxTask(payload));
			return { task: outcome.task, events: outcome.bundle.events };
		});
	}

	async getSnapshot(): Promise<DomainSnapshot> {
		return this.withApp((app) => app.getSnapshot());
	}

	async triageTask(input: TriageTaskInput): Promise<CliTaskMutationResult> {
		return this.withApp((app) => normalizeTaskMutationOutcome(unwrapDomainResult(app.triageTask(input))));
	}

	async commitForToday(input: CommitForTodayInput): Promise<CliTaskMutationResult> {
		return this.withApp((app) =>
			normalizeTaskMutationOutcome(unwrapDomainResult(app.commitForToday(input))),
		);
	}

	async getTodayWindow(): Promise<TodayWindow> {
		return this.withApp((app) => app.getTodayWindow());
	}

	async getLookaheadWindow(): Promise<LookaheadWindow> {
		return this.withApp((app) => app.getLookaheadWindow());
	}

	async transitionTask(input: TransitionTaskInput): Promise<CliTaskMutationResult> {
		return this.withApp((app) =>
			normalizeTaskMutationOutcome(unwrapDomainResult(app.transitionTask(input))),
		);
	}

	async ackAlert(input: AckAlertInput): Promise<AckAlertOutcome> {
		const [{ openDatabase }, { createClockProvider }, { AlertEngine }] = await Promise.all([
			import("@gtd/storage"),
			import("@gtd/app"),
			import("@gtd/daemon"),
		]);
		const db = openDatabase(this.paths.dbPath);
		try {
			const clockProvider = createClockProvider({
				timeZone: this.timeZone,
				env: this.env,
				now: this.now,
			});
			const engine = new AlertEngine({
				db,
				channel: NOOP_ALERT_CHANNEL,
				clockProvider,
			});
			return unwrapDomainResult(engine.ackAlert(input));
		} catch (error) {
			throw toCliError(error);
		} finally {
			if (db.isOpen) {
				db.close();
			}
		}
	}

	async getReviewWindow(): Promise<ReviewWindow> {
		return this.withApp((app) => app.getReviewWindow());
	}

	async resolveConflict(input: ResolveTaskConflictInput): Promise<CliResolveConflictResult> {
		return this.withApp((app) => {
			const outcome = unwrapDomainResult(app.resolveTaskConflict(input));
			return {
				originalTask: outcome.originalTask,
				conflictTask: outcome.conflictTask,
				events: outcome.bundle.events,
			};
		});
	}

	async exportJsonl(targetPath: string): Promise<ExportJsonlResult> {
		return this.withApp((app) => app.exportJsonl(path.resolve(targetPath)));
	}

	async importJsonl(jsonlPath: string, replace: boolean): Promise<ImportJsonlResult> {
		const { importJsonlToDatabaseFile } = await import("@gtd/storage");
		try {
			return importJsonlToDatabaseFile(path.resolve(jsonlPath), this.paths.dbPath, { replace });
		} catch (error) {
			throw toCliError(error);
		}
	}

	async createProject(input: CreateProjectInput): Promise<CliProjectResult> {
		const payload = input.id !== undefined ? input : { ...input, id: crypto.randomUUID() };
		return this.withApp((app) => {
			const outcome = unwrapDomainResult(app.createProject(payload));
			return {
				project: outcome.project,
				changedTasks: outcome.bundle.changedTasks,
				changedRecurrenceRules: outcome.bundle.changedRecurrenceRules,
				events: outcome.bundle.events,
			};
		});
	}

	async transitionProject(input: TransitionProjectInput): Promise<CliProjectResult> {
		return this.withApp((app) => {
			const outcome = unwrapDomainResult(app.transitionProject(input));
			return {
				project: outcome.project,
				changedTasks: outcome.bundle.changedTasks,
				changedRecurrenceRules: outcome.bundle.changedRecurrenceRules,
				events: outcome.bundle.events,
			};
		});
	}

	async createArea(input: CreateAreaInput): Promise<CliAreaResult> {
		const payload = input.id !== undefined ? input : { ...input, id: crypto.randomUUID() };
		return this.withApp((app) => {
			const outcome = unwrapDomainResult(app.createArea(payload));
			return { area: outcome.area, events: outcome.bundle.events };
		});
	}

	async addDependency(input: DependencyMutationInput): Promise<CliDependencyResult> {
		return this.withApp((app) => {
			const outcome = unwrapDomainResult(app.addDependency(input));
			return { dependency: outcome.dependency, events: outcome.bundle.events };
		});
	}

	async removeDependency(input: DependencyMutationInput): Promise<CliDependencyResult> {
		return this.withApp((app) => {
			const outcome = unwrapDomainResult(app.removeDependency(input));
			return { dependency: outcome.dependency, events: outcome.bundle.events };
		});
	}

	async createRecurrenceSeries(input: CreateRecurrenceSeriesInput): Promise<CliRecurrenceResult> {
		const payload =
			input.ruleId !== undefined && input.firstTaskId !== undefined
				? input
				: {
						...input,
						ruleId: input.ruleId ?? crypto.randomUUID(),
						firstTaskId: input.firstTaskId ?? crypto.randomUUID(),
					};
		return this.withApp((app) => {
			const outcome = unwrapDomainResult(app.createRecurrenceSeries(payload));
			return {
				rule: outcome.rule,
				firstTask: outcome.firstTask,
				events: outcome.bundle.events,
			};
		});
	}
}

export async function createCliClient(options?: CliClientOptions): Promise<GtdCliClient> {
	const paths = resolveCliConfigPaths({
		dataDir: options?.dataDir,
		dbPath: options?.dbPath,
		env: options?.env,
	});
	const probeOptions =
		options?.livenessProbeOptions ??
		(options?.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : undefined);
	const discovery = await probeDaemonLiveness(paths.dataDir, probeOptions);

	if (discovery.status === "running" || discovery.status === "starting") {
		if (
			paths.hasExplicitDbPath &&
			paths.dbPath !== ":memory:" &&
			discovery.lock !== null &&
			!isSameFilePath(paths.dbPath, discovery.lock.dbPath)
		) {
			throw new CliError({
				category: "DAEMON_ACTIVE",
				code: "DAEMON_DB_MISMATCH",
				message: `Active daemon in ${paths.dataDir} serves "${discovery.lock.dbPath}", which differs from --db "${paths.dbPath}".`,
				hint: "Pass a separate --data-dir to target an isolated database, or omit --db to use the active daemon.",
			});
		}
		return new DaemonHttpClient(paths, discovery, options);
	}

	return new OfflineSqliteClient(paths, discovery, options);
}

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { GtdAppService, TaskMutationOutcome } from "@gtd/app";
import type { DomainError, DomainErrorCode, Result, UserSettings } from "@gtd/domain";
import { StorageError } from "@gtd/storage";
import type { AlertEngine } from "./alert-engine.js";
import { DAEMON_HOST } from "./config.js";
import { DaemonError } from "./errors.js";
import {
	HttpBoundaryError,
	expectPlainObject,
	parseAckAlertBody,
	parseBatchOverdueTriageBody,
	parseCaptureTaskBody,
	parseCommitForTodayBody,
	parseConfirmProposalBody,
	parseCreateAreaBody,
	parseCreateProjectBody,
	parseCreateRecurrenceBody,
	parseDependencyBody,
	parseExportBody,
	parseExtendTimeboxBody,
	parseHardDeleteProjectInput,
	parseHardDeleteRecurrenceInput,
	parseHardDeleteTaskInput,
	parseListEventsQuery,
	parseResolveConflictBody,
	parseRestoreProjectBody,
	parseRestoreRecurrenceBody,
	parseRestoreTaskBody,
	parseReviewSomedayBody,
	parseSnoozeAlertBody,
	parseSoftDeleteAreaInput,
	parseSoftDeleteProjectInput,
	parseSoftDeleteRecurrenceInput,
	parseSoftDeleteTaskInput,
	parseTransitionProjectBody,
	parseTransitionTaskBody,
	parseTriageTaskBody,
	parseUpdateAreaBody,
	parseUpdateProjectBody,
	parseUpdateRecurrenceBody,
	parseUpdateSettingsBody,
	parseUpdateTaskBody,
	type JsonObject,
} from "./validation.js";

export const DEFAULT_MAX_BODY_BYTES = 1_048_576;

export interface DaemonHealthSnapshot {
	readonly ok: boolean;
	readonly status: "healthy";
	readonly pid: number;
	readonly host: "127.0.0.1";
	readonly port: number;
	readonly dbPath: string;
	readonly timeZone: string;
	readonly alertTickIntervalMs: number;
	readonly startedAt: string;
	readonly nowUtc: string;
	readonly alertEngine: ReturnType<AlertEngine["getStatus"]>;
}

export interface DaemonHttpServerOptions {
	readonly app: GtdAppService;
	readonly alertEngine: AlertEngine;
	readonly getHealthSnapshot: (port: number) => DaemonHealthSnapshot;
	readonly authToken: string;
	readonly allowedOrigins?: readonly string[] | undefined;
	readonly maxBodyBytes?: number | undefined;
	readonly onSettingsUpdated?: ((settings: UserSettings) => void) | undefined;
	readonly onShutdown?: (() => void) | undefined;
}

const LOOPBACK_ORIGIN_RE = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i;
const MUTATION_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

function isAllowedHostHeader(hostHeader: string | undefined, boundPort: number): boolean {
	if (hostHeader === undefined) {
		return false;
	}
	const lower = hostHeader.trim().toLowerCase();
	if (boundPort <= 0) {
		return lower === "127.0.0.1" || lower === "localhost";
	}
	return lower === `127.0.0.1:${boundPort}` || lower === `localhost:${boundPort}`;
}

function isAllowedOrigin(origin: string, extraAllowedOrigins: ReadonlySet<string>): boolean {
	if (LOOPBACK_ORIGIN_RE.test(origin)) {
		return true;
	}
	return extraAllowedOrigins.has(origin);
}

function isJsonContentType(headerValue: string | undefined): boolean {
	if (headerValue === undefined) {
		return false;
	}
	const mediaType = headerValue.split(";")[0]?.trim().toLowerCase();
	return mediaType === "application/json";
}

function extractRequestToken(req: http.IncomingMessage): string | null {
	const authHeader = req.headers["authorization"];
	if (typeof authHeader === "string") {
		const trimmed = authHeader.trim();
		if (trimmed.slice(0, 7).toLowerCase() === "bearer ") {
			const bearer = trimmed.slice(7).trim();
			if (bearer.length > 0) {
				return bearer;
			}
		}
	}
	const customHeader = req.headers["x-gtd-token"];
	if (typeof customHeader === "string") {
		const trimmed = customHeader.trim();
		if (trimmed.length > 0) {
			return trimmed;
		}
	}
	return null;
}

function constantTimeTokenMatch(provided: string | null, expected: string): boolean {
	if (provided === null) {
		return false;
	}
	const providedBuf = Buffer.from(provided, "utf8");
	const expectedBuf = Buffer.from(expected, "utf8");
	if (providedBuf.length !== expectedBuf.length) {
		return false;
	}
	return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function assertMutationContentType(req: http.IncomingMessage, method: string): void {
	if (!MUTATION_METHODS.has(method)) {
		return;
	}
	const contentType = req.headers["content-type"];
	if (contentType !== undefined) {
		const raw = Array.isArray(contentType) ? contentType[0] : contentType;
		if (!isJsonContentType(raw)) {
			throw new HttpBoundaryError(
				415,
				"UNSUPPORTED_MEDIA_TYPE",
				"Mutation requests must use Content-Type: application/json.",
			);
		}
	}
}

interface HttpResult {
	readonly statusCode: number;
	readonly body: unknown;
	readonly headers?: Readonly<Record<string, string>> | undefined;
}

const DOMAIN_ERROR_STATUS: Readonly<Record<DomainErrorCode, number>> = {
	INVALID_INPUT: 400,
	INVALID_ID: 400,
	INVALID_DATE: 400,
	INVALID_TIMESTAMP: 400,
	INVALID_TIMEZONE: 400,
	INVALID_TIME_HM: 400,
	INVALID_TAG: 400,
	NOT_FOUND: 404,
	CONFLICT: 409,
	SUCCESSOR_CONFLICT: 409,
	ILLEGAL_TRANSITION: 422,
	INVARIANT_VIOLATION: 422,
	CYCLE_DETECTED: 422,
	PROPOSAL_NOT_CONFIRMED: 422,
	DISPOSITION_REQUIRED: 422,
	SERIES_ACTION_REQUIRED: 422,
};

export function domainErrorToHttpStatus(code: DomainErrorCode): number {
	return DOMAIN_ERROR_STATUS[code];
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown, extraHeaders?: Readonly<Record<string, string>>): void {
	const json = JSON.stringify(body);
	res.writeHead(statusCode, {
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-store",
		...extraHeaders,
	});
	res.end(json);
}

function unwrapDomainResult<T>(res: Result<T, DomainError>): T {
	if (!res.ok) {
		throw new HttpBoundaryError(
			domainErrorToHttpStatus(res.error.code),
			res.error.code,
			res.error.message,
			res.error.field,
			res.error.details,
		);
	}
	return res.value;
}

function formatTaskMutationOutcome(
	outcome: TaskMutationOutcome,
	successStatus = 200,
): HttpResult {
	if (outcome.status === "conflict") {
		return {
			statusCode: 409,
			body: {
				status: "conflict",
				conflictId: outcome.conflictId,
				conflictTask: outcome.conflictTask,
				originalTask: outcome.originalTask,
				originalVersion: outcome.originalVersion,
				expectedVersion: outcome.expectedVersion,
				events: outcome.bundle.events,
			},
		};
	}
	return {
		statusCode: successStatus,
		body: {
			status: "applied",
			task: outcome.task,
			changedTasks: outcome.bundle.changedTasks,
			events: outcome.bundle.events,
		},
	};
}

interface ParsedRequestBody {
	readonly isEmpty: boolean;
	readonly object: JsonObject;
}

function readJsonBody(
	req: http.IncomingMessage,
	maxBodyBytes: number,
	allowEmpty: boolean,
): Promise<ParsedRequestBody> {
	return new Promise<ParsedRequestBody>((resolve, reject) => {
		const contentLengthHeader = req.headers["content-length"];
		if (typeof contentLengthHeader === "string") {
			const parsedLen = Number(contentLengthHeader);
			if (Number.isFinite(parsedLen) && parsedLen > maxBodyBytes) {
				req.resume();
				reject(
					new HttpBoundaryError(
						413,
						"PAYLOAD_TOO_LARGE",
						`Request body exceeds maximum allowed size of ${maxBodyBytes} bytes.`,
					),
				);
				return;
			}
		}

		const chunks: Buffer[] = [];
		let totalBytes = 0;
		let oversized = false;

		req.on("data", (chunk: Buffer) => {
			if (oversized) {
				return;
			}
			totalBytes += chunk.length;
			if (totalBytes > maxBodyBytes) {
				oversized = true;
				req.pause();
				reject(
					new HttpBoundaryError(
						413,
						"PAYLOAD_TOO_LARGE",
						`Request body exceeds maximum allowed size of ${maxBodyBytes} bytes.`,
					),
				);
				return;
			}
			chunks.push(chunk);
		});

		req.on("error", (err) => {
			reject(err);
		});

		req.on("end", () => {
			if (oversized) {
				return;
			}
			const raw = Buffer.concat(chunks, totalBytes).toString("utf8").trim();
			if (raw.length === 0) {
				if (allowEmpty) {
					resolve({ isEmpty: true, object: {} });
					return;
				}
				reject(new HttpBoundaryError(400, "INVALID_JSON", "Request body cannot be empty."));
				return;
			}
			const contentTypeHeader = req.headers["content-type"];
			const rawContentType = Array.isArray(contentTypeHeader) ? contentTypeHeader[0] : contentTypeHeader;
			if (!isJsonContentType(rawContentType)) {
				reject(
					new HttpBoundaryError(
						415,
						"UNSUPPORTED_MEDIA_TYPE",
						"Request bodies must declare Content-Type: application/json.",
					),
				);
				return;
			}

			let parsed: unknown;
			try {
				parsed = JSON.parse(raw);
			} catch {
				reject(new HttpBoundaryError(400, "INVALID_JSON", "Malformed JSON request body."));
				return;
			}
			try {
				resolve({ isEmpty: false, object: expectPlainObject(parsed, "body") });
			} catch (err) {
				reject(err);
			}
		});
	});
}

function decodeSegment(segment: string): string {
	try {
		return decodeURIComponent(segment);
	} catch {
		throw new HttpBoundaryError(400, "INVALID_URL", `Malformed URL path segment "${segment}".`);
	}
}

function mapErrorToHttpResult(error: unknown): HttpResult {
	if (error instanceof HttpBoundaryError) {
		return {
			statusCode: error.statusCode,
			body: {
				error: {
					code: error.code,
					message: error.message,
					...(error.field !== undefined ? { field: error.field } : {}),
					...(error.details !== undefined ? { details: error.details } : {}),
				},
			},
		};
	}

	if (error instanceof StorageError) {
		let statusCode = 500;
		if (error.code === "SQLITE_BUSY") {
			statusCode = 503;
		} else if (
			error.code === "INVALID_JSONL" ||
			error.code === "INVALID_JSONL_HEADER" ||
			error.code === "INVALID_JSONL_RECORD"
		) {
			statusCode = 400;
		} else if (error.code === "IMPORT_TARGET_NOT_EMPTY") {
			statusCode = 409;
		}
		return {
			statusCode,
			body: {
				error: {
					code: error.code,
					message: error.message,
					...(error.details !== undefined ? { details: error.details } : {}),
				},
			},
		};
	}

	const message = error instanceof Error ? error.message : "Unexpected internal server error.";
	return {
		statusCode: 500,
		body: {
			error: {
				code: "INTERNAL_ERROR",
				message,
			},
		},
	};
}

export function createDaemonHttpServer(options: DaemonHttpServerOptions): http.Server {
	const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
	const { app, alertEngine, getHealthSnapshot, authToken, onSettingsUpdated, onShutdown } = options;
	if (authToken.trim().length === 0) {
		throw new DaemonError("INVALID_CONFIG", "Daemon HTTP server requires a non-empty authToken.");
	}
	const extraAllowedOrigins = new Set(options.allowedOrigins ?? []);
	let importEpoch = 0;
	const getDataRevision = (): string => `${importEpoch}:${app.getLatestEventSeq()}`;

	const server = http.createServer((req, res) => {
		void handleRequest(req, res);
	});

	function buildCorsHeaders(origin: string | undefined): Record<string, string> {
		if (origin === undefined) {
			return {};
		}
		return {
			"Access-Control-Allow-Origin": origin,
			Vary: "Origin",
		};
	}

	function validateRequestSecurity(
		req: http.IncomingMessage,
		boundPort: number,
	): { readonly corsHeaders: Record<string, string>; readonly isPreflight: boolean } {
		const rawHost = Array.isArray(req.headers["host"]) ? undefined : req.headers["host"];
		if (!isAllowedHostHeader(rawHost, boundPort)) {
			throw new HttpBoundaryError(
				403,
				"INVALID_HOST",
				"Request Host header does not match loopback daemon binding.",
			);
		}

		const rawOriginHeader = req.headers["origin"];
		if (Array.isArray(rawOriginHeader)) {
			throw new HttpBoundaryError(403, "ORIGIN_NOT_ALLOWED", "Multiple Origin headers are not allowed.");
		}
		const verifiedOrigin =
			rawOriginHeader !== undefined
				? (() => {
						if (!isAllowedOrigin(rawOriginHeader, extraAllowedOrigins)) {
							throw new HttpBoundaryError(
								403,
								"ORIGIN_NOT_ALLOWED",
								`Origin "${rawOriginHeader}" is not allowed.`,
							);
						}
						return rawOriginHeader;
					})()
				: undefined;

		const corsHeaders = buildCorsHeaders(verifiedOrigin);
		const fetchSite = req.headers["sec-fetch-site"];
		if (fetchSite === "cross-site" && verifiedOrigin === undefined) {
			throw new HttpBoundaryError(
				403,
				"CROSS_SITE_REQUEST_FORBIDDEN",
				"Cross-site browser requests without an allowed loopback Origin are forbidden.",
			);
		}

		const method = (req.method ?? "GET").toUpperCase();
		if (method === "OPTIONS") {
			if (verifiedOrigin === undefined) {
				throw new HttpBoundaryError(
					403,
					"ORIGIN_NOT_ALLOWED",
					"CORS preflight requires an allowed loopback Origin header.",
				);
			}
			return { corsHeaders, isPreflight: true };
		}

		const token = extractRequestToken(req);
		if (!constantTimeTokenMatch(token, authToken)) {
			throw new HttpBoundaryError(
				401,
				"UNAUTHORIZED",
				"Missing or invalid daemon auth token.",
			);
		}

		assertMutationContentType(req, method);
		return { corsHeaders, isPreflight: false };
	}

	async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		let shouldTriggerShutdown = false;
		let corsHeaders: Record<string, string> = {};
		try {
			const address = server.address();
			const boundPort = typeof address === "object" && address !== null ? address.port : 0;
			const security = validateRequestSecurity(req, boundPort);
			corsHeaders = security.corsHeaders;

			if (security.isPreflight) {
				res.writeHead(204, {
					...corsHeaders,
					"Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
					"Access-Control-Allow-Headers": "Content-Type, Authorization, X-Gtd-Token",
					"Access-Control-Max-Age": "600",
					"Cache-Control": "no-store",
				});
				res.end();
				return;
			}

			const result = await routeRequest(req, boundPort);
			shouldTriggerShutdown =
				onShutdown !== undefined &&
				result.statusCode === 200 &&
				(req.method ?? "").toUpperCase() === "POST" &&
				new URL(req.url ?? "/", `http://${DAEMON_HOST}`).pathname === "/shutdown";
			const json = JSON.stringify(result.body);
			res.writeHead(result.statusCode, {
				"Content-Type": "application/json; charset=utf-8",
				"Cache-Control": "no-store",
				...corsHeaders,
				...result.headers,
			});
			res.end(json, () => {
				if (shouldTriggerShutdown && onShutdown !== undefined) {
					setImmediate(onShutdown);
				}
			});
		} catch (error) {
			const mapped = mapErrorToHttpResult(error);
			const authHeader =
				mapped.statusCode === 401 ? { "WWW-Authenticate": 'Bearer realm="gtd-daemon"' } : undefined;
			sendJson(res, mapped.statusCode, mapped.body, {
				...corsHeaders,
				...authHeader,
				...mapped.headers,
			});
		}
	}

	async function routeRequest(req: http.IncomingMessage, boundPort: number): Promise<HttpResult> {
		const method = (req.method ?? "GET").toUpperCase();
		const url = new URL(req.url ?? "/", `http://${DAEMON_HOST}`);
		const rawSegments = url.pathname.split("/").filter((s) => s.length > 0);
		const segments = rawSegments.map(decodeSegment);

		if (segments.length === 1 && segments[0] === "health") {
			if (method !== "GET") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET /health." } }, headers: { Allow: "GET" } };
			}
			app.getSettings();
			return { statusCode: 200, body: { ...getHealthSnapshot(boundPort), dataRevision: getDataRevision() } };
		}

		if (segments.length === 2 && segments[0] === "windows") {
			if (segments[1] === "today") {
				if (method !== "GET") {
					return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET /windows/today." } }, headers: { Allow: "GET" } };
				}
				return { statusCode: 200, body: app.getTodayWindow() };
			}
			if (segments[1] === "lookahead") {
				if (method !== "GET") {
					return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET /windows/lookahead." } }, headers: { Allow: "GET" } };
				}
				return { statusCode: 200, body: app.getLookaheadWindow() };
			}
			if (segments[1] === "review") {
				if (method !== "GET") {
					return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET /windows/review." } }, headers: { Allow: "GET" } };
				}
				return { statusCode: 200, body: app.getReviewWindow() };
			}
		}

		if (segments.length === 1 && segments[0] === "snapshot") {
			if (method !== "GET") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET /snapshot." } }, headers: { Allow: "GET" } };
			}
			return { statusCode: 200, body: app.getSnapshot() };
		}

		if (segments.length === 1 && segments[0] === "events") {
			if (method !== "GET") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET /events." } }, headers: { Allow: "GET" } };
			}
			const queryOpts = parseListEventsQuery(url.searchParams);
			return { statusCode: 200, body: { events: app.listEvents(queryOpts) } };
		}

		if (segments.length === 1 && segments[0] === "settings") {
			if (method === "GET") {
				return { statusCode: 200, body: app.getSettings() };
			}
			if (method === "PATCH") {
				const body = await readJsonBody(req, maxBodyBytes, false);
				const outcome = unwrapDomainResult(app.updateSettings(parseUpdateSettingsBody(body.object)));
				onSettingsUpdated?.(outcome.settings);
				return {
					statusCode: 200,
					body: { settings: outcome.settings, events: outcome.bundle.events },
				};
			}
			return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET or PATCH /settings." } }, headers: { Allow: "GET, PATCH" } };
		}

		if (segments.length === 1 && segments[0] === "tasks") {
			if (method !== "POST") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /tasks." } }, headers: { Allow: "POST" } };
			}
			const body = await readJsonBody(req, maxBodyBytes, false);
			const outcome = unwrapDomainResult(app.captureInboxTask(parseCaptureTaskBody(body.object)));
			return {
				statusCode: 201,
				body: { task: outcome.task, events: outcome.bundle.events },
			};
		}

		if (segments.length === 2 && segments[0] === "tasks" && segments[1] === "overdue-triage") {
			if (method !== "POST") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /tasks/overdue-triage." } }, headers: { Allow: "POST" } };
			}
			const body = await readJsonBody(req, maxBodyBytes, false);
			const outcome = unwrapDomainResult(
				app.batchOverdueTriage(parseBatchOverdueTriageBody(body.object)),
			);
			return {
				statusCode: 200,
				body: { changedTasks: outcome.bundle.changedTasks, events: outcome.bundle.events },
			};
		}

		if (segments.length === 2 && segments[0] === "tasks") {
			const taskId = segments[1]!;
			if (method === "PATCH") {
				const body = await readJsonBody(req, maxBodyBytes, false);
				const outcome = unwrapDomainResult(app.updateTask(parseUpdateTaskBody(taskId, body.object)));
				return formatTaskMutationOutcome(outcome);
			}
			if (method === "DELETE") {
				const body = await readJsonBody(req, maxBodyBytes, true);
				const outcome = unwrapDomainResult(
					app.softDeleteTask(
						parseSoftDeleteTaskInput(taskId, body.object, url.searchParams, body.isEmpty),
					),
				);
				return formatTaskMutationOutcome(outcome);
			}
			return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use PATCH or DELETE /tasks/:id." } }, headers: { Allow: "PATCH, DELETE" } };
		}

		if (segments.length === 3 && segments[0] === "tasks") {
			const taskId = segments[1]!;
			const action = segments[2]!;
			switch (action) {
				case "triage": {
					if (method !== "POST") {
						return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /tasks/:id/triage." } }, headers: { Allow: "POST" } };
					}
					const body = await readJsonBody(req, maxBodyBytes, false);
					return formatTaskMutationOutcome(
						unwrapDomainResult(app.triageTask(parseTriageTaskBody(taskId, body.object))),
					);
				}
				case "transition": {
					if (method !== "POST") {
						return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /tasks/:id/transition." } }, headers: { Allow: "POST" } };
					}
					const body = await readJsonBody(req, maxBodyBytes, false);
					return formatTaskMutationOutcome(
						unwrapDomainResult(app.transitionTask(parseTransitionTaskBody(taskId, body.object))),
					);
				}
				case "extend-timebox": {
					if (method !== "POST") {
						return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /tasks/:id/extend-timebox." } }, headers: { Allow: "POST" } };
					}
					const body = await readJsonBody(req, maxBodyBytes, true);
					return formatTaskMutationOutcome(
						unwrapDomainResult(app.extendTimebox(parseExtendTimeboxBody(taskId, body.object))),
					);
				}
				case "commit": {
					if (method !== "POST") {
						return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /tasks/:id/commit." } }, headers: { Allow: "POST" } };
					}
					const body = await readJsonBody(req, maxBodyBytes, true);
					return formatTaskMutationOutcome(
						unwrapDomainResult(app.commitForToday(parseCommitForTodayBody(taskId, body.object))),
					);
				}
				case "review-someday": {
					if (method !== "POST") {
						return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /tasks/:id/review-someday." } }, headers: { Allow: "POST" } };
					}
					const body = await readJsonBody(req, maxBodyBytes, true);
					return formatTaskMutationOutcome(
						unwrapDomainResult(app.reviewSomedayTask(parseReviewSomedayBody(taskId, body.object))),
					);
				}
				case "restore": {
					if (method !== "POST") {
						return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /tasks/:id/restore." } }, headers: { Allow: "POST" } };
					}
					const body = await readJsonBody(req, maxBodyBytes, true);
					return formatTaskMutationOutcome(
						unwrapDomainResult(app.restoreTask(parseRestoreTaskBody(taskId, body.object))),
					);
				}
				case "permanent": {
					if (method !== "DELETE") {
						return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use DELETE /tasks/:id/permanent." } }, headers: { Allow: "DELETE" } };
					}
					const body = await readJsonBody(req, maxBodyBytes, true);
					const outcome = unwrapDomainResult(
						app.hardDeleteTask(
							parseHardDeleteTaskInput(taskId, body.object, url.searchParams, body.isEmpty),
						),
					);
					return {
						statusCode: 200,
						body: { deletedId: outcome.deletedId, events: outcome.bundle.events },
					};
				}
				case "resolve-conflict": {
					if (method !== "POST") {
						return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /tasks/:id/resolve-conflict." } }, headers: { Allow: "POST" } };
					}
					const body = await readJsonBody(req, maxBodyBytes, false);
					const outcome = unwrapDomainResult(
						app.resolveTaskConflict(parseResolveConflictBody(taskId, body.object)),
					);
					return {
						statusCode: 200,
						body: {
							originalTask: outcome.originalTask,
							conflictTask: outcome.conflictTask,
							events: outcome.bundle.events,
						},
					};
				}
			}
		}

		if (segments.length === 1 && segments[0] === "dependencies") {
			if (method === "POST") {
				const body = await readJsonBody(req, maxBodyBytes, false);
				const outcome = unwrapDomainResult(app.addDependency(parseDependencyBody(body.object)));
				return {
					statusCode: 201,
					body: { dependency: outcome.dependency, events: outcome.bundle.events },
				};
			}
			if (method === "DELETE") {
				const body = await readJsonBody(req, maxBodyBytes, true);
				const outcome = unwrapDomainResult(
					app.removeDependency(parseDependencyBody(body.object, url.searchParams, body.isEmpty)),
				);
				return {
					statusCode: 200,
					body: { dependency: outcome.dependency, events: outcome.bundle.events },
				};
			}
			return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST or DELETE /dependencies." } }, headers: { Allow: "POST, DELETE" } };
		}

		if (segments.length === 1 && segments[0] === "projects") {
			if (method !== "POST") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /projects." } }, headers: { Allow: "POST" } };
			}
			const body = await readJsonBody(req, maxBodyBytes, false);
			const outcome = unwrapDomainResult(app.createProject(parseCreateProjectBody(body.object)));
			return {
				statusCode: 201,
				body: { project: outcome.project, events: outcome.bundle.events },
			};
		}

		if (segments.length === 2 && segments[0] === "projects") {
			const projectId = segments[1]!;
			if (method === "PATCH") {
				const body = await readJsonBody(req, maxBodyBytes, false);
				const outcome = unwrapDomainResult(
					app.updateProject(parseUpdateProjectBody(projectId, body.object)),
				);
				return {
					statusCode: 200,
					body: {
						project: outcome.project,
						changedTasks: outcome.bundle.changedTasks,
						changedRecurrenceRules: outcome.bundle.changedRecurrenceRules,
						events: outcome.bundle.events,
					},
				};
			}
			if (method === "DELETE") {
				const body = await readJsonBody(req, maxBodyBytes, true);
				const outcome = unwrapDomainResult(
					app.softDeleteProject(
						parseSoftDeleteProjectInput(projectId, body.object, url.searchParams, body.isEmpty),
					),
				);
				return {
					statusCode: 200,
					body: {
						project: outcome.project,
						changedTasks: outcome.bundle.changedTasks,
						changedRecurrenceRules: outcome.bundle.changedRecurrenceRules,
						events: outcome.bundle.events,
					},
				};
			}
			return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use PATCH or DELETE /projects/:id." } }, headers: { Allow: "PATCH, DELETE" } };
		}

		if (segments.length === 3 && segments[0] === "projects" && segments[2] === "transition") {
			if (method !== "POST") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /projects/:id/transition." } }, headers: { Allow: "POST" } };
			}
			const projectId = segments[1]!;
			const body = await readJsonBody(req, maxBodyBytes, false);
			const outcome = unwrapDomainResult(
				app.transitionProject(parseTransitionProjectBody(projectId, body.object)),
			);
			return {
				statusCode: 200,
				body: {
					project: outcome.project,
					changedTasks: outcome.bundle.changedTasks,
					changedRecurrenceRules: outcome.bundle.changedRecurrenceRules,
					events: outcome.bundle.events,
				},
			};
		}

		if (segments.length === 3 && segments[0] === "projects" && segments[2] === "restore") {
			if (method !== "POST") {
				return {
					statusCode: 405,
					body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /projects/:id/restore." } },
					headers: { Allow: "POST" },
				};
			}
			const projectId = segments[1]!;
			const body = await readJsonBody(req, maxBodyBytes, true);
			const outcome = unwrapDomainResult(
				app.restoreProject(parseRestoreProjectBody(projectId, body.object)),
			);
			return {
				statusCode: 200,
				body: {
					project: outcome.project,
					changedTasks: outcome.bundle.changedTasks,
					changedRecurrenceRules: outcome.bundle.changedRecurrenceRules,
					events: outcome.bundle.events,
				},
			};
		}

		if (segments.length === 3 && segments[0] === "projects" && segments[2] === "permanent") {
			if (method !== "DELETE") {
				return {
					statusCode: 405,
					body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use DELETE /projects/:id/permanent." } },
					headers: { Allow: "DELETE" },
				};
			}
			const projectId = segments[1]!;
			const body = await readJsonBody(req, maxBodyBytes, true);
			const outcome = unwrapDomainResult(
				app.hardDeleteProject(
					parseHardDeleteProjectInput(projectId, body.object, url.searchParams, body.isEmpty),
				),
			);
			return {
				statusCode: 200,
				body: {
					deletedId: outcome.deletedId,
					changedTasks: outcome.bundle.changedTasks,
					changedRecurrenceRules: outcome.bundle.changedRecurrenceRules,
					events: outcome.bundle.events,
				},
			};
		}

		if (segments.length === 1 && segments[0] === "areas") {
			if (method !== "POST") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /areas." } }, headers: { Allow: "POST" } };
			}
			const body = await readJsonBody(req, maxBodyBytes, false);
			const outcome = unwrapDomainResult(app.createArea(parseCreateAreaBody(body.object)));
			return {
				statusCode: 201,
				body: { area: outcome.area, events: outcome.bundle.events },
			};
		}

		if (segments.length === 2 && segments[0] === "areas") {
			const areaId = segments[1]!;
			if (method === "PATCH") {
				const body = await readJsonBody(req, maxBodyBytes, false);
				const outcome = unwrapDomainResult(app.updateArea(parseUpdateAreaBody(areaId, body.object)));
				return {
					statusCode: 200,
					body: { area: outcome.area, events: outcome.bundle.events },
				};
			}
			if (method === "DELETE") {
				const body = await readJsonBody(req, maxBodyBytes, true);
				const outcome = unwrapDomainResult(
					app.softDeleteArea(
						parseSoftDeleteAreaInput(areaId, body.object, url.searchParams, body.isEmpty),
					),
				);
				return {
					statusCode: 200,
					body: {
						area: outcome.area,
						changedTasks: outcome.bundle.changedTasks,
						changedProjects: outcome.bundle.changedProjects,
						settingsChanged: outcome.bundle.settingsChanged,
						events: outcome.bundle.events,
					},
				};
			}
			return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use PATCH or DELETE /areas/:id." } }, headers: { Allow: "PATCH, DELETE" } };
		}

		if (segments.length === 1 && segments[0] === "recurrence") {
			if (method !== "POST") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /recurrence." } }, headers: { Allow: "POST" } };
			}
			const body = await readJsonBody(req, maxBodyBytes, false);
			const outcome = unwrapDomainResult(
				app.createRecurrenceSeries(parseCreateRecurrenceBody(body.object)),
			);
			return {
				statusCode: 201,
				body: {
					rule: outcome.rule,
					firstTask: outcome.firstTask,
					events: outcome.bundle.events,
				},
			};
		}

		if (segments.length === 2 && segments[0] === "recurrence") {
			const ruleId = segments[1]!;
			if (method === "PATCH") {
				const body = await readJsonBody(req, maxBodyBytes, false);
				const outcome = unwrapDomainResult(
					app.updateRecurrenceRule(parseUpdateRecurrenceBody(ruleId, body.object)),
				);
				return {
					statusCode: 200,
					body: {
						rule: outcome.rule,
						changedTasks: outcome.bundle.changedTasks,
						events: outcome.bundle.events,
					},
				};
			}
			if (method === "DELETE") {
				const body = await readJsonBody(req, maxBodyBytes, true);
				const outcome = unwrapDomainResult(
					app.softDeleteRecurrenceRule(
						parseSoftDeleteRecurrenceInput(ruleId, body.object, url.searchParams, body.isEmpty),
					),
				);
				return {
					statusCode: 200,
					body: { rule: outcome.rule, events: outcome.bundle.events },
				};
			}
			return {
				statusCode: 405,
				body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use PATCH or DELETE /recurrence/:id." } },
				headers: { Allow: "PATCH, DELETE" },
			};
		}

		if (segments.length === 3 && segments[0] === "recurrence" && segments[2] === "restore") {
			if (method !== "POST") {
				return {
					statusCode: 405,
					body: {
						error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /recurrence/:id/restore." },
					},
					headers: { Allow: "POST" },
				};
			}
			const ruleId = segments[1]!;
			const body = await readJsonBody(req, maxBodyBytes, true);
			const outcome = unwrapDomainResult(
				app.restoreRecurrenceRule(parseRestoreRecurrenceBody(ruleId, body.object)),
			);
			return {
				statusCode: 200,
				body: {
					rule: outcome.rule,
					events: outcome.bundle.events,
				},
			};
		}

		if (segments.length === 3 && segments[0] === "recurrence" && segments[2] === "permanent") {
			if (method !== "DELETE") {
				return {
					statusCode: 405,
					body: {
						error: { code: "METHOD_NOT_ALLOWED", message: "Use DELETE /recurrence/:id/permanent." },
					},
					headers: { Allow: "DELETE" },
				};
			}
			const ruleId = segments[1]!;
			const body = await readJsonBody(req, maxBodyBytes, true);
			const outcome = unwrapDomainResult(
				app.hardDeleteRecurrenceRule(
					parseHardDeleteRecurrenceInput(ruleId, body.object, url.searchParams, body.isEmpty),
				),
			);
			return {
				statusCode: 200,
				body: {
					deletedId: outcome.deletedId,
					changedTasks: outcome.bundle.changedTasks,
					events: outcome.bundle.events,
				},
			};
		}

		if (segments.length === 2 && segments[0] === "proposals" && segments[1] === "confirm") {
			if (method !== "POST") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /proposals/confirm." } }, headers: { Allow: "POST" } };
			}
			const body = await readJsonBody(req, maxBodyBytes, false);
			const outcome = unwrapDomainResult(app.confirmProposal(parseConfirmProposalBody(body.object)));
			return {
				statusCode: 200,
				body: {
					proposal: outcome.proposal,
					changedTasks: outcome.bundle.changedTasks,
					changedProjects: outcome.bundle.changedProjects,
					changedAreas: outcome.bundle.changedAreas,
					changedRecurrenceRules: outcome.bundle.changedRecurrenceRules,
					events: outcome.bundle.events,
				},
			};
		}

		if (segments.length === 1 && segments[0] === "alerts") {
			if (method !== "GET") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET /alerts." } }, headers: { Allow: "GET" } };
			}
			return { statusCode: 200, body: { ...alertEngine.getAlertsOverview(), dataRevision: getDataRevision() } };
		}

		if (segments.length === 2 && segments[0] === "alerts") {
			if (segments[1] === "ack") {
				if (method !== "POST") {
					return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /alerts/ack." } }, headers: { Allow: "POST" } };
				}
				const body = await readJsonBody(req, maxBodyBytes, false);
				const outcome = unwrapDomainResult(alertEngine.ackAlert(parseAckAlertBody(body.object)));
				return { statusCode: 200, body: outcome };
			}
			if (segments[1] === "snooze") {
				if (method !== "POST") {
					return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /alerts/snooze." } }, headers: { Allow: "POST" } };
				}
				const body = await readJsonBody(req, maxBodyBytes, false);
				const outcome = unwrapDomainResult(alertEngine.snoozeAlert(parseSnoozeAlertBody(body.object)));
				return { statusCode: 200, body: outcome };
			}
			if (segments[1] === "tick") {
				if (method !== "POST") {
					return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /alerts/tick." } }, headers: { Allow: "POST" } };
				}
				const body = await readJsonBody(req, maxBodyBytes, true);
				const waitForDrain = body.object["drain"] === true || url.searchParams.get("drain") === "true";
				const tickResult = alertEngine.runTick();
				if (waitForDrain) {
					await alertEngine.drain();
				}
				return { statusCode: 200, body: tickResult };
			}
		}

		if (segments.length === 1 && segments[0] === "export") {
			if (method !== "POST") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /export." } }, headers: { Allow: "POST" } };
			}
			const body = await readJsonBody(req, maxBodyBytes, false);
			const parsed = parseExportBody(body.object);
			const result = app.exportJsonl(
				parsed.targetPath,
				parsed.exportedAt !== undefined ? { exportedAt: parsed.exportedAt } : undefined,
			);
			return { statusCode: 200, body: result };
		}

		if (segments.length === 1 && segments[0] === "export-data") {
			if (method !== "GET") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET /export-data." } }, headers: { Allow: "GET" } };
			}
			const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-web-export-"));
			const tmpPath = path.join(tmpDir, "backup.jsonl");
			try {
				const result = app.exportJsonl(tmpPath, { includeEphemeral: false });
				const jsonl = fs.readFileSync(tmpPath, "utf8");
				return {
					statusCode: 200,
					body: {
						jsonl,
						exportedAt: result.exportedAt,
						lineCount: result.lineCount,
						rowCounts: result.rowCounts,
					},
				};
			} finally {
				fs.rmSync(tmpDir, { recursive: true, force: true });
			}
		}

		if (segments.length === 1 && segments[0] === "import-data") {
			if (method !== "POST") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /import-data." } }, headers: { Allow: "POST" } };
			}
			const body = await readJsonBody(req, Math.max(maxBodyBytes, 5 * 1024 * 1024), true);
			const rawJsonl = body.object["jsonl"];
			if (typeof rawJsonl !== "string" || rawJsonl.trim().length === 0) {
				throw new HttpBoundaryError(
					400,
					"VALIDATION_ERROR",
					"Request body must contain a non-empty string field \"jsonl\".",
					"jsonl",
				);
			}
			const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-web-import-"));
			const tmpPath = path.join(tmpDir, "import.jsonl");
			try {
				fs.writeFileSync(tmpPath, rawJsonl, "utf8");
				const result = app.importJsonl(tmpPath, { replace: true, createSafetyBackup: false });
				importEpoch += 1;
				const snap = app.getSnapshot();
				onSettingsUpdated?.(snap.settings);
				return {
					statusCode: 200,
					body: {
						ok: true,
						exportedAt: result.exportedAt,
						lineCount: result.lineCount,
						rowCounts: result.rowCounts,
					},
				};
			} finally {
				fs.rmSync(tmpDir, { recursive: true, force: true });
			}
		}

		if (segments.length === 1 && segments[0] === "shutdown" && onShutdown !== undefined) {
			if (method !== "POST") {
				return { statusCode: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST /shutdown." } }, headers: { Allow: "POST" } };
			}
			return { statusCode: 200, body: { ok: true, status: "stopping" } };
		}

		return {
			statusCode: 404,
			body: {
				error: {
					code: "ROUTE_NOT_FOUND",
					message: `No route matched ${method} ${url.pathname}.`,
				},
			},
		};
	}

	return server;
}

export function listenDaemonHttpServer(
	server: http.Server,
	port: number,
	host: string,
): Promise<number> {
	if (host !== DAEMON_HOST) {
		return Promise.reject(
			new DaemonError(
				"INVALID_CONFIG",
				`Daemon HTTP server is locked strictly to ${DAEMON_HOST}; cannot bind to "${host}".`,
			),
		);
	}
	return new Promise<number>((resolve, reject) => {
		const onError = (err: Error): void => {
			server.off("listening", onListening);
			reject(err);
		};
		const onListening = (): void => {
			server.off("error", onError);
			const addr = server.address();
			if (addr === null || typeof addr === "string") {
				reject(new Error("HTTP server bound without a TCP port."));
				return;
			}
			resolve(addr.port);
		};
		server.once("error", onError);
		server.once("listening", onListening);
		server.listen(port, DAEMON_HOST);
	});
}

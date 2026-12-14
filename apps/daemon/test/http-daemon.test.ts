import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
	createClockContext,
	createCommandProposal,
	parseAreaId,
	parseIanaTimeZone,
	parseIsoUtc,
	parsePlainDate,
	parseProjectId,
	parseRecurrenceRuleId,
	parseTaskId,
	type AlertDispatch,
	type ClockContext,
} from "@gtd/domain";
import { afterEach, describe, expect, it } from "vitest";
import {
	DaemonError,
	getDaemonLockPath,
	getDaemonPortPath,
	startDaemon,
	type AlertChannel,
	type GtdDaemonHandle,
} from "../src/index.js";

function must<T>(
	res:
		| { readonly ok: true; readonly value: T }
		| { readonly ok: false; readonly error: { readonly code: string; readonly message: string } },
): T {
	if (!res.ok) {
		throw new Error(`${res.error.code}: ${res.error.message}`);
	}
	return res.value;
}

const UTC = must(parseIanaTimeZone("UTC"));
const tempDirs: string[] = [];
const runningDaemons: GtdDaemonHandle[] = [];

function makeTempDir(prefix = "gtd-http-daemon-test-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

class RecordingAlertChannel implements AlertChannel {
	readonly name = "recording-mock";
	readonly dispatches: AlertDispatch[] = [];
	async send(dispatch: AlertDispatch) {
		this.dispatches.push(dispatch);
		return { ok: true, exitCode: 0, stdout: "", stderr: "", errorMessage: null };
	}
}

async function reqJson(
	baseUrl: string,
	method: string,
	route: string,
	body?: unknown,
	authToken?: string,
): Promise<{ status: number; data: Record<string, unknown> }> {
	const headers: Record<string, string> = {};
	if (authToken !== undefined) {
		headers["Authorization"] = `Bearer ${authToken}`;
	}
	if (body !== undefined) {
		headers["Content-Type"] = "application/json";
	}
	const res = await fetch(`${baseUrl}${route}`, {
		method,
		headers,
		body: body !== undefined ? JSON.stringify(body) : undefined,
	});
	const data = (await res.json()) as Record<string, unknown>;
	return { status: res.status, data };
}

function sendRawHttpRequest(options: {
	readonly port: number;
	readonly method: string;
	readonly path: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body?: string | undefined;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				hostname: "127.0.0.1",
				port: options.port,
				method: options.method,
				path: options.path,
				headers: { ...options.headers },
			},
			(res) => {
				let raw = "";
				res.setEncoding("utf8");
				res.on("data", (chunk: string) => {
					raw += chunk;
				});
				res.on("end", () => {
					resolve({
						status: res.statusCode ?? 0,
						headers: res.headers,
						body: raw,
					});
				});
			},
		);
		req.on("error", reject);
		if (options.body !== undefined) {
			req.write(options.body);
		}
		req.end();
	});
}

afterEach(async () => {
	while (runningDaemons.length > 0) {
		const d = runningDaemons.pop()!;
		await d.stop();
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("@gtd/daemon HTTP server & lifecycle", () => {
	it("rejects non-loopback host bindings", async () => {
		const dir = makeTempDir();
		await expect(
			startDaemon({
				dataDir: dir,
				host: "0.0.0.0",
				port: 0,
				env: { GTD_TZ: "UTC" },
			}),
		).rejects.toThrowError(DaemonError);
	});

	it("enforces HTTP boundary error codes (400, 404, 405, 409 with conflict copy, 413, 422) and covers full REST API", async () => {
		const dir = makeTempDir();
		const nowIso = "2026-03-10T10:00:00.000Z";
		const clockProvider = (): ClockContext =>
			createClockContext(must(parseIsoUtc(nowIso)), UTC);

		const mockChannel = new RecordingAlertChannel();
		const daemon = await startDaemon({
			dataDir: dir,
			port: 0,
			alertTickIntervalMs: 60_000,
			maxBodyBytes: 1024,
			env: { GTD_TZ: "UTC" },
			clockProvider,
			alertChannel: mockChannel,
			runInitialTick: false,
		});
		runningDaemons.push(daemon);

		expect(fs.existsSync(getDaemonLockPath(dir))).toBe(true);
		expect(fs.existsSync(getDaemonPortPath(dir))).toBe(true);
		const auth = daemon.authToken;
		const authed = (method: string, route: string, body?: unknown) =>
			reqJson(daemon.baseUrl, method, route, body, auth);

		// 1. Health & Settings
		const health = await authed("GET", "/health");
		expect(health.status).toBe(200);
		expect(health.data["ok"]).toBe(true);
		expect(health.data["host"]).toBe("127.0.0.1");
		expect(health.data["port"]).toBe(daemon.port);

		const settingsGet = await authed("GET", "/settings");
		expect(settingsGet.status).toBe(200);

		// 2. Boundary errors: malformed JSON (400), non-object JSON (400), > maxBodyBytes (413), wrong method (405), unknown route (404)
		const badJsonRes = await fetch(`${daemon.baseUrl}/tasks`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${auth}`,
				"Content-Type": "application/json",
			},
			body: "{not valid json",
		});
		expect(badJsonRes.status).toBe(400);

		const arrayBodyRes = await authed("POST", "/tasks", ["not-an-object"]);
		expect(arrayBodyRes.status).toBe(400);

		const hugeRes = await authed("POST", "/tasks", {
			title: "x".repeat(2048),
		});
		expect(hugeRes.status).toBe(413);

		const wrongMethod = await authed("DELETE", "/health");
		expect(wrongMethod.status).toBe(405);

		const notFoundRoute = await authed("GET", "/does-not-exist");
		expect(notFoundRoute.status).toBe(404);

		const notFoundTask = await authed("PATCH", "/tasks/missing-id", {
			title: "Nope",
		});
		expect(notFoundTask.status).toBe(404);

		// 3. Areas, Projects, Tasks, Dependencies, Recurrence, Proposals
		const areaRes = await authed("POST", "/areas", {
			id: "area-work",
			name: "Work",
		});
		expect(areaRes.status).toBe(201);

		expect((await authed("PATCH", "/areas/area-work", { description: "Ops" })).status).toBe(
			200,
		);

		const projRes = await authed("POST", "/projects", {
			id: "proj-alpha",
			title: "Alpha",
			areaId: "area-work",
			internalTargetDate: "2026-03-14",
			hardDeadline: { kind: "date", date: "2026-03-20", tz: "UTC" },
		});
		expect(projRes.status).toBe(201);
		expect((await authed("PATCH", "/projects/proj-alpha", { notes: "Updated" })).status).toBe(
			200,
		);

		const t1Create = await authed("POST", "/tasks", {
			id: "t-1",
			title: "Prepare report",
		});
		expect(t1Create.status).toBe(201);

		const t1Triage = await authed("POST", "/tasks/t-1/triage", {
			projectId: "proj-alpha",
			targetStatus: "Active",
			timeboxCapMinutes: 30,
			alertLevel: "Critical",
			hardDeadline: { kind: "instant", utc: "2026-03-10T09:50:00.000Z", originTz: "UTC" },
		});
		expect(t1Triage.status).toBe(200);

		expect(
			(await authed("POST", "/tasks/t-1/transition", { targetStatus: "InProgress" })).status,
		).toBe(200);
		expect(
			(
				await authed("POST", "/tasks/t-1/extend-timebox", {
					newTimeboxCapMinutes: 60,
				})
			).status,
		).toBe(200);
		expect((await authed("POST", "/tasks/t-1/commit", {})).status).toBe(200);

		// Version conflict on PATCH /tasks/t-1 MUST return 409 with conflict copy outcome
		const conflictPatch = await authed("PATCH", "/tasks/t-1", {
			expectedVersion: 1,
			title: "Stale client edit",
		});
		expect(conflictPatch.status).toBe(409);
		expect(conflictPatch.data["status"]).toBe("conflict");
		const conflictId = conflictPatch.data["conflictId"] as string;
		expect(typeof conflictId).toBe("string");

		const resolved = await authed("POST", "/tasks/t-1/resolve-conflict", {
			conflictTaskId: conflictId,
			resolution: "keep_original",
		});
		expect(resolved.status).toBe(200);

		// Someday review & overdue triage
		await authed("POST", "/tasks", { id: "t-some", title: "Maybe later" });
		await authed("POST", "/tasks/t-some/triage", { targetStatus: "Someday" });
		expect((await authed("POST", "/tasks/t-some/review-someday", {})).status).toBe(
			200,
		);

		await authed("POST", "/tasks", { id: "t-ov", title: "Overdue item" });
		await authed("POST", "/tasks/t-ov/triage", {
			targetStatus: "Active",
			committedForDate: "2026-03-08",
		});
		expect(
			(
				await authed("POST", "/tasks/overdue-triage", {
					items: [{ taskId: "t-ov", action: { kind: "reschedule", committedForDate: "2026-03-10" } }],
				})
			).status,
		).toBe(200);

		// Dependencies + cycle detection (422)
		await authed("POST", "/tasks", { id: "t-2", title: "Review report" });
		await authed("POST", "/tasks/t-2/triage", { targetStatus: "Active" });
		expect(
			(
				await authed("POST", "/dependencies", {
					upstreamTaskId: "t-1",
					downstreamTaskId: "t-2",
				})
			).status,
		).toBe(201);
		expect(
			(
				await authed("POST", "/dependencies", {
					upstreamTaskId: "t-2",
					downstreamTaskId: "t-1",
				})
			).status,
		).toBe(422);
		expect(
			(
				await authed("DELETE", "/dependencies", {
					upstreamTaskId: "t-1",
					downstreamTaskId: "t-2",
				})
			).status,
		).toBe(200);

		// Soft delete & restore task (including restoreToInbox)
		expect((await authed("DELETE", "/tasks/t-2")).status).toBe(200);
		expect((await authed("POST", "/tasks/t-2/restore", {})).status).toBe(200);

		await authed("POST", "/tasks", { id: "t-recall", title: "Recall me" });
		await authed("POST", "/tasks/t-recall/triage", {
			targetStatus: "Active",
			committedForDate: "2026-03-10",
		});
		expect((await authed("DELETE", "/tasks/t-recall")).status).toBe(200);
		const recallRes = await authed("POST", "/tasks/t-recall/restore", { restoreToInbox: true });
		expect(recallRes.status).toBe(200);
		expect((recallRes.data["task"] as Record<string, unknown>)["lifecycle"]).toEqual({
			status: "Inbox",
		});
		expect((recallRes.data["task"] as Record<string, unknown>)["committedForDate"]).toBeNull();

		// Overdue triage with Waiting followUpAt & hardDeadline
		await authed("POST", "/tasks", { id: "t-wait-http", title: "Waiting overdue" });
		await authed("POST", "/tasks/t-wait-http/triage", {
			targetStatus: "Waiting",
			waitingOn: "Vendor",
			followUpAt: "2026-03-09T10:00:00.000Z",
		});
		const waitResched = await authed("POST", "/tasks/overdue-triage", {
			items: [
				{
					taskId: "t-wait-http",
					action: {
						kind: "reschedule",
						committedForDate: null,
						followUpAt: "2026-03-14T10:00:00.000Z",
						hardDeadline: { kind: "date", date: "2026-03-16", tz: "UTC" },
					},
				},
			],
		});
		expect(waitResched.status).toBe(200);

		// Recurrence create, PATCH /recurrence/:id, DELETE /recurrence/:id & Proposal confirm (INV-09)
		expect(
			(
				await authed("POST", "/recurrence", {
					ruleId: "rule-w",
					firstTaskId: "rec-1",
					title: "Weekly review",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-03-10",
					every: 1,
					unit: "week",
				})
			).status,
		).toBe(201);

		const recPatch = await authed("PATCH", "/recurrence/rule-w", {
			expectedVersion: 1,
			active: false,
		});
		expect(recPatch.status).toBe(200);
		expect((recPatch.data["rule"] as Record<string, unknown>)["active"]).toBe(false);

		const recConflict = await authed("PATCH", "/recurrence/rule-w", {
			expectedVersion: 1,
			active: true,
		});
		expect(recConflict.status).toBe(409);

		const recMissing = await authed("PATCH", "/recurrence/missing-rule", { active: false });
		expect(recMissing.status).toBe(404);

		const recWrongMethod = await authed("GET", "/recurrence/rule-w");
		expect(recWrongMethod.status).toBe(405);

		const recDelete = await authed("DELETE", "/recurrence/rule-w", { expectedVersion: 2 });
		expect(recDelete.status).toBe(200);
		expect((recDelete.data["rule"] as Record<string, unknown>)["deletedAt"]).not.toBeNull();

		// Full PATCH /recurrence/:id editing, validation, INV-01, and proposal confirm
		expect(
			(
				await authed("POST", "/recurrence", {
					ruleId: "rule-full",
					firstTaskId: "rec-full-1",
					title: "Full edit target",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-03-10",
					every: 1,
					unit: "week",
				})
			).status,
		).toBe(201);

		const recFullPatch = await authed("PATCH", "/recurrence/rule-full", {
			expectedVersion: 1,
			title: "Full edit updated",
			notes: "Updated via HTTP",
			mode: "CatchUpCalendar",
			anchorField: "hardDeadline",
			anchorDate: "2026-03-20",
			every: 2,
			unit: "month",
			areaId: "area-work",
			alertLevel: "Critical",
			active: false,
		});
		expect(recFullPatch.status).toBe(200);
		const patchedRule = recFullPatch.data["rule"] as Record<string, unknown>;
		expect(patchedRule["title"]).toBe("Full edit updated");
		expect(patchedRule["notes"]).toBe("Updated via HTTP");
		expect(patchedRule["mode"]).toBe("CatchUpCalendar");
		expect(patchedRule["anchorField"]).toBe("hardDeadline");
		expect(patchedRule["anchorDate"]).toBe("2026-03-20");
		expect(patchedRule["every"]).toBe(2);
		expect(patchedRule["unit"]).toBe("month");
		expect(patchedRule["areaId"]).toBe("area-work");
		expect(patchedRule["alertLevel"]).toBe("Critical");
		expect(patchedRule["active"]).toBe(false);
		expect(patchedRule["version"]).toBe(2);

		const recBadEvery = await authed("PATCH", "/recurrence/rule-full", { every: 0 });
		expect(recBadEvery.status).toBe(400);

		const recBadTitle = await authed("PATCH", "/recurrence/rule-full", { title: "   " });
		expect(recBadTitle.status).toBe(400);

		const recBadMode = await authed("PATCH", "/recurrence/rule-full", { mode: "InvalidMode" });
		expect(recBadMode.status).toBe(400);

		const recBadDate = await authed("PATCH", "/recurrence/rule-full", { anchorDate: "2026-02-30" });
		expect(recBadDate.status).toBe(400);

		const recFullConflict = await authed("PATCH", "/recurrence/rule-full", {
			expectedVersion: 1,
			title: "Stale full edit",
		});
		expect(recFullConflict.status).toBe(409);

		// Project-bound recurrence rule keeps areaId === null (INV-01)
		expect(
			(
				await authed("POST", "/projects", {
					id: "proj-rec-edit",
					title: "Recurrence Project",
				})
			).status,
		).toBe(201);
		expect(
			(
				await authed("POST", "/recurrence", {
					ruleId: "rule-proj-http",
					firstTaskId: "rec-proj-1",
					title: "Proj rule",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-03-10",
					every: 1,
					unit: "week",
					projectId: "proj-rec-edit",
				})
			).status,
		).toBe(201);
		const recProjArea = await authed("PATCH", "/recurrence/rule-proj-http", {
			expectedVersion: 1,
			areaId: "area-work",
			title: "Proj rule edited",
		});
		expect(recProjArea.status).toBe(200);
		expect((recProjArea.data["rule"] as Record<string, unknown>)["title"]).toBe("Proj rule edited");
		expect((recProjArea.data["rule"] as Record<string, unknown>)["areaId"]).toBeNull();

		// Proposal confirming UpdateRecurrenceRule with extended fields
		const recProposal = createCommandProposal({
			id: "prop-http-rec-1",
			proposedBy: "ai",
			summary: "Update rule-full",
			command: {
				target: "recurrence",
				command: {
					kind: "UpdateRecurrenceRule",
					ruleId: must(parseRecurrenceRuleId("rule-full")),
					title: "Proposed rule title",
					anchorDate: must(parsePlainDate("2026-03-25")),
					every: 1,
					unit: "year",
					areaId: null,
					active: true,
				},
			},
			clock: clockProvider(),
		});
		const recPropRes = await authed("POST", "/proposals/confirm", {
			proposal: recProposal,
			approval: { confirmedByUser: true },
		});
		expect(recPropRes.status).toBe(200);
		const confirmedRules = recPropRes.data["changedRecurrenceRules"] as Array<Record<string, unknown>>;
		expect(confirmedRules[0]!["title"]).toBe("Proposed rule title");
		expect(confirmedRules[0]!["anchorDate"]).toBe("2026-03-25");
		expect(confirmedRules[0]!["unit"]).toBe("year");
		expect(confirmedRules[0]!["areaId"]).toBeNull();
		expect(confirmedRules[0]!["active"]).toBe(true);

		const proposal = createCommandProposal({
			id: "prop-http-1",
			proposedBy: "ai",
			summary: "Commit t-2",
			command: {
				target: "task",
				command: { kind: "CommitForToday", taskId: must(parseTaskId("t-2")) },
			},
			clock: clockProvider(),
		});
		expect(
			(
				await authed("POST", "/proposals/confirm", {
					proposal,
					approval: { confirmedByUser: false },
				})
			).status,
		).toBe(422);
		expect(
			(
				await authed("POST", "/proposals/confirm", {
					proposal,
					approval: { confirmedByUser: true },
				})
			).status,
		).toBe(200);

		// Windows, Snapshot, Events, Settings PATCH
		expect((await authed("GET", "/windows/today")).status).toBe(200);
		expect((await authed("GET", "/windows/lookahead")).status).toBe(200);
		expect((await authed("GET", "/windows/review")).status).toBe(200);
		expect((await authed("GET", "/snapshot")).status).toBe(200);
		const evRes = await authed("GET", "/events?limit=5");
		expect(evRes.status).toBe(200);
		expect(Array.isArray(evRes.data["events"])).toBe(true);

		expect(
			(
				await authed("PATCH", "/settings", {
					vacationMode: true,
					alertTickIntervalMs: 2500,
				})
			).status,
		).toBe(200);

		// Alerts tick, snooze, ack
		const tickRes = await authed("POST", "/alerts/tick?drain=true", {});
		expect(tickRes.status).toBe(200);
		expect(tickRes.data["queuedCount"]).toBe(1);
		expect(mockChannel.dispatches).toHaveLength(1);

		const alertsGet = await authed("GET", "/alerts");
		expect(alertsGet.status).toBe(200);
		const deliveries = alertsGet.data["deliveries"] as Array<Record<string, unknown>>;
		expect(deliveries).toHaveLength(1);
		expect(deliveries[0]!["deliveryStatus"]).toBe("sent");

		const snoozeRes = await authed("POST", "/alerts/snooze", {
			taskId: "t-1",
			triggerKind: "HardDeadline",
			alertEpoch: deliveries[0]!["alertEpoch"],
			anchorKey: deliveries[0]!["anchorKey"],
			snoozedUntil: "2026-03-10T10:30:00.000Z",
		});
		expect(snoozeRes.status).toBe(200);

		const ackRes = await authed("POST", "/alerts/ack", { taskId: "t-1" });
		expect(ackRes.status).toBe(200);

		// Project transition/delete & Area delete
		expect(
			(
				await authed("POST", "/projects/proj-alpha/transition", {
					targetStatus: "OnHold",
				})
			).status,
		).toBe(200);
		expect(
			(
				await authed("DELETE", "/projects/proj-alpha", {
					childDisposition: "detach",
				})
			).status,
		).toBe(200);
		expect((await authed("DELETE", "/areas/area-work")).status).toBe(200);

		// Export JSONL
		const exportPath = path.join(dir, "http-export.jsonl");
		const exportRes = await authed("POST", "/export", { targetPath: exportPath });
		expect(exportRes.status).toBe(200);
		expect(fs.existsSync(exportPath)).toBe(true);

		// Graceful shutdown cleans lock & port files
		await daemon.stop();
		runningDaemons.pop();
		expect(fs.existsSync(getDaemonLockPath(dir))).toBe(false);
		expect(fs.existsSync(getDaemonPortPath(dir))).toBe(false);
	});

	it("blocks DNS rebinding (Host), cross-site Origins, unauthenticated requests, and non-JSON CSRF Content-Types", async () => {
		const dir = makeTempDir();
		const daemon = await startDaemon({
			dataDir: dir,
			port: 0,
			alertTickIntervalMs: 60_000,
			env: { GTD_TZ: "UTC" },
			runInitialTick: false,
		});
		runningDaemons.push(daemon);

		// 1. Auth token required (401) + X-Gtd-Token supported
		const unauthHealth = await fetch(`${daemon.baseUrl}/health`);
		expect(unauthHealth.status).toBe(401);
		expect(unauthHealth.headers.get("www-authenticate")).toContain("Bearer");

		const unauthShutdown = await fetch(`${daemon.baseUrl}/shutdown`, { method: "POST" });
		expect(unauthShutdown.status).toBe(401);

		const badToken = await fetch(`${daemon.baseUrl}/health`, {
			headers: { Authorization: "Bearer wrong-token" },
		});
		expect(badToken.status).toBe(401);

		const customHeaderToken = await fetch(`${daemon.baseUrl}/health`, {
			headers: { "X-Gtd-Token": daemon.authToken },
		});
		expect(customHeaderToken.status).toBe(200);

		// 2. Host header allowlist (DNS rebinding defense -> 403 INVALID_HOST)
		const rebindRes = await sendRawHttpRequest({
			port: daemon.port,
			method: "GET",
			path: "/health",
			headers: {
				Host: `evil.com:${daemon.port}`,
				Authorization: `Bearer ${daemon.authToken}`,
			},
		});
		expect(rebindRes.status).toBe(403);
		expect(JSON.parse(rebindRes.body).error.code).toBe("INVALID_HOST");

		const localhostHostRes = await sendRawHttpRequest({
			port: daemon.port,
			method: "GET",
			path: "/health",
			headers: {
				Host: `localhost:${daemon.port}`,
				Authorization: `Bearer ${daemon.authToken}`,
			},
		});
		expect(localhostHostRes.status).toBe(200);

		// 3. Origin & Sec-Fetch-Site checks (403)
		const evilOrigin = await sendRawHttpRequest({
			port: daemon.port,
			method: "GET",
			path: "/health",
			headers: {
				Host: `127.0.0.1:${daemon.port}`,
				Origin: "https://evil.example",
				Authorization: `Bearer ${daemon.authToken}`,
			},
		});
		expect(evilOrigin.status).toBe(403);
		expect(JSON.parse(evilOrigin.body).error.code).toBe("ORIGIN_NOT_ALLOWED");

		const nullOrigin = await sendRawHttpRequest({
			port: daemon.port,
			method: "GET",
			path: "/health",
			headers: {
				Host: `127.0.0.1:${daemon.port}`,
				Origin: "null",
				Authorization: `Bearer ${daemon.authToken}`,
			},
		});
		expect(nullOrigin.status).toBe(403);

		const crossSiteNoOrigin = await sendRawHttpRequest({
			port: daemon.port,
			method: "POST",
			path: "/shutdown",
			headers: {
				Host: `127.0.0.1:${daemon.port}`,
				"Sec-Fetch-Site": "cross-site",
				Authorization: `Bearer ${daemon.authToken}`,
			},
		});
		expect(crossSiteNoOrigin.status).toBe(403);
		expect(JSON.parse(crossSiteNoOrigin.body).error.code).toBe("CROSS_SITE_REQUEST_FORBIDDEN");

		// 4. Non-JSON Content-Type CSRF vectors blocked (415)
		const textPlainCsrf = await fetch(`${daemon.baseUrl}/tasks`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${daemon.authToken}`,
				"Content-Type": "text/plain",
			},
			body: JSON.stringify({ title: "CSRF" }),
		});
		expect(textPlainCsrf.status).toBe(415);

		const textPlainShutdown = await fetch(`${daemon.baseUrl}/shutdown`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${daemon.authToken}`,
				"Content-Type": "text/plain",
			},
			body: "",
		});
		expect(textPlainShutdown.status).toBe(415);

		const missingCtWithBody = await sendRawHttpRequest({
			port: daemon.port,
			method: "POST",
			path: "/tasks",
			headers: {
				Host: `127.0.0.1:${daemon.port}`,
				Authorization: `Bearer ${daemon.authToken}`,
			},
			body: JSON.stringify({ title: "Missing CT" }),
		});
		expect(missingCtWithBody.status).toBe(415);

		// 5. Allowed loopback Origin OPTIONS preflight (204) & CORS response headers
		const preflight = await sendRawHttpRequest({
			port: daemon.port,
			method: "OPTIONS",
			path: "/tasks",
			headers: {
				Host: `127.0.0.1:${daemon.port}`,
				Origin: "http://localhost:5173",
			},
		});
		expect(preflight.status).toBe(204);
		expect(preflight.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
		expect(preflight.headers["vary"]).toBe("Origin");

		const corsAuthed = await sendRawHttpRequest({
			port: daemon.port,
			method: "GET",
			path: "/health",
			headers: {
				Host: `127.0.0.1:${daemon.port}`,
				Origin: "http://localhost:5173",
				"Sec-Fetch-Site": "cross-site",
				Authorization: `Bearer ${daemon.authToken}`,
			},
		});
		expect(corsAuthed.status).toBe(200);
		expect(corsAuthed.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
	});

	it("exposes MECE ReviewWindow pools, 14d somedayReviewDays default, and resetWaitingSince over HTTP PATCH & Proposal", async () => {
		const dir = makeTempDir();
		let nowIso = "2026-03-01T10:00:00.000Z";
		const clockProvider = (): ClockContext =>
			createClockContext(must(parseIsoUtc(nowIso)), UTC);

		const daemon = await startDaemon({
			dataDir: dir,
			port: 0,
			alertTickIntervalMs: 60_000,
			env: { GTD_TZ: "UTC" },
			clockProvider,
			runInitialTick: false,
		});
		runningDaemons.push(daemon);
		const auth = daemon.authToken;
		const authed = (method: string, route: string, body?: unknown) =>
			reqJson(daemon.baseUrl, method, route, body, auth);

		const settingsRes = await authed("GET", "/settings");
		expect(settingsRes.status).toBe(200);
		expect(settingsRes.data["somedayReviewDays"]).toBe(14);

		// Create Waiting, Active, Someday, OnHold project, and paused recurrence
		await authed("POST", "/projects", { id: "p-hold-http", title: "Held", status: "OnHold" });
		await authed("POST", "/tasks", { id: "t-wait-reset", title: "Wait HTTP" });
		await authed("POST", "/tasks/t-wait-reset/triage", {
			targetStatus: "Waiting",
			waitingOn: "Ops",
		});
		await authed("POST", "/tasks", { id: "t-wait-prop", title: "Wait Proposal" });
		await authed("POST", "/tasks/t-wait-prop/triage", {
			targetStatus: "Waiting",
			waitingOn: "Finance",
		});
		await authed("POST", "/tasks", { id: "t-act-pool", title: "Active pool HTTP" });
		await authed("POST", "/tasks/t-act-pool/triage", { targetStatus: "Active" });
		await authed("POST", "/tasks", { id: "t-some-pool", title: "Someday HTTP" });
		await authed("POST", "/tasks/t-some-pool/triage", { targetStatus: "Someday" });
		await authed("POST", "/recurrence", {
			ruleId: "r-hold-http",
			firstTaskId: "r-hold-http-1",
			title: "Paused HTTP",
			mode: "StrictCalendar",
			anchorField: "scheduled",
			anchorDate: "2026-03-01",
			every: 1,
			unit: "week",
		});
		await authed("PATCH", "/recurrence/r-hold-http", { active: false });

		// Advance 10 days -> waiting tasks are aging (>= 7d)
		nowIso = "2026-03-11T10:00:00.000Z";
		const revBefore = await authed("GET", "/windows/review");
		expect(revBefore.status).toBe(200);
		expect((revBefore.data["activePoolTasks"] as Array<Record<string, unknown>>).map((e) => (e["task"] as Record<string, unknown>)["id"])).toEqual(["t-act-pool"]);
		expect((revBefore.data["waitingPoolTasks"] as Array<Record<string, unknown>>)).toHaveLength(2);
		expect((revBefore.data["waitingPoolTasks"] as Array<Record<string, unknown>>)[0]!["isAging"]).toBe(true);
		expect((revBefore.data["inactivePoolTasks"] as Array<Record<string, unknown>>).map((t) => t["id"])).toEqual(["t-some-pool"]);
		expect((revBefore.data["inactivePoolProjects"] as Array<Record<string, unknown>>).map((p) => p["id"])).toEqual(["p-hold-http"]);
		expect((revBefore.data["inactivePoolRecurrences"] as Array<Record<string, unknown>>).map((r) => r["id"])).toEqual(["r-hold-http"]);

		// Validation rejects non-boolean resetWaitingSince
		const badReset = await authed("PATCH", "/tasks/t-wait-reset", {
			resetWaitingSince: "yes",
		});
		expect(badReset.status).toBe(400);

		// PATCH /tasks/:id with resetWaitingSince: true
		const resetRes = await authed("PATCH", "/tasks/t-wait-reset", {
			resetWaitingSince: true,
		});
		expect(resetRes.status).toBe(200);
		const resetTask = resetRes.data["task"] as Record<string, unknown>;
		expect((resetTask["lifecycle"] as Record<string, unknown>)["waitingSince"]).toBe(nowIso);

		// Proposal confirming UpdateTask with resetWaitingSince: true
		const waitProposal = createCommandProposal({
			id: "prop-reset-wait-1",
			proposedBy: "ai",
			summary: "Reset waiting timer for t-wait-prop",
			command: {
				target: "task",
				command: {
					kind: "UpdateTask",
					taskId: must(parseTaskId("t-wait-prop")),
					resetWaitingSince: true,
				},
			},
			clock: clockProvider(),
		});
		const propRes = await authed("POST", "/proposals/confirm", {
			proposal: waitProposal,
			approval: { confirmedByUser: true },
		});
		expect(propRes.status).toBe(200);
		const propChanged = propRes.data["changedTasks"] as Array<Record<string, unknown>>;
		expect((propChanged[0]!["lifecycle"] as Record<string, unknown>)["waitingSince"]).toBe(nowIso);

		const revAfter = await authed("GET", "/windows/review");
		expect(revAfter.status).toBe(200);
		const waitingAfter = revAfter.data["waitingPoolTasks"] as Array<Record<string, unknown>>;
		expect(waitingAfter.every((w) => w["isAging"] === false && w["ageDays"] === 0)).toBe(true);
	});

	it("supports project alertLevel & warningLeadDays, propagation on PATCH /projects/:id, and PATCH /recurrence/:id projectId", async () => {
		const dir = makeTempDir();
		const nowIso = "2026-04-02T09:00:00.000Z";
		const clockProvider = (): ClockContext =>
			createClockContext(must(parseIsoUtc(nowIso)), UTC);

		const daemon = await startDaemon({
			dataDir: dir,
			port: 0,
			alertTickIntervalMs: 60_000,
			env: { GTD_TZ: "UTC" },
			clockProvider,
			runInitialTick: false,
		});
		runningDaemons.push(daemon);
		const auth = daemon.authToken;
		const authed = (method: string, route: string, body?: unknown) =>
			reqJson(daemon.baseUrl, method, route, body, auth);

		await authed("POST", "/areas", { id: "area-http", name: "HTTP Area" });

		// Invalid warningLeadDays & invalid alertLevel rejected
		const badProj = await authed("POST", "/projects", {
			id: "p-bad",
			title: "Bad",
			warningLeadDays: -2,
		});
		expect(badProj.status).toBe(400);

		const createProj = await authed("POST", "/projects", {
			id: "p-alert-http",
			title: "Alerted HTTP Project",
			alertLevel: "Nudge",
			warningLeadDays: 4,
		});
		expect(createProj.status).toBe(201);
		const proj = createProj.data["project"] as Record<string, unknown>;
		expect(proj["alertLevel"]).toBe("Nudge");
		expect(proj["warningLeadDays"]).toBe(4);

		// Child task & recurrence rule inherit Nudge
		const capTask = await authed("POST", "/tasks", {
			id: "t-http-inh",
			title: "HTTP Child",
			projectId: "p-alert-http",
		});
		expect(capTask.status).toBe(201);
		expect((capTask.data["task"] as Record<string, unknown>)["alertLevel"]).toBe("Nudge");

		const createRec = await authed("POST", "/recurrence", {
			ruleId: "r-http-stand",
			firstTaskId: "r-http-stand-1",
			title: "Standalone Rec",
			mode: "StrictCalendar",
			anchorField: "scheduled",
			anchorDate: "2026-04-03",
			every: 1,
			unit: "week",
			areaId: "area-http",
			alertLevel: "Silent",
		});
		expect(createRec.status).toBe(201);
		expect((createRec.data["rule"] as Record<string, unknown>)["areaId"]).toBe("area-http");

		// PATCH /recurrence/:id with projectId clears areaId, inherits project alertLevel (Nudge), and updates priority
		const attachRec = await authed("PATCH", "/recurrence/r-http-stand", {
			projectId: "p-alert-http",
			priority: "P1",
		});
		expect(attachRec.status).toBe(200);
		const attachedRule = attachRec.data["rule"] as Record<string, unknown>;
		expect(attachedRule["projectId"]).toBe("p-alert-http");
		expect(attachedRule["areaId"]).toBeNull();
		expect(attachedRule["alertLevel"]).toBe("Nudge");
		expect(attachedRule["priority"]).toBe("P1");

		// PATCH /projects/:id updates warningLeadDays & propagates alertLevel Critical to open child task & rule
		const patchProj = await authed("PATCH", "/projects/p-alert-http", {
			alertLevel: "Critical",
			warningLeadDays: 1,
		});
		expect(patchProj.status).toBe(200);
		expect((patchProj.data["project"] as Record<string, unknown>)["alertLevel"]).toBe("Critical");
		expect((patchProj.data["project"] as Record<string, unknown>)["warningLeadDays"]).toBe(1);
		expect((patchProj.data["changedTasks"] as Array<Record<string, unknown>>).map((t) => t["id"])).toEqual([
			"t-http-inh",
			"r-http-stand-1",
		]);
		expect(
			(patchProj.data["changedRecurrenceRules"] as Array<Record<string, unknown>>).map((r) => r["id"]),
		).toEqual(["r-http-stand"]);

		// Proposal confirming UpdateRecurrenceRule detach (projectId: null) + UpdateProject alertLevel
		const detachProposal = createCommandProposal({
			id: "prop-rec-detach-1",
			proposedBy: "ai",
			summary: "Detach recurrence from project and restore area",
			command: {
				target: "recurrence",
				command: {
					kind: "UpdateRecurrenceRule",
					ruleId: must(parseRecurrenceRuleId("r-http-stand")),
					projectId: null,
					areaId: must(parseAreaId("area-http")),
					alertLevel: "Silent",
				},
			},
			clock: clockProvider(),
		});
		const propDetach = await authed("POST", "/proposals/confirm", {
			proposal: detachProposal,
			approval: { confirmedByUser: true },
		});
		expect(propDetach.status).toBe(200);
		const detachedRule = (propDetach.data["changedRecurrenceRules"] as Array<Record<string, unknown>>)[0]!;
		expect(detachedRule["projectId"]).toBeNull();
		expect(detachedRule["areaId"]).toBe("area-http");
		expect(detachedRule["alertLevel"]).toBe("Silent");

		const projProposal = createCommandProposal({
			id: "prop-proj-alert-1",
			proposedBy: "ai",
			summary: "Set project back to Nudge via proposal",
			command: {
				target: "project",
				command: {
					kind: "UpdateProject",
					projectId: must(parseProjectId("p-alert-http")),
					alertLevel: "Nudge",
					warningLeadDays: 2,
				},
			},
			clock: clockProvider(),
		});
		const propProj = await authed("POST", "/proposals/confirm", {
			proposal: projProposal,
			approval: { confirmedByUser: true },
		});
		expect(propProj.status).toBe(200);
		expect((propProj.data["changedTasks"] as Array<Record<string, unknown>>)[0]!["alertLevel"]).toBe("Nudge");
	});

	it("supports POST /projects/:id/restore, POST /recurrence/:id/restore, and restore proposals (200, 404, 405, 409)", async () => {
		const dir = makeTempDir();
		const nowIso = "2026-05-10T09:00:00.000Z";
		const clockProvider = (): ClockContext =>
			createClockContext(must(parseIsoUtc(nowIso)), UTC);

		const daemon = await startDaemon({
			dataDir: dir,
			port: 0,
			alertTickIntervalMs: 60_000,
			env: { GTD_TZ: "UTC" },
			clockProvider,
			runInitialTick: false,
		});
		runningDaemons.push(daemon);
		const auth = daemon.authToken;
		const authed = (method: string, route: string, body?: unknown) =>
			reqJson(daemon.baseUrl, method, route, body, auth);

		// Method not allowed (405) with Allow: POST
		const projWrongMethod = await fetch(`${daemon.baseUrl}/projects/p-res/restore`, {
			method: "GET",
			headers: { Authorization: `Bearer ${auth}` },
		});
		expect(projWrongMethod.status).toBe(405);
		expect(projWrongMethod.headers.get("allow")).toBe("POST");

		const recWrongMethod = await fetch(`${daemon.baseUrl}/recurrence/r-res/restore`, {
			method: "GET",
			headers: { Authorization: `Bearer ${auth}` },
		});
		expect(recWrongMethod.status).toBe(405);
		expect(recWrongMethod.headers.get("allow")).toBe("POST");

		// Not found (404)
		expect((await authed("POST", "/projects/missing-proj/restore", {})).status).toBe(404);
		expect((await authed("POST", "/recurrence/missing-rule/restore", {})).status).toBe(404);

		// Setup project + child task + recurrence rules
		expect((await authed("POST", "/projects", { id: "p-res", title: "Restorable" })).status).toBe(201);
		expect(
			(await authed("POST", "/tasks", { id: "t-res-child", title: "Child", projectId: "p-res" })).status,
		).toBe(201);
		expect(
			(
				await authed("POST", "/recurrence", {
					ruleId: "r-res",
					firstTaskId: "r-res-1",
					title: "Restorable Rule",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-05-11",
					every: 1,
					unit: "week",
					projectId: "p-res",
				})
			).status,
		).toBe(201);
		expect(
			(
				await authed("POST", "/recurrence", {
					ruleId: "r-res-prop",
					firstTaskId: "r-res-prop-1",
					title: "Proposal Rule",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-05-12",
					every: 1,
					unit: "day",
				})
			).status,
		).toBe(201);

		// Soft-delete r-res, then soft-delete p-res
		expect((await authed("DELETE", "/recurrence/r-res", { expectedVersion: 1 })).status).toBe(200);
		expect(
			(
				await authed("DELETE", "/projects/p-res", {
					expectedVersion: 1,
					childDisposition: "drop_remaining",
					recurrenceDisposition: "end_series",
				})
			).status,
		).toBe(200);

		// Stale expectedVersion -> 409 CONFLICT
		expect(
			(await authed("POST", "/projects/p-res/restore", { expectedVersion: 1 })).status,
		).toBe(409);
		expect(
			(await authed("POST", "/recurrence/r-res/restore", { expectedVersion: 1 })).status,
		).toBe(409);

		// Valid POST /projects/:id/restore -> 200
		const projRestoreRes = await authed("POST", "/projects/p-res/restore", { expectedVersion: 2 });
		expect(projRestoreRes.status).toBe(200);
		const restoredProj = projRestoreRes.data["project"] as Record<string, unknown>;
		expect(restoredProj["status"]).toBe("Active");
		expect(restoredProj["deletedAt"]).toBeNull();
		expect(restoredProj["droppedAt"]).toBeNull();
		expect(restoredProj["completedAt"]).toBeNull();
		expect(restoredProj["version"]).toBe(3);
		expect(
			(projRestoreRes.data["events"] as Array<Record<string, unknown>>).map((e) => e["eventType"]),
		).toEqual(["ProjectRestored", "TaskRestored", "TaskRestored"]);

		// Valid POST /recurrence/:id/restore -> 200 (also tests empty body without JSON payload)
		const recRestoreRes = await fetch(`${daemon.baseUrl}/recurrence/r-res/restore`, {
			method: "POST",
			headers: { Authorization: `Bearer ${auth}` },
		});
		expect(recRestoreRes.status).toBe(200);
		const recRestoreData = (await recRestoreRes.json()) as Record<string, unknown>;
		const restoredRule = recRestoreData["rule"] as Record<string, unknown>;
		expect(restoredRule["active"]).toBe(true);
		expect(restoredRule["deletedAt"]).toBeNull();
		expect(restoredRule["projectId"]).toBe("p-res");
		expect(restoredRule["version"]).toBe(3);
		expect(
			(recRestoreData["events"] as Array<Record<string, unknown>>).map((e) => e["eventType"]),
		).toEqual(["RecurrenceRuleRestored"]);

		// Idempotent repeat restore -> 200 with empty events
		const idemProjRes = await authed("POST", "/projects/p-res/restore");
		expect(idemProjRes.status).toBe(200);
		expect((idemProjRes.data["events"] as Array<unknown>)).toHaveLength(0);

		const idemRecRes = await authed("POST", "/recurrence/r-res/restore", {});
		expect(idemRecRes.status).toBe(200);
		expect((idemRecRes.data["events"] as Array<unknown>)).toHaveLength(0);

		// Confirm proposals for RestoreProject and RestoreRecurrenceRule
		expect(
			(
				await authed("DELETE", "/projects/p-res", {
					childDisposition: "drop_remaining",
					recurrenceDisposition: "end_series",
				})
			).status,
		).toBe(200);
		expect((await authed("DELETE", "/recurrence/r-res-prop")).status).toBe(200);

		const restoreProjProposal = createCommandProposal({
			id: "prop-restore-proj-1",
			proposedBy: "ai",
			summary: "Restore project p-res",
			command: {
				target: "project",
				command: {
					kind: "RestoreProject",
					projectId: must(parseProjectId("p-res")),
				},
			},
			clock: clockProvider(),
		});
		const propProjRes = await authed("POST", "/proposals/confirm", {
			proposal: restoreProjProposal,
			approval: { confirmedByUser: true },
		});
		expect(propProjRes.status).toBe(200);
		expect(
			((propProjRes.data["changedProjects"] as Array<Record<string, unknown>>)[0]!)["status"],
		).toBe("Active");

		const restoreRecProposal = createCommandProposal({
			id: "prop-restore-rec-1",
			proposedBy: "ai",
			summary: "Restore recurrence r-res-prop",
			command: {
				target: "recurrence",
				command: {
					kind: "RestoreRecurrenceRule",
					ruleId: must(parseRecurrenceRuleId("r-res-prop")),
				},
			},
			clock: clockProvider(),
		});
		const propRecRes = await authed("POST", "/proposals/confirm", {
			proposal: restoreRecProposal,
			approval: { confirmedByUser: true },
		});
		expect(propRecRes.status).toBe(200);
		expect(
			((propRecRes.data["changedRecurrenceRules"] as Array<Record<string, unknown>>)[0]!)["active"],
		).toBe(true);

		// GET /export-data & POST /import-data lossless backup round-trip
		const exportRes = await authed("GET", "/export-data");
		expect(exportRes.status).toBe(200);
		const exportedJsonl = exportRes.data["jsonl"] as string;
		expect(typeof exportedJsonl).toBe("string");
		expect(exportedJsonl).toContain("Restorable");

		expect((await authed("POST", "/tasks", { id: "t-ephemeral", title: "Temp after export" })).status).toBe(201);
		const invalidImport = await authed("POST", "/import-data", { jsonl: "not valid jsonl" });
		expect(invalidImport.status).toBe(400);

		const importRes = await authed("POST", "/import-data", { jsonl: exportedJsonl });
		expect(importRes.status).toBe(200);
		expect(importRes.data["ok"]).toBe(true);

		const snapAfterImport = await authed("GET", "/snapshot");
		const tasksAfter = snapAfterImport.data["tasks"] as Array<Record<string, unknown>>;
		expect(tasksAfter.some((t) => t["id"] === "t-ephemeral")).toBe(false);
		expect(tasksAfter.some((t) => t["id"] === "t-res-child")).toBe(true);
	});

	it("supports PATCH /recurrence/:id synced changedTasks, DELETE /*/permanent routes, and clean export/import", async () => {
		const dir = makeTempDir();
		const nowIso = "2026-05-10T09:00:00.000Z";
		const clockProvider = (): ClockContext =>
			createClockContext(must(parseIsoUtc(nowIso)), UTC);

		const daemon = await startDaemon({
			dataDir: dir,
			port: 0,
			alertTickIntervalMs: 60_000,
			env: { GTD_TZ: "UTC" },
			clockProvider,
			runInitialTick: false,
		});
		runningDaemons.push(daemon);
		const auth = daemon.authToken;
		const authed = (method: string, route: string, body?: unknown) =>
			reqJson(daemon.baseUrl, method, route, body, auth);

		// Setup target project, recurrence rule + occurrence, and standalone task
		expect((await authed("POST", "/projects", { id: "p-sync-target", title: "Target Project", alertLevel: "Critical" })).status).toBe(201);
		expect(
			(
				await authed("POST", "/recurrence", {
					ruleId: "r-http-sync",
					firstTaskId: "r-http-sync-1",
					title: "Original Sync",
					notes: "Note v1",
					mode: "StrictCalendar",
					anchorField: "scheduled",
					anchorDate: "2026-05-12",
					every: 1,
					unit: "week",
				})
			).status,
		).toBe(201);
		expect((await authed("POST", "/tasks", { id: "t-perm-1", title: "Trash Candidate" })).status).toBe(201);

		// PATCH /recurrence/:id returns synced changedTasks when projectId/title/anchorDate updated
		const patchRes = await authed("PATCH", "/recurrence/r-http-sync", {
			expectedVersion: 1,
			title: "Updated Sync",
			notes: "Note v2",
			projectId: "p-sync-target",
			priority: "P1",
			anchorField: "hardDeadline",
			anchorDate: "2026-05-14",
			alertLevel: "Critical",
		});
		expect(patchRes.status).toBe(200);
		const changedTasks = patchRes.data["changedTasks"] as Array<Record<string, unknown>>;
		expect(changedTasks).toHaveLength(1);
		expect(changedTasks[0]!["id"]).toBe("r-http-sync-1");
		expect(changedTasks[0]!["title"]).toBe("Updated Sync");
		expect(changedTasks[0]!["projectId"]).toBe("p-sync-target");
		expect(changedTasks[0]!["priority"]).toBe("P1");

		// DELETE /*/permanent rejects live (non-trashed) items with 422
		expect((await authed("DELETE", "/tasks/t-perm-1/permanent")).status).toBe(422);
		expect((await authed("DELETE", "/projects/p-sync-target/permanent")).status).toBe(422);
		expect((await authed("DELETE", "/recurrence/r-http-sync/permanent")).status).toBe(422);

		// Soft-delete standalone task, recurrence, and project
		expect((await authed("DELETE", "/tasks/t-perm-1", { expectedVersion: 1 })).status).toBe(200);
		expect((await authed("DELETE", "/recurrence/r-http-sync", { expectedVersion: 2 })).status).toBe(200);
		expect(
			(
				await authed("DELETE", "/projects/p-sync-target", {
					expectedVersion: 1,
					childDisposition: "drop_remaining",
					recurrenceDisposition: "end_series",
				})
			).status,
		).toBe(200);

		// Stale expectedVersion returns 409 CONFLICT
		expect((await authed("DELETE", "/tasks/t-perm-1/permanent", { expectedVersion: 1 })).status).toBe(409);
		expect((await authed("DELETE", "/recurrence/r-http-sync/permanent", { expectedVersion: 1 })).status).toBe(409);
		expect((await authed("DELETE", "/projects/p-sync-target/permanent", { expectedVersion: 1 })).status).toBe(409);

		// Valid permanent deletes return 200 and remove rows from /snapshot
		expect((await authed("DELETE", "/tasks/t-perm-1/permanent", { expectedVersion: 2 })).status).toBe(200);
		expect((await authed("DELETE", "/recurrence/r-http-sync/permanent", { expectedVersion: 3 })).status).toBe(200);
		expect((await authed("DELETE", "/projects/p-sync-target/permanent", { expectedVersion: 2 })).status).toBe(200);

		const snapRes = await authed("GET", "/snapshot");
		expect((snapRes.data["tasks"] as Array<Record<string, unknown>>).some((t) => t["id"] === "t-perm-1")).toBe(false);
		expect((snapRes.data["recurrenceRules"] as Array<Record<string, unknown>>).some((r) => r["id"] === "r-http-sync")).toBe(false);
		expect((snapRes.data["projects"] as Array<Record<string, unknown>>).some((p) => p["id"] === "p-sync-target")).toBe(false);

		// Refined export omits ephemeral tables & import leaves no .backup.*.jsonl clutter
		const preHealth = await authed("GET", "/health");
		const preAlerts = await authed("GET", "/alerts");
		expect(typeof preHealth.data["dataRevision"]).toBe("string");
		expect(preHealth.data["dataRevision"]).toBe(preAlerts.data["dataRevision"]);

		expect((await authed("POST", "/tasks", { id: "t-clean-1", title: "Clean Backup Task" })).status).toBe(201);
		const postTaskAlerts = await authed("GET", "/alerts");
		expect(postTaskAlerts.data["dataRevision"]).not.toBe(preAlerts.data["dataRevision"]);

		const cleanExport = await authed("GET", "/export-data");
		expect(cleanExport.status).toBe(200);
		const rowCounts = cleanExport.data["rowCounts"] as Record<string, number>;
		expect(rowCounts["domain_events"]).toBe(0);
		expect(rowCounts["alert_states"]).toBe(0);
		expect(rowCounts["alert_deliveries"]).toBe(0);
		const cleanImport = await authed("POST", "/import-data", { jsonl: cleanExport.data["jsonl"] });
		expect(cleanImport.status).toBe(200);
		const postImportHealth = await authed("GET", "/health");
		expect(postImportHealth.data["dataRevision"]).not.toBe(postTaskAlerts.data["dataRevision"]);
		expect(fs.readdirSync(dir).some((f) => f.includes(".backup."))).toBe(false);
	});
});

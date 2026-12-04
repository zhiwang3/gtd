import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	createClockContext,
	createCommandProposal,
	parseIanaTimeZone,
	parseIsoUtc,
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
): Promise<{ status: number; data: Record<string, unknown> }> {
	const res = await fetch(`${baseUrl}${route}`, {
		method,
		headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
		body: body !== undefined ? JSON.stringify(body) : undefined,
	});
	const data = (await res.json()) as Record<string, unknown>;
	return { status: res.status, data };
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

		// 1. Health & Settings
		const health = await reqJson(daemon.baseUrl, "GET", "/health");
		expect(health.status).toBe(200);
		expect(health.data["ok"]).toBe(true);
		expect(health.data["host"]).toBe("127.0.0.1");
		expect(health.data["port"]).toBe(daemon.port);

		const settingsGet = await reqJson(daemon.baseUrl, "GET", "/settings");
		expect(settingsGet.status).toBe(200);

		// 2. Boundary errors: malformed JSON (400), non-object JSON (400), > maxBodyBytes (413), wrong method (405), unknown route (404)
		const badJsonRes = await fetch(`${daemon.baseUrl}/tasks`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{not valid json",
		});
		expect(badJsonRes.status).toBe(400);

		const arrayBodyRes = await reqJson(daemon.baseUrl, "POST", "/tasks", ["not-an-object"]);
		expect(arrayBodyRes.status).toBe(400);

		const hugeRes = await reqJson(daemon.baseUrl, "POST", "/tasks", {
			title: "x".repeat(2048),
		});
		expect(hugeRes.status).toBe(413);

		const wrongMethod = await reqJson(daemon.baseUrl, "DELETE", "/health");
		expect(wrongMethod.status).toBe(405);

		const notFoundRoute = await reqJson(daemon.baseUrl, "GET", "/does-not-exist");
		expect(notFoundRoute.status).toBe(404);

		const notFoundTask = await reqJson(daemon.baseUrl, "PATCH", "/tasks/missing-id", {
			title: "Nope",
		});
		expect(notFoundTask.status).toBe(404);

		// 3. Areas, Projects, Tasks, Dependencies, Recurrence, Proposals
		const areaRes = await reqJson(daemon.baseUrl, "POST", "/areas", {
			id: "area-work",
			name: "Work",
		});
		expect(areaRes.status).toBe(201);

		expect((await reqJson(daemon.baseUrl, "PATCH", "/areas/area-work", { description: "Ops" })).status).toBe(
			200,
		);

		const projRes = await reqJson(daemon.baseUrl, "POST", "/projects", {
			id: "proj-alpha",
			title: "Alpha",
			areaId: "area-work",
			internalTargetDate: "2026-03-14",
			hardDeadline: { kind: "date", date: "2026-03-20", tz: "UTC" },
		});
		expect(projRes.status).toBe(201);
		expect((await reqJson(daemon.baseUrl, "PATCH", "/projects/proj-alpha", { notes: "Updated" })).status).toBe(
			200,
		);

		const t1Create = await reqJson(daemon.baseUrl, "POST", "/tasks", {
			id: "t-1",
			title: "Prepare report",
		});
		expect(t1Create.status).toBe(201);

		const t1Triage = await reqJson(daemon.baseUrl, "POST", "/tasks/t-1/triage", {
			projectId: "proj-alpha",
			targetStatus: "Active",
			timeboxCapMinutes: 30,
			alertLevel: "Critical",
			hardDeadline: { kind: "instant", utc: "2026-03-10T09:50:00.000Z", originTz: "UTC" },
		});
		expect(t1Triage.status).toBe(200);

		expect(
			(await reqJson(daemon.baseUrl, "POST", "/tasks/t-1/transition", { targetStatus: "InProgress" })).status,
		).toBe(200);
		expect(
			(
				await reqJson(daemon.baseUrl, "POST", "/tasks/t-1/extend-timebox", {
					newTimeboxCapMinutes: 60,
				})
			).status,
		).toBe(200);
		expect((await reqJson(daemon.baseUrl, "POST", "/tasks/t-1/commit", {})).status).toBe(200);

		// Version conflict on PATCH /tasks/t-1 MUST return 409 with conflict copy outcome
		const conflictPatch = await reqJson(daemon.baseUrl, "PATCH", "/tasks/t-1", {
			expectedVersion: 1,
			title: "Stale client edit",
		});
		expect(conflictPatch.status).toBe(409);
		expect(conflictPatch.data["status"]).toBe("conflict");
		const conflictId = conflictPatch.data["conflictId"] as string;
		expect(typeof conflictId).toBe("string");

		const resolved = await reqJson(daemon.baseUrl, "POST", "/tasks/t-1/resolve-conflict", {
			conflictTaskId: conflictId,
			resolution: "keep_original",
		});
		expect(resolved.status).toBe(200);

		// Someday review & overdue triage
		await reqJson(daemon.baseUrl, "POST", "/tasks", { id: "t-some", title: "Maybe later" });
		await reqJson(daemon.baseUrl, "POST", "/tasks/t-some/triage", { targetStatus: "Someday" });
		expect((await reqJson(daemon.baseUrl, "POST", "/tasks/t-some/review-someday", {})).status).toBe(
			200,
		);

		await reqJson(daemon.baseUrl, "POST", "/tasks", { id: "t-ov", title: "Overdue item" });
		await reqJson(daemon.baseUrl, "POST", "/tasks/t-ov/triage", {
			targetStatus: "Active",
			committedForDate: "2026-03-08",
		});
		expect(
			(
				await reqJson(daemon.baseUrl, "POST", "/tasks/overdue-triage", {
					items: [{ taskId: "t-ov", action: { kind: "reschedule", committedForDate: "2026-03-10" } }],
				})
			).status,
		).toBe(200);

		// Dependencies + cycle detection (422)
		await reqJson(daemon.baseUrl, "POST", "/tasks", { id: "t-2", title: "Review report" });
		await reqJson(daemon.baseUrl, "POST", "/tasks/t-2/triage", { targetStatus: "Active" });
		expect(
			(
				await reqJson(daemon.baseUrl, "POST", "/dependencies", {
					upstreamTaskId: "t-1",
					downstreamTaskId: "t-2",
				})
			).status,
		).toBe(201);
		expect(
			(
				await reqJson(daemon.baseUrl, "POST", "/dependencies", {
					upstreamTaskId: "t-2",
					downstreamTaskId: "t-1",
				})
			).status,
		).toBe(422);
		expect(
			(
				await reqJson(daemon.baseUrl, "DELETE", "/dependencies", {
					upstreamTaskId: "t-1",
					downstreamTaskId: "t-2",
				})
			).status,
		).toBe(200);

		// Soft delete & restore task
		expect((await reqJson(daemon.baseUrl, "DELETE", "/tasks/t-2")).status).toBe(200);
		expect((await reqJson(daemon.baseUrl, "POST", "/tasks/t-2/restore", {})).status).toBe(200);

		// Recurrence & Proposal confirm (INV-09: unconfirmed -> 422, confirmed -> 200)
		expect(
			(
				await reqJson(daemon.baseUrl, "POST", "/recurrence", {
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
				await reqJson(daemon.baseUrl, "POST", "/proposals/confirm", {
					proposal,
					approval: { confirmedByUser: false },
				})
			).status,
		).toBe(422);
		expect(
			(
				await reqJson(daemon.baseUrl, "POST", "/proposals/confirm", {
					proposal,
					approval: { confirmedByUser: true },
				})
			).status,
		).toBe(200);

		// Windows, Snapshot, Events, Settings PATCH
		expect((await reqJson(daemon.baseUrl, "GET", "/windows/today")).status).toBe(200);
		expect((await reqJson(daemon.baseUrl, "GET", "/windows/lookahead")).status).toBe(200);
		expect((await reqJson(daemon.baseUrl, "GET", "/windows/review")).status).toBe(200);
		expect((await reqJson(daemon.baseUrl, "GET", "/snapshot")).status).toBe(200);
		const evRes = await reqJson(daemon.baseUrl, "GET", "/events?limit=5");
		expect(evRes.status).toBe(200);
		expect(Array.isArray(evRes.data["events"])).toBe(true);

		expect(
			(
				await reqJson(daemon.baseUrl, "PATCH", "/settings", {
					vacationMode: true,
					alertTickIntervalMs: 2500,
				})
			).status,
		).toBe(200);

		// Alerts tick, snooze, ack
		const tickRes = await reqJson(daemon.baseUrl, "POST", "/alerts/tick?drain=true", {});
		expect(tickRes.status).toBe(200);
		expect(tickRes.data["queuedCount"]).toBe(1);
		expect(mockChannel.dispatches).toHaveLength(1);

		const alertsGet = await reqJson(daemon.baseUrl, "GET", "/alerts");
		expect(alertsGet.status).toBe(200);
		const deliveries = alertsGet.data["deliveries"] as Array<Record<string, unknown>>;
		expect(deliveries).toHaveLength(1);
		expect(deliveries[0]!["deliveryStatus"]).toBe("sent");

		const snoozeRes = await reqJson(daemon.baseUrl, "POST", "/alerts/snooze", {
			taskId: "t-1",
			triggerKind: "HardDeadline",
			alertEpoch: deliveries[0]!["alertEpoch"],
			anchorKey: deliveries[0]!["anchorKey"],
			snoozedUntil: "2026-03-10T10:30:00.000Z",
		});
		expect(snoozeRes.status).toBe(200);

		const ackRes = await reqJson(daemon.baseUrl, "POST", "/alerts/ack", { taskId: "t-1" });
		expect(ackRes.status).toBe(200);

		// Project transition/delete & Area delete
		expect(
			(
				await reqJson(daemon.baseUrl, "POST", "/projects/proj-alpha/transition", {
					targetStatus: "OnHold",
				})
			).status,
		).toBe(200);
		expect(
			(
				await reqJson(daemon.baseUrl, "DELETE", "/projects/proj-alpha", {
					childDisposition: "detach",
				})
			).status,
		).toBe(200);
		expect((await reqJson(daemon.baseUrl, "DELETE", "/areas/area-work")).status).toBe(200);

		// Export JSONL
		const exportPath = path.join(dir, "http-export.jsonl");
		const exportRes = await reqJson(daemon.baseUrl, "POST", "/export", { targetPath: exportPath });
		expect(exportRes.status).toBe(200);
		expect(fs.existsSync(exportPath)).toBe(true);

		// Graceful shutdown cleans lock & port files
		await daemon.stop();
		runningDaemons.pop();
		expect(fs.existsSync(getDaemonLockPath(dir))).toBe(false);
		expect(fs.existsSync(getDaemonPortPath(dir))).toBe(false);
	});
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GtdAppService } from "@gtd/app";
import {
	createClockContext,
	parseIanaTimeZone,
	parseIsoUtc,
	parseTaskId,
	type AlertDispatch,
	type ClockContext,
} from "@gtd/domain";
import {
	listDomainEvents,
	loadAlertDeliveries,
	loadAlertStates,
	openDatabase,
	upsertAlertDelivery,
	upsertAlertState,
} from "@gtd/storage";
import { afterEach, describe, expect, it } from "vitest";
import { AlertEngine, type AlertChannel, type AlertChannelResult } from "../src/index.js";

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

function makeTempDir(prefix = "gtd-alert-engine-test-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

class FakeAlertChannel implements AlertChannel {
	readonly name = "fake-channel";
	readonly sent: AlertDispatch[] = [];
	handler: (dispatch: AlertDispatch) => Promise<AlertChannelResult> = async () => ({
		ok: true,
		exitCode: 0,
		stdout: "",
		stderr: "",
		errorMessage: null,
	});

	async send(dispatch: AlertDispatch): Promise<AlertChannelResult> {
		this.sent.push(dispatch);
		return this.handler(dispatch);
	}
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("@gtd/daemon AlertEngine", () => {
	it("separates alert_states and alert_deliveries, retries failed deliveries with backoff, logs system_alert, and recovers pending on startup", async () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "engine-retry.db"));
		try {
			let nowIso = "2026-03-10T10:00:00.000Z";
			const clockProvider = (): ClockContext =>
				createClockContext(must(parseIsoUtc(nowIso)), UTC);

			const app = new GtdAppService({ db, clockProvider });
			must(
				app.captureInboxTask({
					id: "t-fail",
					title: "Failing Alert Task",
					alertLevel: "Critical",
					hardDeadline: {
						kind: "instant",
						utc: "2026-03-10T10:00:00.000Z",
						originTz: "UTC",
					},
				}),
			);
			must(app.transitionTask({ taskId: "t-fail", targetStatus: "Active" }));

			const channel = new FakeAlertChannel();
			channel.handler = async () => ({
				ok: false,
				exitCode: 1,
				stdout: "",
				stderr: "WinRT failed",
				errorMessage: null,
			});

			const engine = new AlertEngine({
				db,
				channel,
				clockProvider,
				maxDeliveryAttempts: 3,
				retryBackoffMs: [5_000, 15_000],
			});

			// Attempt 1 fails -> delivery_status='failed', attemptCount=1, system_alert event logged
			const t1 = engine.runTick();
			expect(t1.queuedCount).toBe(1);
			await engine.drain();

			let deliveries = loadAlertDeliveries(db);
			expect(deliveries).toHaveLength(1);
			expect(deliveries[0]!.deliveryStatus).toBe("failed");
			expect(deliveries[0]!.attemptCount).toBe(1);
			expect(deliveries[0]!.lastError).toBe("WinRT failed");
			expect(loadAlertStates(db)).toHaveLength(1);
			expect(loadAlertStates(db)[0]!.ackedAt).toBeNull();

			let sysAlerts = listDomainEvents(db, { entityType: "system" }).filter(
				(e) => e.eventType === "system_alert",
			);
			expect(sysAlerts).toHaveLength(1);
			expect(sysAlerts[0]!.entityId).toBe("t-fail");

			// Within 5s backoff -> tick must NOT retry
			nowIso = "2026-03-10T10:00:04.000Z";
			expect(engine.runTick().queuedCount).toBe(0);

			// At +5s -> attempt 2 throws -> caught cleanly, attemptCount=2, second system_alert logged
			nowIso = "2026-03-10T10:00:05.000Z";
			channel.handler = async () => {
				throw new Error("Process spawn error");
			};
			expect(engine.runTick().queuedCount).toBe(1);
			await engine.drain();

			deliveries = loadAlertDeliveries(db);
			expect(deliveries[0]!.attemptCount).toBe(2);
			expect(deliveries[0]!.lastError).toBe("Process spawn error");
			sysAlerts = listDomainEvents(db, { entityType: "system" }).filter(
				(e) => e.eventType === "system_alert",
			);
			expect(sysAlerts).toHaveLength(2);

			// Within 15s backoff for attempt 2 -> skipped
			nowIso = "2026-03-10T10:00:19.000Z";
			expect(engine.runTick().queuedCount).toBe(0);

			// At +15s -> attempt 3 fails -> hits maxDeliveryAttempts=3
			nowIso = "2026-03-10T10:00:20.000Z";
			expect(engine.runTick().queuedCount).toBe(1);
			await engine.drain();
			expect(loadAlertDeliveries(db)[0]!.attemptCount).toBe(3);

			// Further ticks do NOT exceed maxDeliveryAttempts=3
			nowIso = "2026-03-10T10:04:00.000Z";
			expect(engine.runTick().queuedCount).toBe(0);

			// Startup crash recovery marks leftover 'pending' rows as 'failed' so a new engine can retry
			const taskId = must(parseTaskId("t-fail"));
			upsertAlertDelivery(db, {
				taskId,
				triggerKind: "HardDeadline",
				alertEpoch: 0,
				anchorKey: deliveries[0]!.anchorKey,
				snoozeCount: 0,
				escalationStep: 0,
				deliveryStatus: "pending",
				attemptCount: 1,
				sentAt: null,
				lastError: null,
			});

			const recoveredEngine = new AlertEngine({
				db,
				channel,
				clockProvider,
				maxDeliveryAttempts: 3,
			});
			const recovered = recoveredEngine.recoverOnStartup();
			expect(recovered).toBe(1);
			const afterRecover = loadAlertDeliveries(db)[0]!;
			expect(afterRecover.deliveryStatus).toBe("failed");
			expect(afterRecover.lastError).toBe("daemon restarted before delivery completed");

			channel.handler = async () => ({
				ok: true,
				exitCode: 0,
				stdout: "",
				stderr: "",
				errorMessage: null,
			});
			expect(recoveredEngine.runTick().queuedCount).toBe(1);
			await recoveredEngine.drain();
			expect(loadAlertDeliveries(db)[0]!.deliveryStatus).toBe("sent");
			expect(loadAlertDeliveries(db)[0]!.attemptCount).toBe(2);
		} finally {
			db.close();
		}
	});

	it("pierces vacationMode & activeAreaId for Critical, suppresses Nudge & conflict copies, coalesces sleep steps, and supports Snooze/Ack/Reopen", async () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "engine-semantics.db"));
		try {
			let nowIso = "2026-03-10T09:30:00.000Z";
			const clockProvider = (): ClockContext =>
				createClockContext(must(parseIsoUtc(nowIso)), UTC);

			const app = new GtdAppService({ db, clockProvider });
			const aFocus = must(app.createArea({ id: "a-focus", name: "Focus" })).area;
			const aOther = must(app.createArea({ id: "a-other", name: "Other" })).area;
			must(app.updateSettings({ activeAreaId: aFocus.id, vacationMode: true }));

			// Critical task in DIFFERENT area under vacationMode -> MUST pierce
			must(
				app.captureInboxTask({
					id: "t-crit",
					title: "Critical Deadline",
					areaId: aOther.id,
					alertLevel: "Critical",
					hardDeadline: { kind: "instant", utc: "2026-03-10T10:00:00.000Z", originTz: "UTC" },
				}),
			);
			must(app.transitionTask({ taskId: "t-crit", targetStatus: "Active" }));

			// Nudge task in focus area -> suppressed while vacationMode=true
			must(
				app.captureInboxTask({
					id: "t-nudge",
					title: "Scheduled Nudge",
					areaId: aFocus.id,
					alertLevel: "Nudge",
					scheduled: "2026-03-10",
				}),
			);
			must(app.transitionTask({ taskId: "t-nudge", targetStatus: "Active" }));

			// Create a conflict copy that is overdue & Critical -> MUST stay suppressed (INV-10)
			must(app.updateTask({ taskId: "t-crit", expectedVersion: 2, notes: "v3" }));
			const conflictOutcome = must(
				app.updateTask({
					taskId: "t-crit",
					expectedVersion: 1,
					title: "Conflicting Critical Copy",
					hardDeadline: { kind: "instant", utc: "2026-03-10T09:00:00.000Z", originTz: "UTC" },
				}),
			);
			expect(conflictOutcome.status).toBe("conflict");

			const channel = new FakeAlertChannel();
			const engine = new AlertEngine({ db, channel, clockProvider });

			// At 10:00:00Z -> only original t-crit step 0 fires (conflict copy suppressed, nudge suppressed)
			nowIso = "2026-03-10T10:00:00.000Z";
			const tick0 = engine.runTick();
			expect(tick0.queuedCount).toBe(1);
			expect(tick0.queuedDispatches[0]!.taskId).toBe("t-crit");
			expect(tick0.queuedDispatches[0]!.escalationStep).toBe(0);
			expect(tick0.queuedDispatches[0]!.piercesSuppression).toBe(true);
			await engine.drain();

			// Simulate sleep until 10:45:00Z -> Wake Coalescing collapses steps [1, 2, 3] into step 3
			nowIso = "2026-03-10T10:45:00.000Z";
			const tickWake = engine.runTick();
			expect(tickWake.queuedCount).toBe(1);
			expect(tickWake.queuedDispatches[0]!.escalationStep).toBe(3);
			expect(tickWake.queuedDispatches[0]!.coalescedSteps).toEqual([1, 2]);
			await engine.drain();

			// Snooze until 11:30:00Z (rejects past snoozedUntil)
			const anchorKey = tickWake.queuedDispatches[0]!.anchorKey;
			const badSnooze = engine.snoozeAlert({
				taskId: "t-crit",
				triggerKind: "HardDeadline",
				alertEpoch: 0,
				anchorKey,
				snoozedUntil: "2026-03-10T10:40:00.000Z",
			});
			expect(badSnooze.ok).toBe(false);

			const goodSnooze = must(
				engine.snoozeAlert({
					taskId: "t-crit",
					triggerKind: "HardDeadline",
					alertEpoch: 0,
					anchorKey,
					snoozedUntil: "2026-03-10T11:30:00.000Z",
				}),
			);
			expect(goodSnooze.state.snoozeCount).toBe(1);

			// At 11:15:00Z -> silenced by snooze
			nowIso = "2026-03-10T11:15:00.000Z";
			expect(engine.runTick().queuedCount).toBe(0);

			// At 11:30:00Z -> fires again under snoozeCount=1, escalationStep=0
			nowIso = "2026-03-10T11:30:00.000Z";
			const tickAfterSnooze = engine.runTick();
			expect(tickAfterSnooze.queuedCount).toBe(1);
			expect(tickAfterSnooze.queuedDispatches[0]!.snoozeCount).toBe(1);
			expect(tickAfterSnooze.queuedDispatches[0]!.escalationStep).toBe(0);
			await engine.drain();

			// Ack silences epoch 0 while preserving alert_deliveries history
			const acked = must(engine.ackAlert({ taskId: "t-crit" }));
			expect(acked.ackedStates).toHaveLength(1);
			expect(acked.ackedStates[0]!.ackedAt).toBe(nowIso);
			expect(loadAlertDeliveries(db)).toHaveLength(3);

			nowIso = "2026-03-10T12:00:00.000Z";
			expect(engine.runTick().queuedCount).toBe(0);

			// Complete and reopen t-crit -> alertEpoch bumps to 1 -> fires again!
			must(app.transitionTask({ taskId: "t-crit", targetStatus: "Done" }));
			const reopened = must(app.transitionTask({ taskId: "t-crit", targetStatus: "Active" }));
			expect(reopened.status === "applied" && reopened.task.alertEpoch).toBe(1);

			const tickReopen = engine.runTick();
			expect(tickReopen.queuedCount).toBe(1);
			expect(tickReopen.queuedDispatches[0]!.alertEpoch).toBe(1);
			await engine.drain();

			// Turning off vacationMode allows Nudge task in activeAreaId to fire regardless of local hour
			must(app.updateSettings({ vacationMode: false }));
			must(engine.ackAlert({ taskId: "t-crit" }));
			nowIso = "2026-03-10T23:30:00.000Z";
			const tickNudge = engine.runTick();
			expect(tickNudge.queuedCount).toBe(1);
			expect(tickNudge.queuedDispatches[0]!.taskId).toBe("t-nudge");
			await engine.drain();
		} finally {
			db.close();
		}
	});

	it("guards overlapping ticks and bounds delivery queue concurrency", async () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "engine-concurrency.db"));
		try {
			const nowIso = "2026-03-10T12:00:00.000Z";
			const clockProvider = (): ClockContext =>
				createClockContext(must(parseIsoUtc(nowIso)), UTC);

			const app = new GtdAppService({ db, clockProvider });
			for (let i = 0; i < 5; i += 1) {
				must(
					app.captureInboxTask({
						id: `t-conc-${i}`,
						title: `Conc ${i}`,
						alertLevel: "Critical",
						hardDeadline: { kind: "instant", utc: "2026-03-10T10:00:00.000Z", originTz: "UTC" },
					}),
				);
				must(app.transitionTask({ taskId: `t-conc-${i}`, targetStatus: "Active" }));
			}

			let active = 0;
			let maxObservedActive = 0;
			const releases: Array<() => void> = [];
			const channel: AlertChannel = {
				name: "slow-mock",
				send: () =>
					new Promise<AlertChannelResult>((resolve) => {
						active += 1;
						if (active > maxObservedActive) {
							maxObservedActive = active;
						}
						releases.push(() => {
							active -= 1;
							resolve({
								ok: true,
								exitCode: 0,
								stdout: "",
								stderr: "",
								errorMessage: null,
							});
						});
					}),
			};

			const engine = new AlertEngine({
				db,
				channel,
				clockProvider,
				deliveryConcurrency: 2,
			});

			const t1 = engine.runTick();
			expect(t1.queuedCount).toBe(5);

			// Second tick while all 5 are still pending must queue 0 duplicates
			const t2 = engine.runTick();
			expect(t2.queuedCount).toBe(0);

			// Bounded concurrency <= 2
			expect(maxObservedActive).toBeLessThanOrEqual(2);
			expect(engine.getStatus().activeDeliveries).toBe(2);
			expect(engine.getStatus().pendingQueueSize).toBe(3);

			// Release workers until drained
			while (releases.length > 0 || engine.getStatus().activeDeliveries > 0) {
				const fn = releases.shift();
				if (fn !== undefined) {
					fn();
				}
				await new Promise((r) => setTimeout(r, 5));
			}
			await engine.drain();

			expect(maxObservedActive).toBe(2);
			expect(loadAlertDeliveries(db).every((d) => d.deliveryStatus === "sent")).toBe(true);
		} finally {
			db.close();
		}
	});

	it("invalidates projection cache immediately on both GtdAppService writes and raw SQL updates without version bump", async () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "engine-invalidation.db"));
		try {
			const nowIso = "2026-03-10T10:00:00.000Z";
			const clockProvider = (): ClockContext =>
				createClockContext(must(parseIsoUtc(nowIso)), UTC);

			const app = new GtdAppService({ db, clockProvider });
			must(app.captureInboxTask({ id: "t-inv", title: "Initially future" }));
			must(
				app.triageTask({
					taskId: "t-inv",
					targetStatus: "Active",
					alertLevel: "Critical",
					hardDeadline: { kind: "instant", utc: "2026-03-10T12:00:00.000Z", originTz: "UTC" },
				}),
			);

			const channel = new FakeAlertChannel();
			const engine = new AlertEngine({ db, channel, clockProvider });

			// Warm cache with quiet tick
			expect(engine.runTick().queuedCount).toBe(0);

			// Raw SQL update WITHOUT bumping version or updated_at must STILL invalidate cache
			db.prepare("UPDATE tasks SET hard_deadline_json = ? WHERE id = ?").run(
				JSON.stringify({ kind: "instant", utc: "2026-03-10T09:59:00.000Z", originTz: "UTC" }),
				"t-inv",
			);

			const tickAfterRawSql = engine.runTick();
			expect(tickAfterRawSql.queuedCount).toBe(1);
			await engine.drain();
			expect(channel.sent).toHaveLength(1);
		} finally {
			db.close();
		}
	});

	it("defaults new settings to Silent and fires Nudge alerts at 03:00 and 23:30 without quiet-hours suppression", async () => {
		const dir = makeTempDir();
		const db = openDatabase(path.join(dir, "engine-no-quiet-hours.db"));
		try {
			let nowIso = "2026-03-10T03:00:00.000Z";
			const clockProvider = (): ClockContext =>
				createClockContext(must(parseIsoUtc(nowIso)), UTC);

			const app = new GtdAppService({ db, clockProvider });
			expect(app.getSettings().defaultAlertLevel).toBe("Silent");

			const defaultCap = must(
				app.captureInboxTask({ id: "t-silent-default", title: "Silent by default", scheduled: "2026-03-10" }),
			);
			expect(defaultCap.task.alertLevel).toBe("Silent");
			must(app.transitionTask({ taskId: "t-silent-default", targetStatus: "Active" }));

			must(
				app.captureInboxTask({
					id: "t-nudge-0300",
					title: "Early morning nudge",
					alertLevel: "Nudge",
					scheduled: "2026-03-10",
				}),
			);
			must(app.transitionTask({ taskId: "t-nudge-0300", targetStatus: "Active" }));

			const channel = new FakeAlertChannel();
			const engine = new AlertEngine({ db, channel, clockProvider });

			const tick0300 = engine.runTick();
			expect(tick0300.queuedCount).toBe(1);
			expect(tick0300.queuedDispatches[0]!.taskId).toBe("t-nudge-0300");
			await engine.drain();

			must(
				app.captureInboxTask({
					id: "t-nudge-2330",
					title: "Late night nudge",
					alertLevel: "Nudge",
					scheduled: "2026-03-10",
				}),
			);
			must(app.transitionTask({ taskId: "t-nudge-2330", targetStatus: "Active" }));

			nowIso = "2026-03-10T23:30:00.000Z";
			const tick2330 = engine.runTick();
			expect(tick2330.queuedCount).toBe(1);
			expect(tick2330.queuedDispatches[0]!.taskId).toBe("t-nudge-2330");
			await engine.drain();
		} finally {
			db.close();
		}
	});
});

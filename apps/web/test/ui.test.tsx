// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_USER_SETTINGS,
	createEmptySnapshot,
	type DomainSnapshot,
	type ReviewWindow,
	type TodayWindow,
} from "@gtd/domain";
import { App } from "../src/App.js";
import { buildActiveAlertEntries } from "../src/alerts-view.js";
import {
	TaskConflictError,
	type AlertsOverview,
	type CaptureTaskPayload,
	type ResolveConflictPayload,
	type TriageTaskPayload,
	type UpdateSettingsPayload,
} from "../src/api.js";
import { TEST_DATE, TEST_NOW_UTC, createStubApi, makeTask, tid } from "./fixtures.js";

afterEach(() => {
	cleanup();
});

describe("Quick Capture hotkeys & submission", () => {
	it("opens via c outside inputs, ignores c inside inputs, opens via Ctrl+K inside inputs, and submits with zero required metadata", async () => {
		const capturedPayloads: CaptureTaskPayload[] = [];
		const inboxSearchSnapshot: DomainSnapshot = {
			...createEmptySnapshot(DEFAULT_USER_SETTINGS),
			tasks: [makeTask({ id: tid("inb-1"), title: "Existing inbox", lifecycle: { status: "Inbox" } })],
		};

		const api = createStubApi({
			getSnapshot: async () => inboxSearchSnapshot,
			captureTask: async (payload) => {
				capturedPayloads.push(payload);
				return {
					task: makeTask({
						id: tid("cap-1"),
						title: payload.title,
						lifecycle: { status: "Inbox" },
					}),
				};
			},
		});

		render(<App api={api} initialTab="inbox" pollAlertsMs={0} />);

		await waitFor(() => {
			expect(screen.getByTestId("inbox-view")).toBeInTheDocument();
		});

		const searchInput = screen.getByLabelText("Filter inbox tasks");
		searchInput.focus();

		// Pressing 'c' inside an input must NOT open Quick Capture
		fireEvent.keyDown(searchInput, { key: "c" });
		expect(screen.queryByTestId("quick-capture-modal")).not.toBeInTheDocument();

		// Pressing Ctrl+K inside an input MUST open Quick Capture
		fireEvent.keyDown(searchInput, { key: "k", ctrlKey: true });
		expect(await screen.findByTestId("quick-capture-modal")).toBeInTheDocument();

		// Esc closes the modal
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.queryByTestId("quick-capture-modal")).not.toBeInTheDocument();

		// Pressing 'c' outside editable elements opens Quick Capture and submits title only
		fireEvent.keyDown(document.body, { key: "c" });
		const titleInput = await screen.findByTestId("quick-capture-title");
		fireEvent.change(titleInput, { target: { value: "Buy printer paper" } });
		fireEvent.submit(titleInput.closest("form")!);

		await waitFor(() => {
			expect(capturedPayloads).toHaveLength(1);
		});
		expect(capturedPayloads[0]).toEqual({ title: "Buy printer paper" });
		await waitFor(() => {
			expect(screen.queryByTestId("quick-capture-modal")).not.toBeInTheDocument();
		});
	});
});

describe("Inbox batch triage form", () => {
	it("validates Waiting requires waitingOn and submits batch triage with expectedVersion", async () => {
		const triageCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const t1 = makeTask({
			id: tid("inb-a"),
			title: "Draft proposal",
			lifecycle: { status: "Inbox" },
			version: 2,
		});
		const t2 = makeTask({
			id: tid("inb-b"),
			title: "Schedule dentist",
			lifecycle: { status: "Inbox" },
			version: 3,
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(DEFAULT_USER_SETTINGS),
				tasks: [t1, t2],
			}),
			triageTask: async (id, payload) => {
				triageCalls.push({ id, payload });
				return { status: "applied", task: t1, changedTasks: [t1] };
			},
		});

		render(<App api={api} initialTab="inbox" pollAlertsMs={0} />);
		await waitFor(() => {
			expect(screen.getByTestId("inbox-item-inb-a")).toBeInTheDocument();
		});

		// Select both tasks
		fireEvent.click(screen.getByLabelText("Select Draft proposal"));
		fireEvent.click(screen.getByLabelText("Select Schedule dentist"));

		const batchForm = screen.getByTestId("inbox-batch-form");
		fireEvent.change(within(batchForm).getByLabelText("Target Status"), {
			target: { value: "Waiting" },
		});

		// Empty waitingOn is rejected client-side without calling API
		fireEvent.submit(batchForm);
		expect(await within(batchForm).findByRole("alert")).toHaveTextContent(/waitingOn|Waiting On/i);
		expect(triageCalls).toHaveLength(0);

		// Fill waitingOn and submit
		fireEvent.change(within(batchForm).getByLabelText("Waiting On *"), {
			target: { value: "Alice" },
		});
		fireEvent.submit(batchForm);

		await waitFor(() => {
			expect(triageCalls).toHaveLength(2);
		});
		expect(triageCalls[0]).toEqual({
			id: "inb-a",
			payload: { expectedVersion: 2, targetStatus: "Waiting", waitingOn: "Alice", followUpAt: null },
		});
		expect(triageCalls[1]).toEqual({
			id: "inb-b",
			payload: { expectedVersion: 3, targetStatus: "Waiting", waitingOn: "Alice", followUpAt: null },
		});
	});
});

describe("Today soft WIP warning", () => {
	it("hides warning banner when wipExceeded is false and displays it when wipExceeded is true", async () => {
		const task1 = makeTask({
			id: tid("today-1"),
			title: "Focus item",
			committedForDate: TEST_DATE,
		});

		const withinCap: TodayWindow = {
			localDate: TEST_DATE,
			activeAreaId: null,
			items: [
				{
					task: task1,
					availability: "Ready",
					effectiveAreaId: null,
					matchesActiveArea: true,
					isAdvanceCommitment: false,
				},
			],
			scheduledDueItems: [],
			overdueTriageItems: [],
			wipCount: 1,
			wipCap: 5,
			wipExceeded: false,
		};

		const apiOk = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(DEFAULT_USER_SETTINGS),
				tasks: [task1],
			}),
			getTodayWindow: async () => withinCap,
		});

		const { unmount } = render(<App api={apiOk} initialTab="today" pollAlertsMs={0} />);
		await waitFor(() => {
			expect(screen.getByTestId("wip-meter")).toHaveTextContent("1 / 5");
		});
		expect(screen.queryByTestId("wip-warning-banner")).not.toBeInTheDocument();
		unmount();

		const exceeded: TodayWindow = {
			...withinCap,
			wipCount: 6,
			wipCap: 5,
			wipExceeded: true,
		};
		const apiWarn = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(DEFAULT_USER_SETTINGS),
				tasks: [task1],
			}),
			getTodayWindow: async () => exceeded,
		});

		render(<App api={apiWarn} initialTab="today" pollAlertsMs={0} />);
		const banner = await screen.findByTestId("wip-warning-banner");
		expect(banner).toHaveTextContent("Soft WIP cap exceeded (6 / 5)");
	});
});

describe("Review DependencyBroken & ResolveConflict", () => {
	it("displays DependencyBroken tasks and resolves conflicts via keep_original, overwrite_original, and merge", async () => {
		const resolveCalls: Array<{ originalId: string; payload: ResolveConflictPayload }> = [];

		const brokenUpstream = makeTask({
			id: tid("up-dropped"),
			title: "Cancelled prerequisite",
			lifecycle: { status: "Dropped", droppedAt: TEST_NOW_UTC, dropReason: "cancelled" },
		});
		const brokenDownstream = makeTask({
			id: tid("down-broken"),
			title: "Blocked report",
			lifecycle: { status: "Active" },
		});
		const originalTask = makeTask({
			id: tid("orig-1"),
			title: "Quarterly tax filing",
			notes: "Original note",
			priority: "P2",
			version: 4,
		});
		const conflictTask = makeTask({
			id: tid("conf-1"),
			title: "Quarterly tax filing (updated offline)",
			notes: "Incoming note",
			priority: "P1",
			conflictOf: tid("orig-1"),
			version: 1,
		});

		const review: ReviewWindow = {
			localDate: TEST_DATE,
			stalledProjects: [],
			waitingOnlyProjects: [],
			dependencyBrokenTasks: [brokenDownstream],
			blockedBySomedayTasks: [],
			agingInProgressTasks: [],
			agingWaitingTasks: [],
			dueSomedayTasks: [],
			unresolvedConflicts: [conflictTask],
			inboxCount: 2,
		};

		const snapshot: DomainSnapshot = {
			...createEmptySnapshot(DEFAULT_USER_SETTINGS),
			tasks: [brokenUpstream, brokenDownstream, originalTask, conflictTask],
			dependencies: [{ upstreamTaskId: brokenUpstream.id, downstreamTaskId: brokenDownstream.id }],
		};

		const api = createStubApi({
			getSnapshot: async () => snapshot,
			getReviewWindow: async () => review,
			resolveConflict: async (originalId, payload) => {
				resolveCalls.push({ originalId, payload });
				return { originalTask, conflictTask };
			},
		});

		render(<App api={api} initialTab="review" pollAlertsMs={0} />);

		// DependencyBroken card renders with broken upstream info
		const brokenCard = await screen.findByTestId("broken-task-down-broken");
		expect(brokenCard).toHaveTextContent("Blocked report");
		expect(brokenCard).toHaveTextContent("DependencyBroken");
		expect(brokenCard).toHaveTextContent("Cancelled prerequisite");

		// Conflict card renders side-by-side comparison
		const conflictCard = screen.getByTestId("conflict-item-conf-1");
		expect(conflictCard).toHaveTextContent("Quarterly tax filing");
		expect(conflictCard).toHaveTextContent("Quarterly tax filing (updated offline)");

		// 1) Keep Original
		fireEvent.click(within(conflictCard).getByRole("button", { name: "Keep Original" }));
		await waitFor(() => expect(resolveCalls).toHaveLength(1));
		expect(resolveCalls[0]).toEqual({
			originalId: "orig-1",
			payload: {
				conflictTaskId: "conf-1",
				resolution: "keep_original",
				expectedOriginalVersion: 4,
			},
		});

		// 2) Overwrite Original
		fireEvent.click(within(conflictCard).getByRole("button", { name: "Overwrite Original" }));
		await waitFor(() => expect(resolveCalls).toHaveLength(2));
		expect(resolveCalls[1]?.payload.resolution).toBe("overwrite_original");

		// 3) Merge with edited title
		fireEvent.click(within(conflictCard).getByRole("button", { name: "Merge" }));
		const mergeForm = await screen.findByTestId("conflict-merge-form-conf-1");
		const mergedTitle = within(mergeForm).getByLabelText("Merged Title");
		fireEvent.change(mergedTitle, { target: { value: "Merged tax filing title" } });
		fireEvent.submit(mergeForm);

		await waitFor(() => expect(resolveCalls).toHaveLength(3));
		expect(resolveCalls[2]).toEqual({
			originalId: "orig-1",
			payload: {
				conflictTaskId: "conf-1",
				resolution: "merge",
				expectedOriginalVersion: 4,
				mergedFields: expect.objectContaining({
					title: "Merged tax filing title",
				}),
			},
		});
	});
});

describe("Settings threshold validation", () => {
	it("rejects invalid HH:MM and negative integers before calling API, and submits valid updates", async () => {
		const updateSettingsSpy = vi.fn(async (_payload: UpdateSettingsPayload) => ({
			settings: DEFAULT_USER_SETTINGS,
		}));

		const api = createStubApi({
			updateSettings: updateSettingsSpy,
		});

		render(<App api={api} initialTab="settings" pollAlertsMs={0} />);
		const form = await screen.findByTestId("settings-form");

		// Set invalid HH:MM and negative WIP cap
		fireEvent.change(within(form).getByLabelText("Today WIP Cap"), {
			target: { value: "-3" },
		});
		fireEvent.change(within(form).getByLabelText("Nudge Window Start (HH:MM)"), {
			target: { value: "25:99" },
		});
		fireEvent.change(within(form).getByLabelText("Alert Tick Interval (ms, min 100)"), {
			target: { value: "50" },
		});

		fireEvent.submit(form);

		expect(await screen.findByTestId("settings-error-todayWipCap")).toHaveTextContent(">= 1");
		expect(screen.getByTestId("settings-error-nudgeWindowStart")).toHaveTextContent("HH:MM");
		expect(screen.getByTestId("settings-error-alertTickIntervalMs")).toHaveTextContent(">= 100");
		expect(updateSettingsSpy).not.toHaveBeenCalled();

		// Fix inputs and submit valid values
		fireEvent.change(within(form).getByLabelText("Today WIP Cap"), { target: { value: "7" } });
		fireEvent.change(within(form).getByLabelText("Nudge Window Start (HH:MM)"), {
			target: { value: "08:30" },
		});
		fireEvent.change(within(form).getByLabelText("Alert Tick Interval (ms, min 100)"), {
			target: { value: "5000" },
		});
		fireEvent.submit(form);

		await waitFor(() => {
			expect(updateSettingsSpy).toHaveBeenCalledTimes(1);
		});
		expect(updateSettingsSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				todayWipCap: 7,
				nudgeWindowStart: "08:30",
				alertTickIntervalMs: 5000,
			}),
		);
	});
});

describe("Tab hotkeys, alert strip persistence, and 409 conflict banner", () => {
	it("switches tabs on 1..6 outside inputs, keeps unacked sent alerts visible until acked, and navigates to Review on 409 conflict", async () => {
		const critTask = makeTask({
			id: tid("crit-1"),
			title: "Pay invoice",
			alertLevel: "Critical",
			alertEpoch: 0,
			committedForDate: TEST_DATE,
		});
		const ackCalls: unknown[] = [];

		const alertsOverview: AlertsOverview = {
			nowUtc: TEST_NOW_UTC,
			states: [
				{
					taskId: critTask.id,
					triggerKind: "HardDeadline",
					alertEpoch: 0,
					anchorKey: "instant:2026-04-10T14:00:00.000Z",
					ackedAt: null,
					snoozedUntil: null,
					snoozeCount: 0,
				},
			],
			deliveries: [
				{
					taskId: critTask.id,
					triggerKind: "HardDeadline",
					alertEpoch: 0,
					anchorKey: "instant:2026-04-10T14:00:00.000Z",
					snoozeCount: 0,
					escalationStep: 0,
					deliveryStatus: "sent",
					attemptCount: 1,
					sentAt: TEST_NOW_UTC,
					lastError: null,
				},
			],
			activeDispatches: [],
		};

		const snapshot: DomainSnapshot = {
			...createEmptySnapshot(DEFAULT_USER_SETTINGS),
			tasks: [critTask],
		};

		// Pure alert helper keeps sent-but-unacked alert visible, and hides once ackedAt is set
		expect(buildActiveAlertEntries(alertsOverview, snapshot)).toHaveLength(1);
		expect(
			buildActiveAlertEntries(
				{
					...alertsOverview,
					states: [{ ...alertsOverview.states[0]!, ackedAt: TEST_NOW_UTC }],
				},
				snapshot,
			),
		).toHaveLength(0);

		const api = createStubApi({
			getSnapshot: async () => snapshot,
			getAlerts: async () => alertsOverview,
			ackAlert: async (payload) => {
				ackCalls.push(payload);
				return {};
			},
			transitionTask: async () => {
				throw new TaskConflictError({
					status: "conflict",
					conflictId: tid("conf-auto"),
					conflictTask: { ...critTask, id: tid("conf-auto"), conflictOf: critTask.id },
					originalTask: { ...critTask, version: 2 },
					originalVersion: 2,
					expectedVersion: 1,
				});
			},
		});

		render(<App api={api} initialTab="today" pollAlertsMs={0} />);

		// Unacked alert is visible in strip and Ack triggers ackAlert
		const ackBtn = await screen.findByTestId("ack-alert-crit-1");
		fireEvent.click(ackBtn);
		await waitFor(() => expect(ackCalls).toHaveLength(1));

		// Tab hotkeys 1..6 switch tabs
		fireEvent.keyDown(document.body, { key: "3" });
		expect(await screen.findByTestId("lookahead-view")).toBeInTheDocument();

		fireEvent.keyDown(document.body, { key: "5" });
		expect(await screen.findByTestId("projects-view")).toBeInTheDocument();

		// Triggering 409 TaskConflictError opens conflict banner, and clicking Resolve in Review opens Review
		const doneBtn = within(screen.getByTestId("explorer-task-crit-1")).getByRole("button", {
			name: "Done",
		});
		fireEvent.click(doneBtn);
		const conflictBanner = await screen.findByTestId("conflict-recorded-banner");
		fireEvent.click(within(conflictBanner).getByRole("button", { name: "Resolve in Review" }));
		expect(await screen.findByTestId("review-view")).toBeInTheDocument();
	});
});


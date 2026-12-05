// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_USER_SETTINGS,
	createEmptySnapshot,
	parseIanaTimeZone,
	parseIsoUtc,
	parsePlainDate,
	type DomainSnapshot,
	type LookaheadWindow,
	type PlainDate,
	type ReviewWindow,
	type TodayWindow,
	type UserSettings,
} from "@gtd/domain";
import { App } from "../src/App.js";
import { buildActiveAlertEntries } from "../src/alerts-view.js";
import {
	TaskConflictError,
	type AlertsOverview,
	type CaptureTaskPayload,
	type ResolveConflictPayload,
	type TransitionTaskPayload,
	type TriageTaskPayload,
	type UpdateProjectPayload,
	type UpdateSettingsPayload,
} from "../src/api.js";
import { DatePicker } from "../src/components/DatePicker.js";
import { DateTimePicker } from "../src/components/DateTimePicker.js";
import { QuickCaptureModal } from "../src/components/QuickCaptureModal.js";
import { TimeZoneSelect } from "../src/components/TimeZoneSelect.js";
import {
	I18nProvider,
	LANG_STORAGE_KEY,
	en,
	formatDateTime,
	formatLocalDate,
	formatPriorityLabel,
	zh,
} from "../src/i18n.js";
import { TEST_DATE, TEST_NOW_UTC, TEST_TZ, createStubApi, makeProject, makeTask, pid, tid } from "./fixtures.js";

const TEST_SETTINGS: UserSettings = {
	...DEFAULT_USER_SETTINGS,
	defaultAlertLevel: "Silent",
};

afterEach(() => {
	cleanup();
	localStorage.clear();
});

describe("i18n dictionary parity and date formatting", () => {
	it("keeps zh and en translation keys strictly identical and never leaks Chinese date units in en mode", () => {
		function collectKeyPaths(obj: unknown, prefix = ""): string[] {
			if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
				return [prefix];
			}
			const keys = Object.keys(obj).sort();
			const out: string[] = [];
			for (const k of keys) {
				const path = prefix ? `${prefix}.${k}` : k;
				const val = (obj as Record<string, unknown>)[k];
				if (typeof val === "object" && val !== null && !Array.isArray(val)) {
					out.push(...collectKeyPaths(val, path));
				} else {
					out.push(path);
				}
			}
			return out;
		}

		expect(collectKeyPaths(zh)).toEqual(collectKeyPaths(en));

		const plainRes = parsePlainDate("2026-12-05");
		const isoRes = parseIsoUtc("2026-12-05T09:30:00.000Z");
		const tzRes = parseIanaTimeZone("Asia/Shanghai");
		expect(plainRes.ok && isoRes.ok && tzRes.ok).toBe(true);
		if (!plainRes.ok || !isoRes.ok || !tzRes.ok) return;

		const zhDate = formatLocalDate(plainRes.value, "zh");
		const enDate = formatLocalDate(plainRes.value, "en");
		expect(zhDate).toBe("2026年12月5日");
		expect(enDate).toBe("Dec 5, 2026");
		expect(enDate).not.toMatch(/[年月日]/);

		const zhDt = formatDateTime(isoRes.value, tzRes.value, "zh");
		const enDt = formatDateTime(isoRes.value, tzRes.value, "en");
		expect(zhDt).toContain("2026年12月5日");
		expect(enDt).toContain("Dec 5, 2026");
		expect(enDt).not.toMatch(/[年月日]/);

		// Plain priority labels never expose P1/P2/P3
		expect(formatPriorityLabel("P1", "zh")).toBe("重要");
		expect(formatPriorityLabel("P2", "zh")).toBe("普通");
		expect(formatPriorityLabel("P3", "zh")).toBe("不急");
		expect(formatPriorityLabel("P1", "en")).toBe("High");
		expect(formatPriorityLabel("P2", "en")).toBe("Normal");
		expect(formatPriorityLabel("P3", "en")).toBe("Low");
	});
});

describe("DatePicker, DateTimePicker, and TimeZoneSelect", () => {
	it("formats DatePicker per locale without <input type='date'> and updates via calendar day click", () => {
		const onChange = vi.fn();
		const { container, unmount } = render(
			<I18nProvider initialLanguage="zh">
				<DatePicker value={TEST_DATE} referenceDate={TEST_DATE} onChange={onChange} testId="dp-test" />
			</I18nProvider>,
		);

		expect(container.querySelector('input[type="date"]')).toBeNull();
		const trigger = within(screen.getByTestId("dp-test")).getByRole("button");
		expect(trigger).toHaveTextContent("2026年4月10日");

		fireEvent.click(trigger);
		const day15 = container.querySelector('button[data-date="2026-04-15"]');
		expect(day15).not.toBeNull();
		fireEvent.click(day15!);
		expect(onChange).toHaveBeenCalledWith("2026-04-15");
		unmount();

		render(
			<I18nProvider initialLanguage="en">
				<DatePicker value={TEST_DATE} referenceDate={TEST_DATE} onChange={onChange} testId="dp-test" />
			</I18nProvider>,
		);
		const enTrigger = within(screen.getByTestId("dp-test")).getByRole("button");
		expect(enTrigger).toHaveTextContent("Apr 10, 2026");
		expect(enTrigger.textContent).not.toMatch(/[年月日]/);

		fireEvent.click(enTrigger);
		fireEvent.click(screen.getByRole("button", { name: "Tomorrow" }));
		expect(onChange).toHaveBeenCalledWith("2026-04-11");

		fireEvent.click(enTrigger);
		fireEvent.click(screen.getByRole("button", { name: "Next Mon" }));
		expect(onChange).toHaveBeenCalledWith("2026-04-13");

		fireEvent.click(enTrigger);
		fireEvent.click(screen.getByRole("button", { name: "+1w" }));
		expect(onChange).toHaveBeenCalledWith("2026-04-17");

		fireEvent.click(enTrigger);
		fireEvent.click(screen.getByRole("button", { name: "Clear" }));
		expect(onChange).toHaveBeenCalledWith("");
	});

	it("DateTimePicker resolves selected date and 15-minute slot into IsoUtc in target tz", () => {
		const onChange = vi.fn();
		render(
			<I18nProvider initialLanguage="en">
				<DateTimePicker
					value=""
					tz={TEST_TZ}
					referenceDate={TEST_DATE}
					onChange={onChange}
					testId="dtp-test"
				/>
			</I18nProvider>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Tomorrow 9:00" }));
		// 2026-04-11 09:00 EDT (UTC-4) -> 2026-04-11T13:00:00.000Z
		expect(onChange).toHaveBeenCalledWith("2026-04-11T13:00:00.000Z");
	});

	it("TimeZoneSelect rejects invalid/unlisted free-text input and only emits valid IANA zones", () => {
		const onChange = vi.fn();
		render(
			<I18nProvider initialLanguage="en">
				<TimeZoneSelect value={TEST_TZ} onChange={onChange} testId="tz-test" />
			</I18nProvider>,
		);

		const trigger = within(screen.getByTestId("tz-test")).getByRole("button");
		fireEvent.click(trigger);

		const searchInput = screen.getByRole("combobox");
		fireEvent.change(searchInput, { target: { value: "Mars/Olympus" } });
		expect(screen.getByRole("status")).toHaveTextContent("No matching time zone");
		fireEvent.keyDown(searchInput, { key: "Enter" });
		expect(onChange).not.toHaveBeenCalled();

		fireEvent.change(searchInput, { target: { value: "Asia/Shanghai" } });
		const option = screen.getByRole("option", { name: "Asia/Shanghai" });
		fireEvent.click(option);
		expect(onChange).toHaveBeenCalledWith("Asia/Shanghai");
	});
});

describe("Quick Capture hotkeys, defaults, & submission", () => {
	it("defaults alertLevel to Silent, opens via c and Ctrl+K, and submits with zero required metadata", async () => {
		const capturedPayloads: CaptureTaskPayload[] = [];
		const inboxSearchSnapshot: DomainSnapshot = {
			...createEmptySnapshot(TEST_SETTINGS),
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

		const searchInput = screen.getByLabelText(zh.inbox.searchLabel);
		searchInput.focus();

		// Pressing 'c' inside an input must NOT open Quick Capture
		fireEvent.keyDown(searchInput, { key: "c" });
		expect(screen.queryByTestId("quick-capture-modal")).not.toBeInTheDocument();

		// Pressing Ctrl+K inside an input MUST open Quick Capture
		fireEvent.keyDown(searchInput, { key: "k", ctrlKey: true });
		const modal = await screen.findByTestId("quick-capture-modal");
		expect(modal).toBeInTheDocument();

		// Expand optional details: verify default alertLevel is Silent and no P1/P2/P3 or timebox/committed date inputs exist
		fireEvent.click(within(modal).getByTestId("qc-toggle-details"));
		expect((within(modal).getByLabelText(zh.quickCapture.alertLevel) as HTMLSelectElement).value).toBe("Silent");
		expect(modal.querySelector('input[type="date"]')).toBeNull();
		expect(within(modal).queryByLabelText(/Estimated|Timebox|预估|时间盒/i)).toBeNull();
		expect(within(modal).getByLabelText(zh.quickCapture.priority)).not.toHaveTextContent(/P1|P2|P3/);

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

	it("QuickCaptureModal standalone defaults alertLevel to Silent even without props", () => {
		render(
			<I18nProvider initialLanguage="zh">
				<QuickCaptureModal
					open={true}
					defaultTz={TEST_TZ}
					projects={[]}
					areas={[]}
					onClose={() => {}}
					onSubmit={async () => {}}
				/>
			</I18nProvider>,
		);
		fireEvent.click(screen.getByTestId("qc-toggle-details"));
		expect((screen.getByLabelText(zh.quickCapture.alertLevel) as HTMLSelectElement).value).toBe("Silent");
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
				...createEmptySnapshot(TEST_SETTINGS),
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

		fireEvent.click(screen.getByLabelText(zh.inbox.selectItemAria("Draft proposal")));
		fireEvent.click(screen.getByLabelText(zh.inbox.selectItemAria("Schedule dentist")));

		const batchForm = screen.getByTestId("inbox-batch-form");
		fireEvent.change(within(batchForm).getByLabelText(zh.inbox.targetStatus), {
			target: { value: "Waiting" },
		});

		// Empty waitingOn is rejected client-side without calling API
		fireEvent.submit(batchForm);
		expect(await within(batchForm).findByRole("alert")).toHaveTextContent(/INV-02/);
		expect(triageCalls).toHaveLength(0);

		// Fill waitingOn and submit
		fireEvent.change(within(batchForm).getByLabelText(zh.inbox.waitingOnRequired), {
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

describe("Today soft WIP warning & Today toggle button", () => {
	it("hides warning banner when wipExceeded is false, displays it when true, and uses POST /commit vs PATCH null for Today toggle", async () => {
		const commitCalls: Array<{ id: string; expectedVersion: number | undefined }> = [];
		const patchCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];

		const task1 = makeTask({
			id: tid("today-1"),
			title: "Focus item",
			committedForDate: TEST_DATE,
			version: 3,
		});
		const task2 = makeTask({
			id: tid("sched-1"),
			title: "Scheduled item",
			scheduled: TEST_DATE,
			committedForDate: null,
			version: 5,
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
			scheduledDueItems: [
				{
					task: task2,
					effectiveAreaId: null,
					matchesActiveArea: true,
					isPastDue: false,
				},
			],
			overdueTriageItems: [],
			wipCount: 1,
			wipCap: 5,
			wipExceeded: false,
		};

		const apiOk = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				tasks: [task1, task2],
			}),
			getTodayWindow: async () => withinCap,
			commitForToday: async (id, payload) => {
				commitCalls.push({ id, expectedVersion: payload.expectedVersion });
				return { status: "applied", task: task2, changedTasks: [task2] };
			},
			updateTask: async (id, payload) => {
				patchCalls.push({ id, payload });
				return { status: "applied", task: task1, changedTasks: [task1] };
			},
		});

		const { unmount } = render(<App api={apiOk} initialTab="today" pollAlertsMs={0} />);
		await waitFor(() => {
			expect(screen.getByTestId("wip-meter")).toHaveTextContent("1 / 5");
		});
		expect(screen.queryByTestId("wip-warning-banner")).not.toBeInTheDocument();
		// Extend Timebox must be gone
		expect(screen.queryByRole("button", { name: /Extend Timebox/i })).toBeNull();

		// Remove from Today -> PATCH /tasks/:id with { committedForDate: null, expectedVersion }
		fireEvent.click(screen.getByTestId("today-toggle-today-1"));
		await waitFor(() => expect(patchCalls).toHaveLength(1));
		expect(patchCalls[0]).toEqual({
			id: "today-1",
			payload: { committedForDate: null, expectedVersion: 3 },
		});

		// Add to Today -> POST /tasks/:id/commit with { expectedVersion }
		fireEvent.click(screen.getByTestId("today-toggle-sched-1"));
		await waitFor(() => expect(commitCalls).toHaveLength(1));
		expect(commitCalls[0]).toEqual({ id: "sched-1", expectedVersion: 5 });
		unmount();

		const exceeded: TodayWindow = {
			...withinCap,
			wipCount: 6,
			wipCap: 5,
			wipExceeded: true,
		};
		const apiWarn = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				tasks: [task1],
			}),
			getTodayWindow: async () => exceeded,
		});

		render(<App api={apiWarn} initialTab="today" pollAlertsMs={0} />);
		const banner = await screen.findByTestId("wip-warning-banner");
		expect(banner).toHaveTextContent("6 / 5");
	});
});

describe("TaskEditor & Project editing across views", () => {
	it("opens TaskEditor from Today, Lookahead, and Projects & DAG and saves PATCH /tasks/:id with expectedVersion", async () => {
		const updateCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const updateProjectCalls: Array<{ id: string; payload: UpdateProjectPayload }> = [];

		const proj1 = makeProject({ id: pid("proj-1"), title: "Alpha Project", version: 2 });
		const task1 = makeTask({
			id: tid("task-edit-1"),
			title: "Editable task",
			notes: "Initial note",
			projectId: proj1.id,
			scheduled: TEST_DATE,
			committedForDate: TEST_DATE,
			version: 7,
		});

		const todayWindow: TodayWindow = {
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

		const lookaheadWindow: LookaheadWindow = {
			localDate: TEST_DATE,
			horizonEndDate: TEST_DATE,
			warningLeadItems: [],
			scheduledItems: [{ task: task1, scheduled: TEST_DATE, isPastDue: false }],
			hardDeadlineItems: [],
			waitingFollowUpItems: [],
			projectBuffers: [],
		};

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				projects: [proj1],
				tasks: [task1],
			}),
			getTodayWindow: async () => todayWindow,
			getLookaheadWindow: async () => lookaheadWindow,
			updateTask: async (id, payload) => {
				updateCalls.push({ id, payload });
				return { status: "applied", task: { ...task1, version: task1.version + 1 }, changedTasks: [task1] };
			},
			updateProject: async (id, payload) => {
				updateProjectCalls.push({ id, payload });
				return { project: { ...proj1, version: proj1.version + 1 } };
			},
		});

		render(<App api={api} initialTab="today" pollAlertsMs={0} />);

		// Open from Today
		fireEvent.click(await screen.findByTestId("edit-task-task-edit-1"));
		const editor = await screen.findByTestId("task-editor-modal");
		fireEvent.change(within(editor).getByLabelText(zh.taskEditor.titleLabel), {
			target: { value: "Edited from Today" },
		});
		fireEvent.submit(within(editor).getByTestId("task-editor-form"));
		await waitFor(() => expect(updateCalls).toHaveLength(1));
		expect(updateCalls[0]?.id).toBe("task-edit-1");
		expect(updateCalls[0]?.payload.expectedVersion).toBe(7);
		expect(updateCalls[0]?.payload.title).toBe("Edited from Today");

		// Close modal
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.queryByTestId("task-editor-modal")).not.toBeInTheDocument();

		// Open from Lookahead
		fireEvent.keyDown(document.body, { key: "3" });
		expect(await screen.findByTestId("lookahead-view")).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("edit-task-task-edit-1"));
		expect(await screen.findByTestId("task-editor-modal")).toBeInTheDocument();
		fireEvent.keyDown(window, { key: "Escape" });

		// Open from Projects & DAG + Edit Project via PATCH /projects/:id
		fireEvent.keyDown(document.body, { key: "5" });
		expect(await screen.findByTestId("projects-view")).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("edit-task-task-edit-1"));
		expect(await screen.findByTestId("task-editor-modal")).toBeInTheDocument();
		fireEvent.keyDown(window, { key: "Escape" });

		fireEvent.click(screen.getByTestId("edit-project-proj-1"));
		const projEditor = await screen.findByTestId("project-editor-proj-1");
		fireEvent.change(within(projEditor).getByLabelText(zh.projects.projectTitle), {
			target: { value: "Alpha Project Updated" },
		});
		fireEvent.submit(projEditor);
		await waitFor(() => expect(updateProjectCalls).toHaveLength(1));
		expect(updateProjectCalls[0]).toEqual({
			id: "proj-1",
			payload: expect.objectContaining({
				expectedVersion: 2,
				title: "Alpha Project Updated",
			}),
		});
	});

	it("opens TaskEditor from Inbox and Review and supports Today toggle, status transitions, and soft delete", async () => {
		const commitCalls: Array<{ id: string; expectedVersion: number | undefined }> = [];
		const patchCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const transitionCalls: Array<{ id: string; payload: TransitionTaskPayload }> = [];
		const deleteCalls: Array<{ id: string; expectedVersion: number | undefined }> = [];

		const inboxTask = makeTask({
			id: tid("inb-edit-1"),
			title: "Inbox editable",
			lifecycle: { status: "Inbox" },
			version: 2,
		});
		const reviewTask = makeTask({
			id: tid("rev-edit-1"),
			title: "Review editable",
			lifecycle: { status: "Active" },
			committedForDate: TEST_DATE,
			version: 4,
		});

		const reviewWindow: ReviewWindow = {
			localDate: TEST_DATE,
			stalledProjects: [],
			waitingOnlyProjects: [],
			dependencyBrokenTasks: [reviewTask],
			blockedBySomedayTasks: [],
			agingInProgressTasks: [],
			agingWaitingTasks: [],
			dueSomedayTasks: [],
			unresolvedConflicts: [],
			inboxCount: 1,
		};

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				tasks: [inboxTask, reviewTask],
			}),
			getReviewWindow: async () => reviewWindow,
			commitForToday: async (id, payload) => {
				commitCalls.push({ id, expectedVersion: payload.expectedVersion });
				return { status: "applied", task: reviewTask, changedTasks: [reviewTask] };
			},
			updateTask: async (id, payload) => {
				patchCalls.push({ id, payload });
				return { status: "applied", task: reviewTask, changedTasks: [reviewTask] };
			},
			transitionTask: async (id, payload) => {
				transitionCalls.push({ id, payload });
				return { status: "applied", task: inboxTask, changedTasks: [inboxTask] };
			},
			softDeleteTask: async (id, payload) => {
				deleteCalls.push({ id, expectedVersion: payload?.expectedVersion });
				return { status: "applied", task: inboxTask, changedTasks: [inboxTask] };
			},
		});

		render(<App api={api} initialTab="inbox" pollAlertsMs={0} />);

		// Open from Inbox, transition to Waiting via DateTimePicker, and soft-delete
		fireEvent.click(await screen.findByTestId("edit-task-inb-edit-1"));
		const editor = await screen.findByTestId("task-editor-modal");
		fireEvent.change(within(editor).getByLabelText(zh.taskEditor.transitionTo), {
			target: { value: "Waiting" },
		});
		fireEvent.change(within(editor).getByLabelText(`${zh.taskEditor.waitingOnLabel} *`), {
			target: { value: "Bob" },
		});
		fireEvent.click(within(editor).getByRole("button", { name: zh.dateTimePicker.tomorrowNine }));
		fireEvent.submit(within(editor).getByTestId("task-editor-transition-form"));
		await waitFor(() => expect(transitionCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "inb-edit-1",
			payload: {
				targetStatus: "Waiting",
				expectedVersion: 2,
				waitingOn: "Bob",
				followUpAt: "2026-04-11T13:00:00.000Z",
			},
		});

		fireEvent.click(within(editor).getByRole("button", { name: zh.taskEditor.deleteTask }));
		fireEvent.click(within(editor).getByTestId("task-editor-confirm-delete"));
		await waitFor(() => expect(deleteCalls).toHaveLength(1));
		expect(deleteCalls[0]).toEqual({ id: "inb-edit-1", expectedVersion: 2 });
		await waitFor(() => expect(screen.queryByTestId("task-editor-modal")).not.toBeInTheDocument());

		// Open from Review and click Remove from Today (PATCH committedForDate: null)
		fireEvent.keyDown(document.body, { key: "4" });
		expect(await screen.findByTestId("review-view")).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("edit-task-rev-edit-1"));
		const revEditor = await screen.findByTestId("task-editor-modal");
		fireEvent.click(within(revEditor).getByTestId("task-editor-remove-today"));
		await waitFor(() => expect(patchCalls).toHaveLength(1));
		expect(patchCalls[0]).toEqual({
			id: "rev-edit-1",
			payload: { committedForDate: null, expectedVersion: 4 },
		});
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
			...createEmptySnapshot(TEST_SETTINGS),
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

		const brokenCard = await screen.findByTestId("broken-task-down-broken");
		expect(brokenCard).toHaveTextContent("Blocked report");
		expect(brokenCard).toHaveTextContent(zh.availability.DependencyBroken);
		expect(brokenCard).toHaveTextContent("Cancelled prerequisite");

		const conflictCard = screen.getByTestId("conflict-item-conf-1");
		expect(conflictCard).toHaveTextContent("Quarterly tax filing");
		expect(conflictCard).toHaveTextContent("Quarterly tax filing (updated offline)");
		// Priority plain labels shown instead of P1/P2
		expect(conflictCard).toHaveTextContent(zh.priority.P1);
		expect(conflictCard).toHaveTextContent(zh.priority.P2);

		// 1) Keep Original
		fireEvent.click(within(conflictCard).getByRole("button", { name: zh.review.keepOriginal }));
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
		fireEvent.click(within(conflictCard).getByRole("button", { name: zh.review.overwriteOriginal }));
		await waitFor(() => expect(resolveCalls).toHaveLength(2));
		expect(resolveCalls[1]?.payload.resolution).toBe("overwrite_original");

		// 3) Merge with edited title
		fireEvent.click(within(conflictCard).getByRole("button", { name: zh.review.merge }));
		const mergeForm = await screen.findByTestId("conflict-merge-form-conf-1");
		const mergedTitle = within(mergeForm).getByLabelText(zh.review.mergedTitle);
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

describe("Settings hides nudge window, switches language, and validates thresholds", () => {
	it("hides nudge window inputs, switches zh <-> en cleanly, and validates positive integers", async () => {
		const updateSettingsSpy = vi.fn(async (_payload: UpdateSettingsPayload) => ({
			settings: TEST_SETTINGS,
		}));

		const api = createStubApi({
			updateSettings: updateSettingsSpy,
		});

		render(<App api={api} initialTab="settings" pollAlertsMs={0} />);
		const form = await screen.findByTestId("settings-form");

		// Nudge window inputs must NOT exist
		expect(screen.queryByLabelText(/nudge window/i)).toBeNull();
		expect(screen.queryByTestId("settings-error-nudgeWindowStart")).toBeNull();
		expect(screen.queryByTestId("settings-error-nudgeWindowEnd")).toBeNull();

		// Switch language to English via Settings switcher
		fireEvent.click(screen.getByTestId("lang-btn-en"));
		expect(localStorage.getItem(LANG_STORAGE_KEY)).toBe("en");
		expect(within(form).getByLabelText(en.settings.todayWipCap)).toBeInTheDocument();

		// Set negative WIP cap and below-min tick interval
		fireEvent.change(within(form).getByLabelText(en.settings.todayWipCap), {
			target: { value: "-3" },
		});
		fireEvent.change(within(form).getByLabelText(en.settings.alertTickIntervalMs), {
			target: { value: "50" },
		});

		fireEvent.submit(form);

		expect(await screen.findByTestId("settings-error-todayWipCap")).toHaveTextContent(">= 1");
		expect(screen.getByTestId("settings-error-alertTickIntervalMs")).toHaveTextContent(">= 100");
		expect(updateSettingsSpy).not.toHaveBeenCalled();

		// Fix inputs and submit valid values
		fireEvent.change(within(form).getByLabelText(en.settings.todayWipCap), { target: { value: "7" } });
		fireEvent.change(within(form).getByLabelText(en.settings.alertTickIntervalMs), {
			target: { value: "5000" },
		});
		fireEvent.submit(form);

		await waitFor(() => {
			expect(updateSettingsSpy).toHaveBeenCalledTimes(1);
		});
		expect(updateSettingsSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				todayWipCap: 7,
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
			...createEmptySnapshot(TEST_SETTINGS),
			tasks: [critTask],
		};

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

		const ackBtn = await screen.findByTestId("ack-alert-crit-1");
		fireEvent.click(ackBtn);
		await waitFor(() => expect(ackCalls).toHaveLength(1));

		fireEvent.keyDown(document.body, { key: "3" });
		expect(await screen.findByTestId("lookahead-view")).toBeInTheDocument();

		fireEvent.keyDown(document.body, { key: "5" });
		expect(await screen.findByTestId("projects-view")).toBeInTheDocument();

		const doneBtn = within(screen.getByTestId("explorer-task-crit-1")).getByRole("button", {
			name: zh.projects.done,
		});
		fireEvent.click(doneBtn);
		const conflictBanner = await screen.findByTestId("conflict-recorded-banner");
		fireEvent.click(within(conflictBanner).getByRole("button", { name: zh.alerts.resolveInReview }));
		expect(await screen.findByTestId("review-view")).toBeInTheDocument();
	});
});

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
	type Area,
	type DomainSnapshot,
	type LookaheadWindow,
	type ReviewWindow,
	type TodayWindow,
	type UserSettings,
} from "@gtd/domain";
import { App } from "../src/App.js";
import { buildActiveAlertEntries } from "../src/alerts-view.js";
import {
	TaskConflictError,
	type AlertsOverview,
	type BatchOverdueTriagePayloadItem,
	type CaptureTaskPayload,
	type ResolveConflictPayload,
	type TransitionProjectPayload,
	type TransitionTaskPayload,
	type TriageTaskPayload,
	type UpdateProjectPayload,
	type UpdateSettingsPayload,
} from "../src/api.js";
import {
	DEFAULT_AREA_ID,
	DEFAULT_BEIJING_TZ,
	DEFAULT_WAITING_ON,
	FIXED_AREAS,
	ensureFixedAreas,
	getAreaLabel,
} from "../src/areas.js";
import { DatePicker } from "../src/components/DatePicker.js";
import { DateTimePicker } from "../src/components/DateTimePicker.js";
import { DeadlineEditor } from "../src/components/DeadlineEditor.js";
import { QuickCaptureModal } from "../src/components/QuickCaptureModal.js";
import {
	I18nProvider,
	LANG_STORAGE_KEY,
	en,
	formatDateTime,
	formatDeadline,
	formatLocalDate,
	formatUtcLocalized,
	zh,
} from "../src/i18n.js";
import { createEmptyDeadlineDraft } from "../src/validation.js";
import { TEST_DATE, TEST_NOW_UTC, TEST_TZ, aid, createStubApi, makeProject, makeTask, pid, tid } from "./fixtures.js";

const TEST_SETTINGS: UserSettings = {
	...DEFAULT_USER_SETTINGS,
	defaultAlertLevel: "Silent",
};

const FIXED_AREA_ENTITIES: readonly Area[] = FIXED_AREAS.map((fa) => ({
	id: fa.id,
	name: fa.zh,
	description: "",
	version: 1,
	conflictOf: null,
	deletedAt: null,
	createdAt: TEST_NOW_UTC,
	updatedAt: TEST_NOW_UTC,
}));

afterEach(() => {
	cleanup();
	localStorage.clear();
});

describe("i18n dictionary parity, date formatting, and timezone hiding", () => {
	it("keeps zh and en translation keys strictly identical and hides timezone strings from formatted dates", () => {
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

		const clock = { nowUtc: isoRes.value, tz: TEST_TZ, localDate: plainRes.value };
		const formattedDl = formatDeadline(
			{ kind: "instant", utc: isoRes.value, originTz: TEST_TZ },
			clock,
			"en",
		);
		expect(formattedDl).not.toMatch(/America\/New_York|Asia\/Shanghai|UTC/);
		expect(formattedDl).toContain("17:30");

		const formattedUtc = formatUtcLocalized(isoRes.value, TEST_TZ, "zh");
		expect(formattedUtc).not.toMatch(/America\/New_York|Asia\/Shanghai|UTC/);
		expect(formattedUtc).toContain("17:30");
	});
});

describe("DatePicker, DateTimePicker, and DeadlineEditor", () => {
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
	});

	it("DateTimePicker resolves selected date and 15-minute slot into IsoUtc in target tz", () => {
		const onChange = vi.fn();
		render(
			<I18nProvider initialLanguage="en">
				<DateTimePicker
					value=""
					tz={DEFAULT_BEIJING_TZ}
					referenceDate={TEST_DATE}
					onChange={onChange}
					testId="dtp-test"
				/>
			</I18nProvider>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Tomorrow 9:00" }));
		// 2026-04-11 09:00 Asia/Shanghai (UTC+8) -> 2026-04-11T01:00:00.000Z
		expect(onChange).toHaveBeenCalledWith("2026-04-11T01:00:00.000Z");
	});

	it("DeadlineEditor hides TimeZoneSelect and defaults timezone to Asia/Shanghai", () => {
		const onChange = vi.fn();
		const draft = { ...createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ), kind: "instant" as const };
		const { container } = render(
			<I18nProvider initialLanguage="zh">
				<DeadlineEditor idPrefix="dl-test" value={draft} referenceDate={TEST_DATE} onChange={onChange} />
			</I18nProvider>,
		);

		expect(container.querySelector("#dl-test-tz")).toBeNull();
		expect(screen.queryByRole("button", { name: zh.deadline.tzAria })).toBeNull();
		expect(screen.queryByRole("button", { name: zh.deadline.originTzAria })).toBeNull();
		expect(container.textContent).not.toContain("Asia/Shanghai");
		fireEvent.click(screen.getByRole("button", { name: zh.dateTimePicker.tomorrowNine }));
		expect(onChange).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "instant",
				utc: "2026-04-11T01:00:00.000Z",
				tz: DEFAULT_BEIJING_TZ,
			}),
		);
	});
});

describe("Fixed Areas & ensureFixedAreas", () => {
	it("seeds missing fixed areas cleanly and provides localized labels", async () => {
		expect(FIXED_AREAS.map((a) => a.id)).toEqual([
			"area-life",
			"area-work",
			"area-study",
			"area-other",
		]);
		expect(DEFAULT_AREA_ID).toBe("area-other");
		expect(getAreaLabel("area-life", "zh")).toBe("生活");
		expect(getAreaLabel("area-life", "en")).toBe("Life");

		const createdCalls: Array<{ id?: string | undefined; name: string }> = [];
		const api = createStubApi({
			createArea: async (payload) => {
				createdCalls.push(payload);
				if (payload.id === "area-life") {
					throw new Error("409 Conflict");
				}
				return { area: FIXED_AREA_ENTITIES[1]! };
			},
		});

		const created = await ensureFixedAreas(api, [FIXED_AREA_ENTITIES[0]!]);
		expect(created).toBe(true);
		expect(createdCalls).toEqual([
			{ id: "area-work", name: "工作" },
			{ id: "area-study", name: "学习" },
			{ id: "area-other", name: "其他" },
		]);

		const noneCreated = await ensureFixedAreas(api, FIXED_AREA_ENTITIES);
		expect(noneCreated).toBe(false);
	});
});

describe("Quick Capture hotkeys, defaults, & simplified metadata", () => {
	it("defaults areaId to area-other and alertLevel to Silent, hides project/priority/tags/deferUntil/today/tz", async () => {
		const capturedPayloads: CaptureTaskPayload[] = [];
		const inboxSearchSnapshot: DomainSnapshot = {
			...createEmptySnapshot(TEST_SETTINGS),
			areas: [...FIXED_AREA_ENTITIES],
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

		// Expand optional details: verify defaults and removed controls
		fireEvent.click(within(modal).getByTestId("qc-toggle-details"));
		expect((within(modal).getByLabelText(zh.quickCapture.alertLevel) as HTMLSelectElement).value).toBe("Silent");
		expect((within(modal).getByTestId("qc-area-area-other") as HTMLInputElement).checked).toBe(true);
		expect(within(modal).getByTestId("qc-area-area-life")).toBeInTheDocument();
		expect(within(modal).getByTestId("qc-area-area-work")).toBeInTheDocument();
		expect(within(modal).getByTestId("qc-area-area-study")).toBeInTheDocument();
		expect(modal.querySelector('input[type="date"]')).toBeNull();
		expect(within(modal).queryByLabelText(zh.quickCapture.project)).toBeNull();
		expect(within(modal).queryByLabelText(zh.quickCapture.priority)).toBeNull();
		expect(within(modal).queryByLabelText(zh.quickCapture.tags)).toBeNull();
		expect(within(modal).queryByLabelText(zh.quickCapture.deferUntil)).toBeNull();
		expect(within(modal).queryByTestId("qc-today-toggle")).toBeNull();

		// Esc closes the modal
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.queryByTestId("quick-capture-modal")).not.toBeInTheDocument();

		// Pressing 'c' outside editable elements opens Quick Capture and submits title with default area-other
		fireEvent.keyDown(document.body, { key: "c" });
		const titleInput = await screen.findByTestId("quick-capture-title");
		fireEvent.change(titleInput, { target: { value: "Buy printer paper" } });
		fireEvent.submit(titleInput.closest("form")!);

		await waitFor(() => {
			expect(capturedPayloads).toHaveLength(1);
		});
		expect(capturedPayloads[0]).toEqual({ title: "Buy printer paper", areaId: "area-other" });
		await waitFor(() => {
			expect(screen.queryByTestId("quick-capture-modal")).not.toBeInTheDocument();
		});
	});

	it("QuickCaptureModal standalone defaults alertLevel to Silent and areaId to area-other", () => {
		render(
			<I18nProvider initialLanguage="zh">
				<QuickCaptureModal open={true} onClose={() => {}} onSubmit={async () => {}} />
			</I18nProvider>,
		);
		fireEvent.click(screen.getByTestId("qc-toggle-details"));
		expect((screen.getByLabelText(zh.quickCapture.alertLevel) as HTMLSelectElement).value).toBe("Silent");
		expect((screen.getByTestId("qc-area-area-other") as HTMLInputElement).checked).toBe(true);
	});
});

describe("InboxView simplifications", () => {
	it("hides batch triage, inline triage button, and edit button; opens TaskEditor on bar click and toggles star on right", async () => {
		const updateCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const triageCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const t1 = makeTask({
			id: tid("inb-a"),
			title: "Draft proposal",
			lifecycle: { status: "Inbox" },
			priority: "P2",
			areaId: aid("area-work"),
			version: 2,
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				tasks: [t1],
			}),
			updateTask: async (id, payload) => {
				updateCalls.push({ id, payload });
				return { status: "applied", task: { ...t1, priority: "P1", version: 3 }, changedTasks: [t1] };
			},
			triageTask: async (id, payload) => {
				triageCalls.push({ id, payload });
				return { status: "applied", task: t1, changedTasks: [t1] };
			},
		});

		render(<App api={api} initialTab="inbox" pollAlertsMs={0} />);
		const card = await screen.findByTestId("inbox-item-inb-a");

		// Removed UI elements
		expect(screen.queryByTestId("inbox-batch-form")).toBeNull();
		expect(screen.queryByRole("button", { name: zh.inbox.triageBtn })).toBeNull();
		expect(screen.queryByTestId("edit-task-inb-a")).toBeNull();
		expect(card).toHaveTextContent("工作");
		expect(card).not.toHaveTextContent(/重要|普通|不急|P1|P2|P3/);

		// Clicking star toggles P1 without opening TaskEditor
		const starBtn = screen.getByTestId("priority-star-inb-a");
		expect(starBtn).toHaveTextContent("☆");
		fireEvent.click(starBtn);
		await waitFor(() => expect(updateCalls).toHaveLength(1));
		expect(updateCalls[0]).toEqual({
			id: "inb-a",
			payload: { priority: "P1", expectedVersion: 2 },
		});
		expect(screen.queryByTestId("task-editor-modal")).toBeNull();

		// Clicking Inbox card bar opens TaskEditor
		fireEvent.click(card);
		expect(await screen.findByTestId("task-editor-modal")).toBeInTheDocument();
		fireEvent.keyDown(window, { key: "Escape" });

		// Quick Send to Active button works
		fireEvent.click(within(card).getByRole("button", { name: zh.inbox.sendToActive }));
		await waitFor(() => expect(triageCalls).toHaveLength(1));
		expect(triageCalls[0]).toEqual({
			id: "inb-a",
			payload: { expectedVersion: 2, targetStatus: "Active" },
		});
	});
});

describe("TodayView soft WIP, Today toggle, star priority, clickable bars, and hidden waitingOn/defer", () => {
	it("supports Today toggle, toggles star priority, hides tags/defer/waitingOn inputs, and auto-sends waitingOn='外部'", async () => {
		const commitCalls: Array<{ id: string; expectedVersion: number | undefined }> = [];
		const patchCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const transitionCalls: Array<{ id: string; payload: TransitionTaskPayload }> = [];
		const batchOverdueCalls: Array<readonly BatchOverdueTriagePayloadItem[]> = [];

		const task1 = makeTask({
			id: tid("today-1"),
			title: "Focus item",
			committedForDate: TEST_DATE,
			priority: "P2",
			version: 3,
		});
		const task2 = makeTask({
			id: tid("sched-1"),
			title: "Scheduled item",
			scheduled: TEST_DATE,
			committedForDate: null,
			priority: "P1",
			version: 5,
		});
		const overdueTask = makeTask({
			id: tid("overdue-1"),
			title: "Overdue item",
			committedForDate: TEST_DATE,
			version: 2,
		});

		const withinCap: TodayWindow = {
			localDate: TEST_DATE,
			activeAreaId: null,
			items: [
				{
					task: task1,
					availability: "Ready",
					effectiveAreaId: aid("area-work"),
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
			overdueTriageItems: [
				{
					task: overdueTask,
					effectiveAreaId: null,
					committedForDate: TEST_DATE,
					daysOverdue: 2,
				},
			],
			wipCount: 1,
			wipCap: 5,
			wipExceeded: false,
		};

		const apiOk = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				tasks: [task1, task2, overdueTask],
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
			transitionTask: async (id, payload) => {
				transitionCalls.push({ id, payload });
				return { status: "applied", task: task1, changedTasks: [task1] };
			},
			batchOverdueTriage: async (items) => {
				batchOverdueCalls.push(items);
				return { changedTasks: [] };
			},
		});

		const { unmount } = render(<App api={apiOk} initialTab="today" pollAlertsMs={0} />);
		await waitFor(() => {
			expect(screen.getByTestId("wip-meter")).toHaveTextContent("1 / 5");
		});

		// Removed elements
		expect(screen.queryByTestId("wip-warning-banner")).not.toBeInTheDocument();
		expect(screen.queryByTestId("edit-task-today-1")).toBeNull();
		expect(screen.queryByRole("group", { name: zh.today.tagFilterAria })).toBeNull();
		expect(screen.getByTestId("today-view")).not.toHaveTextContent(/America\/New_York|Asia\/Shanghai|普通|重要|不急/);

		// Overdue action select has no 'defer' option
		const overdueActionSelect = screen.getByLabelText(zh.today.actionLabel) as HTMLSelectElement;
		expect([...overdueActionSelect.options].map((o) => o.value)).not.toContain("defer");

		// Batch overdue Wait hides waitingOn input and sends waitingOn: "外部"
		fireEvent.change(overdueActionSelect, { target: { value: "wait" } });
		expect(screen.queryByLabelText(zh.today.waitingOnRequired)).toBeNull();
		fireEvent.click(screen.getByLabelText(zh.today.selectOverdueAria("Overdue item")));
		fireEvent.submit(screen.getByTestId("overdue-triage-form"));
		await waitFor(() => expect(batchOverdueCalls).toHaveLength(1));
		expect(batchOverdueCalls[0]?.[0]?.action).toEqual({
			kind: "wait",
			waitingOn: DEFAULT_WAITING_ON,
			followUpAt: null,
		});

		// Star toggle on Today item
		const star1 = screen.getByTestId("priority-star-today-1");
		const star2 = screen.getByTestId("priority-star-sched-1");
		expect(star1).toHaveTextContent("☆");
		expect(star2).toHaveTextContent("★");
		fireEvent.click(star1);
		await waitFor(() => expect(patchCalls).toHaveLength(1));
		expect(patchCalls[0]).toEqual({
			id: "today-1",
			payload: { priority: "P1", expectedVersion: 3 },
		});

		// Inline Wait prompt hides waitingOn input and auto-sends waitingOn: "外部"
		const todayCard = screen.getByTestId("today-item-today-1");
		fireEvent.click(within(todayCard).getByRole("button", { name: zh.today.wait }));
		expect(within(todayCard).queryByLabelText(zh.today.waitingOnAria)).toBeNull();
		fireEvent.click(within(todayCard).getByRole("button", { name: zh.common.confirm }));
		await waitFor(() => expect(transitionCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "today-1",
			payload: {
				targetStatus: "Waiting",
				expectedVersion: 3,
				waitingOn: DEFAULT_WAITING_ON,
				followUpAt: null,
			},
		});

		// Today toggles
		fireEvent.click(screen.getByTestId("today-toggle-today-1"));
		await waitFor(() => expect(patchCalls).toHaveLength(2));
		expect(patchCalls[1]).toEqual({
			id: "today-1",
			payload: { committedForDate: null, expectedVersion: 3 },
		});

		fireEvent.click(screen.getByTestId("today-toggle-sched-1"));
		await waitFor(() => expect(commitCalls).toHaveLength(1));
		expect(commitCalls[0]).toEqual({ id: "sched-1", expectedVersion: 5 });
		unmount();

		const exceeded: TodayWindow = { ...withinCap, wipCount: 6, wipCap: 5, wipExceeded: true };
		const apiWarn = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				tasks: [task1],
			}),
			getTodayWindow: async () => exceeded,
		});
		render(<App api={apiWarn} initialTab="today" pollAlertsMs={0} />);
		expect(await screen.findByTestId("wip-warning-banner")).toHaveTextContent("6 / 5");
	});
});

describe("TaskEditor, ProjectEditor, and terminal read-only guards across views", () => {
	it("opens TaskEditor on bar click, derives/disables Area on project tasks, and disables edits on terminal tasks", async () => {
		const updateCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const transitionCalls: Array<{ id: string; payload: TransitionTaskPayload }> = [];
		const deleteCalls: Array<{ id: string; expectedVersion: number | undefined }> = [];

		const proj1 = makeProject({
			id: pid("proj-1"),
			title: "Alpha Project",
			areaId: aid("area-work"),
			version: 2,
		});
		const task1 = makeTask({
			id: tid("task-edit-1"),
			title: "Project task",
			notes: "Initial note",
			projectId: proj1.id,
			scheduled: TEST_DATE,
			committedForDate: TEST_DATE,
			version: 7,
		});
		const doneTask = makeTask({
			id: tid("task-done-1"),
			title: "Finished task",
			lifecycle: { status: "Done", completedAt: TEST_NOW_UTC },
			scheduled: TEST_DATE,
			version: 4,
		});

		const todayWindow: TodayWindow = {
			localDate: TEST_DATE,
			activeAreaId: null,
			items: [
				{
					task: task1,
					availability: "Ready",
					effectiveAreaId: aid("area-work"),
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
			scheduledItems: [
				{ task: task1, scheduled: TEST_DATE, isPastDue: false },
				{ task: doneTask, scheduled: TEST_DATE, isPastDue: false },
			],
			hardDeadlineItems: [],
			waitingFollowUpItems: [],
			projectBuffers: [],
		};

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [proj1],
				tasks: [task1, doneTask],
			}),
			getTodayWindow: async () => todayWindow,
			getLookaheadWindow: async () => lookaheadWindow,
			updateTask: async (id, payload) => {
				updateCalls.push({ id, payload });
				return { status: "applied", task: { ...task1, version: task1.version + 1 }, changedTasks: [task1] };
			},
			transitionTask: async (id, payload) => {
				transitionCalls.push({ id, payload });
				return { status: "applied", task: task1, changedTasks: [task1] };
			},
			softDeleteTask: async (id, payload) => {
				deleteCalls.push({ id, expectedVersion: payload?.expectedVersion });
				return { status: "applied", task: task1, changedTasks: [task1] };
			},
		});

		render(<App api={api} initialTab="today" pollAlertsMs={0} />);

		// Open TaskEditor by clicking Today task bar (no Edit button exists)
		expect(screen.queryByTestId("edit-task-task-edit-1")).toBeNull();
		fireEvent.click(await screen.findByTestId("today-item-task-edit-1"));

		const editor = await screen.findByTestId("task-editor-modal");
		// Removed controls in TaskEditor
		expect(within(editor).queryByTestId("task-editor-add-today")).toBeNull();
		expect(within(editor).queryByTestId("task-editor-remove-today")).toBeNull();
		expect(within(editor).queryByLabelText(zh.taskEditor.projectLabel)).toBeNull();
		expect(within(editor).queryByLabelText(zh.taskEditor.priorityLabel)).toBeNull();
		expect(within(editor).queryByLabelText(zh.taskEditor.tagsLabel)).toBeNull();
		expect(within(editor).queryByLabelText(zh.taskEditor.deferUntilLabel)).toBeNull();

		// Area is derived from proj1 (area-work) and disabled on project-bound tasks
		const workRadio = within(editor).getByTestId("te-area-area-work") as HTMLInputElement;
		expect(workRadio.checked).toBe(true);
		expect(workRadio.disabled).toBe(true);
		expect(editor).toHaveTextContent(zh.taskEditor.derivedFromProject("Alpha Project"));

		fireEvent.change(within(editor).getByLabelText(zh.taskEditor.titleLabel), {
			target: { value: "Edited from Today" },
		});
		fireEvent.submit(within(editor).getByTestId("task-editor-form"));
		await waitFor(() => expect(updateCalls).toHaveLength(1));
		expect(updateCalls[0]).toEqual({
			id: "task-edit-1",
			payload: expect.objectContaining({
				expectedVersion: 7,
				title: "Edited from Today",
			}),
		});
		expect(updateCalls[0]?.payload.areaId).toBeUndefined();

		// Transitioning to Waiting hides waitingOn input and sends waitingOn: "外部"
		fireEvent.change(within(editor).getByLabelText(zh.taskEditor.transitionTo), {
			target: { value: "Waiting" },
		});
		expect(within(editor).queryByLabelText(`${zh.taskEditor.waitingOnLabel} *`)).toBeNull();
		fireEvent.click(within(editor).getByRole("button", { name: zh.dateTimePicker.tomorrowNine }));
		fireEvent.submit(within(editor).getByTestId("task-editor-transition-form"));
		await waitFor(() => expect(transitionCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "task-edit-1",
			payload: {
				targetStatus: "Waiting",
				expectedVersion: 7,
				waitingOn: DEFAULT_WAITING_ON,
				followUpAt: "2026-04-11T01:00:00.000Z",
			},
		});

		// Soft delete
		fireEvent.click(within(editor).getByRole("button", { name: zh.taskEditor.deleteTask }));
		fireEvent.click(within(editor).getByTestId("task-editor-confirm-delete"));
		await waitFor(() => expect(deleteCalls).toHaveLength(1));
		expect(deleteCalls[0]).toEqual({ id: "task-edit-1", expectedVersion: 7 });
		await waitFor(() => expect(screen.queryByTestId("task-editor-modal")).not.toBeInTheDocument());

		// Switch to Lookahead and open Done task -> fields must be read-only until reopened
		fireEvent.keyDown(document.body, { key: "3" });
		const schedSection = await screen.findByTestId("lookahead-scheduled-section");
		fireEvent.click(within(schedSection).getByText("Finished task"));
		const doneEditor = await screen.findByTestId("task-editor-modal");
		expect(within(doneEditor).getByTestId("task-editor-readonly-notice")).toBeInTheDocument();
		expect((within(doneEditor).getByLabelText(zh.taskEditor.titleLabel) as HTMLInputElement).disabled).toBe(true);
		expect((within(doneEditor).getByTestId("task-editor-save") as HTMLButtonElement).disabled).toBe(true);
		expect((within(doneEditor).getByTestId("te-area-area-other") as HTMLInputElement).disabled).toBe(true);
	});

	it("opens shared ProjectEditor from Lookahead buffers and Review stalled/waiting projects, and enforces closed project read-only", async () => {
		const updateProjectCalls: Array<{ id: string; payload: UpdateProjectPayload }> = [];
		const transitionProjectCalls: Array<{ id: string; payload: TransitionProjectPayload }> = [];

		const activeProj = makeProject({
			id: pid("proj-act"),
			title: "Active Buffer Project",
			areaId: aid("area-study"),
			hardDeadline: { kind: "date", date: TEST_DATE, tz: DEFAULT_BEIJING_TZ },
			version: 3,
		});
		const closedProj = makeProject({
			id: pid("proj-closed"),
			title: "Completed Stalled Project",
			status: "Completed",
			completedAt: TEST_NOW_UTC,
			areaId: aid("area-life"),
			version: 5,
		});
		const waitingTask = makeTask({
			id: tid("wait-proj-t1"),
			title: "Vendor callback",
			projectId: activeProj.id,
			lifecycle: {
				status: "Waiting",
				waitingOn: DEFAULT_WAITING_ON,
				waitingSince: TEST_NOW_UTC,
				followUpAt: null,
			},
		});

		const lookaheadWindow: LookaheadWindow = {
			localDate: TEST_DATE,
			horizonEndDate: TEST_DATE,
			warningLeadItems: [],
			scheduledItems: [],
			hardDeadlineItems: [],
			waitingFollowUpItems: [],
			projectBuffers: [
				{
					projectId: activeProj.id,
					internalTargetDate: null,
					anchorDeadlineDate: TEST_DATE,
					anchorTz: TEST_TZ,
					referenceDateInAnchorTz: TEST_DATE,
					remainingBufferDays: 5,
					plannedBufferDays: 7,
					isBufferConsumed: false,
					isOverdue: false,
				},
			],
		};

		const reviewWindow: ReviewWindow = {
			localDate: TEST_DATE,
			stalledProjects: [closedProj],
			waitingOnlyProjects: [
				{
					project: activeProj,
					waitingTasks: [waitingTask],
					earliestFollowUpAt: null,
				},
			],
			dependencyBrokenTasks: [],
			blockedBySomedayTasks: [],
			agingInProgressTasks: [],
			agingWaitingTasks: [],
			dueSomedayTasks: [],
			unresolvedConflicts: [],
			inboxCount: 0,
		};

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [activeProj, closedProj],
				tasks: [waitingTask],
			}),
			getLookaheadWindow: async () => lookaheadWindow,
			getReviewWindow: async () => reviewWindow,
			updateProject: async (id, payload) => {
				updateProjectCalls.push({ id, payload });
				return { project: { ...activeProj, version: activeProj.version + 1 } };
			},
			transitionProject: async (id, payload) => {
				transitionProjectCalls.push({ id, payload });
				return { project: { ...closedProj, status: "Active", version: closedProj.version + 1 } };
			},
		});

		render(<App api={api} initialTab="lookahead" pollAlertsMs={0} />);

		// 1) Click Project Buffer in Lookahead -> opens ProjectEditor (no anchorTz badge!)
		const bufferCard = await screen.findByTestId("project-buffer-proj-act");
		expect(bufferCard).not.toHaveTextContent("America/New_York");
		fireEvent.click(bufferCard);

		const projModal = await screen.findByTestId("project-editor-modal");
		expect((within(projModal).getByTestId("pe-area-area-study") as HTMLInputElement).checked).toBe(true);
		fireEvent.change(within(projModal).getByLabelText(zh.projectEditor.titleLabel), {
			target: { value: "Active Buffer Project v2" },
		});
		fireEvent.submit(within(projModal).getByTestId("project-editor-form"));
		await waitFor(() => expect(updateProjectCalls).toHaveLength(1));
		expect(updateProjectCalls[0]).toEqual({
			id: "proj-act",
			payload: expect.objectContaining({
				expectedVersion: 3,
				title: "Active Buffer Project v2",
				areaId: "area-study",
			}),
		});
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.queryByTestId("project-editor-modal")).toBeNull();

		// 2) Switch to Review -> clicking WaitingOnly waiting task opens TaskEditor, clicking project opens ProjectEditor
		fireEvent.keyDown(document.body, { key: "4" });
		const waitingCard = await screen.findByTestId("waiting-project-proj-act");
		fireEvent.click(within(waitingCard).getByText("Vendor callback"));
		expect(await screen.findByTestId("task-editor-modal")).toBeInTheDocument();
		expect(screen.queryByTestId("project-editor-modal")).toBeNull();
		fireEvent.keyDown(window, { key: "Escape" });

		// Clicking Stalled (Completed) project opens ProjectEditor in read-only mode until Reopen clicked
		fireEvent.click(screen.getByTestId("stalled-project-proj-closed"));
		const closedModal = await screen.findByTestId("project-editor-modal");
		expect(within(closedModal).getByTestId("project-editor-readonly-notice")).toBeInTheDocument();
		expect((within(closedModal).getByLabelText(zh.projectEditor.titleLabel) as HTMLInputElement).disabled).toBe(true);
		expect((within(closedModal).getByTestId("project-editor-save") as HTMLButtonElement).disabled).toBe(true);

		fireEvent.click(within(closedModal).getByTestId("project-editor-reopen"));
		await waitFor(() => expect(transitionProjectCalls).toHaveLength(1));
		expect(transitionProjectCalls[0]).toEqual({
			id: "proj-closed",
			payload: { targetStatus: "Active", expectedVersion: 5 },
		});
	});
});

describe("ProjectsDagView master-detail, all project tasks, inline creation, and closed guards", () => {
	it("shows all project tasks regardless of status, creates new project tasks inline, and disables closed projects", async () => {
		const captureCalls: CaptureTaskPayload[] = [];
		const triageCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];

		const activeProj = makeProject({
			id: pid("proj-open"),
			title: "Open Project",
			areaId: aid("area-work"),
		});
		const closedProj = makeProject({
			id: pid("proj-done"),
			title: "Done Project",
			status: "Completed",
			completedAt: TEST_NOW_UTC,
		});
		const activeTask = makeTask({
			id: tid("pt-active"),
			title: "Active child",
			projectId: activeProj.id,
			lifecycle: { status: "Active" },
		});
		const doneTask = makeTask({
			id: tid("pt-done"),
			title: "Done child",
			projectId: activeProj.id,
			lifecycle: { status: "Done", completedAt: TEST_NOW_UTC },
		});
		const closedProjTask = makeTask({
			id: tid("pt-closed-child"),
			title: "Closed proj child",
			projectId: closedProj.id,
			lifecycle: { status: "Done", completedAt: TEST_NOW_UTC },
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [activeProj, closedProj],
				tasks: [activeTask, doneTask, closedProjTask],
				dependencies: [{ upstreamTaskId: closedProjTask.id, downstreamTaskId: activeTask.id }],
			}),
			captureTask: async (payload) => {
				captureCalls.push(payload);
				return {
					task: makeTask({
						id: tid("created-pt"),
						title: payload.title,
						projectId: payload.projectId ?? null,
						lifecycle: { status: "Inbox" },
						version: 1,
					}),
				};
			},
			triageTask: async (id, payload) => {
				triageCalls.push({ id, payload });
				return { status: "applied", task: activeTask, changedTasks: [activeTask] };
			},
		});

		render(<App api={api} initialTab="projects" pollAlertsMs={0} />);

		// Verify no edit-project or edit-task buttons exist
		await screen.findByTestId("projects-view");
		expect(screen.queryByTestId("edit-project-proj-open")).toBeNull();
		expect(screen.queryByTestId("edit-task-pt-active")).toBeNull();

		// Open Project detail shows BOTH Active and Done child tasks
		const detailPanel = screen.getByTestId("project-detail-panel");
		expect(within(detailPanel).getByTestId("project-task-pt-active")).toBeInTheDocument();
		expect(within(detailPanel).getByTestId("project-task-pt-done")).toBeInTheDocument();

		// Empty inline title is rejected
		fireEvent.submit(within(detailPanel).getByTestId("project-new-task-form"));
		expect(within(detailPanel).getByText(zh.projects.newTaskTitleError)).toBeInTheDocument();
		expect(captureCalls).toHaveLength(0);

		// Create new task directly under Open Project
		fireEvent.change(within(detailPanel).getByTestId("project-new-task-input"), {
			target: { value: "Direct project subtask" },
		});
		fireEvent.submit(within(detailPanel).getByTestId("project-new-task-form"));
		await waitFor(() => expect(captureCalls).toHaveLength(1));
		expect(captureCalls[0]).toEqual({ title: "Direct project subtask", projectId: "proj-open" });
		await waitFor(() => expect(triageCalls).toHaveLength(1));
		expect(triageCalls[0]).toEqual({
			id: "created-pt",
			payload: { targetStatus: "Active", expectedVersion: 1 },
		});

		// Clicking selected project summary bar opens ProjectEditor
		fireEvent.click(within(detailPanel).getByTestId("open-project-editor-proj-open"));
		expect(await screen.findByTestId("project-editor-modal")).toBeInTheDocument();
		fireEvent.keyDown(window, { key: "Escape" });

		// Dependency edge touching closed project has Remove button disabled
		const dagSection = screen.getByTestId("dag-section");
		expect((within(dagSection).getByRole("button", { name: zh.projects.remove }) as HTMLButtonElement).disabled).toBe(true);

		// Selecting Done Project disables inline new task creation
		fireEvent.click(screen.getByTestId("project-card-proj-done"));
		expect(within(detailPanel).getByTestId("project-closed-notice")).toBeInTheDocument();
		expect((within(detailPanel).getByTestId("project-new-task-input") as HTMLInputElement).disabled).toBe(true);
		expect((within(detailPanel).getByTestId("project-new-task-submit") as HTMLButtonElement).disabled).toBe(true);
	});
});

describe("Review DependencyBroken & ResolveConflict", () => {
	it("displays DependencyBroken tasks without priority/tags edit controls and resolves conflicts", async () => {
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
			areas: [...FIXED_AREA_ENTITIES],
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
		expect(within(brokenCard).getByTestId("priority-star-down-broken")).toBeInTheDocument();

		const conflictCard = screen.getByTestId("conflict-item-conf-1");
		expect(conflictCard).toHaveTextContent("Quarterly tax filing");
		expect(conflictCard).toHaveTextContent("Quarterly tax filing (updated offline)");
		expect(conflictCard).not.toHaveTextContent(/重要|普通|不急/);

		// 1) Keep Original
		fireEvent.click(within(conflictCard).getByRole("button", { name: zh.review.keepOriginal }));
		await waitFor(() => expect(resolveCalls).toHaveLength(1));
		expect(resolveCalls[0]?.payload.resolution).toBe("keep_original");

		// 2) Overwrite Original
		fireEvent.click(within(conflictCard).getByRole("button", { name: zh.review.overwriteOriginal }));
		await waitFor(() => expect(resolveCalls).toHaveLength(2));
		expect(resolveCalls[1]?.payload.resolution).toBe("overwrite_original");

		// 3) Merge with edited title (priority/tags/deferUntil hidden from UI, preserved in payload)
		fireEvent.click(within(conflictCard).getByRole("button", { name: zh.review.merge }));
		const mergeForm = await screen.findByTestId("conflict-merge-form-conf-1");
		expect(within(mergeForm).queryByLabelText(zh.review.fieldPriority)).toBeNull();
		expect(within(mergeForm).queryByLabelText(zh.review.mergedTags)).toBeNull();
		expect(within(mergeForm).queryByLabelText(zh.review.fieldDeferUntil)).toBeNull();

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
					priority: "P1",
				}),
			},
		});
	});
});

describe("Settings hides area CRUD and nudge window, uses radio focus, switches language, and validates thresholds", () => {
	it("hides create-area-form and nudge window inputs, uses AreaRadioGroup, switches zh <-> en, and validates integers", async () => {
		const updateSettingsSpy = vi.fn(async (_payload: UpdateSettingsPayload) => ({
			settings: TEST_SETTINGS,
		}));

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
			}),
			updateSettings: updateSettingsSpy,
		});

		render(<App api={api} initialTab="settings" pollAlertsMs={0} />);
		const form = await screen.findByTestId("settings-form");

		expect(screen.queryByTestId("create-area-form")).toBeNull();
		expect(screen.queryByLabelText(/nudge window/i)).toBeNull();
		expect(screen.queryByTestId("settings-error-nudgeWindowStart")).toBeNull();
		expect(screen.queryByTestId("settings-error-nudgeWindowEnd")).toBeNull();

		// Fixed Area radio group (All + 4 fixed)
		expect(screen.getByTestId("settings-area-all")).toBeInTheDocument();
		expect(screen.getByTestId("settings-area-area-life")).toBeInTheDocument();
		expect(screen.getByTestId("settings-area-area-work")).toBeInTheDocument();
		expect(screen.getByTestId("settings-area-area-study")).toBeInTheDocument();
		expect(screen.getByTestId("settings-area-area-other")).toBeInTheDocument();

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

		// Fix inputs, choose Work focus radio, and submit
		fireEvent.click(screen.getByTestId("settings-area-area-work"));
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
				activeAreaId: "area-work",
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
			areas: [...FIXED_AREA_ENTITIES],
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

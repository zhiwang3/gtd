// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_USER_SETTINGS,
	buildLookaheadWindow,
	buildTodayWindow,
	createClockContext,
	createEmptySnapshot,
	parseIanaTimeZone,
	parseIsoUtc,
	parsePlainDate,
	type Area,
	type DomainSnapshot,
	type LookaheadWindow,
	type RecurrenceRule,
	type ReviewWindow,
	type TodayWindow,
	type UserSettings,
} from "@gtd/domain";
import { App } from "../src/App.js";
import { buildActiveAlertEntries } from "../src/alerts-view.js";
import {
	ApiError,
	TaskConflictError,
	type AlertsOverview,
	type BatchOverdueTriagePayloadItem,
	type CaptureTaskPayload,
	type ResolveConflictPayload,
	type RestoreTaskPayload,
	type SoftDeleteProjectPayload,
	type TransitionProjectPayload,
	type TransitionTaskPayload,
	type TriageTaskPayload,
	type UpdateProjectPayload,
	type UpdateRecurrencePayload,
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

function rid(raw: string): RecurrenceRule["id"] {
	return raw as RecurrenceRule["id"];
}

function makeRecurrenceRule(
	overrides: Partial<RecurrenceRule> & { readonly id: RecurrenceRule["id"]; readonly title: string },
): RecurrenceRule {
	return {
		notes: "",
		mode: "StrictCalendar",
		anchorField: "scheduled",
		anchorDate: TEST_DATE,
		every: 1,
		unit: "week",
		relativeOffsets: { deferOffsetDays: null, scheduledOffsetDays: null, deadlineOffsetDays: null },
		deadlineSpec: null,
		anchorTz: DEFAULT_BEIJING_TZ,
		projectId: null,
		areaId: aid("area-other"),
		tags: [],
		priority: "P2",
		estimatedMinutes: null,
		timeboxCapMinutes: null,
		warningLeadDays: null,
		alertLevel: "Silent",
		lastOccurrenceIndex: 1,
		active: true,
		version: 1,
		conflictOf: null,
		deletedAt: null,
		createdAt: TEST_NOW_UTC,
		updatedAt: TEST_NOW_UTC,
		...overrides,
	};
}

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
		expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("收集箱");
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

describe("TodayView Round 3: hidden InProgress, Due Today categories, and tailored Overdue Triage", () => {
	it("combines committed items without InProgress section, shows Due Today dueKinds, and dispatches tailored overdue actions", async () => {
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
		const legacyInProgress = makeTask({
			id: tid("today-ip"),
			title: "Legacy active item",
			lifecycle: {
				status: "InProgress",
				stateEnteredAt: TEST_NOW_UTC,
				timeboxBaselineAt: TEST_NOW_UTC,
			},
			committedForDate: TEST_DATE,
			version: 2,
		});
		const committedWaiting = makeTask({
			id: tid("today-wait"),
			title: "Committed waiting item",
			lifecycle: {
				status: "Waiting",
				waitingOn: DEFAULT_WAITING_ON,
				waitingSince: TEST_NOW_UTC,
				followUpAt: null,
			},
			committedForDate: TEST_DATE,
			version: 4,
		});
		const dueSched = makeTask({
			id: tid("sched-1"),
			title: "Scheduled item",
			scheduled: TEST_DATE,
			committedForDate: null,
			priority: "P1",
			version: 5,
		});
		const dueDeadline = makeTask({
			id: tid("due-dl-1"),
			title: "Deadline today item",
			hardDeadline: { kind: "date", date: TEST_DATE, tz: DEFAULT_BEIJING_TZ },
			version: 6,
		});
		const dueFollowUp = makeTask({
			id: tid("due-fu-1"),
			title: "Follow-up today item",
			lifecycle: {
				status: "Waiting",
				waitingOn: DEFAULT_WAITING_ON,
				waitingSince: TEST_NOW_UTC,
				followUpAt: "2026-04-10T15:00:00.000Z" as Task["createdAt"],
			},
			version: 7,
		});
		const overdueSched = makeTask({
			id: tid("overdue-sched"),
			title: "Overdue scheduled item",
			committedForDate: "2026-04-08" as Task["createdAt"],
			version: 2,
		});
		const overdueDl = makeTask({
			id: tid("overdue-dl"),
			title: "Overdue deadline item",
			hardDeadline: { kind: "date", date: "2026-04-08" as PlainDate, tz: DEFAULT_BEIJING_TZ },
			version: 3,
		});
		const overdueFu = makeTask({
			id: tid("overdue-fu"),
			title: "Overdue follow-up item",
			lifecycle: {
				status: "Waiting",
				waitingOn: DEFAULT_WAITING_ON,
				waitingSince: TEST_NOW_UTC,
				followUpAt: "2026-04-08T01:00:00.000Z" as Task["createdAt"],
			},
			version: 4,
		});

		const withinCap: TodayWindow = {
			localDate: TEST_DATE,
			activeAreaId: null,
			items: [
				{
					task: legacyInProgress,
					availability: "Ready",
					effectiveAreaId: aid("area-work"),
					matchesActiveArea: true,
					isAdvanceCommitment: false,
				},
				{
					task: task1,
					availability: "Ready",
					effectiveAreaId: aid("area-work"),
					matchesActiveArea: true,
					isAdvanceCommitment: false,
				},
				{
					task: committedWaiting,
					availability: null,
					effectiveAreaId: aid("area-work"),
					matchesActiveArea: true,
					isAdvanceCommitment: false,
				},
			],
			scheduledDueItems: [
				{
					task: dueSched,
					effectiveAreaId: null,
					matchesActiveArea: true,
					isPastDue: false,
					dueKind: "scheduled",
				},
				{
					task: dueDeadline,
					effectiveAreaId: null,
					matchesActiveArea: true,
					isPastDue: false,
					dueKind: "hardDeadline",
				},
				{
					task: dueFollowUp,
					effectiveAreaId: null,
					matchesActiveArea: true,
					isPastDue: false,
					dueKind: "waitingFollowUp",
				},
			],
			overdueTriageItems: [
				{
					task: overdueSched,
					effectiveAreaId: null,
					committedForDate: "2026-04-08" as PlainDate,
					daysOverdue: 2,
					availability: "Ready",
					overdueKind: "scheduled",
				},
				{
					task: overdueDl,
					effectiveAreaId: null,
					committedForDate: "2026-04-08" as PlainDate,
					daysOverdue: 2,
					availability: "Ready",
					overdueKind: "hardDeadline",
				},
				{
					task: overdueFu,
					effectiveAreaId: null,
					committedForDate: "2026-04-08" as PlainDate,
					daysOverdue: 2,
					availability: null,
					overdueKind: "waitingFollowUp",
				},
			],
			wipCount: 3,
			wipCap: 5,
			wipExceeded: false,
		};

		const apiOk = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				tasks: [
					legacyInProgress,
					task1,
					committedWaiting,
					dueSched,
					dueDeadline,
					dueFollowUp,
					overdueSched,
					overdueDl,
					overdueFu,
				],
			}),
			getTodayWindow: async () => withinCap,
			commitForToday: async (id, payload) => {
				commitCalls.push({ id, expectedVersion: payload.expectedVersion });
				return { status: "applied", task: dueSched, changedTasks: [dueSched] };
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
			expect(screen.getByTestId("wip-meter")).toHaveTextContent("3 / 5");
		});

		// InProgress section, Start/Pause buttons, and dropReason selects are completely removed
		expect(screen.queryByTestId("today-inprogress-section")).toBeNull();
		expect(screen.queryByRole("button", { name: "开始" })).toBeNull();
		expect(screen.queryByRole("button", { name: "暂停" })).toBeNull();
		expect(screen.queryByTestId("edit-task-today-1")).toBeNull();
		expect(screen.queryByRole("group", { name: zh.today.tagFilterAria })).toBeNull();
		expect(screen.getByTestId("today-view")).not.toHaveTextContent(/America\/New_York|Asia\/Shanghai|普通|重要|不急|正在进行|InProgress/);

		// Committed section combines legacy InProgress, Active, and Waiting items
		const committedSection = screen.getByTestId("today-committed-section");
		expect(within(committedSection).getByTestId("today-item-today-ip")).toBeInTheDocument();
		expect(within(committedSection).getByTestId("today-item-today-1")).toBeInTheDocument();
		const committedWaitingRow = within(committedSection).getByTestId("today-item-today-wait");
		expect(committedWaitingRow).toHaveTextContent("等待");
		// Committed Waiting item shows Set Active button and hides Wait button
		expect(within(committedWaitingRow).queryByRole("button", { name: zh.today.wait })).toBeNull();
		fireEvent.click(within(committedWaitingRow).getByTestId("today-activate-today-wait"));
		await waitFor(() => expect(transitionCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "today-wait",
			payload: { targetStatus: "Active", expectedVersion: 4 },
		});

		// Direct Abandon on non-recurring committed task passes dropReason="cancelled" silently without select
		fireEvent.click(within(screen.getByTestId("today-item-today-1")).getByRole("button", { name: zh.today.drop }));
		await waitFor(() => expect(transitionCalls).toHaveLength(2));
		expect(transitionCalls[1]).toEqual({
			id: "today-1",
			payload: { targetStatus: "Dropped", expectedVersion: 3, dropReason: "cancelled" },
		});

		// Due Today section ("到期 (3)") renders dueKind badges and Waiting -> Active button
		const dueSection = screen.getByTestId("today-scheduled-section");
		expect(dueSection).toHaveTextContent("到期 (3)");
		expect(within(dueSection).getByTestId("due-kind-badge-sched-1")).toHaveTextContent("计划到期");
		expect(within(dueSection).getByTestId("due-kind-badge-due-dl-1")).toHaveTextContent("硬截止到期");
		expect(within(dueSection).getByTestId("due-kind-badge-due-fu-1")).toHaveTextContent("等待到期");
		expect(within(dueSection).getByTestId("due-activate-due-fu-1")).toHaveTextContent("转为活跃");

		// Overdue section: check 3 distinct category badges + tailored actions
		const overdueSection = screen.getByTestId("today-overdue-section");
		expect(within(overdueSection).getByTestId("overdue-kind-badge-overdue-sched")).toHaveTextContent("计划日期逾期");
		expect(within(overdueSection).getByTestId("overdue-kind-badge-overdue-dl")).toHaveTextContent("硬截止逾期");
		expect(within(overdueSection).getByTestId("overdue-kind-badge-overdue-fu")).toHaveTextContent("等待跟进逾期");

		// waitingFollowUp overdue has NO Wait button
		const fuRow = within(overdueSection).getByTestId("overdue-item-overdue-fu");
		expect(within(fuRow).queryByTestId("overdue-wait-overdue-fu")).toBeNull();
		// Clicking Add to Today on waitingFollowUp overdue sends activateIfWaiting: true
		fireEvent.click(within(fuRow).getByTestId("overdue-today-overdue-fu"));
		await waitFor(() => expect(batchOverdueCalls).toHaveLength(1));
		expect(batchOverdueCalls[0]).toEqual([
			{
				taskId: "overdue-fu",
				expectedVersion: 4,
				action: { kind: "reschedule", committedForDate: TEST_DATE, activateIfWaiting: true },
			},
		]);

		// waitingFollowUp Reschedule Follow-Up opens inline DateTimePicker + Confirm
		fireEvent.click(within(fuRow).getByTestId("overdue-reschedule-fu-overdue-fu"));
		fireEvent.click(within(overdueSection).getByTestId("overdue-inline-confirm-overdue-fu"));
		await waitFor(() => expect(batchOverdueCalls).toHaveLength(2));
		expect(batchOverdueCalls[1]?.[0]).toEqual({
			taskId: "overdue-fu",
			expectedVersion: 4,
			action: { kind: "reschedule", followUpAt: "2026-04-11T01:00:00.000Z" },
		});

		// hardDeadline Reschedule Deadline opens inline DeadlineEditor (default date + Beijing tz) + Confirm
		const dlRow = within(overdueSection).getByTestId("overdue-item-overdue-dl");
		fireEvent.click(within(dlRow).getByTestId("overdue-reschedule-dl-overdue-dl"));
		fireEvent.click(within(overdueSection).getByTestId("overdue-inline-confirm-overdue-dl"));
		await waitFor(() => expect(batchOverdueCalls).toHaveLength(3));
		expect(batchOverdueCalls[2]?.[0]).toEqual({
			taskId: "overdue-dl",
			expectedVersion: 3,
			action: {
				kind: "reschedule",
				hardDeadline: { kind: "date", date: "2026-04-11", tz: DEFAULT_BEIJING_TZ },
			},
		});

		// scheduled Reschedule Scheduled Date opens inline DatePicker (default tomorrow) + Confirm
		const schedOverdueRow = within(overdueSection).getByTestId("overdue-item-overdue-sched");
		fireEvent.click(within(schedOverdueRow).getByTestId("overdue-reschedule-overdue-sched"));
		fireEvent.click(within(overdueSection).getByTestId("overdue-inline-confirm-overdue-sched"));
		await waitFor(() => expect(batchOverdueCalls).toHaveLength(4));
		expect(batchOverdueCalls[3]?.[0]).toEqual({
			taskId: "overdue-sched",
			expectedVersion: 2,
			action: { kind: "reschedule", committedForDate: null, scheduled: "2026-04-11" },
		});

		// Batch overdue action select has no 'defer' option and batch Wait auto-sends waitingOn: "外部"
		const overdueActionSelect = screen.getByLabelText(zh.today.actionLabel) as HTMLSelectElement;
		expect([...overdueActionSelect.options].map((o) => o.value)).not.toContain("defer");
		fireEvent.change(overdueActionSelect, { target: { value: "wait" } });
		expect(screen.queryByLabelText(zh.today.waitingOnRequired)).toBeNull();
		fireEvent.click(screen.getByLabelText(zh.today.selectOverdueAria("Overdue scheduled item")));
		fireEvent.submit(screen.getByTestId("overdue-triage-form"));
		await waitFor(() => expect(batchOverdueCalls).toHaveLength(5));
		expect(batchOverdueCalls[4]?.[0]?.action).toEqual({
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
		await waitFor(() => expect(transitionCalls).toHaveLength(3));
		expect(transitionCalls[2]).toEqual({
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
		// Removed controls in TaskEditor (including InProgress target & dropReason select)
		expect(within(editor).queryByTestId("task-editor-add-today")).toBeNull();
		expect(within(editor).queryByTestId("task-editor-remove-today")).toBeNull();
		expect(within(editor).queryByLabelText(zh.taskEditor.projectLabel)).toBeNull();
		expect(within(editor).queryByLabelText(zh.taskEditor.priorityLabel)).toBeNull();
		expect(within(editor).queryByLabelText(zh.taskEditor.tagsLabel)).toBeNull();
		expect(within(editor).queryByLabelText(zh.taskEditor.deferUntilLabel)).toBeNull();
		const targetSelect = within(editor).getByLabelText(zh.taskEditor.transitionTo) as HTMLSelectElement;
		expect([...targetSelect.options].map((o) => o.value)).not.toContain("InProgress");
		fireEvent.change(targetSelect, { target: { value: "Dropped" } });
		expect(within(editor).queryByLabelText(/放弃原因|Drop Reason/)).toBeNull();
		fireEvent.submit(within(editor).getByTestId("task-editor-transition-form"));
		await waitFor(() => expect(transitionCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "task-edit-1",
			payload: {
				targetStatus: "Dropped",
				expectedVersion: 7,
				dropReason: "cancelled",
			},
		});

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
		await waitFor(() => expect(transitionCalls).toHaveLength(2));
		expect(transitionCalls[1]).toEqual({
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

	it("opens shared ProjectEditor from Lookahead buffers (hiding internalTargetDate) and Review projects, supports project soft-delete", async () => {
		const updateProjectCalls: Array<{ id: string; payload: UpdateProjectPayload }> = [];
		const transitionProjectCalls: Array<{ id: string; payload: TransitionProjectPayload }> = [];
		const deleteProjectCalls: Array<{ id: string; payload: SoftDeleteProjectPayload | undefined }> = [];

		const activeProj = makeProject({
			id: pid("proj-act"),
			title: "Active Buffer Project",
			areaId: aid("area-study"),
			internalTargetDate: "2026-04-12" as PlainDate,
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
			version: 2,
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
					anchorDeadlineDate: TEST_DATE,
					anchorTz: TEST_TZ,
					referenceDateInAnchorTz: TEST_DATE,
					breachUtc: TEST_NOW_UTC,
					remainingBufferDays: 5,
					plannedBufferDays: 7,
					remainingMs: 5 * 86_400_000,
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
			agingWaitingTasks: [{ task: waitingTask, ageDays: 10, thresholdDays: 7 }],
			dueSomedayTasks: [],
			unresolvedConflicts: [],
			inboxCount: 0,
		};

		const transitionCalls: Array<{ id: string; payload: TransitionTaskPayload }> = [];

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
			softDeleteProject: async (id, payload) => {
				deleteProjectCalls.push({ id, payload });
				return { project: { ...activeProj, deletedAt: TEST_NOW_UTC } };
			},
			transitionTask: async (id, payload) => {
				transitionCalls.push({ id, payload });
				return { status: "applied", task: waitingTask, changedTasks: [waitingTask] };
			},
		});

		render(<App api={api} initialTab="lookahead" pollAlertsMs={0} />);

		// 1) Click Project Buffer in Lookahead -> hides internalTargetDate & anchorTz, opens ProjectEditor
		const bufferCard = await screen.findByTestId("project-buffer-proj-act");
		expect(bufferCard).not.toHaveTextContent("America/New_York");
		expect(bufferCard).not.toHaveTextContent("2026年4月12日");
		fireEvent.click(bufferCard);

		const projModal = await screen.findByTestId("project-editor-modal");
		expect(within(projModal).queryByLabelText(/内部目标日期|Internal target date/)).toBeNull();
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
		expect((updateProjectCalls[0]?.payload as Record<string, unknown>)["internalTargetDate"]).toBeUndefined();

		// Soft-delete open project with childDisposition prompt
		fireEvent.click(within(projModal).getByTestId("project-editor-delete"));
		expect(within(projModal).getByLabelText(zh.projectEditor.childDisposition)).toBeInTheDocument();
		fireEvent.click(within(projModal).getByTestId("project-editor-confirm-delete"));
		await waitFor(() => expect(deleteProjectCalls).toHaveLength(1));
		expect(deleteProjectCalls[0]).toEqual({
			id: "proj-act",
			payload: { expectedVersion: 3, childDisposition: "drop_remaining" },
		});
		await waitFor(() => expect(screen.queryByTestId("project-editor-modal")).toBeNull());

		// 2) Switch to Review -> DAG & AgingInProgress sections are absent, Aging Waiting has Set Active button
		fireEvent.keyDown(document.body, { key: "4" });
		const waitingCard = await screen.findByTestId("waiting-project-proj-act");
		expect(screen.queryByTestId("review-dependency-broken-section")).toBeNull();
		expect(screen.queryByTestId("review-blocked-someday-section")).toBeNull();
		expect(screen.queryByTestId("review-aging-inprogress-section")).toBeNull();

		// Set Active on Aging Waiting task
		fireEvent.click(screen.getByTestId("review-activate-wait-proj-t1"));
		await waitFor(() => expect(transitionCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "wait-proj-t1",
			payload: { targetStatus: "Active", expectedVersion: 2 },
		});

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

describe("Projects view master-detail, recurrence toggle/delete, hidden DAG & internalTargetDate", () => {
	it("hides DAG & internalTargetDate, manages recurrence rules (toggle active/inactive & delete), and handles project tasks", async () => {
		const captureCalls: CaptureTaskPayload[] = [];
		const triageCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const updateRecCalls: Array<{ id: string; payload: UpdateRecurrencePayload }> = [];
		const deleteRecCalls: Array<{ id: string; expectedVersion: number | undefined }> = [];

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
		const rule1 = makeRecurrenceRule({
			id: rid("rule-1"),
			title: "Weekly Sync",
			projectId: activeProj.id,
			active: true,
			version: 2,
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [activeProj, closedProj],
				recurrenceRules: [rule1],
				tasks: [activeTask, doneTask],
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
			updateRecurrence: async (id, payload) => {
				updateRecCalls.push({ id, payload });
				return { rule: { ...rule1, active: payload.active ?? rule1.active, version: rule1.version + 1 } };
			},
			softDeleteRecurrence: async (id, expectedVersion) => {
				deleteRecCalls.push({ id, expectedVersion });
				return { rule: { ...rule1, deletedAt: TEST_NOW_UTC } };
			},
		});

		render(<App api={api} initialTab="projects" pollAlertsMs={0} />);

		// Verify DAG section, internalTargetDate input, and edit buttons are absent; tab says "项目"
		await screen.findByTestId("projects-view");
		expect(screen.getByTestId("tab-projects")).toHaveTextContent("项目");
		expect(screen.queryByTestId("dag-section")).toBeNull();
		expect(screen.queryByTestId("add-dependency-form")).toBeNull();
		expect(screen.queryByLabelText(/内部目标日期|Internal target date/)).toBeNull();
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

		// Recurrence Rules section: toggle active -> inactive, then soft-delete
		const rulesSection = screen.getByTestId("recurrence-rules-section");
		expect(within(rulesSection).getByTestId("rule-status-rule-1")).toHaveTextContent("活跃");
		fireEvent.click(within(rulesSection).getByTestId("toggle-rule-rule-1"));
		await waitFor(() => expect(updateRecCalls).toHaveLength(1));
		expect(updateRecCalls[0]).toEqual({
			id: "rule-1",
			payload: { expectedVersion: 2, active: false },
		});
		fireEvent.click(within(rulesSection).getByTestId("delete-rule-rule-1"));
		fireEvent.click(within(rulesSection).getByTestId("confirm-delete-rule-rule-1"));
		await waitFor(() => expect(deleteRecCalls).toHaveLength(1));
		expect(deleteRecCalls[0]).toEqual({ id: "rule-1", expectedVersion: 2 });

		// Explorer has no Start button and displays semantic labels
		const explorer = screen.getByTestId("tasks-explorer-section");
		expect(within(explorer).queryByRole("button", { name: "开始" })).toBeNull();
		expect(within(explorer).getByTestId("explorer-task-pt-active")).toHaveTextContent("活跃");
		expect(within(explorer).getByTestId("explorer-task-pt-done")).toHaveTextContent("已完成");

		// Clicking selected project summary bar opens ProjectEditor
		fireEvent.click(within(detailPanel).getByTestId("open-project-editor-proj-open"));
		expect(await screen.findByTestId("project-editor-modal")).toBeInTheDocument();
		fireEvent.keyDown(window, { key: "Escape" });

		// Selecting Done Project disables inline new task creation
		fireEvent.click(screen.getByTestId("project-card-proj-done"));
		expect(within(detailPanel).getByTestId("project-closed-notice")).toBeInTheDocument();
		expect((within(detailPanel).getByTestId("project-new-task-input") as HTMLInputElement).disabled).toBe(true);
		expect((within(detailPanel).getByTestId("project-new-task-submit") as HTMLButtonElement).disabled).toBe(true);
	});
});

describe("Review ResolveConflict (without DependencyBroken/BlockedBySomeday)", () => {
	it("resolves conflicts cleanly and omits DependencyBroken/BlockedBySomeday", async () => {
		const resolveCalls: Array<{ originalId: string; payload: ResolveConflictPayload }> = [];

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
			dependencyBrokenTasks: [],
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
			tasks: [originalTask, conflictTask],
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

		const conflictCard = await screen.findByTestId("conflict-item-conf-1");
		expect(screen.queryByTestId("review-dependency-broken-section")).toBeNull();
		expect(screen.queryByTestId("review-blocked-someday-section")).toBeNull();
		expect(screen.queryByTestId("review-aging-inprogress-section")).toBeNull();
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

describe("Inbox Recycle Bin, Waiting->Active in TaskEditor, Inbox isolation, and English semantic labels", () => {
	it("shows soft-deleted tasks in Inbox Trash, recalls to Inbox, and handles SUCCESSOR_CONFLICT", async () => {
		const restoreCalls: Array<{ id: string; payload: RestoreTaskPayload | undefined }> = [];
		const deletedTask = makeTask({
			id: tid("del-1"),
			title: "Deleted note",
			lifecycle: { status: "Dropped", droppedAt: TEST_NOW_UTC, dropReason: "cancelled" },
			deletedAt: TEST_NOW_UTC,
			version: 3,
		});
		const deletedRecurring = makeTask({
			id: tid("del-rec"),
			title: "Deleted recurring task",
			recurrenceRuleId: rid("rule-rec"),
			occurrenceIndex: 1,
			deletedAt: TEST_NOW_UTC,
			version: 2,
		});

		let failNextWithConflict = true;
		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				tasks: [deletedTask, deletedRecurring],
			}),
			restoreTask: async (id, payload) => {
				restoreCalls.push({ id, payload });
				if (id === "del-rec" && failNextWithConflict && !payload?.supersedeOpenSuccessor) {
					failNextWithConflict = false;
					throw new ApiError(409, "SUCCESSOR_CONFLICT", "Open successor exists.");
				}
				return { status: "applied", task: deletedTask, changedTasks: [deletedTask] };
			},
		});

		render(<App api={api} initialTab="inbox" pollAlertsMs={0} />);

		const trashPanel = await screen.findByTestId("inbox-recycle-bin");
		expect(trashPanel).toHaveTextContent("回收站 (2)");
		fireEvent.click(screen.getByTestId("inbox-recycle-bin-toggle"));

		const trashBody = await screen.findByTestId("inbox-recycle-bin-body");
		expect(within(trashBody).getByTestId("trash-task-del-1")).toHaveTextContent("已放弃");

		fireEvent.click(within(trashBody).getByTestId("recall-task-del-1"));
		await waitFor(() => expect(restoreCalls).toHaveLength(1));
		expect(restoreCalls[0]).toEqual({
			id: "del-1",
			payload: { expectedVersion: 3, restoreToInbox: true },
		});

		fireEvent.click(within(trashBody).getByTestId("recall-task-del-rec"));
		const supersedeBtn = await within(trashBody).findByTestId("recall-supersede-task-del-rec");
		fireEvent.click(supersedeBtn);
		await waitFor(() => expect(restoreCalls).toHaveLength(3));
		expect(restoreCalls[2]).toEqual({
			id: "del-rec",
			payload: { expectedVersion: 2, restoreToInbox: true, supersedeOpenSuccessor: true },
		});
	});

	it("ensures Inbox tasks never enter Today/Lookahead and Lookahead excludes today/overdue & non-followup Waiting", () => {
		const clock = createClockContext(TEST_NOW_UTC, DEFAULT_BEIJING_TZ);
		const inboxDueToday = makeTask({
			id: tid("inb-due"),
			title: "Inbox with today scheduled",
			lifecycle: { status: "Inbox" },
			scheduled: clock.localDate,
			committedForDate: clock.localDate,
			hardDeadline: { kind: "date", date: clock.localDate, tz: DEFAULT_BEIJING_TZ },
		});
		const waitingWithSched = makeTask({
			id: tid("wait-sched"),
			title: "Waiting with future scheduled",
			lifecycle: {
				status: "Waiting",
				waitingOn: DEFAULT_WAITING_ON,
				waitingSince: TEST_NOW_UTC,
				followUpAt: null,
			},
			scheduled: "2026-04-12" as PlainDate,
		});
		const snap: DomainSnapshot = {
			...createEmptySnapshot(TEST_SETTINGS),
			areas: [...FIXED_AREA_ENTITIES],
			tasks: [inboxDueToday, waitingWithSched],
		};

		const todayWin = buildTodayWindow(snap, clock);
		expect(todayWin.items).toHaveLength(0);
		expect(todayWin.scheduledDueItems).toHaveLength(0);
		expect(todayWin.overdueTriageItems).toHaveLength(0);

		const lookWin = buildLookaheadWindow(snap, clock);
		expect(lookWin.scheduledItems).toHaveLength(0);
		expect(lookWin.hardDeadlineItems).toHaveLength(0);
		expect(lookWin.waitingFollowUpItems).toHaveLength(0);
	});

	it("renders English semantic labels (Active, Inactive, Completed, Abandoned, Delete) and Waiting->Active in TaskEditor", async () => {
		localStorage.setItem(LANG_STORAGE_KEY, "en");
		const transitionCalls: Array<{ id: string; payload: TransitionTaskPayload }> = [];

		const waitingTask = makeTask({
			id: tid("wait-en-1"),
			title: "Awaiting confirmation",
			lifecycle: {
				status: "Waiting",
				waitingOn: DEFAULT_WAITING_ON,
				waitingSince: TEST_NOW_UTC,
				followUpAt: null,
			},
			committedForDate: TEST_DATE,
			version: 5,
		});
		const somedayTask = makeTask({
			id: tid("someday-en-1"),
			title: "Future idea",
			lifecycle: { status: "Someday", parkedAt: TEST_NOW_UTC, lastReviewedAt: null },
		});
		const onHoldProj = makeProject({
			id: pid("proj-hold-en"),
			title: "Paused Initiative",
			status: "OnHold",
		});
		const droppedProj = makeProject({
			id: pid("proj-drop-en"),
			title: "Cancelled Initiative",
			status: "Dropped",
			droppedAt: TEST_NOW_UTC,
		});

		const todayWin: TodayWindow = {
			localDate: TEST_DATE,
			activeAreaId: null,
			items: [
				{
					task: waitingTask,
					availability: null,
					effectiveAreaId: aid("area-other"),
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

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [onHoldProj, droppedProj],
				tasks: [waitingTask, somedayTask],
			}),
			getTodayWindow: async () => todayWin,
			transitionTask: async (id, payload) => {
				transitionCalls.push({ id, payload });
				return { status: "applied", task: waitingTask, changedTasks: [waitingTask] };
			},
		});

		render(<App api={api} initialTab="today" pollAlertsMs={0} />);

		expect(await screen.findByTestId("tab-projects")).toHaveTextContent("Projects");
		expect(screen.getByTestId("today-committed-section")).toHaveTextContent("Committed for Today");

		// Open TaskEditor from Today row -> transition Waiting -> Active
		fireEvent.click(screen.getByTestId("today-item-wait-en-1"));
		const editor = await screen.findByTestId("task-editor-modal");
		const targetSelect = within(editor).getByLabelText(en.taskEditor.transitionTo) as HTMLSelectElement;
		expect([...targetSelect.options].map((o) => o.value)).toEqual(["Active", "Done", "Dropped"]);
		expect([...targetSelect.options].map((o) => o.textContent)).toEqual([
			"Active",
			"Completed",
			"Abandoned",
		]);
		expect(within(editor).getByRole("button", { name: "Delete Task" })).toBeInTheDocument();

		fireEvent.change(targetSelect, { target: { value: "Active" } });
		fireEvent.submit(within(editor).getByTestId("task-editor-transition-form"));
		await waitFor(() => expect(transitionCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "wait-en-1",
			payload: { targetStatus: "Active", expectedVersion: 5 },
		});
		fireEvent.keyDown(window, { key: "Escape" });

		// Switch to Projects tab to inspect English project/task status labels
		fireEvent.keyDown(document.body, { key: "5" });
		const projList = await screen.findByTestId("projects-list-panel");
		expect(within(projList).getByTestId("project-card-proj-hold-en")).toHaveTextContent("Inactive");
		expect(within(projList).getByTestId("project-card-proj-drop-en")).toHaveTextContent("Abandoned");
		expect(screen.getByTestId("explorer-task-someday-en-1")).toHaveTextContent("Inactive");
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
		expect(screen.queryByLabelText(zh.settings.inProgressAgingDays)).toBeNull();
		expect(screen.queryByTestId("settings-error-inProgressAgingDays")).toBeNull();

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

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
	parseRecurrenceRuleId,
	type Area,
	type DomainSnapshot,
	type LookaheadWindow,
	type RecurrenceRule,
	type ReviewWindow,
	type Task,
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
import { DevUiCalibrator } from "../src/components/DevUiCalibrator.js";
import { ItemSubtitle } from "../src/components/ItemSubtitle.js";
import { RowOverflowMenu } from "../src/components/RowOverflowMenu.js";
import { UiBadge } from "../src/components/UiBadge.js";
import { UiHint } from "../src/components/UiHint.js";
import { resolveGlobalShortcut } from "../src/keyboard.js";
import {
	I18nProvider,
	LANG_STORAGE_KEY,
	en,
	enJson,
	formatDateTime,
	formatDeadline,
	formatLocalDate,
	formatUtcLocalized,
	getLocaleStringByKey,
	listFlatLocaleEntries,
	setLocaleStringByKey,
	useI18n,
	zh,
	zhJson,
} from "../src/i18n.js";
import { UiConfigProvider } from "../src/ui-config.js";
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
		expect(collectKeyPaths(zhJson)).toEqual(collectKeyPaths(enJson));
		expect(getLocaleStringByKey(zhJson, "sharedActions.save")).toBe("保存");
		expect(getLocaleStringByKey(enJson, "sharedActions.save")).toBe("Save");
		expect(getLocaleStringByKey(zhJson, "__proto__.polluted")).toBeUndefined();
		expect(getLocaleStringByKey(zhJson, "tabs.nonexistent")).toBeUndefined();

		const updatedZhJson = setLocaleStringByKey(zhJson, "tabs.today", "今日2");
		expect(getLocaleStringByKey(updatedZhJson, "tabs.today")).toBe("今日2");
		expect(getLocaleStringByKey(zhJson, "tabs.today")).toBe("今日");
		expect(() => setLocaleStringByKey(zhJson, "constructor.name", "x")).toThrow();
		expect(listFlatLocaleEntries(zhJson).some((e) => e.key === "sharedActions.abandon")).toBe(true);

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

	it("DateTimePicker omits quick-select chips, stays unset by default, and resolves picked date + exact minute into IsoUtc", () => {
		const onChange = vi.fn();
		const { rerender } = render(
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

		expect(screen.queryByRole("button", { name: "Tomorrow 9:00" })).toBeNull();
		expect(screen.queryByRole("button", { name: "In 3 days" })).toBeNull();
		expect(screen.getByTestId("dtp-test-hour")).toBeDisabled();
		expect(screen.getByTestId("dtp-test-minute")).toBeDisabled();

		fireEvent.click(within(screen.getByTestId("dtp-test")).getByRole("button"));
		fireEvent.click(screen.getByRole("button", { name: "Tomorrow" }));
		// 2026-04-11 09:00 Asia/Shanghai (UTC+8) -> 2026-04-11T01:00:00.000Z
		expect(onChange).toHaveBeenCalledWith("2026-04-11T01:00:00.000Z");

		rerender(
			<I18nProvider initialLanguage="en">
				<DateTimePicker
					value={"2026-04-11T01:00:00.000Z" as Task["createdAt"]}
					tz={DEFAULT_BEIJING_TZ}
					referenceDate={TEST_DATE}
					onChange={onChange}
					testId="dtp-test"
				/>
			</I18nProvider>,
		);
		fireEvent.change(screen.getByTestId("dtp-test-minute"), { target: { value: "35" } });
		expect(onChange).toHaveBeenLastCalledWith("2026-04-11T01:35:00.000Z");
	});

	it("DeadlineEditor renders two click-to-set columns (DatePicker + Time select dropdowns) without mode or TimeZoneSelect", () => {
		const onChange = vi.fn();
		const emptyDraft = createEmptyDeadlineDraft(DEFAULT_BEIJING_TZ);
		const { container, rerender } = render(
			<I18nProvider initialLanguage="zh">
				<DeadlineEditor idPrefix="dl-test" value={emptyDraft} referenceDate={TEST_DATE} onChange={onChange} />
			</I18nProvider>,
		);

		expect(container.querySelector("#dl-test-kind")).toBeNull();
		expect(container.querySelector("#dl-test-tz")).toBeNull();
		expect(screen.queryByRole("button", { name: zh.deadline.tzAria })).toBeNull();
		expect(screen.queryByRole("button", { name: zh.deadline.originTzAria })).toBeNull();
		expect(container.textContent).not.toContain("Asia/Shanghai");

		// Unset by default -> hour/minute selects default to "--" & are disabled until a date is clicked
		const hourSelect = screen.getByTestId("dl-test-time-hour") as HTMLSelectElement;
		const minuteSelect = screen.getByTestId("dl-test-time-minute") as HTMLSelectElement;
		expect(hourSelect.value).toBe("");
		expect(minuteSelect.value).toBe("");
		expect(hourSelect.disabled).toBe(true);
		expect(minuteSelect.disabled).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: zh.deadline.dateAria }));
		fireEvent.click(screen.getByRole("button", { name: zh.datePicker.tomorrow }));
		expect(onChange).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "date",
				date: "2026-04-11",
				tz: DEFAULT_BEIJING_TZ,
			}),
		);

		// Once dated, hour + minute dropdowns unlock -> selecting hour + minute sets exact instant
		rerender(
			<I18nProvider initialLanguage="zh">
				<DeadlineEditor
					idPrefix="dl-test"
					value={{ kind: "date", date: "2026-04-11" as Task["scheduled"] & string, utc: "", tz: DEFAULT_BEIJING_TZ }}
					referenceDate={TEST_DATE}
					onChange={onChange}
				/>
			</I18nProvider>,
		);
		const enabledHourSelect = screen.getByTestId("dl-test-time-hour") as HTMLSelectElement;
		const enabledMinuteSelect = screen.getByTestId("dl-test-time-minute") as HTMLSelectElement;
		expect(enabledHourSelect.disabled).toBe(false);
		expect(enabledMinuteSelect.disabled).toBe(false);
		fireEvent.change(enabledHourSelect, { target: { value: "09" } });
		expect(onChange).toHaveBeenLastCalledWith(
			expect.objectContaining({
				kind: "instant",
				utc: "2026-04-11T01:00:00.000Z",
				tz: DEFAULT_BEIJING_TZ,
			}),
		);
		fireEvent.change(enabledMinuteSelect, { target: { value: "30" } });
		expect(onChange).toHaveBeenLastCalledWith(
			expect.objectContaining({
				kind: "instant",
				utc: "2026-04-11T01:30:00.000Z",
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

describe("Quick Capture removal, shortcut guard, & inline creation defaults", () => {
	it("removes c and Ctrl+K/Cmd+K shortcuts while keeping 1..6 and Escape", () => {
		expect(
			resolveGlobalShortcut(
				{ key: "c", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: null },
				false,
			),
		).toBeNull();
		expect(
			resolveGlobalShortcut(
				{ key: "k", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, target: null },
				false,
			),
		).toBeNull();
		expect(
			resolveGlobalShortcut(
				{ key: "k", ctrlKey: false, metaKey: true, altKey: false, shiftKey: false, target: null },
				false,
			),
		).toBeNull();
		expect(
			resolveGlobalShortcut(
				{ key: "Escape", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: null },
				true,
			),
		).toEqual({ kind: "close_modal" });
		expect(
			resolveGlobalShortcut(
				{ key: "2", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: null },
				false,
			),
		).toEqual({ kind: "switch_tab", tab: "today" });
	});

	it("does not open QuickCaptureModal on c or Ctrl+K and defaults inline creation to area-other with hidden alert dot until dated", async () => {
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

		fireEvent.keyDown(searchInput, { key: "c" });
		fireEvent.keyDown(searchInput, { key: "k", ctrlKey: true });
		fireEvent.keyDown(document.body, { key: "c" });
		fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
		expect(screen.queryByTestId("quick-capture-modal")).toBeNull();

		expect(screen.queryByTestId("inline-qc-details")).toBeNull();
		const taskExpandBtn = screen.getByTestId("inline-qc-expand-toggle");
		expect(taskExpandBtn).toHaveAttribute("aria-expanded", "false");
		expect(taskExpandBtn.textContent).toBe("▾");
		fireEvent.click(taskExpandBtn);
		expect(taskExpandBtn).toHaveAttribute("aria-expanded", "true");
		expect(taskExpandBtn.textContent).toBe("▴");
		expect((screen.getByTestId("inline-qc-area-area-other") as HTMLInputElement).checked).toBe(true);
		expect(screen.queryByTestId("inline-qc-alert")).toBeNull();
		fireEvent.click(taskExpandBtn);
		expect(screen.queryByTestId("inline-qc-details")).toBeNull();

		fireEvent.change(screen.getByTestId("inline-qc-title"), { target: { value: "Buy printer paper" } });
		fireEvent.submit(screen.getByTestId("inline-quick-create-form"));

		await waitFor(() => {
			expect(capturedPayloads).toHaveLength(1);
		});
		expect(capturedPayloads[0]).toEqual({
			title: "Buy printer paper",
			areaId: "area-other",
			alertLevel: "Silent",
		});
		expect(screen.getByTestId("inline-qc-success")).toHaveTextContent("已新建并放入：收集箱");
	});
});

describe("New Task (InboxView) simplifications & 3 creation modes", () => {
	it("hides batch triage, inline triage button, edit button, and Recycle Bin; opens TaskEditor on bar click and toggles star on right", async () => {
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

		// Removed UI elements (including Recycle Bin which moved to Browse and header Quick Capture button)
		expect(screen.queryByTestId("open-quick-capture-btn")).toBeNull();
		expect(screen.queryByTestId("inbox-open-quick-capture")).toBeNull();
		expect(screen.queryByTestId("inbox-batch-form")).toBeNull();
		expect(screen.queryByRole("button", { name: zh.inbox.triageBtn })).toBeNull();
		expect(screen.queryByTestId("edit-task-inb-a")).toBeNull();
		expect(screen.queryByTestId("inbox-recycle-bin")).toBeNull();
		expect(screen.getByTestId("app-sidebar")).toBeInTheDocument();
		expect(screen.getByTestId("sidebar-create-btn")).toHaveTextContent("新建");
		expect(screen.getByTestId("tab-inbox")).toHaveTextContent("收集箱");
		expect(screen.getByTestId("tab-settings")).toHaveTextContent("⚙");
		expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
		expect(document.querySelector(".kbd-hint")).toBeNull();
		expect(document.querySelector(".brand-cluster .muted-mono")).toBeNull();
		expect(screen.getByTestId("inbox-tasks-section")).toHaveTextContent("收集箱 (1)");
		expect(screen.queryByText(/收集箱待整理/)).toBeNull();
		expect(card).toHaveTextContent("Draft proposal");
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

	it("supports inline Quick Create, New Project, and New Recurrence modes inside New Task view", async () => {
		const captureCalls: CaptureTaskPayload[] = [];
		const createProjCalls: unknown[] = [];
		const createRecCalls: unknown[] = [];
		const existingProj = makeProject({ id: pid("p-rec"), title: "Routine Project", areaId: aid("area-study") });

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [existingProj],
			}),
			captureTask: async (payload) => {
				captureCalls.push(payload);
				return {
					task: makeTask({ id: tid("cap-inline"), title: payload.title, lifecycle: { status: "Inbox" } }),
				};
			},
			createProject: async (payload) => {
				createProjCalls.push(payload);
				return { project: makeProject({ id: pid("proj-new"), title: payload.title }) };
			},
			createRecurrence: async (payload) => {
				createRecCalls.push(payload);
				return {
					rule: makeRecurrenceRule({ id: rid("rule-new"), title: payload.title }),
					firstTask: makeTask({ id: tid("rec-first"), title: payload.title }),
				};
			},
		});

		render(<App api={api} initialTab="inbox" pollAlertsMs={0} />);
		await screen.findByTestId("inline-quick-create-form");
		expect(screen.queryByTestId("dev-calibrator-toggle")).toBeNull();

		const taskFormEl = screen.getByTestId("inline-quick-create-form");
		expect(within(taskFormEl).queryByTestId("inline-qc-details")).toBeNull();
		fireEvent.click(within(taskFormEl).getByTestId("inline-qc-expand-toggle"));

		// Expanded task creation form places Start Date & Deadline side-by-side without span-2
		const taskSchedCell = taskFormEl.querySelector("#inline-qc-scheduled")?.closest(".detail-grid > div");
		const taskDlCell = taskFormEl.querySelector("#inline-qc-dl-date")?.closest(".detail-grid > div");
		expect(taskSchedCell).not.toBeNull();
		expect(taskDlCell).not.toBeNull();
		expect(taskDlCell).not.toBe(taskSchedCell);
		expect(taskSchedCell).not.toHaveClass("span-2");
		expect(taskDlCell).not.toHaveClass("span-2");

		// 1) Expanded task create defaults to area-other, status Active, and hides popup dot & warningLeadDays until date/deadline set
		expect((screen.getByTestId("inline-qc-area-area-other") as HTMLInputElement).checked).toBe(true);
		expect((screen.getByTestId("inline-qc-status-Active") as HTMLInputElement).checked).toBe(true);
		expect(screen.queryByTestId("inline-qc-alert")).toBeNull();
		expect(screen.queryByTestId("inline-qc-lead")).toBeNull();
		fireEvent.click(screen.getByTestId("inline-qc-area-area-life"));
		fireEvent.change(screen.getByTestId("inline-qc-title"), { target: { value: "Buy groceries" } });
		fireEvent.submit(screen.getByTestId("inline-quick-create-form"));
		await waitFor(() => expect(captureCalls).toHaveLength(1));
		expect(captureCalls[0]).toEqual({ title: "Buy groceries", areaId: "area-life", alertLevel: "Silent" });
		expect(within(taskFormEl).getByTestId("inline-qc-success")).toHaveTextContent("已新建并放入：回顾 · 活跃池");

		// 2) Open global Create modal via sidebar "+ 新建" -> Task & Project forms are always expanded with zero collapse toggles
		fireEvent.click(screen.getByTestId("sidebar-create-btn"));
		const createModal = await screen.findByTestId("create-modal");
		expect(within(createModal).queryByTestId("inline-qc-expand-toggle")).toBeNull();
		expect(within(createModal).getByTestId("inline-qc-details")).toBeInTheDocument();
		fireEvent.click(within(createModal).getByTestId("new-task-mode-project"));
		const projForm = await within(createModal).findByTestId("create-project-form");
		expect(within(projForm).queryByTestId("proj-create-expand-toggle")).toBeNull();
		expect(within(projForm).getByTestId("proj-create-details")).toBeInTheDocument();
		expect((within(projForm).getByTestId("proj-create-area-area-other") as HTMLInputElement).checked).toBe(true);
		expect((within(projForm).getByTestId("proj-create-status-Active") as HTMLInputElement).checked).toBe(true);
		expect(within(projForm).queryByTestId("proj-create-alert")).toBeNull();
		expect(within(projForm).queryByTestId("proj-create-lead")).toBeNull();
		fireEvent.change(within(projForm).getByLabelText(zh.projects.projectTitle), {
			target: { value: "Launch V4" },
		});
		fireEvent.click(within(projForm).getByTestId("proj-create-area-area-work"));
		fireEvent.submit(projForm);
		await waitFor(() => expect(createProjCalls).toHaveLength(1));
		expect(createProjCalls[0]).toEqual(
			expect.objectContaining({ title: "Launch V4", areaId: "area-work", status: "Active", alertLevel: "Silent" }),
		);
		await waitFor(() => expect(screen.queryByTestId("create-modal")).toBeNull());

		// 3) Reopen CreateModal and switch to New Recurrence mode (always dated -> shows PopupAlertDotToggle defaulting OFF -> Nudge)
		fireEvent.click(screen.getByTestId("sidebar-create-btn"));
		const createModal2 = await screen.findByTestId("create-modal");
		fireEvent.click(within(createModal2).getByTestId("new-task-mode-recurrence"));
		const recForm = await within(createModal2).findByTestId("create-recurrence-form");
		expect(within(recForm).queryByLabelText(zh.projects.mode)).toBeNull();
		expect(within(recForm).queryByTestId("rec-create-priority-star")).toBeNull();
		const recAlertBtn = within(recForm).getByTestId("rec-create-alert");
		expect(recAlertBtn).toHaveAttribute("aria-checked", "false");
		const anchorFieldSelect = within(recForm).getByLabelText(zh.projects.anchorField) as HTMLSelectElement;
		expect([...anchorFieldSelect.options].map((o) => o.textContent)).toContain("开始日期");
		fireEvent.change(within(recForm).getByLabelText(zh.projects.seriesTitle), {
			target: { value: "Weekly Review" },
		});
		fireEvent.change(within(recForm).getByLabelText(zh.projects.seriesNotes), {
			target: { value: "Every Friday afternoon" },
		});
		fireEvent.submit(recForm);
		await waitFor(() => expect(createRecCalls).toHaveLength(1));
		expect(createRecCalls[0]).toEqual(
			expect.objectContaining({
				title: "Weekly Review",
				notes: "Every Friday afternoon",
				mode: "StrictCalendar",
				anchorField: "scheduled",
				areaId: "area-other",
				alertLevel: "Nudge",
			}),
		);
		await waitFor(() => expect(screen.queryByTestId("create-modal")).toBeNull());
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
		await screen.findByTestId("today-committed-section");
		expect(screen.queryByTestId("wip-meter")).toBeNull();
		expect(screen.queryByTestId("wip-warning-banner")).toBeNull();

		// InProgress section, Start/Pause buttons, h2 title, and Today card meta-line are removed
		expect(screen.queryByTestId("today-inprogress-section")).toBeNull();
		expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
		expect(screen.getByTestId("today-view").querySelector(".task-meta-line")).toBeNull();
		expect(screen.queryByRole("button", { name: "开始" })).toBeNull();
		expect(screen.queryByRole("button", { name: "暂停" })).toBeNull();
		expect(screen.queryByTestId("edit-task-today-1")).toBeNull();
		expect(screen.queryByRole("group", { name: zh.today.tagFilterAria })).toBeNull();
		expect(screen.queryByRole("group", { name: zh.today.areaFilterAria })).toBeNull();
		expect(zh.today.recurringBadge).toBe("周期");
		expect(screen.getByTestId("today-view")).not.toHaveTextContent(/America\/New_York|Asia\/Shanghai|普通|重要|不急|正在进行|InProgress|就绪|Ready|计划|今日承诺|温和逾期清理/);

		// Committed section ("今日任务 (3)") combines legacy InProgress, Active, and Waiting items
		const committedSection = screen.getByTestId("today-committed-section");
		expect(committedSection).toHaveTextContent("今日任务 (3)");
		expect(within(committedSection).getByTestId("today-item-today-ip")).toBeInTheDocument();
		expect(within(committedSection).getByTestId("today-item-today-1")).toBeInTheDocument();
		expect(committedSection).not.toHaveTextContent(/就绪|Ready/);
		const committedWaitingRow = within(committedSection).getByTestId("today-item-today-wait");
		// Committed items directly render [Complete circle (✓), ★, Overflow (⋯)]; Remove from Today / Inactive / Abandon / Delete live in overflow menu
		expect(within(committedWaitingRow).queryByRole("button", { name: zh.today.wait })).toBeNull();
		expect(within(committedWaitingRow).queryByRole("button", { name: zh.today.drop })).toBeNull();
		expect(within(committedWaitingRow).queryByTestId("today-activate-today-wait")).toBeNull();
		expect(within(committedWaitingRow).queryByTestId("today-toggle-today-wait")).toBeNull();
		expect(within(committedWaitingRow).getByRole("button", { name: zh.today.done })).toHaveTextContent("✓");
		expect(within(committedWaitingRow).getByTestId("priority-star-today-wait")).toBeInTheDocument();
		expect(within(committedWaitingRow).getByTestId("today-more-today-wait")).toBeInTheDocument();

		// Clicking Done on committed task transitions directly to Done
		fireEvent.click(
			within(screen.getByTestId("today-item-today-1")).getByRole("button", { name: zh.today.done }),
		);
		await waitFor(() => expect(transitionCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "today-1",
			payload: { targetStatus: "Done", expectedVersion: 3 },
		});

		// Due Today section ("到期 (3)") renders dueKind badges ("到期" / "等待到期") and [Complete circle, Add to Today, ★, ⋯]
		const dueSection = screen.getByTestId("today-scheduled-section");
		expect(dueSection).toHaveTextContent("到期 (3)");
		expect(within(dueSection).getByTestId("due-kind-badge-sched-1")).toHaveTextContent("到期");
		expect(within(dueSection).getByTestId("due-kind-badge-due-dl-1")).toHaveTextContent("到期");
		expect(within(dueSection).getByTestId("due-kind-badge-due-fu-1")).toHaveTextContent("等待到期");
		expect(within(dueSection).queryByTestId("due-activate-due-fu-1")).toBeNull();
		expect(within(dueSection).getByTestId("due-done-due-fu-1")).toHaveAttribute("aria-label", zh.today.done);
		expect(within(dueSection).getByTestId("today-toggle-due-fu-1")).toHaveTextContent(
			zh.todayToggle.addToToday,
		);

		// Overdue section ("逾期 (3)"): check 3 distinct category badges + tailored actions (Reschedule folded in ⋯ overflow)
		const overdueSection = screen.getByTestId("today-overdue-section");
		expect(overdueSection).toHaveTextContent("逾期 (3)");
		expect(within(overdueSection).getByTestId("overdue-kind-badge-overdue-sched")).toHaveTextContent("开始日期逾期");
		expect(within(overdueSection).getByTestId("overdue-kind-badge-overdue-dl")).toHaveTextContent("截止日期逾期");
		expect(within(overdueSection).getByTestId("overdue-kind-badge-overdue-fu")).toHaveTextContent("跟进日期逾期");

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

		// waitingFollowUp Reschedule Follow-Up (via ⋯ menu) starts unset -> user picks Tomorrow -> Confirm
		fireEvent.click(within(fuRow).getByTestId("overdue-more-overdue-fu"));
		fireEvent.click(within(fuRow).getByTestId("overdue-reschedule-fu-overdue-fu"));
		const fuInlineForm = within(overdueSection).getByTestId("overdue-inline-form-overdue-fu");
		fireEvent.click(fuInlineForm.querySelector("#overdue-item-fu-overdue-fu")!);
		fireEvent.click(screen.getByRole("button", { name: zh.datePicker.tomorrow }));
		fireEvent.click(within(overdueSection).getByTestId("overdue-inline-confirm-overdue-fu"));
		await waitFor(() => expect(batchOverdueCalls).toHaveLength(2));
		expect(batchOverdueCalls[1]?.[0]).toEqual({
			taskId: "overdue-fu",
			expectedVersion: 4,
			action: { kind: "reschedule", followUpAt: "2026-04-11T01:00:00.000Z" },
		});

		// hardDeadline Reschedule Deadline (via ⋯ menu) starts unset -> user picks Tomorrow -> Confirm
		const dlRow = within(overdueSection).getByTestId("overdue-item-overdue-dl");
		fireEvent.click(within(dlRow).getByTestId("overdue-more-overdue-dl"));
		fireEvent.click(within(dlRow).getByTestId("overdue-reschedule-dl-overdue-dl"));
		const dlInlineForm = within(overdueSection).getByTestId("overdue-inline-form-overdue-dl");
		fireEvent.click(dlInlineForm.querySelector("#overdue-item-dl-overdue-dl-date")!);
		fireEvent.click(screen.getByRole("button", { name: zh.datePicker.tomorrow }));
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

		// scheduled Reschedule Scheduled Date (via ⋯ menu) starts unset -> user picks Tomorrow -> Confirm
		const schedOverdueRow = within(overdueSection).getByTestId("overdue-item-overdue-sched");
		fireEvent.click(within(schedOverdueRow).getByTestId("overdue-more-overdue-sched"));
		fireEvent.click(within(schedOverdueRow).getByTestId("overdue-reschedule-overdue-sched"));
		const schedInlineForm = within(overdueSection).getByTestId("overdue-inline-form-overdue-sched");
		fireEvent.click(schedInlineForm.querySelector("#overdue-item-sched-overdue-sched")!);
		fireEvent.click(screen.getByRole("button", { name: zh.datePicker.tomorrow }));
		fireEvent.click(within(overdueSection).getByTestId("overdue-inline-confirm-overdue-sched"));
		await waitFor(() => expect(batchOverdueCalls).toHaveLength(4));
		expect(batchOverdueCalls[3]?.[0]).toEqual({
			taskId: "overdue-sched",
			expectedVersion: 2,
			action: { kind: "reschedule", committedForDate: null, scheduled: "2026-04-11" },
		});

		// Overdue batch form and row checkboxes/Wait/Drop buttons are removed; overdue rows show [✓, Add to Today (primary), ★, ⋯]
		expect(screen.queryByTestId("overdue-triage-form")).toBeNull();
		expect(within(schedOverdueRow).queryByRole("checkbox")).toBeNull();
		expect(within(schedOverdueRow).queryByTestId("overdue-wait-overdue-sched")).toBeNull();
		expect(within(schedOverdueRow).queryByTestId("overdue-drop-overdue-sched")).toBeNull();
		const overdueRowBtns = within(schedOverdueRow).getAllByRole("button");
		expect(overdueRowBtns.map((b) => b.textContent)).toEqual(["✓", "加入今日", "☆", "⋯"]);
		expect(overdueRowBtns[1]).toHaveClass("btn-primary");

		// Due row directly exposes: [✓, Add to Today (primary), ★, ⋯]
		const dueDlBtns = within(within(dueSection).getByTestId("scheduled-candidate-due-dl-1")).getAllByRole("button");
		expect(dueDlBtns.map((b) => b.textContent)).toEqual(["✓", "加入今日", "☆", "⋯"]);
		expect(dueDlBtns[1]).toHaveClass("btn-primary");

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

		// Committed row directly exposes [✓, ★, ⋯] (zero text buttons on committed row; Wait/Remove/Drop live in ⋯ / TaskEditor)
		const todayCard = screen.getByTestId("today-item-today-1");
		expect(within(todayCard).queryByRole("button", { name: zh.today.wait })).toBeNull();
		expect(within(todayCard).queryByRole("button", { name: zh.today.drop })).toBeNull();
		const committedBtns = within(todayCard).getAllByRole("button");
		expect(committedBtns.map((b) => b.textContent)).toEqual(["✓", "☆", "⋯"]);

		// Today toggles (Committed remove lives in ⋯ overflow; Due add is direct button)
		fireEvent.click(within(todayCard).getByTestId("today-more-today-1"));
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
		await screen.findByTestId("today-committed-section");
		expect(screen.queryByTestId("wip-warning-banner")).toBeNull();
		expect(screen.queryByTestId("wip-meter")).toBeNull();
	});

	it("syncs Today area filter with Focus changes and demotes legacy InProgress before removing from Today", async () => {
		const transitionCalls: Array<{ id: string; payload: TransitionTaskPayload }> = [];
		const patchCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		let activeFocus: Area["id"] | null = null;

		const workTask = makeTask({
			id: tid("f-work"),
			title: "Work focus task",
			areaId: aid("area-work"),
			lifecycle: {
				status: "InProgress",
				stateEnteredAt: TEST_NOW_UTC,
				timeboxBaselineAt: TEST_NOW_UTC,
			},
			committedForDate: TEST_DATE,
			version: 2,
		});
		const lifeTask = makeTask({
			id: tid("f-life"),
			title: "Life task",
			areaId: aid("area-life"),
			committedForDate: TEST_DATE,
			version: 1,
		});
		const lifeDue = makeTask({
			id: tid("f-life-due"),
			title: "Life due today",
			areaId: aid("area-life"),
			scheduled: TEST_DATE,
			version: 1,
		});

		const makeWin = (focus: Area["id"] | null): TodayWindow => ({
			localDate: TEST_DATE,
			activeAreaId: focus,
			items: [
				{
					task: workTask,
					availability: "Ready",
					effectiveAreaId: aid("area-work"),
					matchesActiveArea: focus === null || focus === "area-work",
					isAdvanceCommitment: false,
				},
				{
					task: lifeTask,
					availability: "Ready",
					effectiveAreaId: aid("area-life"),
					matchesActiveArea: focus === null || focus === "area-life",
					isAdvanceCommitment: false,
				},
			],
			scheduledDueItems: [
				{
					task: lifeDue,
					effectiveAreaId: aid("area-life"),
					matchesActiveArea: focus === null || focus === "area-life",
					isPastDue: false,
					dueKind: "scheduled",
				},
			],
			overdueTriageItems: [],
			wipCount: 2,
			wipCap: 5,
			wipExceeded: false,
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot({ ...TEST_SETTINGS, activeAreaId: activeFocus }),
				areas: [...FIXED_AREA_ENTITIES],
				tasks: [workTask, lifeTask, lifeDue],
			}),
			getTodayWindow: async () => makeWin(activeFocus),
			updateSettings: async (payload) => {
				activeFocus = payload.activeAreaId ?? null;
				return { settings: { ...TEST_SETTINGS, activeAreaId: activeFocus } };
			},
			transitionTask: async (id, payload) => {
				transitionCalls.push({ id, payload });
				return {
					status: "applied",
					task: { ...workTask, lifecycle: { status: "Active" }, version: 3 },
					changedTasks: [workTask],
				};
			},
			updateTask: async (id, payload) => {
				patchCalls.push({ id, payload });
				return {
					status: "applied",
					task: { ...workTask, lifecycle: { status: "Active" }, committedForDate: null, version: 4 },
					changedTasks: [workTask],
				};
			},
		});

		render(<App api={api} initialTab="today" pollAlertsMs={0} />);
		await screen.findByTestId("today-item-f-life");
		expect(screen.getByTestId("scheduled-candidate-f-life-due")).toBeInTheDocument();

		// Sidebar Area Focus <select> is removed; setting Focus inside Settings filters Today Committed & Due Today
		expect(screen.queryByLabelText(zh.header.focusAriaLabel)).toBeNull();
		fireEvent.click(screen.getByTestId("tab-settings"));
		fireEvent.click(await screen.findByTestId("settings-area-area-work"));
		fireEvent.submit(screen.getByTestId("settings-form"));
		await waitFor(() => expect(screen.getByText(zh.settings.savedMessage)).toBeInTheDocument());
		fireEvent.click(screen.getByTestId("tab-today"));
		await waitFor(() => {
			expect(screen.queryByTestId("today-item-f-life")).toBeNull();
			expect(screen.queryByTestId("scheduled-candidate-f-life-due")).toBeNull();
		});
		expect(screen.getByTestId("today-item-f-work")).toBeInTheDocument();

		// Removing a legacy InProgress task from Today (via ⋯ overflow) transitions InProgress -> Active first, then clears committedForDate
		fireEvent.click(screen.getByTestId("today-more-f-work"));
		fireEvent.click(screen.getByTestId("today-toggle-f-work"));
		await waitFor(() => expect(patchCalls).toHaveLength(1));
		expect(transitionCalls).toEqual([
			{ id: "f-work", payload: { targetStatus: "Active", expectedVersion: 2 } },
		]);
		expect(patchCalls).toEqual([
			{ id: "f-work", payload: { committedForDate: null, expectedVersion: 3 } },
		]);

		// Clearing Focus in Settings restores all items
		fireEvent.click(screen.getByTestId("tab-settings"));
		fireEvent.click(await screen.findByTestId("settings-area-all"));
		fireEvent.submit(screen.getByTestId("settings-form"));
		await waitFor(() => expect(screen.getByText(zh.settings.savedMessage)).toBeInTheDocument());
		fireEvent.click(screen.getByTestId("tab-today"));
		await waitFor(() => {
			expect(screen.getByTestId("today-item-f-life")).toBeInTheDocument();
		});
	});
});


describe("TaskEditor, ProjectEditor, and terminal read-only guards across views", () => {
	it("uses unified status-driven TaskEditor fields, hides Ready/leadDays-without-deadline, and unlocks terminal tasks when switched to Active", async () => {
		const updateCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const transitionCalls: Array<{ id: string; payload: TransitionTaskPayload }> = [];
		const deleteCalls: Array<{ id: string; expectedVersion: number | undefined }> = [];

		const proj1 = makeProject({
			id: pid("proj-1"),
			title: "Alpha Project",
			areaId: aid("area-work"),
			version: 2,
		});
		let currentTask1 = makeTask({
			id: tid("task-edit-1"),
			title: "Project task",
			notes: "Initial note",
			projectId: proj1.id,
			scheduled: TEST_DATE,
			committedForDate: TEST_DATE,
			version: 7,
		});
		let currentDoneTask = makeTask({
			id: tid("task-done-1"),
			title: "Finished task",
			lifecycle: { status: "Done", completedAt: TEST_NOW_UTC },
			scheduled: TEST_DATE,
			version: 4,
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [proj1],
				tasks: [currentTask1, currentDoneTask],
			}),
			getTodayWindow: async () => ({
				localDate: TEST_DATE,
				activeAreaId: null,
				items: [
					{
						task: currentTask1,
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
			}),
			getLookaheadWindow: async () => ({
				localDate: TEST_DATE,
				horizonEndDate: TEST_DATE,
				warningLeadItems: [],
				scheduledItems: [
					{ task: currentTask1, scheduled: TEST_DATE, isPastDue: false },
					{ task: currentDoneTask, scheduled: TEST_DATE, isPastDue: false },
				],
				hardDeadlineItems: [],
				waitingFollowUpItems: [],
				projectBuffers: [],
			}),
			updateTask: async (id, payload) => {
				updateCalls.push({ id, payload });
				if (id === "task-edit-1") {
					currentTask1 = {
						...currentTask1,
						title: payload.title ?? currentTask1.title,
						version: currentTask1.version + 1,
					};
					return { status: "applied", task: currentTask1, changedTasks: [currentTask1] };
				}
				currentDoneTask = {
					...currentDoneTask,
					title: payload.title ?? currentDoneTask.title,
					version: currentDoneTask.version + 1,
				};
				return { status: "applied", task: currentDoneTask, changedTasks: [currentDoneTask] };
			},
			transitionTask: async (id, payload) => {
				transitionCalls.push({ id, payload });
				if (id === "task-edit-1") {
					currentTask1 = {
						...currentTask1,
						lifecycle:
							payload.targetStatus === "Waiting"
								? {
										status: "Waiting",
										waitingOn: payload.waitingOn ?? DEFAULT_WAITING_ON,
										waitingSince: TEST_NOW_UTC,
										followUpAt: payload.followUpAt ?? null,
									}
								: payload.targetStatus === "Dropped"
									? {
											status: "Dropped",
											droppedAt: TEST_NOW_UTC,
											dropReason: payload.dropReason ?? "cancelled",
										}
									: { status: "Active" },
						version: currentTask1.version + 1,
					};
					return { status: "applied", task: currentTask1, changedTasks: [currentTask1] };
				}
				currentDoneTask = {
					...currentDoneTask,
					lifecycle: { status: "Active" },
					version: currentDoneTask.version + 1,
				};
				return { status: "applied", task: currentDoneTask, changedTasks: [currentDoneTask] };
			},
			softDeleteTask: async (id, payload) => {
				deleteCalls.push({ id, expectedVersion: payload?.expectedVersion });
				return { status: "applied", task: currentTask1, changedTasks: [currentTask1] };
			},
		});

		render(<App api={api} initialTab="today" pollAlertsMs={0} />);

		// Open TaskEditor by clicking Today task bar
		expect(screen.queryByTestId("edit-task-task-edit-1")).toBeNull();
		fireEvent.click(await screen.findByTestId("today-item-task-edit-1"));

		const editor = await screen.findByTestId("task-editor-modal");
		// Removed metadata & unified form checks (Round 8: no ID/version/created/updated, same-row footer)
		expect(within(editor).queryByTestId("task-editor-transition-form")).toBeNull();
		expect(within(editor).queryByTestId("task-editor-add-today")).toBeNull();
		expect(within(editor).getByTestId("task-editor-project")).toHaveValue("proj-1");
		expect(within(editor).queryByLabelText(zh.taskEditor.deferUntilLabel)).toBeNull();
		expect(editor).not.toHaveTextContent(/就绪|Ready|ID:|创建时间|更新时间|v7/);
		const taskFooter = editor.querySelector(".editor-footer-actions") as HTMLElement;
		expect(taskFooter).not.toBeNull();
		expect(within(taskFooter).getByTestId("task-editor-delete")).not.toHaveClass("btn-sm");
		expect(within(taskFooter).getByTestId("task-editor-save")).not.toHaveClass("btn-sm");

		const statusRadios = [...within(editor).getByTestId("task-editor-status").querySelectorAll('input[type="radio"]')] as HTMLInputElement[];
		expect(statusRadios.map((r) => r.value)).toEqual([
			"Inbox",
			"Active",
			"Waiting",
			"Someday",
			"Done",
			"Dropped",
		]);
		expect((within(editor).getByTestId("task-editor-status-Inbox") as HTMLInputElement).disabled).toBe(true);
		expect((within(editor).getByTestId("task-editor-status-Active") as HTMLInputElement).disabled).toBe(false);

		// Active shows Start Date & Hard Deadline, and hides Warning Lead Days while deadline.kind === "none"
		expect(within(editor).getByLabelText(zh.taskEditor.scheduledLabel)).toBeInTheDocument();
		expect(within(editor).getByLabelText(zh.deadline.label)).toBeInTheDocument();
		expect(within(editor).queryByLabelText(zh.taskEditor.warningLeadLabel)).toBeNull();

		// Picking a deadline date reveals Warning Lead Days; clearing hides it
		fireEvent.click(within(editor).getByRole("button", { name: zh.deadline.dateAria }));
		fireEvent.click(screen.getByRole("button", { name: zh.datePicker.today }));
		expect(within(editor).getByLabelText(zh.taskEditor.warningLeadLabel)).toBeInTheDocument();
		fireEvent.click(within(editor).getByRole("button", { name: zh.deadline.dateAria }));
		fireEvent.click(screen.getByRole("button", { name: zh.common.clear }));
		expect(within(editor).queryByLabelText(zh.taskEditor.warningLeadLabel)).toBeNull();

		// Switching status to Waiting shows Follow-up At and hides Start Date, Hard Deadline, Warning Lead Days
		fireEvent.click(within(editor).getByTestId("task-editor-status-Waiting"));
		expect(within(editor).getByLabelText(zh.taskEditor.followUpAtLabel)).toBeInTheDocument();
		expect(within(editor).queryByLabelText(zh.taskEditor.scheduledLabel)).toBeNull();
		expect(within(editor).queryByLabelText(zh.deadline.label)).toBeNull();
		expect(within(editor).queryByLabelText(zh.taskEditor.warningLeadLabel)).toBeNull();

		// Switching status to Done/Dropped hides all date fields
		fireEvent.click(within(editor).getByTestId("task-editor-status-Done"));
		expect(within(editor).queryByLabelText(zh.taskEditor.followUpAtLabel)).toBeNull();
		expect(within(editor).queryByLabelText(zh.taskEditor.scheduledLabel)).toBeNull();
		expect(within(editor).queryByLabelText(zh.deadline.label)).toBeNull();

		// Switch back to Active and edit title -> area inherited & disabled, while popup alert toggle is enabled for independent override (Decision 2B)
		fireEvent.click(within(editor).getByTestId("task-editor-status-Active"));
		const workRadio = within(editor).getByTestId("te-area-area-work") as HTMLInputElement;
		expect(workRadio.checked).toBe(true);
		expect(workRadio.disabled).toBe(true);
		const alertSwitch = within(editor).getByTestId("task-editor-alert") as HTMLButtonElement;
		expect(alertSwitch.disabled).toBe(false);
		expect(alertSwitch).toHaveAttribute("aria-checked", "false");
		expect(editor).not.toHaveTextContent(zh.taskEditor.derivedFromProject("Alpha Project"));

		fireEvent.change(within(editor).getByLabelText(zh.taskEditor.titleLabel), {
			target: { value: "Edited from Today" },
		});
		fireEvent.submit(within(editor).getByTestId("task-editor-form"));
		await waitFor(() => expect(screen.queryByTestId("task-editor-modal")).toBeNull());
		expect(screen.queryByText(zh.taskEditor.savedNotice)).toBeNull();
		expect(updateCalls).toHaveLength(1);
		expect(updateCalls[0]).toEqual({
			id: "task-edit-1",
			payload: expect.objectContaining({
				expectedVersion: 7,
				title: "Edited from Today",
				alertLevel: "Nudge",
			}),
		});
		expect(updateCalls[0]?.payload.areaId).toBeUndefined();

		// Reopen TaskEditor and transition to Waiting with follow-up (picked via DatePicker, zero quick chips) -> auto-closes on Save
		fireEvent.click(await screen.findByTestId("today-item-task-edit-1"));
		const editor2 = await screen.findByTestId("task-editor-modal");
		fireEvent.click(within(editor2).getByTestId("task-editor-status-Waiting"));
		fireEvent.click(within(editor2).getByRole("button", { name: zh.taskEditor.followUpAtLabel }));
		fireEvent.click(screen.getByRole("button", { name: zh.datePicker.tomorrow }));
		fireEvent.submit(within(editor2).getByTestId("task-editor-form"));
		await waitFor(() => expect(transitionCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "task-edit-1",
			payload: {
				targetStatus: "Waiting",
				expectedVersion: 8,
				waitingOn: DEFAULT_WAITING_ON,
				followUpAt: "2026-04-11T01:00:00.000Z",
			},
		});
		await waitFor(() => expect(screen.queryByTestId("task-editor-modal")).toBeNull());

		// Reopen and Soft delete with minimal Confirm/Cancel (no prompt text)
		fireEvent.click(await screen.findByTestId("today-item-task-edit-1"));
		const editor3 = await screen.findByTestId("task-editor-modal");
		fireEvent.click(within(editor3).getByRole("button", { name: zh.taskEditor.deleteTask }));
		expect(within(editor3).queryByText(zh.taskEditor.confirmDeletePrompt)).toBeNull();
		expect(within(editor3).getByTestId("task-editor-confirm-delete")).toHaveTextContent("确认");
		expect(within(editor3).getByRole("button", { name: zh.common.cancel })).toBeInTheDocument();
		fireEvent.click(within(editor3).getByTestId("task-editor-confirm-delete"));
		await waitFor(() => expect(deleteCalls).toHaveLength(1));
		expect(deleteCalls[0]).toEqual({ id: "task-edit-1", expectedVersion: 10 });
		await waitFor(() => expect(screen.queryByTestId("task-editor-modal")).not.toBeInTheDocument());

		// Switch to Lookahead and open Done task -> read-only until status switched to Active, then single atomic Save!
		fireEvent.keyDown(document.body, { key: "3" });
		const schedSection = await screen.findByTestId("lookahead-scheduled-section");
		fireEvent.click(within(schedSection).getByText("Finished task"));
		const doneEditor = await screen.findByTestId("task-editor-modal");
		expect(within(doneEditor).getByTestId("task-editor-readonly-notice")).toBeInTheDocument();
		expect((within(doneEditor).getByLabelText(zh.taskEditor.titleLabel) as HTMLInputElement).disabled).toBe(true);
		expect((within(doneEditor).getByTestId("task-editor-save") as HTMLButtonElement).disabled).toBe(true);

		const doneActiveRadio = within(doneEditor).getByTestId("task-editor-status-Active") as HTMLInputElement;
		expect(doneActiveRadio.disabled).toBe(false);
		fireEvent.click(doneActiveRadio);
		expect((within(doneEditor).getByLabelText(zh.taskEditor.titleLabel) as HTMLInputElement).disabled).toBe(false);
		expect((within(doneEditor).getByTestId("task-editor-save") as HTMLButtonElement).disabled).toBe(false);
		fireEvent.change(within(doneEditor).getByLabelText(zh.taskEditor.titleLabel), {
			target: { value: "Reopened & Renamed" },
		});
		fireEvent.submit(within(doneEditor).getByTestId("task-editor-form"));
		await waitFor(() => expect(transitionCalls).toHaveLength(2));
		expect(transitionCalls[1]).toEqual({
			id: "task-done-1",
			payload: { targetStatus: "Active", expectedVersion: 4 },
		});
		await waitFor(() => expect(updateCalls).toHaveLength(3));
		expect(updateCalls[2]).toEqual({
			id: "task-done-1",
			payload: expect.objectContaining({
				expectedVersion: 5,
				title: "Reopened & Renamed",
			}),
		});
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
					ageDays: 10,
					thresholdDays: 7,
					isAging: true,
				},
			],
			dependencyBrokenTasks: [],
			blockedBySomedayTasks: [],
			agingInProgressTasks: [],
			agingWaitingTasks: [{ task: waitingTask, ageDays: 10, thresholdDays: 7 }],
			dueSomedayTasks: [],
			unresolvedConflicts: [],
			inboxCount: 0,
			activePoolTasks: [],
			activePoolProjects: [],
			waitingPoolTasks: [],
			inactivePoolTasks: [],
			inactivePoolProjects: [],
			inactivePoolRecurrences: [],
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
			softDeleteProject: async (id, payload) => {
				deleteProjectCalls.push({ id, payload });
				return { project: { ...activeProj, deletedAt: TEST_NOW_UTC } };
			},
		});

		render(<App api={api} initialTab="lookahead" pollAlertsMs={0} />);

		// 1) Click Project Buffer in Lookahead -> hides h2, internalTargetDate, anchorTz, buffer-gauge, and formatProjectBuffer text; opens ProjectEditor
		const bufferCard = await screen.findByTestId("project-buffer-proj-act");
		expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
		expect(screen.getByTestId("lookahead-warnings-section")).toHaveTextContent("近期预警 (0)");
		expect(screen.getByTestId("lookahead-deadlines-section")).toHaveTextContent("近期截止 (0)");
		expect(screen.getByTestId("lookahead-followups-section")).toHaveTextContent("近期跟进 (0)");
		expect(bufferCard).not.toHaveTextContent("America/New_York");
		expect(bufferCard).not.toHaveTextContent("2026年4月12日");
		expect(bufferCard).not.toHaveTextContent(/基准|剩余 \d+ 天/);
		expect(bufferCard.querySelector(".buffer-gauge")).toBeNull();
		expect(bufferCard.querySelector(".wip-bar-track")).toBeNull();
		// First click expands inline children container; second click opens shared ProjectEditor
		fireEvent.click(bufferCard);
		expect(screen.getByTestId("lookahead-project-children-proj-act")).toBeInTheDocument();
		expect(screen.queryByTestId("project-editor-modal")).toBeNull();
		fireEvent.click(bufferCard);

		const projModal = await screen.findByTestId("project-editor-modal");
		expect(projModal).not.toHaveTextContent(/ID:|v3/);
		const projFooter = projModal.querySelector(".editor-footer-actions") as HTMLElement;
		expect(projFooter).not.toBeNull();
		expect(within(projFooter).getByTestId("project-editor-delete")).not.toHaveClass("btn-sm");
		expect(within(projFooter).getByTestId("project-editor-save")).not.toHaveClass("btn-sm");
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
		await waitFor(() => expect(screen.queryByTestId("project-editor-modal")).toBeNull());

		// Reopen and soft-delete open project with minimal Confirm/Cancel (no dropdowns or prompt text)
		fireEvent.click(await screen.findByTestId("project-buffer-proj-act"));
		const projModalDel = await screen.findByTestId("project-editor-modal");
		fireEvent.click(within(projModalDel).getByTestId("project-editor-delete"));
		expect(within(projModalDel).queryByLabelText(zh.projectEditor.childDisposition)).toBeNull();
		expect(within(projModalDel).queryByLabelText(zh.projectEditor.recurrenceDisposition)).toBeNull();
		expect(within(projModalDel).queryByText(zh.projectEditor.confirmDeletePrompt)).toBeNull();
		expect(within(projModalDel).getByTestId("project-editor-confirm-delete")).toHaveTextContent("确认");
		fireEvent.click(within(projModalDel).getByTestId("project-editor-confirm-delete"));
		await waitFor(() => expect(deleteProjectCalls).toHaveLength(1));
		expect(deleteProjectCalls[0]).toEqual({
			id: "proj-act",
			payload: {
				expectedVersion: 3,
				childDisposition: "drop_remaining",
				recurrenceDisposition: "end_series",
			},
		});
		await waitFor(() => expect(screen.queryByTestId("project-editor-modal")).toBeNull());

		// 2) Switch to Review -> conflict panel hidden when 0 conflicts, waiting-only project in Waiting Pool
		fireEvent.keyDown(document.body, { key: "4" });
		const waitingPool = await screen.findByTestId("review-waiting-pool-section");
		const waitingCard = within(waitingPool).getByTestId("waiting-project-proj-act");
		expect(waitingCard).toHaveTextContent("已老化 10 天");
		expect(screen.queryByTestId("review-conflicts-section")).toBeNull();
		expect(screen.queryByTestId("review-dependency-broken-section")).toBeNull();
		expect(screen.queryByTestId("review-blocked-someday-section")).toBeNull();
		expect(screen.queryByTestId("review-aging-inprogress-section")).toBeNull();

		// First click expands waiting project's inline child list; clicking child opens TaskEditor
		expect(within(waitingCard).queryByTestId("review-project-children-proj-act")).toBeNull();
		fireEvent.click(waitingCard);
		const waitingChildren = within(waitingCard).getByTestId("review-project-children-proj-act");
		fireEvent.click(within(waitingChildren).getByText("Vendor callback"));
		expect(await screen.findByTestId("task-editor-modal")).toBeInTheDocument();
		expect(screen.queryByTestId("project-editor-modal")).toBeNull();
		fireEvent.keyDown(window, { key: "Escape" });

		// Two-click on Stalled (Completed) project: 1st click expands children, 2nd click opens ProjectEditor in read-only mode
		const stalledClosedCard = screen.getByTestId("stalled-project-proj-closed");
		fireEvent.click(stalledClosedCard);
		expect(screen.queryByTestId("project-editor-modal")).toBeNull();
		expect(within(stalledClosedCard).getByTestId("review-project-children-proj-closed")).toBeInTheDocument();
		expect(within(stalledClosedCard).getByTestId("review-project-edit-hint-proj-closed")).toBeInTheDocument();
		fireEvent.click(stalledClosedCard);
		const closedModal = await screen.findByTestId("project-editor-modal");
		expect(within(closedModal).getByTestId("project-editor-entity-badge")).toHaveTextContent("项目");
		expect(within(closedModal).getByTestId("project-editor-readonly-notice")).toBeInTheDocument();
		expect((within(closedModal).getByLabelText(zh.projectEditor.titleLabel) as HTMLInputElement).disabled).toBe(true);
		expect((within(closedModal).getByTestId("project-editor-save") as HTMLButtonElement).disabled).toBe(true);

		const projStatusGroup = within(closedModal).getByTestId("project-editor-status");
		const projRadios = [...projStatusGroup.querySelectorAll('input[type="radio"]')] as HTMLInputElement[];
		expect(projRadios.map((r) => r.value)).toEqual(["Active", "OnHold", "Completed", "Dropped"]);
		expect((within(closedModal).getByTestId("project-editor-status-Active") as HTMLInputElement).disabled).toBe(false);
		expect((within(closedModal).getByTestId("project-editor-status-OnHold") as HTMLInputElement).disabled).toBe(true);
		expect((within(closedModal).getByTestId("project-editor-status-Completed") as HTMLInputElement).checked).toBe(true);
		fireEvent.click(within(closedModal).getByTestId("project-editor-status-Active"));
		expect((within(closedModal).getByLabelText(zh.projectEditor.titleLabel) as HTMLInputElement).disabled).toBe(false);
		expect((within(closedModal).getByTestId("project-editor-save") as HTMLButtonElement).disabled).toBe(false);
		fireEvent.submit(within(closedModal).getByTestId("project-editor-form"));
		await waitFor(() => expect(transitionProjectCalls).toHaveLength(1));
		expect(transitionProjectCalls[0]).toEqual({
			id: "proj-closed",
			payload: { targetStatus: "Active", expectedVersion: 5 },
		});
	});

	it("silently sends seriesAction='end_series' when confirming recurring task deletion in TaskEditor without dropdown or prompt text", async () => {
		const deleteCalls: Array<{ id: string; payload: unknown }> = [];
		const recTask = makeTask({
			id: tid("rec-del-1"),
			title: "Recurring Task To Delete",
			lifecycle: { status: "Active" },
			recurrenceRuleId: rid("rule-del-1"),
			recurrenceIndex: 2,
			scheduled: TEST_DATE,
			version: 4,
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				tasks: [recTask],
			}),
			softDeleteTask: async (id, payload) => {
				deleteCalls.push({ id, payload });
				return { status: "applied", task: { ...recTask, deletedAt: TEST_NOW_UTC }, changedTasks: [recTask] };
			},
		});

		render(<App api={api} initialTab="projects" pollAlertsMs={0} />);
		fireEvent.click(await screen.findByTestId("browse-subtab-tasks"));
		fireEvent.click(await screen.findByTestId("browse-task-rec-del-1"));

		const modal = await screen.findByTestId("task-editor-modal");
		fireEvent.click(within(modal).getByTestId("task-editor-delete"));
		expect(within(modal).queryByLabelText(zh.taskEditor.seriesAction)).toBeNull();
		expect(within(modal).queryByText(zh.taskEditor.confirmDeletePrompt)).toBeNull();
		const confirmBtn = within(modal).getByTestId("task-editor-confirm-delete");
		expect(confirmBtn).toHaveTextContent("确认");
		expect(within(modal).getByRole("button", { name: zh.common.cancel })).toBeInTheDocument();
		expect(confirmBtn).not.toHaveClass("btn-sm");

		fireEvent.click(confirmBtn);
		await waitFor(() => expect(deleteCalls).toHaveLength(1));
		expect(deleteCalls[0]).toEqual({
			id: "rec-del-1",
			payload: { expectedVersion: 4, seriesAction: "end_series" },
		});
		await waitFor(() => expect(screen.queryByTestId("task-editor-modal")).toBeNull());
	});
});


describe("Browse Hub (ProjectsDagView), RecurrenceEditor, Search & Sort, Closed & Trash", () => {
	it("supports 5 sub-tabs, search, created/name sorting, Project tasks, Standalone tasks, RecurrenceEditor, Closed, and Trash recall", async () => {
		const captureCalls: CaptureTaskPayload[] = [];
		const triageCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const updateRecCalls: Array<{ id: string; payload: UpdateRecurrencePayload }> = [];
		const deleteRecCalls: Array<{ id: string; expectedVersion: number | undefined }> = [];
		const restoreCalls: Array<{ id: string; payload: RestoreTaskPayload | undefined }> = [];

		const activeProj = makeProject({
			id: pid("proj-open"),
			title: "Beta Project",
			notes: "alpha-keyword",
			areaId: aid("area-work"),
			createdAt: "2026-04-02T10:00:00.000Z" as Task["createdAt"],
		});
		const secondProj = makeProject({
			id: pid("proj-alpha"),
			title: "Alpha Project",
			areaId: aid("area-study"),
			createdAt: "2026-04-05T10:00:00.000Z" as Task["createdAt"],
		});
		const closedProj = makeProject({
			id: pid("proj-done"),
			title: "Done Project",
			status: "Completed",
			completedAt: TEST_NOW_UTC,
			createdAt: "2026-04-03T10:00:00.000Z" as Task["createdAt"],
		});
		const activeTask = makeTask({
			id: tid("pt-active"),
			title: "Active child",
			projectId: activeProj.id,
			lifecycle: { status: "Active" },
		});
		const doneChildTask = makeTask({
			id: tid("pt-done"),
			title: "Done child",
			projectId: activeProj.id,
			lifecycle: { status: "Done", completedAt: TEST_NOW_UTC },
		});
		const standaloneOpen = makeTask({
			id: tid("st-open"),
			title: "Standalone Task A",
			projectId: null,
			areaId: aid("area-life"),
			lifecycle: { status: "Active" },
		});
		const standaloneClosed = makeTask({
			id: tid("st-closed"),
			title: "Closed Standalone Task",
			projectId: null,
			lifecycle: { status: "Dropped", droppedAt: TEST_NOW_UTC, dropReason: "cancelled" },
		});
		const rule1 = makeRecurrenceRule({
			id: rid("rule-1"),
			title: "Weekly Sync",
			projectId: activeProj.id,
			active: true,
			version: 2,
		});
		const ruleInactive = makeRecurrenceRule({
			id: rid("rule-inactive"),
			title: "Paused Routine",
			projectId: null,
			areaId: aid("area-other"),
			active: false,
			version: 1,
		});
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
				projects: [activeProj, secondProj, closedProj],
				recurrenceRules: [rule1, ruleInactive],
				tasks: [
					activeTask,
					doneChildTask,
					standaloneOpen,
					standaloneClosed,
					deletedTask,
					deletedRecurring,
				],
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
				return { rule: { ...rule1, version: rule1.version + 1 } };
			},
			softDeleteRecurrence: async (id, expectedVersion) => {
				deleteRecCalls.push({ id, expectedVersion });
				return { rule: { ...rule1, deletedAt: TEST_NOW_UTC } };
			},
			restoreTask: async (id, payload) => {
				restoreCalls.push({ id, payload });
				if (id === "del-rec" && failNextWithConflict && !payload?.supersedeOpenSuccessor) {
					failNextWithConflict = false;
					throw new ApiError(409, "SUCCESSOR_CONFLICT", "Open successor exists.");
				}
				return { status: "applied", task: deletedTask, changedTasks: [deletedTask] };
			},
		});

		render(<App api={api} initialTab="projects" pollAlertsMs={0} />);

		// Browse tab title & sub-tabs (Round 8: no h2, no redundant subtab h3, "全部", "周期任务")
		await screen.findByTestId("projects-view");
		expect(screen.getByTestId("tab-projects")).toHaveTextContent("全部");
		expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
		expect(screen.getByTestId("projects-view")).not.toHaveTextContent(/就绪|Ready/);
		expect(screen.queryByTestId("dag-section")).toBeNull();
		expect(screen.getByTestId("browse-subtab-projects")).toHaveTextContent("项目 (2)");
		expect(screen.getByTestId("browse-subtab-tasks")).toHaveTextContent("任务 (1)");
		expect(screen.getByTestId("browse-subtab-recurrences")).toHaveTextContent("周期任务 (2)");
		expect(screen.getByTestId("browse-subtab-closed")).toHaveTextContent("已结束 (2)");
		expect(screen.getByTestId("browse-subtab-trash")).toHaveTextContent("回收站 (1)");
		expect(within(screen.getByTestId("projects-list-panel")).queryByRole("heading", { level: 3 })).toBeNull();

		// Default sort is createdAt desc (Alpha Project created 04-05 before Beta Project 04-02)
		const projList = screen.getByTestId("projects-list-panel");
		expect(within(projList).queryByTestId("project-card-proj-done")).toBeNull();
		const cardsCreated = within(projList).getAllByTestId(/^project-card-/);
		expect(cardsCreated.map((el) => el.getAttribute("data-testid"))).toEqual([
			"project-card-proj-alpha",
			"project-card-proj-open",
		]);

		// Sort by Name puts Alpha before Beta; Search filters by notes & area name
		fireEvent.change(screen.getByTestId("browse-sort-select"), { target: { value: "name" } });
		fireEvent.change(screen.getByTestId("browse-search-input"), { target: { value: "alpha-keyword" } });
		expect(within(projList).getAllByTestId(/^project-card-/)).toHaveLength(1);
		expect(within(projList).getByTestId("project-card-proj-open")).toBeInTheDocument();
		// Search by localized area name ("学习" -> Alpha Project)
		fireEvent.change(screen.getByTestId("browse-search-input"), { target: { value: "学习" } });
		expect(within(projList).getAllByTestId(/^project-card-/)).toHaveLength(1);
		expect(within(projList).getByTestId("project-card-proj-alpha")).toBeInTheDocument();
		fireEvent.change(screen.getByTestId("browse-search-input"), { target: { value: "" } });

		// Select Beta Project -> detail shows both Active & Done child tasks and supports inline task add
		fireEvent.click(screen.getByTestId("project-card-proj-open"));
		const detailPanel = screen.getByTestId("project-detail-panel");
		expect(within(detailPanel).getByTestId("project-task-pt-active")).toBeInTheDocument();
		expect(within(detailPanel).getByTestId("project-task-pt-done")).toBeInTheDocument();

		fireEvent.change(within(detailPanel).getByTestId("project-new-task-input"), {
			target: { value: "Direct project subtask" },
		});
		fireEvent.submit(within(detailPanel).getByTestId("project-new-task-form"));
		await waitFor(() => expect(captureCalls).toHaveLength(1));
		expect(captureCalls[0]).toEqual({ title: "Direct project subtask", projectId: "proj-open" });
		await waitFor(() => expect(triageCalls).toHaveLength(1));

		// Tasks sub-tab shows standalone open tasks without Ready badge or redundant h3
		fireEvent.click(screen.getByTestId("browse-subtab-tasks"));
		const tasksPanel = await screen.findByTestId("browse-tasks-panel");
		expect(within(tasksPanel).queryByRole("heading", { level: 3 })).toBeNull();
		expect(within(tasksPanel).getByTestId("browse-task-st-open")).toHaveTextContent("Standalone Task A");
		expect(tasksPanel).not.toHaveTextContent(/就绪|Ready/);

		// Recurrences sub-tab: clicking opens RecurrenceEditor & updates/deletes via PATCH/DELETE /recurrence/:id
		fireEvent.click(screen.getByTestId("browse-subtab-recurrences"));
		const recPanel = await screen.findByTestId("browse-recurrences-panel");
		expect(within(recPanel).queryByRole("heading", { level: 3 })).toBeNull();
		fireEvent.click(within(recPanel).getByTestId("recurrence-rule-rule-1"));
		const recModal = await screen.findByTestId("recurrence-editor-modal");
		expect(recModal).not.toHaveTextContent(/ID:|v2/);
		const recFooter = recModal.querySelector(".editor-footer-actions") as HTMLElement;
		expect(recFooter).not.toBeNull();
		expect(within(recFooter).getByTestId("recurrence-editor-delete")).not.toHaveClass("btn-sm");
		expect(within(recFooter).getByTestId("recurrence-editor-save")).not.toHaveClass("btn-sm");
		expect((within(recModal).getByTestId("re-area-area-work") as HTMLInputElement).disabled).toBe(true);
		fireEvent.change(within(recModal).getByLabelText(zh.recurrenceEditor.titleLabel), {
			target: { value: "Weekly Sync Updated" },
		});
		fireEvent.click(within(recModal).getByTestId("recurrence-editor-active-false"));
		fireEvent.submit(within(recModal).getByTestId("recurrence-editor-form"));
		await waitFor(() => expect(updateRecCalls).toHaveLength(1));
		expect(updateRecCalls[0]).toEqual({
			id: "rule-1",
			payload: expect.objectContaining({
				expectedVersion: 2,
				title: "Weekly Sync Updated",
				active: false,
			}),
		});
		expect(updateRecCalls[0]?.payload.areaId).toBeUndefined();
		await waitFor(() => expect(screen.queryByTestId("recurrence-editor-modal")).toBeNull());

		// Reopen RecurrenceEditor and test minimal Confirm/Cancel delete
		fireEvent.click(within(recPanel).getByTestId("recurrence-rule-rule-1"));
		const recModalDel = await screen.findByTestId("recurrence-editor-modal");
		fireEvent.click(within(recModalDel).getByTestId("recurrence-editor-delete"));
		expect(within(recModalDel).queryByText(zh.recurrenceEditor.confirmDeletePrompt)).toBeNull();
		expect(within(recModalDel).getByTestId("recurrence-editor-confirm-delete")).toHaveTextContent("确认");
		fireEvent.click(within(recModalDel).getByTestId("recurrence-editor-confirm-delete"));
		await waitFor(() => expect(deleteRecCalls).toHaveLength(1));
		expect(deleteRecCalls[0]).toEqual({ id: "rule-1", expectedVersion: 2 });
		await waitFor(() => expect(screen.queryByTestId("recurrence-editor-modal")).toBeNull());

		// Closed sub-tab isolates project children, hides inactive/historical recurrence rules, badges Abandoned only
		fireEvent.click(screen.getByTestId("browse-subtab-closed"));
		const closedPanel = await screen.findByTestId("browse-closed-panel");
		expect(within(closedPanel).queryByRole("heading", { level: 3 })).toBeNull();
		expect(within(closedPanel).queryByTestId("closed-task-pt-done")).toBeNull();
		expect(within(closedPanel).getByTestId("closed-task-st-closed")).toBeInTheDocument();
		expect(within(closedPanel).getByTestId("closed-abandoned-badge-st-closed")).toHaveTextContent("放弃");
		const closedProjRow = within(closedPanel).getByTestId("closed-project-proj-done");
		expect(closedProjRow).toBeInTheDocument();
		expect(closedProjRow).not.toHaveTextContent("已完成");
		expect(within(closedPanel).queryByTestId("closed-rule-rule-inactive")).toBeNull();

		// Trash sub-tab excludes recurrence-derived tasks from outer view and restores standalone task to original location
		fireEvent.click(screen.getByTestId("browse-subtab-trash"));
		const trashPanel = await screen.findByTestId("browse-trash-panel");
		expect(within(trashPanel).queryByRole("heading", { level: 3 })).toBeNull();
		expect(within(trashPanel).queryByTestId("trash-task-del-rec")).toBeNull();
		expect(within(trashPanel).getByTestId("trash-task-del-1")).toHaveTextContent("Deleted note");
		const recallBtn1 = within(trashPanel).getByTestId("recall-task-del-1");
		expect(recallBtn1).toHaveTextContent("恢复");
		fireEvent.click(recallBtn1);
		await waitFor(() => expect(restoreCalls).toHaveLength(1));
		expect(restoreCalls[0]).toEqual({
			id: "del-1",
			payload: { expectedVersion: 3 },
		});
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
			activePoolTasks: [],
			activePoolProjects: [],
			waitingPoolTasks: [],
			inactivePoolTasks: [],
			inactivePoolProjects: [],
			inactivePoolRecurrences: [],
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

		const conflictSection = await screen.findByTestId("review-conflicts-section");
		expect(conflictSection).toHaveClass("panel-accent-danger");
		const conflictCard = within(conflictSection).getByTestId("conflict-item-conf-1");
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

describe("Review 4-Section MECE Layout, Aging Badges, and Pool Quick Actions", () => {
	it("renders 4 MECE sections & summary stats, handles aging badges, quick actions, and collapsed Inactive Pool", async () => {
		const commitCalls: Array<{ id: string; expectedVersion: number | undefined }> = [];
		const transitionCalls: Array<{ id: string; payload: TransitionTaskPayload }> = [];
		const updateCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];

		const activeAgingTask = makeTask({
			id: tid("ap-aging"),
			title: "Stale Active Task",
			areaId: aid("area-work"),
			version: 3,
		});
		const activeFreshTask = makeTask({
			id: tid("ap-fresh"),
			title: "Fresh Active Task",
			recurrenceRuleId: rid("in-rule"),
			occurrenceIndex: 1,
			version: 2,
		});
		const activeAgingProject = makeProject({
			id: pid("ap-proj-aging"),
			title: "Active Aging Project",
			areaId: aid("area-study"),
			version: 4,
		});
		const stalledProject = makeProject({
			id: pid("exc-stalled"),
			title: "Stalled Project",
			version: 1,
		});
		const waitingOnlyProject = makeProject({
			id: pid("wp-proj"),
			title: "Waiting Only Proj",
			version: 2,
		});
		const waitingProjChild = makeTask({
			id: tid("wp-proj-child"),
			title: "Child Waiting Item",
			projectId: waitingOnlyProject.id,
			lifecycle: {
				status: "Waiting",
				waitingOn: DEFAULT_WAITING_ON,
				waitingSince: TEST_NOW_UTC,
				followUpAt: null,
			},
			version: 1,
		});
		const waitingAgingTask = makeTask({
			id: tid("wp-aging"),
			title: "Aging Waiting Task",
			lifecycle: {
				status: "Waiting",
				waitingOn: DEFAULT_WAITING_ON,
				waitingSince: TEST_NOW_UTC,
				followUpAt: null,
			},
			version: 5,
		});
		const waitingFreshTask = makeTask({
			id: tid("wp-fresh"),
			title: "Fresh Waiting Task",
			lifecycle: {
				status: "Waiting",
				waitingOn: DEFAULT_WAITING_ON,
				waitingSince: TEST_NOW_UTC,
				followUpAt: null,
			},
			version: 2,
		});
		const inactiveTask = makeTask({
			id: tid("in-task"),
			title: "Incubated Idea",
			lifecycle: { status: "Someday", parkedAt: TEST_NOW_UTC, lastReviewedAt: null },
			version: 6,
		});
		const inactiveProject = makeProject({
			id: pid("in-proj"),
			title: "OnHold Project",
			status: "OnHold",
			version: 3,
		});
		const inactiveRule = makeRecurrenceRule({
			id: rid("in-rule"),
			title: "Paused Weekly",
			active: false,
			version: 2,
		});

		const taskById = new Map<string, Task>([
			[activeAgingTask.id, activeAgingTask],
			[activeFreshTask.id, activeFreshTask],
			[waitingProjChild.id, waitingProjChild],
			[waitingAgingTask.id, waitingAgingTask],
			[waitingFreshTask.id, waitingFreshTask],
			[inactiveTask.id, inactiveTask],
		]);

		const review: ReviewWindow = {
			localDate: TEST_DATE,
			stalledProjects: [stalledProject],
			waitingOnlyProjects: [
				{
					project: waitingOnlyProject,
					waitingTasks: [waitingProjChild],
					earliestFollowUpAt: null,
					ageDays: 10,
					thresholdDays: 7,
					isAging: true,
				},
			],
			dependencyBrokenTasks: [],
			blockedBySomedayTasks: [],
			agingInProgressTasks: [],
			agingWaitingTasks: [{ task: waitingAgingTask, ageDays: 12, thresholdDays: 7 }],
			dueSomedayTasks: [],
			unresolvedConflicts: [],
			inboxCount: 0,
			activePoolTasks: [
				{ task: activeAgingTask, ageDays: 9, thresholdDays: 7, isAging: true },
				{ task: activeFreshTask, ageDays: 2, thresholdDays: 7, isAging: false },
			],
			activePoolProjects: [
				{
					project: activeAgingProject,
					latestActivityAt: TEST_NOW_UTC,
					ageDays: 8,
					thresholdDays: 7,
					isAging: true,
				},
			],
			waitingPoolTasks: [
				{ task: waitingAgingTask, ageDays: 12, thresholdDays: 7, isAging: true },
				{ task: waitingFreshTask, ageDays: 1, thresholdDays: 7, isAging: false },
			],
			inactivePoolTasks: [inactiveTask],
			inactivePoolProjects: [inactiveProject],
			inactivePoolRecurrences: [inactiveRule],
		};

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [activeAgingProject, stalledProject, waitingOnlyProject, inactiveProject],
				tasks: [...taskById.values()],
				recurrenceRules: [inactiveRule],
			}),
			getReviewWindow: async () => review,
			commitForToday: async (id, payload) => {
				commitCalls.push({ id, expectedVersion: payload.expectedVersion });
				const baseTask = taskById.get(id) ?? activeAgingTask;
				return { status: "applied", task: baseTask, changedTasks: [baseTask] };
			},
			transitionTask: async (id, payload) => {
				transitionCalls.push({ id, payload });
				const baseTask = taskById.get(id) ?? activeAgingTask;
				return {
					status: "applied",
					task: {
						...baseTask,
						lifecycle: { status: payload.targetStatus },
						version: baseTask.version + 1,
					} as Task,
					changedTasks: [baseTask],
				};
			},
			updateTask: async (id, payload) => {
				updateCalls.push({ id, payload });
				const baseTask = taskById.get(id) ?? waitingAgingTask;
				return { status: "applied", task: baseTask, changedTasks: [baseTask] };
			},
		});

		render(<App api={api} initialTab="review" pollAlertsMs={0} />);

		// Top summary stat boxes are removed; section headings carry MECE totals (excluding inactive recurrences); conflicts section, inbox badge, and openProjects button are hidden
		await screen.findByTestId("review-view");
		expect(screen.queryByTestId("review-stat-exceptions")).toBeNull();
		expect(screen.queryByTestId("review-stat-active-pool")).toBeNull();
		expect(screen.queryByTestId("review-stat-waiting-pool")).toBeNull();
		expect(screen.queryByTestId("review-stat-inactive-pool")).toBeNull();
		expect(screen.getByTestId("review-exceptions-section")).toHaveTextContent("(1)");
		expect(screen.getByTestId("review-active-pool-section")).toHaveTextContent("(3)");
		expect(screen.getByTestId("review-waiting-pool-section")).toHaveTextContent("(3)");
		expect(screen.getByTestId("review-inactive-toggle")).toHaveTextContent("(2)");
		expect(screen.queryByTestId("review-conflicts-section")).toBeNull();
		expect(screen.queryByTestId("review-inbox-badge")).toBeNull();
		expect(screen.queryByRole("button", { name: zh.review.openProjects })).toBeNull();
		expect(screen.queryByRole("heading", { level: 2 })).toBeNull();

		// Active Pool: aging badge ONLY when isAging === true, NO Mark Reviewed button, quick actions work
		const activeSection = screen.getByTestId("review-active-pool-section");
		expect(within(activeSection).getByTestId("review-active-tasks-list")).toHaveTextContent("任务 (2)");
		expect(within(activeSection).getByTestId("review-active-projects-list")).toHaveTextContent("项目 (1)");
		expect(within(activeSection).getByTestId("aging-badge-ap-aging")).toHaveTextContent("已老化 9 天");
		expect(within(activeSection).queryByTestId("aging-badge-ap-fresh")).toBeNull();
		expect(within(activeSection).queryByRole("button", { name: /已重审|Mark Reviewed/ })).toBeNull();
		expect(within(activeSection).getByTestId("aging-project-badge-ap-proj-aging")).toHaveTextContent(
			"已老化 8 天",
		);

		// Star toggle on activePoolTask does not open TaskEditor
		fireEvent.click(within(activeSection).getByTestId("priority-star-ap-aging"));
		await waitFor(() => expect(updateCalls).toHaveLength(1));
		expect(updateCalls[0]).toEqual({ id: "ap-aging", payload: { priority: "P1", expectedVersion: 3 } });
		expect(screen.queryByTestId("task-editor-modal")).toBeNull();

		// Add to Today from Active Pool
		fireEvent.click(within(activeSection).getByTestId("review-active-today-ap-aging"));
		await waitFor(() => expect(commitCalls).toHaveLength(1));
		expect(commitCalls[0]).toEqual({ id: "ap-aging", expectedVersion: 3 });

		// Move to Inactive from Active Pool (via ⋯ overflow)
		fireEvent.click(within(activeSection).getByTestId("review-active-more-ap-fresh"));
		fireEvent.click(within(activeSection).getByTestId("review-active-inactive-ap-fresh"));
		await waitFor(() => expect(transitionCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "ap-fresh",
			payload: { targetStatus: "Someday", expectedVersion: 2 },
		});

		// Complete recurring task directly from Active Pool (via left CompleteCircleButton)
		expect(within(activeSection).queryByTestId("review-active-drop-ap-fresh")).toBeNull();
		fireEvent.click(within(activeSection).getByTestId("review-active-done-ap-fresh"));
		await waitFor(() => expect(transitionCalls).toHaveLength(2));
		expect(transitionCalls[1]).toEqual({
			id: "ap-fresh",
			payload: { targetStatus: "Done", expectedVersion: 2 },
		});

		// Waiting Pool: waitingOnlyProject + waitingPoolTasks with Move to Inactive + Add to Today
		const waitingSection = screen.getByTestId("review-waiting-pool-section");
		expect(within(waitingSection).getByTestId("review-waiting-projects-section")).toHaveTextContent("项目 (1)");
		expect(within(waitingSection).getByTestId("review-waiting-tasks-list")).toHaveTextContent("任务 (2)");
		expect(within(waitingSection).getByTestId("aging-waiting-project-badge-wp-proj")).toHaveTextContent(
			"已老化 10 天",
		);
		expect(within(waitingSection).getByTestId("aging-waiting-badge-wp-aging")).toHaveTextContent(
			"已老化 12 天",
		);
		expect(within(waitingSection).queryByTestId("aging-waiting-badge-wp-fresh")).toBeNull();

		// Verify folded Variant C button order + primary-blue rule across Active Pool ([✓, Add to Today (primary), ★, ⋯])
		const activeBtns = within(within(activeSection).getByTestId("active-pool-task-ap-fresh")).getAllByRole("button");
		expect(activeBtns.map((b) => b.textContent)).toEqual(["✓", "加入今日", "☆", "⋯"]);
		expect(activeBtns[1]).toHaveClass("btn-primary");

		// Reset Waiting Aging button is removed; Waiting Pool directly shows [✓, Add to Today (primary), ★, ⋯]
		expect(within(waitingSection).queryByTestId("review-reset-aging-wp-aging")).toBeNull();
		const waitingBtns = within(within(waitingSection).getByTestId("waiting-pool-task-wp-aging")).getAllByRole("button");
		expect(waitingBtns.map((b) => b.textContent)).toEqual(["✓", "加入今日", "☆", "⋯"]);
		expect(waitingBtns[1]).toHaveClass("btn-primary");

		// Add to Today on Waiting task transitions Waiting -> Active first, then commits new version
		fireEvent.click(within(waitingSection).getByTestId("review-waiting-today-wp-aging"));
		await waitFor(() => expect(commitCalls).toHaveLength(2));
		expect(transitionCalls[2]).toEqual({
			id: "wp-aging",
			payload: { targetStatus: "Active", expectedVersion: 5 },
		});
		expect(commitCalls[1]).toEqual({ id: "wp-aging", expectedVersion: 6 });

		// Complete on Waiting task transitions Waiting -> Done cleanly ([Complete, Add to Today, Reset Aging, ★])
		expect(within(waitingSection).queryByTestId("review-waiting-inactive-wp-fresh")).toBeNull();
		fireEvent.click(within(waitingSection).getByTestId("review-waiting-done-wp-fresh"));
		await waitFor(() => expect(transitionCalls).toHaveLength(4));
		expect(transitionCalls[3]).toEqual({
			id: "wp-fresh",
			payload: { targetStatus: "Done", expectedVersion: 2 },
		});

		// Inactive Pool: collapsed by default, total excludes inactive recurrences
		const inactiveToggle = screen.getByTestId("review-inactive-toggle");
		expect(inactiveToggle).toHaveAttribute("aria-expanded", "false");
		expect(inactiveToggle).toHaveTextContent("非活跃池 (2)");
		expect(screen.queryByTestId("review-inactive-expanded")).toBeNull();

		// Expand Inactive Pool -> ZERO aging badges, ZERO inactive recurrences list, editors & Add to Today work
		fireEvent.click(inactiveToggle);
		const inactiveExpanded = await screen.findByTestId("review-inactive-expanded");
		expect(inactiveExpanded).not.toHaveTextContent(/已老化|Aging \d+d/);
		expect(within(inactiveExpanded).queryByTestId("review-inactive-recurrences-list")).toBeNull();
		expect(within(inactiveExpanded).queryByTestId("inactive-pool-recurrence-in-rule")).toBeNull();

		// Add to Today from Inactive Pool transitions Someday -> Active -> commitForToday
		fireEvent.click(within(inactiveExpanded).getByTestId("review-inactive-today-in-task"));
		await waitFor(() => expect(commitCalls).toHaveLength(3));
		expect(transitionCalls[4]).toEqual({
			id: "in-task",
			payload: { targetStatus: "Active", expectedVersion: 6 },
		});
		expect(commitCalls[2]).toEqual({ id: "in-task", expectedVersion: 7 });

		// Two-click on inactive project: 1st click expands, 2nd click opens ProjectEditor
		const inactiveProjCard = within(inactiveExpanded).getByTestId("inactive-pool-project-in-proj");
		fireEvent.click(inactiveProjCard);
		expect(screen.queryByTestId("project-editor-modal")).toBeNull();
		expect(within(inactiveProjCard).getByTestId("review-project-children-in-proj")).toBeInTheDocument();
		fireEvent.click(inactiveProjCard);
		expect(await screen.findByTestId("project-editor-modal")).toBeInTheDocument();
		fireEvent.keyDown(window, { key: "Escape" });

		// Switch to English and check Round 8 Review headings, "Aging 9d" / "Aging 12d" / "Reset Aging" / "Inactive Pool (2)"
		fireEvent.click(screen.getByTestId("header-lang-en"));
		expect(within(activeSection).getByTestId("review-active-tasks-list")).toHaveTextContent("Tasks (2)");
		expect(within(activeSection).getByTestId("review-active-projects-list")).toHaveTextContent("Projects (1)");
		expect(within(waitingSection).getByTestId("review-waiting-projects-section")).toHaveTextContent("Projects (1)");
		expect(within(waitingSection).getByTestId("review-waiting-tasks-list")).toHaveTextContent("Tasks (2)");
		expect(within(activeSection).getByTestId("aging-badge-ap-aging")).toHaveTextContent("Aging 9d");
		expect(within(waitingSection).getByTestId("aging-waiting-badge-wp-aging")).toHaveTextContent("Aging 12d");
		expect(within(waitingSection).queryByTestId("review-reset-aging-wp-aging")).toBeNull();
		expect(inactiveToggle).toHaveTextContent("Inactive Pool (2)");
		expect(screen.queryByRole("button", { name: en.review.openProjects })).toBeNull();
		expect(screen.queryByTestId("review-inbox-badge")).toBeNull();
	});
});


describe("Inbox isolation, Waiting->Active in TaskEditor, and English Round 4 labels", () => {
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
		const deletedEnTask = makeTask({
			id: tid("del-en-1"),
			title: "Deleted English Task",
			deletedAt: TEST_NOW_UTC,
			version: 2,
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
				tasks: [waitingTask, somedayTask, deletedEnTask],
			}),
			getTodayWindow: async () => todayWin,
			transitionTask: async (id, payload) => {
				transitionCalls.push({ id, payload });
				return { status: "applied", task: waitingTask, changedTasks: [waitingTask] };
			},
		});

		render(<App api={api} initialTab="today" pollAlertsMs={0} />);

		expect(await screen.findByTestId("tab-projects")).toHaveTextContent("All");
		expect(screen.getByTestId("tab-inbox")).toHaveTextContent("Inbox");
		expect(screen.getByTestId("sidebar-create-btn")).toHaveTextContent("+ New");
		expect(screen.getByTestId("today-committed-section")).toHaveTextContent("Today Tasks");
		expect(screen.getByTestId("today-committed-section")).not.toHaveTextContent("Ready");

		// Open TaskEditor from Today row -> Waiting strictly filters ALLOWED_TASK_TRANSITIONS
		fireEvent.click(screen.getByTestId("today-item-wait-en-1"));
		const editor = await screen.findByTestId("task-editor-modal");
		expect(within(editor).getByRole("heading", { level: 2 })).toHaveTextContent("Edit");
		expect(within(editor).getByTestId("task-editor-entity-badge")).toHaveTextContent("Task");
		const statusRadios = [...within(editor).getByTestId("task-editor-status").querySelectorAll('input[type="radio"]')] as HTMLInputElement[];
		expect(statusRadios.map((r) => r.value)).toEqual(["Inbox", "Active", "Waiting", "Someday", "Done", "Dropped"]);
		expect(statusRadios.filter((r) => !r.disabled).map((r) => r.value)).toEqual(["Active", "Waiting", "Someday", "Done", "Dropped"]);
		expect(statusRadios.filter((r) => !r.disabled).map((r) => r.closest("label")?.textContent)).toEqual([
			"Active",
			"Waiting",
			"Inactive",
			"Completed",
			"Abandoned",
		]);
		expect(within(editor).getByRole("button", { name: "Delete" })).toBeInTheDocument();

		fireEvent.click(within(editor).getByTestId("task-editor-status-Active"));
		fireEvent.submit(within(editor).getByTestId("task-editor-form"));
		await waitFor(() => expect(transitionCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "wait-en-1",
			payload: { targetStatus: "Active", expectedVersion: 5 },
		});
		await waitFor(() => expect(screen.queryByTestId("task-editor-modal")).toBeNull());

		// Switch to All tab to inspect English labels across sub-tabs
		fireEvent.keyDown(document.body, { key: "5" });
		const projList = await screen.findByTestId("projects-list-panel");
		expect(screen.getByTestId("browse-subtab-recurrences")).toHaveTextContent("Recurring Tasks");
		expect(within(projList).getByTestId("project-card-proj-hold-en")).toHaveTextContent("Paused Initiative");
		fireEvent.click(screen.getByTestId("browse-subtab-closed"));
		expect(await screen.findByTestId("closed-project-proj-drop-en")).toHaveTextContent("Cancelled Initiative");
		fireEvent.click(screen.getByTestId("browse-subtab-tasks"));
		expect(await screen.findByTestId("browse-task-someday-en-1")).toHaveTextContent("Future idea");
		expect(within(screen.getByTestId("browse-task-someday-en-1")).getByTestId("alert-color-bar-none")).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("browse-subtab-trash"));
		expect(await screen.findByTestId("recall-task-del-en-1")).toHaveTextContent("Restore");

		// Switch to Lookahead tab to verify "Upcoming Start Dates" English heading
		fireEvent.keyDown(document.body, { key: "3" });
		const enLookaheadSched = await screen.findByTestId("lookahead-scheduled-section");
		expect(enLookaheadSched).toHaveTextContent("Upcoming Start Dates (0)");
		expect(screen.getByTestId("lookahead-warnings-section")).toHaveTextContent("Upcoming Warnings (0)");
		expect(screen.getByTestId("lookahead-deadlines-section")).toHaveTextContent("Upcoming Deadlines (0)");
		expect(screen.getByTestId("lookahead-followups-section")).toHaveTextContent("Upcoming Follow-Ups (0)");
	});
});

describe("Settings removes Vacation Mode, enables Aging Days label, hides area CRUD/nudge window, and validates thresholds", () => {
	it("removes vacationMode from header and settings, shows Aging Days (#set-ip-aging), switches zh <-> en, and validates integers", async () => {
		const updateSettingsSpy = vi.fn(async (_payload: UpdateSettingsPayload) => ({
			settings: TEST_SETTINGS,
		}));

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot({ ...TEST_SETTINGS, vacationMode: true }),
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
		// Vacation Mode removed from both header and Settings
		expect(screen.queryByText(/休假|vacation/i)).toBeNull();
		expect(screen.queryByLabelText(/休假|vacation/i)).toBeNull();
		expect(form.querySelector("#set-vacation")).toBeNull();

		// Aging Days (#set-ip-aging) enabled with label "老化天数" and default 7
		const ipAgingInput = within(form).getByLabelText(zh.settings.inProgressAgingDays) as HTMLInputElement;
		expect(ipAgingInput.value).toBe("7");

		// Fixed Area radio group (All + 4 fixed)
		expect(screen.getByTestId("settings-area-all")).toBeInTheDocument();
		expect(screen.getByTestId("settings-area-area-life")).toBeInTheDocument();
		expect(screen.getByTestId("settings-area-area-work")).toBeInTheDocument();
		expect(screen.getByTestId("settings-area-area-study")).toBeInTheDocument();
		expect(screen.getByTestId("settings-area-area-other")).toBeInTheDocument();

		// Round 8: todayWipCap, defaultAlertLevel, and alertTickIntervalMs are hidden in SettingsView
		expect(form.querySelector("#set-wip-cap")).toBeNull();
		expect(form.querySelector("#set-default-alert")).toBeNull();
		expect(form.querySelector("#set-tick-ms")).toBeNull();
		expect(screen.queryByRole("heading", { level: 2 })).toBeNull();

		// Switch language to English via Settings switcher
		fireEvent.click(screen.getByTestId("lang-btn-en"));
		expect(localStorage.getItem(LANG_STORAGE_KEY)).toBe("en");
		expect(within(form).queryByLabelText(en.settings.todayWipCap)).toBeNull();
		expect(within(form).getByLabelText("Aging Days")).toBeInTheDocument();
		expect(within(form).getByText("All Areas")).toBeInTheDocument();
		expect(within(form).getByRole("button", { name: "Save" })).toBeInTheDocument();

		// Set invalid Lookahead Horizon Days and Aging Days
		fireEvent.change(within(form).getByLabelText(en.settings.lookaheadHorizonDays), {
			target: { value: "0" },
		});
		fireEvent.change(within(form).getByLabelText(en.settings.inProgressAgingDays), {
			target: { value: "0" },
		});

		fireEvent.submit(form);

		expect(await screen.findByTestId("settings-error-lookaheadHorizonDays")).toHaveTextContent(">= 1");
		expect(screen.getByTestId("settings-error-inProgressAgingDays")).toHaveTextContent(">= 1");
		expect(updateSettingsSpy).not.toHaveBeenCalled();

		// Fix inputs, choose Work focus radio, and submit — hidden fields remain silently preserved
		fireEvent.click(screen.getByTestId("settings-area-area-work"));
		fireEvent.change(within(form).getByLabelText(en.settings.lookaheadHorizonDays), {
			target: { value: "21" },
		});
		fireEvent.change(within(form).getByLabelText(en.settings.inProgressAgingDays), {
			target: { value: "10" },
		});
		fireEvent.submit(form);

		await waitFor(() => {
			expect(updateSettingsSpy).toHaveBeenCalledTimes(1);
		});
		expect(updateSettingsSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				activeAreaId: "area-work",
				vacationMode: false,
				todayWipCap: TEST_SETTINGS.todayWipCap,
				lookaheadHorizonDays: 21,
				inProgressAgingDays: 10,
				defaultAlertLevel: TEST_SETTINGS.defaultAlertLevel,
				alertTickIntervalMs: TEST_SETTINGS.alertTickIntervalMs,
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

		fireEvent.click(screen.getByTestId("browse-subtab-tasks"));
		fireEvent.click(await screen.findByTestId("browse-task-crit-1"));
		const editor = await screen.findByTestId("task-editor-modal");
		fireEvent.click(within(editor).getByTestId("task-editor-status-Done"));
		fireEvent.submit(within(editor).getByTestId("task-editor-form"));
		const conflictBanner = await screen.findByTestId("conflict-recorded-banner");
		fireEvent.click(within(conflictBanner).getByRole("button", { name: zh.alerts.resolveInReview }));
		expect(await screen.findByTestId("review-view")).toBeInTheDocument();
	});
});

describe("Round 6 Unification: Exceptions auto-hide, 5-item Paging, Transition Guards, & Project Alert Inheritance", () => {
	it("hides entire Exceptions section when empty, orders Tasks before Projects, and pages pools at 5 items with clamp-on-shrink", async () => {
		const activeTasks = Array.from({ length: 6 }, (_, idx) =>
			makeTask({
				id: tid(`ap-t-${idx + 1}`),
				title: `Paged Task ${idx + 1}`,
				lifecycle: { status: "Active" },
				version: 1,
			}),
		);
		let currentTasks = [...activeTasks];
		const activeProj = makeProject({ id: pid("ap-p-1"), title: "Order Check Project", status: "Active", version: 1 });
		const emptyReview = (): ReviewWindow => ({
			localDate: TEST_DATE,
			stalledProjects: [],
			waitingOnlyProjects: [],
			dependencyBrokenTasks: [],
			blockedBySomedayTasks: [],
			agingInProgressTasks: [],
			agingWaitingTasks: [],
			dueSomedayTasks: [],
			unresolvedConflicts: [],
			inboxCount: 0,
			activePoolTasks: currentTasks.map((task) => ({
				task,
				ageDays: 1,
				thresholdDays: 7,
				isAging: false,
			})),
			activePoolProjects: [
				{
					project: activeProj,
					latestActivityAt: TEST_NOW_UTC,
					ageDays: 1,
					thresholdDays: 7,
					isAging: false,
				},
			],
			waitingPoolTasks: [],
			inactivePoolTasks: [],
			inactivePoolProjects: [],
			inactivePoolRecurrences: [],
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [activeProj],
				tasks: currentTasks,
			}),
			getReviewWindow: async () => emptyReview(),
			transitionTask: async (id, payload) => {
				const found = currentTasks.find((t) => t.id === id) ?? activeTasks[0]!;
				currentTasks = currentTasks.filter((t) => t.id !== id);
				return {
					status: "applied",
					task: { ...found, lifecycle: { status: payload.targetStatus }, version: found.version + 1 } as Task,
					changedTasks: [found],
				};
			},
		});

		render(<App api={api} initialTab="review" pollAlertsMs={0} />);
		await screen.findByTestId("review-active-pool-section");

		// Empty exceptions hides entire exceptions section and both subsections
		expect(screen.queryByTestId("review-exceptions-section")).toBeNull();
		expect(screen.queryByTestId("review-conflicts-section")).toBeNull();
		expect(screen.queryByTestId("review-stalled-projects-section")).toBeNull();

		// Active pool orders Tasks panel BEFORE Projects panel in DOM
		const activePool = screen.getByTestId("review-active-pool-section");
		const tasksList = within(activePool).getByTestId("review-active-tasks-list");
		const projectsList = within(activePool).getByTestId("review-active-projects-list");
		expect(Boolean(tasksList.compareDocumentPosition(projectsList) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

		// Page 1 shows 5 items (#1..#5) and pagination bar "第 1 / 2 页"
		expect(within(tasksList).getAllByTestId(/^active-pool-task-/)).toHaveLength(5);
		expect(within(tasksList).getByTestId("review-active-tasks-page-info")).toHaveTextContent("第 1 / 2 页");
		expect((within(tasksList).getByTestId("review-active-tasks-prev") as HTMLButtonElement).disabled).toBe(true);
		expect((within(tasksList).getByTestId("review-active-tasks-next") as HTMLButtonElement).disabled).toBe(false);

		// Go to Page 2 -> shows only #6 ("Paged Task 6"), Next disabled
		fireEvent.click(within(tasksList).getByTestId("review-active-tasks-next"));
		expect(within(tasksList).getAllByTestId(/^active-pool-task-/)).toHaveLength(1);
		expect(within(tasksList).getByTestId("active-pool-task-ap-t-6")).toBeInTheDocument();
		expect(within(tasksList).getByTestId("review-active-tasks-page-info")).toHaveTextContent("第 2 / 2 页");
		expect((within(tasksList).getByTestId("review-active-tasks-next") as HTMLButtonElement).disabled).toBe(true);

		// Archiving/moving item #6 on page 2 (via ⋯ menu) clamps back to page 1 cleanly (5 items left, no empty page, pagination hidden)
		fireEvent.click(within(tasksList).getByTestId("review-active-more-ap-t-6"));
		fireEvent.click(within(tasksList).getByTestId("review-active-inactive-ap-t-6"));
		await waitFor(() => {
			expect(within(tasksList).queryByTestId("review-active-tasks-pagination")).toBeNull();
		});
		expect(within(tasksList).getAllByTestId(/^active-pool-task-/)).toHaveLength(5);
		expect(within(tasksList).getByTestId("active-pool-task-ap-t-5")).toBeInTheDocument();
	});

	it("enforces Inbox state transitions, Recurrence project inheritance/inactive creation, and ProjectEditor atomic Save", async () => {
		const updateProjCalls: Array<{ id: string; payload: UpdateProjectPayload }> = [];
		const transProjCalls: Array<{ id: string; payload: TransitionProjectPayload }> = [];
		const createRecCalls: unknown[] = [];
		const updateRecCalls: Array<{ id: string; payload: UpdateRecurrencePayload }> = [];

		const activeProj = makeProject({
			id: pid("p-inherit"),
			title: "Alert Work Project",
			status: "Active",
			areaId: aid("area-work"),
			alertLevel: "Nudge",
			hardDeadline: { kind: "date", date: TEST_DATE, tz: DEFAULT_BEIJING_TZ },
			warningLeadDays: 3,
			version: 2,
		});
		const closedProj = makeProject({
			id: pid("p-closed"),
			title: "Closed Parent",
			status: "Completed",
			completedAt: TEST_NOW_UTC,
			areaId: aid("area-study"),
			alertLevel: "Critical",
			version: 4,
		});
		const inboxTask = makeTask({
			id: tid("inb-strict"),
			title: "Strict Inbox Item",
			lifecycle: { status: "Inbox" },
			version: 1,
		});
		const childTask = makeTask({
			id: tid("child-open"),
			title: "Child Open",
			projectId: activeProj.id,
			lifecycle: { status: "Active" },
			version: 1,
		});
		const standaloneRule = makeRecurrenceRule({
			id: rid("rec-bound"),
			title: "Attachable Rule",
			projectId: null,
			areaId: aid("area-life"),
			alertLevel: "Silent",
			active: false,
			version: 3,
		});
		const closedBoundRule = makeRecurrenceRule({
			id: rid("rec-closed-bound"),
			title: "Closed Parent Rule",
			projectId: closedProj.id,
			areaId: null,
			alertLevel: "Critical",
			active: false,
			version: 2,
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [activeProj, closedProj],
				tasks: [inboxTask, childTask],
				recurrenceRules: [standaloneRule, closedBoundRule],
			}),
			createRecurrence: async (payload) => {
				createRecCalls.push(payload);
				return {
					rule: makeRecurrenceRule({
						id: rid("rec-paused-new"),
						title: payload.title,
						projectId: payload.projectId ?? null,
						areaId: payload.areaId ?? null,
						alertLevel: payload.alertLevel ?? "Nudge",
						active: true,
						version: 1,
					}),
					firstTask: makeTask({ id: tid("rec-first-1"), title: payload.title }),
				};
			},
			updateRecurrence: async (id, payload) => {
				updateRecCalls.push({ id, payload });
				return { rule: { ...standaloneRule, ...payload, id: rid(id), version: 4 } as RecurrenceRule };
			},
			transitionProject: async (id, payload) => {
				transProjCalls.push({ id, payload });
				return {
					project: { ...closedProj, id: pid(id), status: payload.targetStatus, version: payload.expectedVersion! + 1 },
				};
			},
			updateProject: async (id, payload) => {
				updateProjCalls.push({ id, payload });
				return { project: { ...closedProj, id: pid(id), version: payload.expectedVersion! + 1 } };
			},
		});

		render(<App api={api} initialTab="inbox" pollAlertsMs={0} />);

		// 1) Inbox Task in TaskEditor strictly forbids Inbox -> Done
		fireEvent.click(await screen.findByTestId("inbox-item-inb-strict"));
		const teModal = await screen.findByTestId("task-editor-modal");
		expect(within(teModal).getByTestId("task-editor-entity-badge")).toHaveTextContent("任务");
		const inbRadios = [...within(teModal).getByTestId("task-editor-status").querySelectorAll('input[type="radio"]')] as HTMLInputElement[];
		expect(inbRadios.map((r) => r.value)).toEqual(["Inbox", "Active", "Waiting", "Someday", "Done", "Dropped"]);
		expect(inbRadios.filter((r) => !r.disabled).map((r) => r.value)).toEqual(["Inbox", "Active", "Waiting", "Someday", "Dropped"]);
		expect((within(teModal).getByTestId("task-editor-status-Done") as HTMLInputElement).disabled).toBe(true);
		fireEvent.keyDown(window, { key: "Escape" });

		// 2) Global Create Modal -> New Recurrence binds to project -> disables & inherits area + popup alert dot; Status=Inactive chains updateRecurrence
		fireEvent.click(screen.getByTestId("sidebar-create-btn"));
		const createModal2 = await screen.findByTestId("create-modal");
		fireEvent.click(within(createModal2).getByTestId("new-task-mode-recurrence"));
		const recForm = await within(createModal2).findByTestId("create-recurrence-form");
		fireEvent.change(within(recForm).getByTestId("rec-create-title"), { target: { value: "Paused Project Routine" } });
		fireEvent.change(within(recForm).getByTestId("rec-create-project"), { target: { value: "p-inherit" } });
		expect((within(recForm).getByTestId("rec-create-area-area-work") as HTMLInputElement).checked).toBe(true);
		expect((within(recForm).getByTestId("rec-create-area-area-work") as HTMLInputElement).disabled).toBe(true);
		const recCreateAlert = within(recForm).getByTestId("rec-create-alert") as HTMLButtonElement;
		expect(recCreateAlert).toHaveAttribute("aria-checked", "false");
		expect(recCreateAlert.disabled).toBe(true);
		fireEvent.click(within(recForm).getByTestId("rec-create-active-false"));
		fireEvent.submit(recForm);

		await waitFor(() => expect(createRecCalls).toHaveLength(1));
		expect(createRecCalls[0]).toEqual(
			expect.objectContaining({
				title: "Paused Project Routine",
				projectId: "p-inherit",
				areaId: null,
				mode: "StrictCalendar",
			}),
		);
		expect((createRecCalls[0] as Record<string, unknown>)["alertLevel"]).toBeUndefined();
		await waitFor(() => expect(updateRecCalls).toHaveLength(1));
		expect(updateRecCalls[0]).toEqual({ id: "rec-paused-new", payload: { expectedVersion: 1, active: false } });
		fireEvent.keyDown(window, { key: "Escape" });

		// 3) Browse Recurrences -> RecurrenceEditor hides mode, attaches open project -> inherits & disables area + alert; closed bound rule disables active="true"
		fireEvent.keyDown(document.body, { key: "5" });
		fireEvent.click(await screen.findByTestId("browse-subtab-recurrences"));
		fireEvent.click(await screen.findByTestId("recurrence-rule-rec-bound"));
		const reModal = await screen.findByTestId("recurrence-editor-modal");
		expect(within(reModal).getByTestId("recurrence-editor-entity-badge")).toHaveTextContent("周期任务");
		expect(within(reModal).queryByLabelText(zh.recurrenceEditor.modeLabel)).toBeNull();
		fireEvent.change(within(reModal).getByTestId("recurrence-editor-project"), { target: { value: "p-inherit" } });
		expect((within(reModal).getByTestId("re-area-area-work") as HTMLInputElement).checked).toBe(true);
		expect((within(reModal).getByTestId("re-area-area-work") as HTMLInputElement).disabled).toBe(true);
		const reAlert = within(reModal).getByTestId("recurrence-editor-alert") as HTMLButtonElement;
		expect(reAlert).toHaveAttribute("aria-checked", "false");
		expect(reAlert.disabled).toBe(true);
		fireEvent.keyDown(window, { key: "Escape" });

		// Open inactive rule bound to closed parent in Browse Recurrences tab -> closedProjectHint & active=true disabled
		fireEvent.click(screen.getByTestId("browse-subtab-recurrences"));
		fireEvent.click(await screen.findByTestId("recurrence-rule-rec-closed-bound"));
		const reClosedModal = await screen.findByTestId("recurrence-editor-modal");
		expect((within(reClosedModal).getByTestId("re-area-area-study") as HTMLInputElement).disabled).toBe(true);
		const reClosedAlert = within(reClosedModal).getByTestId("recurrence-editor-alert") as HTMLButtonElement;
		expect(reClosedAlert).toHaveAttribute("aria-checked", "true");
		expect(reClosedAlert.disabled).toBe(true);
		expect(within(reClosedModal).getByTestId("recurrence-editor-closed-project-hint")).toBeInTheDocument();
		const activeRadio = within(reClosedModal).getByTestId("recurrence-editor-active-true") as HTMLInputElement;
		expect(activeRadio.disabled).toBe(true);
		fireEvent.keyDown(window, { key: "Escape" });

		// 4) Browse Closed Project -> ProjectEditor unified Status -> Active + rename chains transitionProject then updateProject
		fireEvent.click(screen.getByTestId("browse-subtab-closed"));
		fireEvent.click(await screen.findByTestId("closed-project-p-closed"));
		const peClosed = await screen.findByTestId("project-editor-modal");
		fireEvent.click(within(peClosed).getByTestId("project-editor-status-Active"));
		fireEvent.change(within(peClosed).getByLabelText(zh.projectEditor.titleLabel), {
			target: { value: "Reopened Parent" },
		});
		fireEvent.submit(within(peClosed).getByTestId("project-editor-form"));
		await waitFor(() => expect(transProjCalls).toHaveLength(1));
		expect(transProjCalls[0]).toEqual({ id: "p-closed", payload: { targetStatus: "Active", expectedVersion: 4 } });
		await waitFor(() => expect(updateProjCalls).toHaveLength(1));
		expect(updateProjCalls[0]).toEqual({
			id: "p-closed",
			payload: expect.objectContaining({
				expectedVersion: 5,
				title: "Reopened Parent",
			}),
		});
		fireEvent.keyDown(window, { key: "Escape" });

		// 5) Browse Active Project -> conditional closure prompt appears when switching Active -> Completed with open children
		fireEvent.click(screen.getByTestId("browse-subtab-projects"));
		fireEvent.click(await screen.findByTestId("project-card-p-inherit"));
		fireEvent.click(await screen.findByTestId("open-project-editor-p-inherit"));
		const peActive = await screen.findByTestId("project-editor-modal");
		expect(within(peActive).getByTestId("project-editor-lead")).toHaveValue(3);
		expect(within(peActive).queryByTestId("project-editor-closure-prompt")).toBeNull();
		fireEvent.click(within(peActive).getByTestId("project-editor-status-Completed"));
		expect(within(peActive).getByTestId("project-editor-closure-prompt")).toBeInTheDocument();
		fireEvent.submit(within(peActive).getByTestId("project-editor-form"));
		await waitFor(() => expect(transProjCalls).toHaveLength(2));
		expect(transProjCalls[1]).toEqual({
			id: "p-inherit",
			payload: {
				targetStatus: "Completed",
				expectedVersion: 2,
				childDisposition: "complete_remaining",
			},
		});
	});
});

describe("Round 7: Alert Color Bar & Dot Toggle, Review Two-Click Expand/Edit, and Browse Trash Project/Recurrence Restore", () => {
	it("shows AlertColorBar only when dated and wires PopupAlertDotToggle across Create and Edit forms", async () => {
		const captureCalls: CaptureTaskPayload[] = [];
		const createProjCalls: Array<Record<string, unknown>> = [];
		const updateTaskCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const updateProjCalls: Array<{ id: string; payload: UpdateProjectPayload }> = [];

		const undatedTask = makeTask({
			id: tid("r7-undated"),
			title: "Undated Standalone",
			lifecycle: { status: "Active" },
			alertLevel: "Critical",
			version: 1,
		});
		const datedViewTask = makeTask({
			id: tid("r7-view"),
			title: "Dated View Task",
			lifecycle: { status: "Active" },
			scheduled: TEST_DATE,
			alertLevel: "Nudge",
			version: 1,
		});
		const datedPopupTask = makeTask({
			id: tid("r7-popup"),
			title: "Dated Popup Task",
			lifecycle: { status: "Active" },
			hardDeadline: { kind: "date", date: TEST_DATE, tz: DEFAULT_BEIJING_TZ },
			alertLevel: "Critical",
			version: 2,
		});
		const popupProj = makeProject({
			id: pid("r7-proj-popup"),
			title: "Popup Project",
			status: "Active",
			hardDeadline: { kind: "date", date: TEST_DATE, tz: DEFAULT_BEIJING_TZ },
			alertLevel: "Critical",
			version: 1,
		});
		const boundDatedTask = makeTask({
			id: tid("r7-bound"),
			title: "Bound Dated Task",
			projectId: popupProj.id,
			lifecycle: { status: "Active" },
			scheduled: TEST_DATE,
			alertLevel: "Critical",
			version: 1,
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [popupProj],
				tasks: [undatedTask, datedViewTask, datedPopupTask, boundDatedTask],
			}),
			getTodayWindow: async () => ({
				localDate: TEST_DATE,
				activeAreaId: null,
				items: [
					{
						task: datedViewTask,
						availability: "Ready",
						effectiveAreaId: aid("area-other"),
						matchesActiveArea: true,
						isAdvanceCommitment: false,
					},
					{
						task: datedPopupTask,
						availability: "Ready",
						effectiveAreaId: aid("area-other"),
						matchesActiveArea: true,
						isAdvanceCommitment: false,
					},
				],
				scheduledDueItems: [],
				overdueTriageItems: [],
				wipCount: 2,
				wipCap: 5,
				wipExceeded: false,
			}),
			captureTask: async (payload) => {
				captureCalls.push(payload);
				return { task: undatedTask };
			},
			createProject: async (payload) => {
				createProjCalls.push(payload as unknown as Record<string, unknown>);
				return { project: popupProj };
			},
			updateTask: async (id, payload) => {
				updateTaskCalls.push({ id, payload });
				return { status: "applied", task: { ...datedViewTask, id: tid(id), version: 9 }, changedTasks: [datedViewTask] };
			},
			updateProject: async (id, payload) => {
				updateProjCalls.push({ id, payload });
				return { project: { ...popupProj, id: pid(id), version: 2 } };
			},
		});

		render(<App api={api} initialTab="today" pollAlertsMs={0} />);

		// Today rows render subtle color bar for dated Nudge task and popup color bar for dated Critical task
		const viewRow = await screen.findByTestId("today-item-r7-view");
		const viewBar = within(viewRow).getByTestId("alert-color-bar-view");
		expect(viewBar).toHaveClass("alert-color-bar", "alert-color-bar-subtle");
		const popupRow = screen.getByTestId("today-item-r7-popup");
		const popupBar = within(popupRow).getByTestId("alert-color-bar-popup");
		expect(popupBar).toHaveClass("alert-color-bar", "alert-color-bar-popup");

		// TaskEditor on standalone datedViewTask toggles PopupAlertDotToggle ON -> sends Critical and auto-closes
		fireEvent.click(viewRow);
		const te = await screen.findByTestId("task-editor-modal");
		const teDot = within(te).getByTestId("task-editor-alert");
		expect(teDot).toHaveAttribute("aria-checked", "false");
		fireEvent.click(teDot);
		expect(teDot).toHaveAttribute("aria-checked", "true");
		fireEvent.submit(within(te).getByTestId("task-editor-form"));
		await waitFor(() => expect(updateTaskCalls).toHaveLength(1));
		expect(updateTaskCalls[0]?.payload.alertLevel).toBe("Critical");
		await waitFor(() => expect(screen.queryByTestId("task-editor-modal")).toBeNull());

		// Undated task in Browse -> Standalone Tasks renders transparent alignment AlertColorBar (alert-color-bar-none) & hides TaskEditor dot toggle (saves Silent)
		fireEvent.keyDown(document.body, { key: "5" });
		fireEvent.click(await screen.findByTestId("browse-subtab-tasks"));
		const undatedCard = await screen.findByTestId("browse-task-r7-undated");
		expect(within(undatedCard).queryByTestId("alert-color-bar-view")).toBeNull();
		expect(within(undatedCard).queryByTestId("alert-color-bar-popup")).toBeNull();
		expect(within(undatedCard).getByTestId("alert-color-bar-none")).toHaveClass(
			"alert-color-bar",
			"alert-color-bar-subtle",
		);
		fireEvent.click(undatedCard);
		const teUndated = await screen.findByTestId("task-editor-modal");
		expect(within(teUndated).queryByTestId("task-editor-alert")).toBeNull();
		fireEvent.submit(within(teUndated).getByTestId("task-editor-form"));
		await waitFor(() => expect(updateTaskCalls).toHaveLength(2));
		expect(updateTaskCalls[1]?.payload.alertLevel).toBe("Silent");
		await waitFor(() => expect(screen.queryByTestId("task-editor-modal")).toBeNull());

		// Dated bound task defaults to inherited alertLevel ("true") and allows independent override (Decision 2B)
		fireEvent.click(screen.getByTestId("browse-subtab-projects"));
		const projCard = await screen.findByTestId("project-card-r7-proj-popup");
		expect(within(projCard).getByTestId("alert-color-bar-popup")).toBeInTheDocument();
		fireEvent.click(projCard);
		fireEvent.click(await screen.findByTestId("project-task-r7-bound"));
		const teBound = await screen.findByTestId("task-editor-modal");
		const boundDot = within(teBound).getByTestId("task-editor-alert") as HTMLButtonElement;
		expect(boundDot.disabled).toBe(false);
		expect(boundDot).toHaveAttribute("aria-checked", "true");
		fireEvent.click(boundDot);
		expect(boundDot).toHaveAttribute("aria-checked", "false");
		fireEvent.keyDown(window, { key: "Escape" });

		// ProjectEditor toggles dot OFF -> saves Nudge & auto-closes; reopening and clearing deadline hides dot -> saves Silent
		fireEvent.click(await screen.findByTestId("open-project-editor-r7-proj-popup"));
		const pe = await screen.findByTestId("project-editor-modal");
		const peDot = within(pe).getByTestId("project-editor-alert");
		expect(peDot).toHaveAttribute("aria-checked", "true");
		fireEvent.click(peDot);
		expect(peDot).toHaveAttribute("aria-checked", "false");
		fireEvent.submit(within(pe).getByTestId("project-editor-form"));
		await waitFor(() => expect(updateProjCalls).toHaveLength(1));
		expect(updateProjCalls[0]?.payload.alertLevel).toBe("Nudge");
		await waitFor(() => expect(screen.queryByTestId("project-editor-modal")).toBeNull());

		fireEvent.click(await screen.findByTestId("open-project-editor-r7-proj-popup"));
		const pe2 = await screen.findByTestId("project-editor-modal");
		fireEvent.click(within(pe2).getByRole("button", { name: zh.deadline.dateAria }));
		fireEvent.click(screen.getByRole("button", { name: zh.common.clear }));
		expect(within(pe2).queryByTestId("project-editor-alert")).toBeNull();
		fireEvent.submit(within(pe2).getByTestId("project-editor-form"));
		await waitFor(() => expect(updateProjCalls).toHaveLength(2));
		expect(updateProjCalls[1]?.payload.alertLevel).toBe("Silent");
		await waitFor(() => expect(screen.queryByTestId("project-editor-modal")).toBeNull());

		// Create tab: picking Start Date reveals inline-qc-alert; CreateModal Project tab is always expanded & picking Deadline reveals proj-create-alert
		fireEvent.keyDown(document.body, { key: "1" });
		const taskForm = await screen.findByTestId("inline-quick-create-form");
		fireEvent.click(within(taskForm).getByTestId("inline-qc-expand-toggle"));
		expect(within(taskForm).queryByTestId("inline-qc-alert")).toBeNull();
		fireEvent.click(within(taskForm).getByRole("button", { name: zh.taskEditor.scheduledLabel }));
		fireEvent.click(screen.getByRole("button", { name: zh.datePicker.today }));
		const inlineDot = await within(taskForm).findByTestId("inline-qc-alert");
		expect(inlineDot).toHaveAttribute("aria-checked", "false");
		fireEvent.click(inlineDot);
		fireEvent.change(within(taskForm).getByTestId("inline-qc-title"), { target: { value: "Dated Popup Capture" } });
		fireEvent.submit(taskForm);
		await waitFor(() => expect(captureCalls).toHaveLength(1));
		expect(captureCalls[0]?.alertLevel).toBe("Critical");

		fireEvent.click(screen.getByTestId("sidebar-create-btn"));
		const createModal3 = await screen.findByTestId("create-modal");
		fireEvent.click(within(createModal3).getByTestId("new-task-mode-project"));
		const projForm = await within(createModal3).findByTestId("create-project-form");
		expect(within(projForm).queryByTestId("proj-create-expand-toggle")).toBeNull();
		expect(within(projForm).queryByTestId("proj-create-alert")).toBeNull();
		fireEvent.click(within(projForm).getByRole("button", { name: zh.deadline.dateAria }));
		fireEvent.click(screen.getByRole("button", { name: zh.datePicker.today }));
		const projDot = await within(projForm).findByTestId("proj-create-alert");
		expect(projDot).toHaveAttribute("aria-checked", "false");
		fireEvent.click(within(projForm).getByRole("button", { name: zh.deadline.dateAria }));
		fireEvent.click(screen.getByRole("button", { name: zh.datePicker.today }));
		fireEvent.change(within(projForm).getByLabelText(zh.projects.projectTitle), {
			target: { value: "Dated Nudge Project" },
		});
		fireEvent.submit(projForm);
		await waitFor(() => expect(createProjCalls).toHaveLength(1));
		expect(createProjCalls[0]?.alertLevel).toBe("Nudge");
	});

	it("expands child tasks on 1st click in Review across active/stalled projects and opens ProjectEditor on 2nd click", async () => {
		const activeProj = makeProject({
			id: pid("r7-ap"),
			title: "Active Expand Project",
			status: "Active",
			hardDeadline: { kind: "date", date: TEST_DATE, tz: DEFAULT_BEIJING_TZ },
			alertLevel: "Critical",
			version: 1,
		});
		const stalledProj = makeProject({
			id: pid("r7-stalled"),
			title: "Stalled Expand Project",
			status: "Active",
			alertLevel: "Silent",
			version: 1,
		});
		const activeChild = makeTask({
			id: tid("r7-ap-child"),
			title: "Active Project Child Task",
			projectId: activeProj.id,
			lifecycle: { status: "Active" },
			scheduled: TEST_DATE,
			alertLevel: "Critical",
		});
		const doneChild = makeTask({
			id: tid("r7-stalled-child"),
			title: "Stalled Historical Child",
			projectId: stalledProj.id,
			lifecycle: { status: "Done", completedAt: TEST_NOW_UTC },
		});

		const review: ReviewWindow = {
			localDate: TEST_DATE,
			stalledProjects: [stalledProj],
			waitingOnlyProjects: [],
			dependencyBrokenTasks: [],
			blockedBySomedayTasks: [],
			agingInProgressTasks: [],
			agingWaitingTasks: [],
			dueSomedayTasks: [],
			unresolvedConflicts: [],
			inboxCount: 0,
			activePoolTasks: [],
			activePoolProjects: [
				{
					project: activeProj,
					latestActivityAt: TEST_NOW_UTC,
					ageDays: 1,
					thresholdDays: 7,
					isAging: false,
				},
			],
			waitingPoolTasks: [],
			inactivePoolTasks: [],
			inactivePoolProjects: [],
			inactivePoolRecurrences: [],
		};

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [activeProj, stalledProj],
				tasks: [activeChild, doneChild],
			}),
			getReviewWindow: async () => review,
		});

		render(<App api={api} initialTab="review" pollAlertsMs={0} />);

		// Active pool project: 1st click expands children + shows edit hint, child click opens TaskEditor, 2nd header click opens ProjectEditor
		const apCard = await screen.findByTestId("active-pool-project-r7-ap");
		expect(within(apCard).getByTestId("alert-color-bar-popup")).toBeInTheDocument();
		expect(within(apCard).queryByTestId("review-project-children-r7-ap")).toBeNull();

		fireEvent.click(apCard);
		expect(screen.queryByTestId("project-editor-modal")).toBeNull();
		const apDrawer = within(apCard).getByTestId("review-project-children-r7-ap");
		expect(within(apCard).getByTestId("review-project-edit-hint-r7-ap")).toBeInTheDocument();
		expect(within(apDrawer).getByTestId("review-project-child-r7-ap-child")).toHaveTextContent(
			"Active Project Child Task",
		);

		fireEvent.click(within(apDrawer).getByText("Active Project Child Task"));
		expect(await screen.findByTestId("task-editor-modal")).toBeInTheDocument();
		expect(screen.queryByTestId("project-editor-modal")).toBeNull();
		fireEvent.keyDown(window, { key: "Escape" });

		fireEvent.click(apCard);
		expect(await screen.findByTestId("project-editor-modal")).toBeInTheDocument();
		fireEvent.keyDown(window, { key: "Escape" });

		// Clicking Stalled project collapses Active project drawer and opens Stalled children on 1st click
		const stalledCard = screen.getByTestId("stalled-project-r7-stalled");
		fireEvent.click(stalledCard);
		expect(screen.queryByTestId("project-editor-modal")).toBeNull();
		expect(screen.queryByTestId("review-project-children-r7-ap")).toBeNull();
		expect(within(stalledCard).getByTestId("review-project-children-r7-stalled")).toHaveTextContent(
			"Stalled Historical Child",
		);
	});

	it("restores soft-deleted Projects and Recurrence Rules with one click in Browse Trash", async () => {
		const restoreProjCalls: Array<{ id: string; expectedVersion: number | undefined }> = [];
		const restoreRecCalls: Array<{ id: string; expectedVersion: number | undefined }> = [];

		let deletedProj = makeProject({
			id: pid("trash-p1"),
			title: "Deleted Demo Project",
			deletedAt: TEST_NOW_UTC,
			version: 4,
		});
		let deletedRule = makeRecurrenceRule({
			id: rid("trash-r1"),
			title: "Deleted Demo Rule",
			deletedAt: TEST_NOW_UTC,
			version: 3,
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [deletedProj],
				recurrenceRules: [deletedRule],
			}),
			restoreProject: async (id, expectedVersion) => {
				restoreProjCalls.push({ id, expectedVersion });
				deletedProj = { ...deletedProj, deletedAt: null, version: deletedProj.version + 1 };
				return { project: deletedProj };
			},
			restoreRecurrence: async (id, expectedVersion) => {
				restoreRecCalls.push({ id, expectedVersion });
				deletedRule = { ...deletedRule, deletedAt: null, version: deletedRule.version + 1 };
				return { rule: deletedRule };
			},
		});

		render(<App api={api} initialTab="projects" pollAlertsMs={0} />);
		fireEvent.click(await screen.findByTestId("browse-subtab-trash"));
		const trashPanel = await screen.findByTestId("browse-trash-panel");

		fireEvent.click(within(trashPanel).getByTestId("restore-project-trash-p1"));
		await waitFor(() => expect(restoreProjCalls).toHaveLength(1));
		expect(restoreProjCalls[0]).toEqual({ id: "trash-p1", expectedVersion: 4 });

		fireEvent.click(within(trashPanel).getByTestId("restore-rule-trash-r1"));
		await waitFor(() => expect(restoreRecCalls).toHaveLength(1));
		expect(restoreRecCalls[0]).toEqual({ id: "trash-r1", expectedVersion: 3 });
	});
});

describe("UI calibration visibility & runtime locale overrides", () => {
	it("hides UiHint and UiBadge when configured hidden and shows dimmed previews in calibrationMode", () => {
		const { unmount } = render(
			<UiConfigProvider
				initialConfig={{
					hiddenHints: ["inbox.subtitle"],
					hiddenBadgeCategories: ["aging"],
				}}
				initialCalibrationMode={false}
			>
				<UiHint id="inbox.subtitle" testId="hint-hidden">
					Hidden hint
				</UiHint>
				<UiHint id="today.overdueSubtitle" testId="hint-visible">
					Visible hint
				</UiHint>
				<UiBadge category="aging" testId="badge-hidden">
					Aging 5d
				</UiBadge>
				<UiBadge category="status" testId="badge-visible">
					Active
				</UiBadge>
			</UiConfigProvider>,
		);

		expect(screen.queryByTestId("hint-hidden")).toBeNull();
		expect(screen.getByTestId("hint-visible")).toHaveTextContent("Visible hint");
		expect(screen.queryByTestId("badge-hidden")).toBeNull();
		expect(screen.getByTestId("badge-visible")).toHaveTextContent("Active");
		unmount();

		render(
			<UiConfigProvider
				initialConfig={{
					hiddenHints: ["inbox.subtitle"],
					hiddenBadgeCategories: ["aging"],
				}}
				initialCalibrationMode={true}
			>
				<UiHint id="inbox.subtitle" testId="hint-hidden">
					Hidden hint
				</UiHint>
				<UiBadge category="aging" testId="badge-hidden">
					Aging 5d
				</UiBadge>
			</UiConfigProvider>,
		);

		expect(screen.getByTestId("hint-hidden")).toHaveClass("ui-calibrator-hidden-preview");
		expect(screen.getByTestId("badge-hidden")).toHaveClass("ui-calibrator-hidden-preview");
	});

	it("applies runtime locale overrides immediately in I18nProvider", () => {
		function Probe() {
			const { t, setLocaleOverride } = useI18n();
			return (
				<div>
					<span data-testid="probe-save">{t.common.save}</span>
					<span data-testid="probe-today">{t.tabs.today}</span>
					<button
						type="button"
						data-testid="probe-override-btn"
						onClick={() => setLocaleOverride("zh", "sharedActions.save", "保存并继续")}
					>
						apply
					</button>
				</div>
			);
		}

		render(
			<I18nProvider
				initialLanguage="zh"
				overrides={{ zh: { "tabs.today": "今日焦点" } }}
			>
				<Probe />
			</I18nProvider>,
		);

		expect(screen.getByTestId("probe-today")).toHaveTextContent("今日焦点");
		expect(screen.getByTestId("probe-save")).toHaveTextContent("保存");
		fireEvent.click(screen.getByTestId("probe-override-btn"));
		expect(screen.getByTestId("probe-save")).toHaveTextContent("保存并继续");
	});

	it("supports Pick Mode selection, copy rename, hint hiding, and badge category hiding in DevUiCalibrator", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
			const bodyText = typeof init?.body === "string" ? init.body : "{}";
			const parsed = JSON.parse(bodyText) as Record<string, unknown>;
			return new Response(JSON.stringify({ ok: true, config: parsed }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		});

		try {
			function Harness() {
				const { t } = useI18n();
				return (
					<div>
						<button
							type="button"
							data-testid="sample-tab"
							data-i18n-key="tabs.today"
							onClick={() => {
								throw new Error("Pick Mode must intercept click before button handler");
							}}
						>
							{t.tabs.today}
						</button>
						<UiHint id="inbox.subtitle" i18nKey="inbox.subtitlePrefix" testId="sample-hint">
							{t.inbox.subtitlePrefix}
						</UiHint>
						<UiBadge category="status" i18nKey="taskStatus.Active" testId="sample-badge">
							{t.taskStatus.Active}
						</UiBadge>
						<DevUiCalibrator />
					</div>
				);
			}

			render(
				<I18nProvider initialLanguage="zh">
					<UiConfigProvider initialConfig={{ hiddenHints: [], hiddenBadgeCategories: [] }}>
						<Harness />
					</UiConfigProvider>
				</I18nProvider>,
			);

			fireEvent.click(screen.getByTestId("dev-calibrator-toggle"));
			expect(screen.getByTestId("dev-calibrator-panel")).toBeInTheDocument();

			// Pick Mode intercepts click on sample-tab without running button's onClick
			fireEvent.click(screen.getByTestId("sample-tab"));
			expect((screen.getByTestId("dev-calibrator-key-select") as HTMLSelectElement).value).toBe(
				"tabs.today",
			);

			fireEvent.change(screen.getByTestId("dev-calibrator-value-input"), {
				target: { value: "今日校准" },
			});
			fireEvent.click(screen.getByTestId("dev-calibrator-save-copy"));
			await waitFor(() => {
				expect(screen.getByTestId("sample-tab")).toHaveTextContent("今日校准");
			});

			// Click hint in Pick Mode and hide it
			fireEvent.click(screen.getByTestId("sample-hint"));
			fireEvent.click(screen.getByTestId("dev-calibrator-toggle-hint"));
			await waitFor(() => {
				expect(screen.getByTestId("sample-hint")).toHaveClass("ui-calibrator-hidden-preview");
			});

			// Hide status badge category
			fireEvent.click(screen.getByTestId("dev-calibrator-badge-status"));
			await waitFor(() => {
				expect(screen.getByTestId("sample-badge")).toHaveClass("ui-calibrator-hidden-preview");
			});

			// Close drawer -> calibrationMode turns off -> hidden hint & badge disappear cleanly
			fireEvent.click(screen.getByTestId("dev-calibrator-toggle"));
			expect(screen.queryByTestId("sample-hint")).toBeNull();
			expect(screen.queryByTestId("sample-badge")).toBeNull();
			expect(fetchSpy).toHaveBeenCalledTimes(3);
		} finally {
			fetchSpy.mockRestore();
		}
	});
});

describe("v1.1 UX polish: copy unification, Lookahead expansion, Recurrence star, Review subtask aging, Star filter, Multi-sort", () => {
	function must<T>(
		res: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly message: string } },
	): T {
		if (!res.ok) throw new Error(res.error.message);
		return res.value;
	}

	it("enforces zero 纳入今日 / 重选* copy, Lookahead 2-click project buffer expansion + uniform Add-to-Today/Done/★, and Waiting->Active on Add to Today", async () => {
		const zhRaw = JSON.stringify(zh);
		expect(zhRaw).not.toContain("纳入今日");
		expect(zhRaw).not.toContain("重选开始日期");
		expect(zhRaw).not.toContain("重选截止日期");
		expect(zhRaw).not.toContain("重选跟进日期");
		expect(zh.today.overdueRescheduleScheduled).toBe("改期");
		expect(zh.today.overdueRescheduleDeadline).toBe("改期");
		expect(zh.today.overdueRescheduleFollowUp).toBe("改期");

		const projId = pid("proj-look");
		const warnTask = makeTask({
			id: tid("warn-t"),
			title: "Warning Lead Task",
			projectId: projId,
			hardDeadline: { kind: "date", date: must(parsePlainDate("2026-04-15")), tz: DEFAULT_BEIJING_TZ },
			warningLeadDays: 3,
			alertLevel: "Nudge",
		});
		const dlTask = makeTask({
			id: tid("dl-t"),
			title: "Hard Deadline Task",
			hardDeadline: { kind: "date", date: must(parsePlainDate("2026-04-14")), tz: DEFAULT_BEIJING_TZ },
			alertLevel: "Nudge",
		});
		const schedTask = makeTask({
			id: tid("sched-t"),
			title: "Scheduled Future Task",
			scheduled: must(parsePlainDate("2026-04-12")),
			alertLevel: "Nudge",
		});
		const waitTask = makeTask({
			id: tid("wait-t"),
			title: "Waiting Future Task",
			lifecycle: {
				status: "Waiting",
				waitingOn: "外部",
				waitingSince: "2026-04-01T10:00:00.000Z",
				followUpAt: "2026-04-13T09:00:00.000Z",
			},
			alertLevel: "Nudge",
		});
		const proj = makeProject({
			id: projId,
			title: "Lookahead Buffer Proj",
			areaId: aid("area-work"),
			hardDeadline: { kind: "date", date: must(parsePlainDate("2026-04-18")), tz: DEFAULT_BEIJING_TZ },
			alertLevel: "Nudge",
		});

		const transitionCalls: Array<{ id: string; payload: TransitionTaskPayload }> = [];
		const commitCalls: Array<{ id: string; expectedVersion: number }> = [];

		const lookaheadWindow: LookaheadWindow = {
			localDate: TEST_DATE,
			horizonEndDate: must(parsePlainDate("2026-04-24")),
			warningLeadItems: [
				{
					task: warnTask,
					effectiveAreaId: aid("area-work"),
					warningStartUtc: "2026-04-12T01:00:00.000Z",
					breachUtc: "2026-04-15T15:59:59.000Z",
					isActiveNow: false,
				},
			],
			hardDeadlineItems: [
				{
					task: dlTask,
					effectiveAreaId: null,
					anchorDate: must(parsePlainDate("2026-04-14")),
					breachUtc: "2026-04-14T15:59:59.000Z",
					isOverdue: false,
				},
			],
			scheduledItems: [
				{
					task: schedTask,
					effectiveAreaId: null,
					scheduled: must(parsePlainDate("2026-04-12")),
					isPastDue: false,
				},
			],
			waitingFollowUpItems: [
				{
					task: waitTask,
					effectiveAreaId: null,
					followUpAt: "2026-04-13T09:00:00.000Z",
					isDueNow: false,
				},
			],
			projectBuffers: [
				{
					projectId: projId,
					plannedBufferDays: 2,
					remainingBufferDays: 2,
					anchorDeadlineDate: must(parsePlainDate("2026-04-18")),
					breachUtc: "2026-04-18T15:59:59.000Z",
					isOverdue: false,
					isBufferConsumed: false,
				},
			],
		};

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [proj],
				tasks: [warnTask, dlTask, schedTask, waitTask],
			}),
			getLookaheadWindow: async () => lookaheadWindow,
			transitionTask: async (id, payload) => {
				transitionCalls.push({ id, payload });
				return { status: "applied", task: { ...waitTask, version: waitTask.version + 1, lifecycle: { status: "Active" } } };
			},
			commitForToday: async (id, payload) => {
				commitCalls.push({ id, expectedVersion: payload.expectedVersion });
				return { status: "applied", task: waitTask };
			},
		});

		render(<App api={api} initialTab="lookahead" pollAlertsMs={0} />);

		// First click on buffer card expands inline children without opening ProjectEditor
		const bufferCard = await screen.findByTestId("project-buffer-proj-look");
		fireEvent.click(bufferCard);
		const childrenList = await screen.findByTestId("lookahead-project-children-proj-look");
		expect(within(childrenList).getByTestId("lookahead-project-child-warn-t")).toHaveTextContent("Warning Lead Task");
		expect(screen.queryByTestId("project-editor-modal")).toBeNull();

		// Clicking child opens TaskEditor; Escape closes it
		fireEvent.click(within(childrenList).getByTestId("lookahead-project-child-warn-t"));
		expect(await screen.findByTestId("task-editor-modal")).toBeInTheDocument();
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("task-editor-modal")).toBeNull());

		// Clicking project title directly opens ProjectEditor
		fireEvent.click(screen.getByTestId("buffer-title-proj-look"));
		expect(await screen.findByTestId("project-editor-modal")).toBeInTheDocument();
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("project-editor-modal")).toBeNull());

		// All 4 Lookahead task sections expose [加入今日, 完成, ★]
		expect(screen.getByTestId("lookahead-add-today-warn-t")).toHaveTextContent("加入今日");
		expect(screen.getByTestId("lookahead-add-today-dl-t")).toHaveTextContent("加入今日");
		expect(screen.getByTestId("lookahead-add-today-sched-t")).toHaveTextContent("加入今日");
		expect(screen.getByTestId("lookahead-add-today-wait-t")).toHaveTextContent("加入今日");
		expect(screen.queryByRole("button", { name: zh.lookahead.moveToActive })).toBeNull();

		// Clicking 加入今日 on Waiting task transitions Waiting -> Active then commits for Today
		fireEvent.click(screen.getByTestId("lookahead-add-today-wait-t"));
		await waitFor(() => expect(commitCalls).toHaveLength(1));
		expect(transitionCalls[0]).toEqual({
			id: "wait-t",
			payload: { targetStatus: "Active", expectedVersion: 1 },
		});
		expect(commitCalls[0]).toEqual({ id: "wait-t", expectedVersion: 2 });

		// Clicking 完成 on deadline task transitions to Done
		fireEvent.click(screen.getByTestId("lookahead-done-dl-t"));
		await waitFor(() => expect(transitionCalls).toHaveLength(2));
		expect(transitionCalls[1]).toEqual({
			id: "dl-t",
			payload: { targetStatus: "Done", expectedVersion: 1 },
		});
	});

	it("renders Review expanded active project child aging badges, Review multi-sort, Recurrence star, Browse starred-only filter & deadline sort", async () => {
		const projActive = makeProject({
			id: pid("proj-act-sort"),
			title: "Beta Project",
			areaId: aid("area-work"),
			hardDeadline: { kind: "date", date: must(parsePlainDate("2026-04-20")), tz: DEFAULT_BEIJING_TZ },
			createdAt: "2026-04-02T10:00:00.000Z",
			updatedAt: "2026-04-01T10:00:00.000Z",
		});
		const agedChildDateless = makeTask({
			id: tid("child-aged"),
			title: "Dateless Aged Child",
			projectId: projActive.id,
			updatedAt: "2026-04-01T10:00:00.000Z", // 9 days old relative to TEST_NOW_UTC (2026-04-10)
		});
		const datedChild = makeTask({
			id: tid("child-dated"),
			title: "Dated Child",
			projectId: projActive.id,
			scheduled: must(parsePlainDate("2026-04-15")),
			updatedAt: "2026-04-01T10:00:00.000Z",
		});
		const taskAlpha = makeTask({
			id: tid("t-alpha"),
			title: "Alpha Urgent",
			priority: "P1",
			scheduled: must(parsePlainDate("2026-04-12")),
			createdAt: "2026-04-01T10:00:00.000Z",
			updatedAt: "2026-04-09T10:00:00.000Z",
		});
		const taskZeta = makeTask({
			id: tid("t-zeta"),
			title: "Zeta Aged",
			priority: "P2",
			createdAt: "2026-04-09T10:00:00.000Z",
			updatedAt: "2026-04-01T10:00:00.000Z",
		});
		const starredRule: RecurrenceRule = {
			id: must(parseRecurrenceRuleId("rule-star")),
			title: "Alpha Starred Rule",
			notes: "",
			mode: "StrictCalendar",
			anchorField: "scheduled",
			anchorDate: must(parsePlainDate("2026-04-11")),
			every: 1,
			unit: "week",
			relativeOffsets: { scheduledDeltaDays: null, deadlineDeltaDays: null },
			deadlineSpec: null,
			anchorTz: null,
			projectId: null,
			areaId: aid("area-life"),
			tags: [],
			priority: "P1",
			estimatedMinutes: null,
			timeboxCapMinutes: null,
			warningLeadDays: null,
			alertLevel: "Nudge",
			lastOccurrenceIndex: 1,
			active: true,
			version: 1,
			conflictOf: null,
			deletedAt: null,
			createdAt: "2026-04-01T10:00:00.000Z",
			updatedAt: "2026-04-01T10:00:00.000Z",
		};
		const plainRule: RecurrenceRule = {
			...starredRule,
			id: must(parseRecurrenceRuleId("rule-plain")),
			title: "Beta Plain Rule",
			anchorDate: must(parsePlainDate("2026-04-15")),
			priority: "P2",
			createdAt: "2026-04-09T10:00:00.000Z",
		};

		const updateRecurrenceCalls: Array<{ id: string; payload: Record<string, unknown> }> = [];
		const reviewWindow: ReviewWindow = {
			localDate: TEST_DATE,
			stalledProjects: [],
			waitingOnlyProjects: [],
			agingInProgressTasks: [],
			agingWaitingTasks: [],
			dueSomedayTasks: [],
			unresolvedConflicts: [],
			inboxCount: 0,
			activePoolTasks: [
				{ task: taskAlpha, ageDays: 1, isAging: false, thresholdDays: 7 },
				{ task: taskZeta, ageDays: 9, isAging: true, thresholdDays: 7 },
			],
			activePoolProjects: [
				{
					project: projActive,
					latestActivityAt: "2026-04-01T10:00:00.000Z",
					ageDays: 9,
					isAging: true,
					thresholdDays: 7,
					childTaskCount: 2,
				},
			],
			waitingPoolTasks: [],
			inactivePoolTasks: [],
			inactivePoolProjects: [],
			inactivePoolRecurrences: [],
		};

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [projActive],
				tasks: [agedChildDateless, datedChild, taskAlpha, taskZeta],
				recurrenceRules: [starredRule, plainRule],
			}),
			getReviewWindow: async () => reviewWindow,
			updateRecurrence: async (id, payload) => {
				updateRecurrenceCalls.push({ id, payload: { ...payload } });
				return { rule: { ...plainRule, priority: payload.priority ?? "P1", version: plainRule.version + 1 } };
			},
		});

		const { unmount } = render(<App api={api} initialTab="review" pollAlertsMs={0} />);

		// Default Review sort is aging -> Zeta Aged (9d) before Alpha Urgent (1d)
		const activeList = await screen.findByTestId("review-active-tasks-list");
		let taskCards = within(activeList).getAllByTestId(/^active-pool-task-/);
		expect(taskCards[0]).toHaveAttribute("data-testid", "active-pool-task-t-zeta");
		expect(taskCards[1]).toHaveAttribute("data-testid", "active-pool-task-t-alpha");

		// Switch Review sort to deadline -> Alpha Urgent (2026-04-12) before Zeta Aged (undated)
		fireEvent.change(screen.getByTestId("review-sort-select"), { target: { value: "deadline" } });
		taskCards = within(activeList).getAllByTestId(/^active-pool-task-/);
		expect(taskCards[0]).toHaveAttribute("data-testid", "active-pool-task-t-alpha");

		// Expand active project in Review -> dateless aged child gets aging badge, dated child does not
		fireEvent.click(screen.getByTestId("active-pool-project-proj-act-sort"));
		const reviewChildren = await screen.findByTestId("review-project-children-proj-act-sort");
		expect(within(reviewChildren).getByTestId("review-child-aged-child-aged")).toHaveTextContent("已老化 9 天");
		expect(within(reviewChildren).queryByTestId("review-child-aged-child-dated")).toBeNull();

		// Switch to Browse ('projects') -> test deadline sort, starred-only filter, and recurrence star toggle
		unmount();
		render(<App api={api} initialTab="projects" pollAlertsMs={0} />);
		fireEvent.click(await screen.findByTestId("browse-subtab-tasks"));
		const tasksPanel = await screen.findByTestId("browse-tasks-panel");
		expect(within(tasksPanel).getAllByTestId(/^browse-task-/)).toHaveLength(2);

		// Toggle Starred-Only filter -> only P1 task remains
		fireEvent.click(screen.getByTestId("browse-starred-only-toggle"));
		const filteredTasks = within(tasksPanel).getAllByTestId(/^browse-task-/);
		expect(filteredTasks).toHaveLength(1);
		expect(filteredTasks[0]).toHaveAttribute("data-testid", "browse-task-t-alpha");

		// Turn off filter, switch to Recurrences, check deadline sort + star toggle + RecurrenceEditor star
		fireEvent.click(screen.getByTestId("browse-starred-only-toggle"));
		fireEvent.click(screen.getByTestId("browse-subtab-recurrences"));
		const recPanel = await screen.findByTestId("browse-recurrences-panel");
		fireEvent.change(screen.getByTestId("browse-sort-select"), { target: { value: "deadline" } });
		const recRows = within(recPanel).getAllByTestId(/^recurrence-rule-/);
		expect(recRows[0]).toHaveAttribute("data-testid", "recurrence-rule-rule-star");

		// Toggle star on Beta Plain Rule -> sends priority: "P1"
		fireEvent.click(within(recPanel).getByTestId("recurrence-priority-star-rule-plain"));
		await waitFor(() => expect(updateRecurrenceCalls).toHaveLength(1));
		expect(updateRecurrenceCalls[0]).toEqual({
			id: "rule-plain",
			payload: { priority: "P1", expectedVersion: 1 },
		});

		// Open RecurrenceEditor -> toggle priority star & Save sends priority
		fireEvent.click(screen.getByTestId("recurrence-rule-rule-plain"));
		const recModal = await screen.findByTestId("recurrence-editor-modal");
		fireEvent.click(within(recModal).getByTestId("recurrence-editor-priority-star"));
		fireEvent.click(within(recModal).getByTestId("recurrence-editor-save"));
		await waitFor(() => expect(updateRecurrenceCalls).toHaveLength(2));
		expect(updateRecurrenceCalls[1]?.payload["priority"]).toBe("P1");
	});
});

describe("Create Flow Overhaul v1.2: Progressive Disclosure, Isomorphic Routing, StatusRadioGroup, & Today Top Quick-Add", () => {
	it("routes expanded Task create by Status & Date, preserves conditional date visibility, and binds Project alert/area", async () => {
		const captureCalls: CaptureTaskPayload[] = [];
		const triageCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const createProjCalls: unknown[] = [];
		const parentProj = makeProject({
			id: pid("proj-bound"),
			title: "Parent Bound Project",
			areaId: aid("area-work"),
			alertLevel: "Critical",
			hardDeadline: { kind: "date", date: TEST_DATE, tz: DEFAULT_BEIJING_TZ },
		});

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
				projects: [parentProj],
			}),
			captureTask: async (payload) => {
				captureCalls.push(payload);
				const created = makeTask({
					id: tid(`cap-${captureCalls.length}`),
					title: payload.title,
					lifecycle: { status: "Inbox" },
					version: 1,
				});
				return { task: created };
			},
			triageTask: async (id, payload) => {
				triageCalls.push({ id, payload });
				return {
					status: "applied",
					task: makeTask({ id: tid(id), title: "Triaged", version: 2 }),
					changedTasks: [],
				};
			},
			createProject: async (payload) => {
				createProjCalls.push(payload);
				return { project: makeProject({ id: pid("proj-qc"), title: payload.title }) };
			},
		});

		render(<App api={api} initialTab="inbox" pollAlertsMs={0} />);
		const taskForm = await screen.findByTestId("inline-quick-create-form");
		expect(within(taskForm).getByTestId("inline-qc-submit")).toHaveTextContent("新建");
		expect(within(taskForm).getByTestId("inline-qc-title")).toHaveAttribute("placeholder", "输入任务名称...");

		// Expand task form: default status Active -> Start Date & Deadline shown; Inbox hides date fields; Waiting shows Follow-up At
		fireEvent.click(within(taskForm).getByTestId("inline-qc-expand-toggle"));
		expect(within(taskForm).getByLabelText(zh.inbox.scheduled)).toBeInTheDocument();
		expect(within(taskForm).getByLabelText(zh.deadline.label)).toBeInTheDocument();

		fireEvent.click(within(taskForm).getByTestId("inline-qc-status-Inbox"));
		expect(within(taskForm).queryByLabelText(zh.inbox.scheduled)).toBeNull();
		expect(within(taskForm).queryByLabelText(zh.deadline.label)).toBeNull();

		fireEvent.click(within(taskForm).getByTestId("inline-qc-status-Waiting"));
		expect(within(taskForm).getByLabelText(zh.inbox.followUpAt)).toBeInTheDocument();
		fireEvent.change(within(taskForm).getByTestId("inline-qc-title"), { target: { value: "Wait for vendor" } });
		fireEvent.submit(taskForm);
		await waitFor(() => expect(captureCalls).toHaveLength(1));
		await waitFor(() => expect(triageCalls).toHaveLength(1));
		expect(triageCalls[0]?.payload.targetStatus).toBe("Waiting");
		expect(within(taskForm).getByTestId("inline-qc-success")).toHaveTextContent("已新建并放入：回顾 · 等待池");

		// Select future Start Date under Active -> routes to Lookahead and binds project
		fireEvent.change(within(taskForm).getByTestId("inline-qc-project"), { target: { value: "proj-bound" } });
		expect((within(taskForm).getByTestId("inline-qc-area-area-work") as HTMLInputElement).checked).toBe(true);
		expect((within(taskForm).getByTestId("inline-qc-area-area-work") as HTMLInputElement).disabled).toBe(true);
		fireEvent.click(within(taskForm).getByRole("button", { name: zh.inbox.scheduled }));
		fireEvent.click(screen.getByRole("button", { name: zh.datePicker.tomorrow }));
		// Child task inherits project popup alert default ("true") but allows independent override (Decision 2B)
		const boundDot = await within(taskForm).findByTestId("inline-qc-alert");
		expect(boundDot).not.toBeDisabled();
		expect(boundDot).toHaveAttribute("aria-checked", "true");
		fireEvent.click(boundDot);
		expect(boundDot).toHaveAttribute("aria-checked", "false");
		fireEvent.change(within(taskForm).getByTestId("inline-qc-title"), { target: { value: "Tomorrow Project Task" } });
		fireEvent.submit(taskForm);
		await waitFor(() => expect(captureCalls).toHaveLength(2));
		expect(captureCalls[1]).toEqual(
			expect.objectContaining({
				title: "Tomorrow Project Task",
				projectId: "proj-bound",
				scheduled: "2026-04-11",
				alertLevel: "Nudge",
			}),
		);
		expect(captureCalls[1]?.areaId).toBeUndefined();
		expect(within(taskForm).getByTestId("inline-qc-success")).toHaveTextContent("已新建并放入：前瞻");

		// Collapsed Project quick-create (via sidebar "+ 新建" modal) creates Active project into Browse directly (not Inbox)
		fireEvent.click(screen.getByTestId("sidebar-create-btn"));
		const createModal4 = await screen.findByTestId("create-modal");
		fireEvent.click(within(createModal4).getByTestId("new-task-mode-project"));
		const projForm = await within(createModal4).findByTestId("create-project-form");
		expect(within(projForm).getByTestId("proj-create-submit")).toHaveTextContent("新建");
		fireEvent.change(within(projForm).getByTestId("proj-create-title"), { target: { value: "Quick Project" } });
		fireEvent.submit(projForm);
		await waitFor(() => expect(createProjCalls).toHaveLength(1));
		expect(createProjCalls[0]).toEqual({
			title: "Quick Project",
			status: "Active",
			areaId: "area-other",
			alertLevel: "Silent",
			hardDeadline: null,
		});
		await waitFor(() => expect(screen.queryByTestId("create-modal")).toBeNull());
	});

	it("renders single-line Top Quick-Add bar ONLY in TodayView (not Lookahead or Review) and commits directly to Today", async () => {
		const captureCalls: CaptureTaskPayload[] = [];
		const triageCalls: Array<{ id: string; payload: TriageTaskPayload }> = [];
		const commitCalls: string[] = [];

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
			}),
			captureTask: async (payload) => {
				captureCalls.push(payload);
				return {
					task: makeTask({ id: tid("today-qa-1"), title: payload.title, lifecycle: { status: "Inbox" }, version: 1 }),
				};
			},
			triageTask: async (id, payload) => {
				triageCalls.push({ id, payload });
				return {
					status: "applied",
					task: makeTask({ id: tid(id), title: "Active QA", lifecycle: { status: "Active" }, version: 2 }),
					changedTasks: [],
				};
			},
			commitForToday: async (id) => {
				commitCalls.push(id);
				return {
					status: "applied",
					task: makeTask({ id: tid(id), title: "Committed QA", committedForDate: TEST_DATE, version: 3 }),
					changedTasks: [],
				};
			},
		});

		render(<App api={api} initialTab="today" pollAlertsMs={0} />);
		const quickAddForm = await screen.findByTestId("today-quick-add-form");
		expect(within(quickAddForm).queryByTestId("today-quick-add-expand-toggle")).toBeNull();
		expect(within(quickAddForm).getByTestId("today-quick-add-input")).toHaveAttribute("placeholder", "输入任务名称...");
		expect(within(quickAddForm).getByTestId("today-quick-add-submit")).toHaveTextContent("加入今日");

		fireEvent.change(within(quickAddForm).getByTestId("today-quick-add-input"), { target: { value: "Call Alice" } });
		fireEvent.submit(quickAddForm);
		await waitFor(() => expect(commitCalls).toHaveLength(1));
		expect(captureCalls[0]).toEqual({ title: "Call Alice", areaId: "area-other", alertLevel: "Silent" });
		expect(triageCalls[0]).toEqual({ id: "today-qa-1", payload: { targetStatus: "Active", expectedVersion: 1 } });
		expect(commitCalls[0]).toBe("today-qa-1");
		expect(screen.getByTestId("today-quick-add-success")).toHaveTextContent("已新建并放入：今日 · 今日任务");

		// Switch to Lookahead ('3') and Review ('4') -> neither shows a quick-add bar
		fireEvent.keyDown(document.body, { key: "3" });
		await screen.findByTestId("lookahead-view");
		expect(screen.queryByTestId("today-quick-add-form")).toBeNull();
		fireEvent.keyDown(document.body, { key: "4" });
		await screen.findByTestId("review-view");
		expect(screen.queryByTestId("today-quick-add-form")).toBeNull();
	});
});

describe("Variant C + Left Sidebar: Sidebar + CreateModal, RowOverflowMenu, and ItemSubtitle", () => {
	it("renders left sidebar layout, 5 container nav items, gear Settings button, and global CreateModal with 3 modes closing on Escape", async () => {
		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
			}),
		});

		render(<App api={api} initialTab="today" pollAlertsMs={0} />);
		const sidebar = await screen.findByTestId("app-sidebar");
		expect(within(sidebar).getByTestId("tab-inbox")).toHaveTextContent("收集箱");
		expect(within(sidebar).getByTestId("tab-today")).toHaveTextContent("今日");
		expect(within(sidebar).getByTestId("tab-lookahead")).toHaveTextContent("前瞻");
		expect(within(sidebar).getByTestId("tab-review")).toHaveTextContent("回顾");
		expect(within(sidebar).getByTestId("tab-projects")).toHaveTextContent("全部");
		expect(within(sidebar).getByTestId("tab-settings")).toHaveTextContent("⚙");
		expect(within(sidebar).getByTestId("tab-settings")).toHaveAttribute("aria-label", zh.tabs.settings);

		// Open CreateModal -> shows Task / Project / Recurrence mode switcher, closes on Escape
		fireEvent.click(within(sidebar).getByTestId("sidebar-create-btn"));
		const modal = await screen.findByTestId("create-modal");
		expect(within(modal).getByTestId("new-task-mode-quick")).toBeInTheDocument();
		expect(within(modal).getByTestId("new-task-mode-project")).toBeInTheDocument();
		expect(within(modal).getByTestId("new-task-mode-recurrence")).toBeInTheDocument();

		fireEvent.click(within(modal).getByTestId("new-task-mode-project"));
		expect(within(modal).getByTestId("create-project-form")).toBeInTheDocument();
		fireEvent.click(within(modal).getByTestId("new-task-mode-recurrence"));
		expect(within(modal).getByTestId("create-recurrence-form")).toBeInTheDocument();

		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("create-modal")).toBeNull());
	});

	it("mounts RowOverflowMenu popover lazily only when open and closes on outside click or Escape", () => {
		const onFirst = vi.fn();
		render(
			<div>
				<div data-testid="outside-area">Outside</div>
				<RowOverflowMenu
					testId="demo-more"
					items={[
						{ key: "one", label: "移出今日", testId: "demo-action-one", onClick: onFirst },
						{ key: "two", label: "删除", danger: true, testId: "demo-action-two", onClick: () => undefined },
					]}
				/>
			</div>,
		);

		expect(document.querySelector(".menu-popover")).toBeNull();
		const trigger = screen.getByTestId("demo-more");
		expect(trigger).toHaveAttribute("aria-expanded", "false");

		// Open -> menu mounts in DOM
		fireEvent.click(trigger);
		expect(trigger).toHaveAttribute("aria-expanded", "true");
		expect(document.querySelector(".menu-popover")).not.toBeNull();
		expect(screen.getByTestId("demo-action-one")).toHaveTextContent("移出今日");

		// Escape closes menu
		fireEvent.keyDown(document, { key: "Escape" });
		expect(document.querySelector(".menu-popover")).toBeNull();
		expect(trigger).toHaveAttribute("aria-expanded", "false");

		// Re-open -> outside mousedown closes menu without running item action
		fireEvent.click(trigger);
		expect(document.querySelector(".menu-popover")).not.toBeNull();
		fireEvent.mouseDown(screen.getByTestId("outside-area"));
		expect(document.querySelector(".menu-popover")).toBeNull();
		expect(onFirst).not.toHaveBeenCalled();
	});

	it("renders ItemSubtitle conditionally: date + ≡ tooltip when dated with notes, and 1-line note preview when undated", () => {
		const { rerender } = render(
			<ItemSubtitle testId="sub-1" dateText="截止 04-12" notes="Keep concise receipt" />,
		);
		const datedRoot = screen.getByTestId("sub-1");
		expect(datedRoot).toHaveTextContent("截止 04-12");
		expect(screen.getByTestId("sub-1-note-indicator")).toHaveTextContent("≡");
		expect(screen.getByTestId("sub-1-note-indicator")).toHaveAttribute("title", "Keep concise receipt");
		expect(screen.queryByTestId("sub-1-note-preview")).toBeNull();

		rerender(<ItemSubtitle testId="sub-1" dateText={null} notes="Undated note preview" />);
		expect(screen.queryByTestId("sub-1-note-indicator")).toBeNull();
		expect(screen.getByTestId("sub-1-note-preview")).toHaveTextContent("Undated note preview");

		rerender(<ItemSubtitle testId="sub-1" dateText={null} notes="   " />);
		expect(screen.queryByTestId("sub-1")).toBeNull();
	});

	it("toggles Dark Mode in Settings (with localStorage persistence) and supports JSONL Export & Import", async () => {
		localStorage.removeItem("gtd.theme");
		const exportCalls: number[] = [];
		const importCalls: string[] = [];
		const sampleJsonl = [
			JSON.stringify({ kind: "header", formatVersion: 1, schemaVersion: 2, exportedAt: TEST_NOW_UTC }),
			JSON.stringify({ kind: "row", table: "projects", data: { id: "p-1" } }),
			JSON.stringify({ kind: "row", table: "tasks", data: { id: "t-1" } }),
			JSON.stringify({ kind: "row", table: "tasks", data: { id: "t-2" } }),
			JSON.stringify({ kind: "row", table: "recurrence_rules", data: { id: "r-1" } }),
		].join("\n");

		const api = createStubApi({
			getSnapshot: async () => ({
				...createEmptySnapshot(TEST_SETTINGS),
				areas: [...FIXED_AREA_ENTITIES],
			}),
			exportData: async () => {
				exportCalls.push(1);
				return {
					jsonl: sampleJsonl,
					exportedAt: TEST_NOW_UTC,
					lineCount: 5,
					rowCounts: {
						areas: 4,
						projects: 1,
						recurrence_rules: 1,
						tasks: 2,
						task_tags: 0,
						task_dependencies: 0,
						domain_events: 0,
						alert_states: 0,
						alert_deliveries: 0,
						user_settings: 1,
					},
				};
			},
			importData: async (jsonl) => {
				importCalls.push(jsonl);
				return {
					ok: true,
					exportedAt: TEST_NOW_UTC,
					lineCount: 5,
					rowCounts: {
						areas: 4,
						projects: 1,
						recurrence_rules: 1,
						tasks: 2,
						task_tags: 0,
						task_dependencies: 0,
						domain_events: 0,
						alert_states: 0,
						alert_deliveries: 0,
						user_settings: 1,
					},
				};
			},
		});

		render(<App api={api} initialTab="settings" pollAlertsMs={0} />);
		await screen.findByTestId("settings-view");
		expect(document.documentElement.dataset.theme).toBe("light");

		// Switch to Dark Mode
		fireEvent.click(screen.getByTestId("theme-btn-dark"));
		expect(document.documentElement.dataset.theme).toBe("dark");
		expect(localStorage.getItem("gtd.theme")).toBe("dark");

		// Export JSONL
		fireEvent.click(screen.getByTestId("settings-export-btn"));
		await waitFor(() => expect(exportCalls).toHaveLength(1));
		expect(screen.getByTestId("settings-backup-status")).toHaveTextContent("2 条任务");

		// Select invalid JSONL -> shows validation error
		const fileInput = screen.getByTestId("settings-import-input") as HTMLInputElement;
		const badFile = new File(["not jsonl"], "bad.jsonl", { type: "application/json" });
		fireEvent.change(fileInput, { target: { files: [badFile] } });
		expect(await screen.findByTestId("settings-backup-error")).toHaveTextContent(zh.settings.importInvalid);

		// Select valid JSONL -> shows preview -> confirm triggers importData
		const goodFile = new File([sampleJsonl], "backup.jsonl", { type: "application/json" });
		fireEvent.change(fileInput, { target: { files: [goodFile] } });
		expect(await screen.findByTestId("settings-import-preview")).toHaveTextContent("2 条任务");
		fireEvent.click(screen.getByTestId("settings-import-confirm-btn"));
		await waitFor(() => expect(importCalls).toHaveLength(1));
		expect(importCalls[0]).toBe(sampleJsonl);
		expect(screen.getByTestId("settings-backup-status")).toHaveTextContent("导入成功");

		localStorage.removeItem("gtd.theme");
	});

	it("isolates parent children in Browse Finished & Trash, renders Abandoned badges, hard-deletes Trash items, persists sort choices, and renders Project complete circles", async () => {
		const completeProjCalls: Array<{ id: string; version: number }> = [];
		const hardTaskCalls: Array<{ id: string; expectedVersion?: number }> = [];
		const hardProjCalls: Array<{ id: string; expectedVersion?: number }> = [];
		const hardRecCalls: Array<{ id: string; expectedVersion?: number }> = [];

		const pActive = makeProject({ id: pid("p-active"), title: "Alpha Open Proj", status: "Active", version: 2 });
		const pDone = makeProject({ id: pid("p-done"), title: "Done Proj", status: "Completed", completedAt: TEST_NOW_UTC, version: 3 });
		const pDropped = makeProject({ id: pid("p-dropped"), title: "Dropped Proj", status: "Dropped", droppedAt: TEST_NOW_UTC, version: 3 });
		const pDeleted = makeProject({ id: pid("p-deleted"), title: "Deleted Proj", deletedAt: TEST_NOW_UTC, version: 4 });

		const rPaused = makeRecurrenceRule({ id: rid("r-paused"), title: "Paused Rule", active: false, version: 2 });
		const rDeleted = makeRecurrenceRule({ id: rid("r-del"), title: "Deleted Rule", active: false, deletedAt: TEST_NOW_UTC, version: 3 });

		const tStandDone = makeTask({
			id: tid("t-stand-done"),
			title: "Done Standalone",
			lifecycle: { status: "Done", completedAt: TEST_NOW_UTC },
		});
		const tStandDropped = makeTask({
			id: tid("t-stand-drop"),
			title: "Dropped Standalone",
			lifecycle: { status: "Dropped", droppedAt: TEST_NOW_UTC, dropReason: "No longer needed" },
		});
		const tProjChildOpen = makeTask({
			id: tid("t-child-open"),
			title: "Child Open Task",
			projectId: pid("p-active"),
			areaId: null,
		});
		const tProjChildDone = makeTask({
			id: tid("t-child-done"),
			title: "Child Done Task",
			projectId: pid("p-active"),
			areaId: null,
			lifecycle: { status: "Done", completedAt: TEST_NOW_UTC },
		});
		const tRecDone = makeTask({
			id: tid("t-rec-done"),
			title: "Rec Done Instance",
			recurrenceRuleId: rid("r-paused"),
			occurrenceIndex: 1,
			lifecycle: { status: "Done", completedAt: TEST_NOW_UTC },
		});
		const tActiveChildDel = makeTask({
			id: tid("t-child-del"),
			title: "Active Proj Deleted Child",
			projectId: pid("p-active"),
			areaId: null,
			deletedAt: TEST_NOW_UTC,
			deletedByProjectId: null,
			version: 2,
		});
		const tCascadeDel = makeTask({
			id: tid("t-cascade-del"),
			title: "Cascade Hidden Child",
			projectId: pid("p-deleted"),
			areaId: null,
			deletedAt: TEST_NOW_UTC,
			deletedByProjectId: pid("p-deleted"),
			version: 2,
		});
		const tStandDel = makeTask({
			id: tid("t-stand-del"),
			title: "Trash Standalone Task",
			deletedAt: TEST_NOW_UTC,
			version: 5,
		});
		const tReviewAging = makeTask({
			id: tid("t-rev-age"),
			title: "Review Aging Task",
			updatedAt: "2026-04-01T10:00:00.000Z" as Task["updatedAt"],
		});

		const snap = {
			...createEmptySnapshot(TEST_SETTINGS),
			areas: [...FIXED_AREA_ENTITIES],
			projects: [pActive, pDone, pDropped, pDeleted],
			recurrenceRules: [rPaused, rDeleted],
			tasks: [
				tStandDone,
				tStandDropped,
				tProjChildOpen,
				tProjChildDone,
				tRecDone,
				tActiveChildDel,
				tCascadeDel,
				tStandDel,
				tReviewAging,
			],
		};

		const reviewWindow: ReviewWindow = {
			localDate: TEST_DATE,
			stalledProjects: [],
			waitingOnlyProjects: [],
			dependencyBrokenTasks: [],
			blockedBySomedayTasks: [],
			agingInProgressTasks: [],
			agingWaitingTasks: [],
			dueSomedayTasks: [],
			unresolvedConflicts: [],
			inboxCount: 0,
			activePoolTasks: [{ task: tReviewAging, ageDays: 9, thresholdDays: 7, isAging: true }],
			activePoolProjects: [{ project: pActive, latestActivityAt: TEST_NOW_UTC, ageDays: 0, thresholdDays: 7, isAging: false }],
			waitingPoolTasks: [],
			inactivePoolTasks: [],
			inactivePoolProjects: [],
			inactivePoolRecurrences: [],
		};

		const api = createStubApi({
			getSnapshot: async () => snap,
			getReviewWindow: async () => reviewWindow,
			transitionProject: async (id, payload) => {
				if (payload.targetStatus === "Completed") {
					completeProjCalls.push({ id, version: payload.expectedVersion ?? 0 });
				}
				return {};
			},
			hardDeleteTask: async (id, expectedVersion) => {
				hardTaskCalls.push({ id, expectedVersion });
				return { hardDeletedTaskIds: [id] };
			},
			hardDeleteProject: async (id, expectedVersion) => {
				hardProjCalls.push({ id, expectedVersion });
				return { hardDeletedProjectIds: [id] };
			},
			hardDeleteRecurrence: async (id, expectedVersion) => {
				hardRecCalls.push({ id, expectedVersion });
				return { hardDeletedRecurrenceRuleIds: [id] };
			},
		});

		const { unmount } = render(<App api={api} initialTab="projects" pollAlertsMs={0} />);
		await screen.findByTestId("projects-view");

		// 1) Projects list hides deadline & detail hint; CompleteCircleButton completes project directly
		const projCard = screen.getByTestId("project-card-p-active");
		expect(projCard).not.toHaveTextContent(zh.projects.clickToEditProject);
		fireEvent.click(within(projCard).getByRole("button", { name: zh.sharedActions.complete }));
		await waitFor(() => expect(completeProjCalls).toEqual([{ id: "p-active", version: 2 }]));

		// Selecting pActive shows solid completed circle on Done child task
		fireEvent.click(projCard);
		const detailPanel = await screen.findByTestId("project-detail-panel");
		const doneChildRow = within(detailPanel).getByTestId("project-task-t-child-done");
		expect(doneChildRow.querySelector("button.check-circle-completed")).not.toBeNull();

		// 2) Finished sub-tab hides child tasks, historical recurrence instances, and paused rules; badges Abandoned only
		fireEvent.click(screen.getByTestId("browse-subtab-closed"));
		const closedPanel = await screen.findByTestId("browse-closed-panel");
		expect(within(closedPanel).queryByTestId("closed-task-t-child-done")).toBeNull();
		expect(within(closedPanel).queryByTestId("closed-task-t-rec-done")).toBeNull();
		expect(within(closedPanel).queryByTestId("closed-rule-r-paused")).toBeNull();
		expect(within(closedPanel).getByTestId("closed-task-t-stand-done")).not.toHaveTextContent("已完成");
		expect(within(closedPanel).getByTestId("closed-project-p-done")).not.toHaveTextContent("已完成");
		expect(within(closedPanel).getByTestId("closed-abandoned-badge-t-stand-drop")).toHaveTextContent("放弃");
		expect(within(closedPanel).getByTestId("closed-project-p-dropped")).toHaveTextContent("放弃");

		// 3) Trash sub-tab keeps individually deleted child of active project, hides cascade child of deleted project, supports Hard Delete confirm
		fireEvent.click(screen.getByTestId("browse-subtab-trash"));
		const trashPanel = await screen.findByTestId("browse-trash-panel");
		expect(within(trashPanel).getByTestId("trash-task-t-child-del")).toBeInTheDocument();
		expect(within(trashPanel).queryByTestId("trash-task-t-cascade-del")).toBeNull();

		const delStandRow = within(trashPanel).getByTestId("trash-task-t-stand-del");
		fireEvent.click(within(delStandRow).getByText(zh.projects.hardDeleteBtn));
		fireEvent.click(await within(delStandRow).findByText(zh.projects.confirmHardDeleteBtn));
		await waitFor(() => expect(hardTaskCalls).toEqual([{ id: "t-stand-del", expectedVersion: 5 }]));

		const delProjRow = within(trashPanel).getByTestId("trash-project-p-deleted");
		fireEvent.click(within(delProjRow).getByText(zh.projects.hardDeleteBtn));
		fireEvent.click(await within(delProjRow).findByText(zh.projects.confirmHardDeleteBtn));
		await waitFor(() => expect(hardProjCalls).toEqual([{ id: "p-deleted", expectedVersion: 4 }]));

		const delRuleRow = within(trashPanel).getByTestId("trash-rule-r-del");
		fireEvent.click(within(delRuleRow).getByText(zh.projects.hardDeleteBtn));
		fireEvent.click(await within(delRuleRow).findByText(zh.projects.confirmHardDeleteBtn));
		await waitFor(() => expect(hardRecCalls).toEqual([{ id: "r-del", expectedVersion: 3 }]));

		// 4) Persist Browse & Review sort selections in localStorage across remount
		fireEvent.click(screen.getByTestId("browse-subtab-projects"));
		fireEvent.change(screen.getByTestId("browse-sort-select"), { target: { value: "name" } });
		expect(localStorage.getItem("gtd.sort.browse")).toBe("name");

		fireEvent.click(screen.getByTestId("tab-review"));
		await screen.findByTestId("review-view");
		expect(within(screen.getByTestId("review-active-pool-section")).getAllByRole("button", { name: zh.sharedActions.complete }).length).toBeGreaterThan(0);
		fireEvent.change(screen.getByTestId("review-sort-select"), { target: { value: "name" } });
		expect(localStorage.getItem("gtd.sort.review")).toBe("name");

		unmount();
		render(<App api={api} initialTab="projects" pollAlertsMs={0} />);
		await screen.findByTestId("projects-view");
		expect((screen.getByTestId("browse-sort-select") as HTMLSelectElement).value).toBe("name");
		fireEvent.click(screen.getByTestId("tab-review"));
		await screen.findByTestId("review-view");
		expect((screen.getByTestId("review-sort-select") as HTMLSelectElement).value).toBe("name");

		localStorage.removeItem("gtd.sort.browse");
		localStorage.removeItem("gtd.sort.review");
	});
});

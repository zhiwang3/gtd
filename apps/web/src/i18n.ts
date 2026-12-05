import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
	deadlineBreachUtc,
	getDeadlineAnchorLocalDate,
	utcToLocalDateTimeInTz,
	type AlertLevel,
	type AlertTriggerKind,
	type AnchoredDeadline,
	type ClockContext,
	type DerivedAvailability,
	type DropReason,
	type IanaTimeZone,
	type IsoUtc,
	type PlainDate,
	type Priority,
	type ProjectBuffer,
	type ProjectChildDisposition,
	type ProjectRecurrenceDisposition,
	type ProjectStatus,
	type RecurrenceAnchorField,
	type RecurrenceMode,
	type RecurrenceUnit,
	type SeriesEndAction,
	type TaskStatus,
} from "@gtd/domain";
import type { WorkspaceTab } from "./keyboard.js";
import { DEFAULT_BEIJING_TZ } from "./areas.js";

export type Language = "zh" | "en";
export type UiLang = Language;

export const LANG_STORAGE_KEY = "gtd.lang";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const dtfCache = new Map<string, Intl.DateTimeFormat>();
const localDateCache = new Map<string, string>();
const dateTimeCache = new Map<string, string>();
const MAX_LOCAL_DATE_CACHE = 2048;

function getFormatter(
	locale: string,
	timeZone: string,
	options: Intl.DateTimeFormatOptions,
	kindKey: string,
): Intl.DateTimeFormat {
	const key = `${locale}\0${timeZone}\0${kindKey}`;
	let fmt = dtfCache.get(key);
	if (fmt === undefined) {
		fmt = new Intl.DateTimeFormat(locale, { ...options, timeZone });
		dtfCache.set(key, fmt);
	}
	return fmt;
}

export function formatLocalDate(plainDate: PlainDate | string, lang: Language): string {
	const cacheKey = `${lang}\0${plainDate}`;
	const cached = localDateCache.get(cacheKey);
	if (cached !== undefined) {
		return cached;
	}
	const match = DATE_RE.exec(plainDate);
	if (match === null) {
		return plainDate;
	}
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const utcMs = Date.UTC(year, month - 1, day);
	const locale = lang === "zh" ? "zh-CN" : "en-US";
	const formatted = getFormatter(
		locale,
		"UTC",
		{ year: "numeric", month: "short", day: "numeric" },
		"date",
	).format(utcMs);
	if (localDateCache.size >= MAX_LOCAL_DATE_CACHE) {
		localDateCache.clear();
	}
	localDateCache.set(cacheKey, formatted);
	return formatted;
}

export function formatDateTime(
	isoUtc: IsoUtc | string,
	tz: IanaTimeZone | string,
	lang: Language,
): string {
	const cacheKey = `${lang}\0${tz}\0${isoUtc}`;
	const cached = dateTimeCache.get(cacheKey);
	if (cached !== undefined) {
		return cached;
	}
	const ms = Date.parse(isoUtc);
	if (!Number.isFinite(ms)) {
		return isoUtc;
	}
	const locale = lang === "zh" ? "zh-CN" : "en-US";
	const opts: Intl.DateTimeFormatOptions = {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	};
	let formatted: string;
	try {
		formatted = getFormatter(locale, tz, opts, "datetime").format(ms);
	} catch {
		formatted = getFormatter(locale, "UTC", opts, "datetime").format(ms);
	}
	if (dateTimeCache.size >= MAX_LOCAL_DATE_CACHE) {
		dateTimeCache.clear();
	}
	dateTimeCache.set(cacheKey, formatted);
	return formatted;
}

export function formatMonthYear(year: number, month: number, lang: Language): string {
	const utcMs = Date.UTC(year, month - 1, 1);
	const locale = lang === "zh" ? "zh-CN" : "en-US";
	return getFormatter(
		locale,
		"UTC",
		{ year: "numeric", month: "long" },
		"monthYear",
	).format(utcMs);
}

export interface Translations {
	readonly common: {
		readonly appTitle: string;
		readonly gtdMark: string;
		readonly loadingWorkspace: string;
		readonly waitingForDaemon: string;
		readonly loadingTab: (tabLabel: string) => string;
		readonly none: string;
		readonly save: string;
		readonly saving: string;
		readonly cancel: string;
		readonly close: string;
		readonly confirm: string;
		readonly delete: string;
		readonly edit: string;
		readonly clear: string;
		readonly keepUnchanged: string;
		readonly versionPrefix: string;
		readonly idPrefix: string;
	};
	readonly header: {
		readonly daemonOnline: (port: number) => string;
		readonly daemonOffline: string;
		readonly connecting: string;
		readonly focusAriaLabel: string;
		readonly focusAllAreas: string;
		readonly focusPrefix: (name: string) => string;
		readonly vacationMode: string;
		readonly quickCaptureBtn: string;
		readonly navAriaLabel: string;
		readonly langSwitchAria: string;
		readonly langZh: string;
		readonly langEn: string;
	};
	readonly priorityStar: {
		readonly markImportant: string;
		readonly unmarkImportant: string;
	};
	readonly tabs: Readonly<Record<WorkspaceTab, string>>;
	readonly alerts: {
		readonly daemonOfflineTitle: string;
		readonly retry: string;
		readonly conflictTitle: string;
		readonly conflictDetail: (title: string, expected: number, actual: number) => string;
		readonly resolveInReview: string;
		readonly dismiss: string;
		readonly ack: string;
		readonly snooze15m: string;
		readonly triggerKinds: Readonly<Record<AlertTriggerKind, string>>;
	};
	readonly priority: Readonly<Record<Priority, string>>;
	readonly alertLevel: Readonly<Record<AlertLevel, string>>;
	readonly taskStatus: Readonly<Record<TaskStatus, string>>;
	readonly projectStatus: Readonly<Record<ProjectStatus, string>>;
	readonly availability: Readonly<Record<DerivedAvailability, string>>;
	readonly dropReason: Readonly<Record<DropReason, string>>;
	readonly seriesAction: Readonly<Record<SeriesEndAction, string>>;
	readonly childDisposition: Readonly<Record<ProjectChildDisposition, string>>;
	readonly recurrenceDisposition: Readonly<Record<ProjectRecurrenceDisposition, string>>;
	readonly recurrenceMode: Readonly<Record<RecurrenceMode, string>>;
	readonly recurrenceAnchorField: Readonly<Record<RecurrenceAnchorField, string>>;
	readonly recurrenceUnit: Readonly<Record<RecurrenceUnit, string>>;
	readonly datePicker: {
		readonly placeholder: string;
		readonly prevMonth: string;
		readonly nextMonth: string;
		readonly weekdays: readonly [string, string, string, string, string, string, string];
		readonly today: string;
		readonly tomorrow: string;
		readonly nextMonday: string;
		readonly plusOneWeek: string;
		readonly clear: string;
	};
	readonly dateTimePicker: {
		readonly datePlaceholder: string;
		readonly timeLabel: string;
		readonly tomorrowNine: string;
		readonly inThreeDays: string;
		readonly nextMonNine: string;
		readonly clear: string;
	};
	readonly timeZone: {
		readonly placeholder: string;
		readonly searchPlaceholder: string;
		readonly searchAriaLabel: string;
		readonly noMatch: string;
		readonly selectAriaLabel: string;
	};
	readonly deadline: {
		readonly label: string;
		readonly kindNone: string;
		readonly kindDate: string;
		readonly kindInstant: string;
		readonly dateAria: string;
		readonly dateTimeAria: string;
		readonly tzAria: string;
		readonly originTzAria: string;
		readonly originLabel: string;
		readonly dateRequiredError: string;
		readonly instantRequiredError: string;
	};
	readonly pagination: {
		readonly showingOf: (visible: number, total: number) => string;
		readonly showMore: (count: number) => string;
		readonly showAll: (total: number) => string;
	};
	readonly todayToggle: {
		readonly addToToday: string;
		readonly removeFromToday: string;
		readonly inToday: string;
	};
	readonly quickCapture: {
		readonly heading: string;
		readonly subtitle: string;
		readonly closeAria: string;
		readonly titleLabel: string;
		readonly titlePlaceholder: string;
		readonly showDetails: string;
		readonly hideDetails: string;
		readonly submit: string;
		readonly submitting: string;
		readonly titleRequired: string;
		readonly failed: string;
		readonly notes: string;
		readonly priority: string;
		readonly alertLevel: string;
		readonly project: string;
		readonly projectStandalone: string;
		readonly area: string;
		readonly areaFromProject: string;
		readonly tags: string;
		readonly tagsPlaceholder: string;
		readonly scheduled: string;
		readonly deferUntil: string;
		readonly warningLeadDays: string;
		readonly todayLabel: string;
		readonly invalidTag: (raw: string) => string;
		readonly invalidLeadDays: string;
	};
	readonly inbox: {
		readonly title: string;
		readonly subtitlePrefix: string;
		readonly defaultAlertLabel: string;
		readonly searchLabel: string;
		readonly searchPlaceholder: string;
		readonly quickCaptureBtn: string;
		readonly emptyText: string;
		readonly selectItemAria: (title: string) => string;
		readonly selectAll: (count: number) => string;
		readonly clearCount: (count: number) => string;
		readonly selectedCount: (count: number) => string;
		readonly batchApply: (count: number) => string;
		readonly applying: string;
		readonly targetStatus: string;
		readonly waitingOnRequired: string;
		readonly waitingOnPlaceholder: string;
		readonly followUpAt: string;
		readonly dropReasonLabel: string;
		readonly project: string;
		readonly area: string;
		readonly todayCommitment: string;
		readonly todayCommitKeep: string;
		readonly todayCommitAdd: string;
		readonly todayCommitClear: string;
		readonly scheduled: string;
		readonly deferUntil: string;
		readonly tagsOverride: string;
		readonly tags: string;
		readonly alertLevel: string;
		readonly priority: string;
		readonly warningLeadDays: string;
		readonly sendToActive: string;
		readonly triageBtn: string;
		readonly closeBtn: string;
		readonly applyTriage: string;
		readonly selectOneError: string;
		readonly waitingOnError: string;
		readonly leadNonNegativeError: string;
		readonly triageFailed: string;
		readonly batchFailed: string;
		readonly activateFailed: string;
		readonly scheduledLabel: string;
		readonly deferLabel: string;
		readonly committedLabel: string;
		readonly dueLabel: string;
	};
	readonly today: {
		readonly title: string;
		readonly localDateLine: (dateStr: string) => string;
		readonly softWip: string;
		readonly wipWarning: (count: number, cap: number) => string;
		readonly areaFilterAria: string;
		readonly tagFilterAria: string;
		readonly allAreas: string;
		readonly activeFocus: (name: string) => string;
		readonly allTags: string;
		readonly inProgressHeading: (count: number) => string;
		readonly inProgressEmpty: string;
		readonly committedHeading: (count: number) => string;
		readonly committedEmpty: string;
		readonly scheduledHeading: (count: number) => string;
		readonly scheduledEmpty: string;
		readonly overdueHeading: (count: number) => string;
		readonly overdueSubtitle: string;
		readonly overdueEmpty: string;
		readonly ageLabel: string;
		readonly dueLabel: string;
		readonly committedLabel: string;
		readonly scheduledLabel: string;
		readonly waitingOnLabel: string;
		readonly followUpLabel: string;
		readonly advanceCommitment: (dateStr: string) => string;
		readonly pastScheduled: string;
		readonly daysOverdue: (days: number) => string;
		readonly statusLabel: string;
		readonly start: string;
		readonly pause: string;
		readonly wait: string;
		readonly done: string;
		readonly skip: string;
		readonly drop: string;
		readonly waitingOnAria: string;
		readonly waitingOnPlaceholder: string;
		readonly dropReasonAria: string;
		readonly seriesActionAria: string;
		readonly selectAll: (count: number) => string;
		readonly selectOverdueAria: (title: string) => string;
		readonly selectedCount: (count: number) => string;
		readonly applyOverdue: string;
		readonly applying: string;
		readonly actionLabel: string;
		readonly overdueActions: {
			readonly reschedule: string;
			readonly defer: string;
			readonly wait: string;
			readonly someday: string;
			readonly done: string;
			readonly skip: string;
			readonly drop: string;
		};
		readonly rescheduleModeLabel: string;
		readonly rescheduleToToday: string;
		readonly rescheduleToScheduled: string;
		readonly rescheduleScheduledDate: string;
		readonly deferUntil: string;
		readonly waitingOnRequired: string;
		readonly followUpAt: string;
		readonly dropReason: string;
		readonly seriesAction: string;
		readonly selectOverdueError: string;
		readonly deferDateError: string;
		readonly scheduledDateError: string;
		readonly waitError: string;
		readonly recurringBadge: string;
	};
	readonly lookahead: {
		readonly title: string;
		readonly windowSummary: (startStr: string, endStr: string) => string;
		readonly buffersHeading: (count: number) => string;
		readonly buffersEmpty: string;
		readonly targetVsAnchor: string;
		readonly overdue: string;
		readonly bufferConsumed: string;
		readonly healthyBuffer: string;
		readonly daysRemainingShort: (days: number) => string;
		readonly bufferOverdueText: (remDays: number, refDate: string, anchorDate: string) => string;
		readonly bufferPlannedText: (remDays: number, plannedDays: number, refDate: string) => string;
		readonly bufferUnplannedText: (remDays: number, refDate: string) => string;
		readonly warningsHeading: (count: number) => string;
		readonly warningsEmpty: string;
		readonly warningActive: string;
		readonly upcomingLead: string;
		readonly warnStart: string;
		readonly breachAt: string;
		readonly deadlinesHeading: (count: number) => string;
		readonly deadlinesEmpty: string;
		readonly anchorDate: string;
		readonly scheduledHeading: (count: number) => string;
		readonly scheduledEmpty: string;
		readonly scheduledLabel: string;
		readonly followUpsHeading: (count: number) => string;
		readonly followUpsEmpty: string;
		readonly followUpDue: string;
		readonly waitingOn: string;
		readonly followUpAt: string;
		readonly moveToActive: string;
		readonly done: string;
	};
	readonly review: {
		readonly title: string;
		readonly reviewDateLine: (dateStr: string) => string;
		readonly inboxCountBtn: string;
		readonly stats: {
			readonly conflicts: string;
			readonly stalledProjects: string;
			readonly waitingProjects: string;
			readonly dependencyBroken: string;
			readonly blockedBySomeday: string;
			readonly aging: string;
			readonly dueSomeday: string;
		};
		readonly conflictsHeading: (count: number) => string;
		readonly conflictsSubtitle: string;
		readonly conflictsEmpty: string;
		readonly conflictBadge: string;
		readonly conflictHeader: (origId: string, origVer: number, copyId: string) => string;
		readonly missingOriginal: (copyId: string, origId: string) => string;
		readonly keepOriginal: string;
		readonly overwriteOriginal: string;
		readonly merge: string;
		readonly cancelMerge: string;
		readonly colField: string;
		readonly colOriginal: (ver: number) => string;
		readonly colCopy: string;
		readonly fieldTitle: string;
		readonly fieldStatus: string;
		readonly fieldPriority: string;
		readonly fieldAlertLevel: string;
		readonly fieldTags: string;
		readonly fieldScheduled: string;
		readonly fieldDeferUntil: string;
		readonly fieldCommitted: string;
		readonly fieldNotes: string;
		readonly mergedTitle: string;
		readonly useOriginal: string;
		readonly useCopy: string;
		readonly mergedNotes: string;
		readonly mergedTags: string;
		readonly confirmMerge: string;
		readonly mergedTitleError: string;
		readonly stalledHeading: (count: number) => string;
		readonly stalledSubtitle: string;
		readonly stalledEmpty: string;
		readonly openProjects: string;
		readonly stalledBadge: string;
		readonly waitingProjectsHeading: (count: number) => string;
		readonly waitingProjectsSubtitle: string;
		readonly waitingProjectsEmpty: string;
		readonly waitingOnlyBadge: (count: number) => string;
		readonly earliestFollowUp: string;
		readonly noneSet: string;
		readonly waitingOnInline: (taskTitle: string, waitingOn: string) => string;
		readonly brokenHeading: (count: number) => string;
		readonly brokenEmpty: string;
		readonly upstreamStatus: (title: string, status: string) => string;
		readonly deletedStatus: string;
		readonly unlink: (title: string) => string;
		readonly blockedSomedayHeading: (count: number) => string;
		readonly blockedSomedayEmpty: string;
		readonly parkedUpstream: (title: string) => string;
		readonly activate: (title: string) => string;
		readonly agingInProgressHeading: (count: number) => string;
		readonly agingInProgressEmpty: string;
		readonly agingWaitingHeading: (count: number) => string;
		readonly agingWaitingEmpty: string;
		readonly ageWithLimit: (age: number, limit: number) => string;
		readonly pause: string;
		readonly done: string;
		readonly dueSomedayHeading: (count: number) => string;
		readonly dueSomedayEmpty: string;
		readonly somedayAge: (age: number, threshold: number) => string;
		readonly markReviewed: string;
		readonly activateBtn: string;
		readonly dropBtn: string;
	};
	readonly projects: {
		readonly createProjectHeading: string;
		readonly projectTitle: string;
		readonly projectNotes: string;
		readonly projectNotesPlaceholder: string;
		readonly area: string;
		readonly initialStatus: string;
		readonly internalTargetDate: string;
		readonly createProjectBtn: string;
		readonly creating: string;
		readonly projectTitleError: string;
		readonly createRecurrenceHeading: string;
		readonly seriesTitle: string;
		readonly mode: string;
		readonly anchorField: string;
		readonly anchorDate: string;
		readonly everyUnit: string;
		readonly unitAria: string;
		readonly project: string;
		readonly priority: string;
		readonly alertLevel: string;
		readonly tags: string;
		readonly tagsPlaceholder: string;
		readonly createRecurrenceBtn: string;
		readonly seriesTitleError: string;
		readonly anchorDateError: string;
		readonly everyError: string;
		readonly projectsHeading: (count: number) => string;
		readonly projectsEmpty: string;
		readonly closingPrefix: (title: string, status: string) => string;
		readonly childDisposition: string;
		readonly recurrenceDisposition: string;
		readonly confirmClose: (status: string) => string;
		readonly targetLabel: string;
		readonly deadlineLabel: string;
		readonly editProject: string;
		readonly saveProject: string;
		readonly setActive: string;
		readonly hold: string;
		readonly complete: string;
		readonly drop: string;
		readonly dagHeading: (count: number) => string;
		readonly dagSubtitle: string;
		readonly upstreamLabel: string;
		readonly selectUpstream: string;
		readonly downstreamLabel: string;
		readonly selectDownstream: string;
		readonly addDependency: string;
		readonly adding: string;
		readonly selectBothError: string;
		readonly remove: string;
		readonly dagEmpty: string;
		readonly explorerHeading: (count: number) => string;
		readonly filterProjectAria: string;
		readonly allProjects: string;
		readonly standaloneTasks: string;
		readonly filterTasksAria: string;
		readonly filterTasksPlaceholder: string;
		readonly dropHeading: (title: string) => string;
		readonly dropReason: string;
		readonly seriesAction: string;
		readonly confirmDrop: string;
		readonly explorerEmpty: string;
		readonly occBadge: (idx: number) => string;
		readonly scheduledLabel: string;
		readonly deferLabel: string;
		readonly start: string;
		readonly done: string;
		readonly skip: string;
		readonly reopen: string;
		readonly dropBtn: string;
		readonly selectProjectHint: string;
		readonly clickToEditProject: string;
		readonly projectTasksHeading: (count: number) => string;
		readonly projectTasksEmpty: string;
		readonly newTaskPlaceholder: string;
		readonly newTaskAddBtn: string;
		readonly newTaskAdding: string;
		readonly newTaskTitleError: string;
		readonly projectClosedNewTaskHint: string;
	};
	readonly settings: {
		readonly areasHeading: string;
		readonly areaName: string;
		readonly areaPlaceholder: string;
		readonly areaDesc: string;
		readonly createAreaBtn: string;
		readonly creating: string;
		readonly areaNameError: string;
		readonly areasEmpty: string;
		readonly activeFocus: string;
		readonly setFocus: string;
		readonly clearFocus: string;
		readonly deleteBtn: string;
		readonly languageHeading: string;
		readonly languageLabel: string;
		readonly languageHint: string;
		readonly zhLabel: string;
		readonly enLabel: string;
		readonly thresholdsHeading: string;
		readonly activeFocusArea: string;
		readonly allAreasOption: string;
		readonly vacationMode: string;
		readonly todayWipCap: string;
		readonly lookaheadHorizonDays: string;
		readonly inProgressAgingDays: string;
		readonly waitingAgingDays: string;
		readonly somedayReviewDays: string;
		readonly defaultAlertLevel: string;
		readonly alertTickIntervalMs: string;
		readonly saveSettingsBtn: string;
		readonly saving: string;
		readonly savedMessage: string;
		readonly errors: {
			readonly mustBeInt: (label: string) => string;
			readonly minValue: (label: string, min: number) => string;
			readonly invalidAlertLevel: string;
		};
	};
	readonly taskEditor: {
		readonly heading: string;
		readonly closeAria: string;
		readonly editBtn: string;
		readonly conflictNotice: string;
		readonly statusLabel: string;
		readonly availabilityLabel: string;
		readonly versionLabel: string;
		readonly createdAtLabel: string;
		readonly updatedAtLabel: string;
		readonly recurrenceLabel: string;
		readonly waitingOnLabel: string;
		readonly followUpAtLabel: string;
		readonly dropReasonLabel: string;
		readonly todayStatusLabel: string;
		readonly notCommitted: string;
		readonly committedFor: (dateStr: string) => string;
		readonly titleLabel: string;
		readonly titleRequired: string;
		readonly notesLabel: string;
		readonly projectLabel: string;
		readonly areaLabel: string;
		readonly tagsLabel: string;
		readonly priorityLabel: string;
		readonly alertLevelLabel: string;
		readonly scheduledLabel: string;
		readonly deferUntilLabel: string;
		readonly warningLeadLabel: string;
		readonly waitingOnRequired: string;
		readonly saveChanges: string;
		readonly saving: string;
		readonly savedNotice: string;
		readonly transitionsHeading: string;
		readonly transitionTo: string;
		readonly dropReason: string;
		readonly seriesAction: string;
		readonly supersedeSuccessor: string;
		readonly applyTransition: string;
		readonly readyRequiredHint: string;
		readonly dangerZone: string;
		readonly deleteTask: string;
		readonly confirmDeletePrompt: string;
		readonly confirmDelete: string;
		readonly readonlyNotice: string;
		readonly derivedFromProject: (title: string) => string;
	};
	readonly projectEditor: {
		readonly heading: string;
		readonly closeAria: string;
		readonly readonlyNotice: string;
		readonly statusLabel: string;
		readonly versionLabel: string;
		readonly titleLabel: string;
		readonly titleRequired: string;
		readonly notesLabel: string;
		readonly areaLabel: string;
		readonly internalTargetLabel: string;
		readonly saveChanges: string;
		readonly saving: string;
		readonly savedNotice: string;
		readonly transitionsHeading: string;
		readonly reopenProject: string;
		readonly setActive: string;
		readonly hold: string;
		readonly complete: string;
		readonly drop: string;
		readonly closingPrompt: (title: string, status: string) => string;
		readonly childDisposition: string;
		readonly recurrenceDisposition: string;
		readonly confirmClose: (status: string) => string;
	};
}

export const zh: Translations = {
	common: {
		appTitle: "注意力闸门",
		gtdMark: "GTD",
		loadingWorkspace: "正在加载工作区...",
		waitingForDaemon: "正在等待 GTD 守护进程...",
		loadingTab: (tabLabel) => `正在加载 ${tabLabel}...`,
		none: "无",
		save: "保存",
		saving: "正在保存...",
		cancel: "取消",
		close: "关闭",
		confirm: "确认",
		delete: "删除",
		edit: "编辑",
		clear: "清除",
		keepUnchanged: "保持不变",
		versionPrefix: "v",
		idPrefix: "ID:",
	},
	header: {
		daemonOnline: (port) => `守护进程 :${port}`,
		daemonOffline: "守护进程离线",
		connecting: "正在连接...",
		focusAriaLabel: "全局聚焦领域",
		focusAllAreas: "聚焦：全部领域",
		focusPrefix: (name) => `聚焦：${name}`,
		vacationMode: "休假模式",
		quickCaptureBtn: "快速收集 (c)",
		navAriaLabel: "主工作区视图",
		langSwitchAria: "切换界面语言",
		langZh: "中文",
		langEn: "English",
	},
	priorityStar: {
		markImportant: "标为重要",
		unmarkImportant: "取消重要标记",
	},
	tabs: {
		inbox: "收集箱",
		today: "今日",
		lookahead: "前瞻",
		review: "回顾",
		projects: "项目与依赖",
		settings: "设置",
	},
	alerts: {
		daemonOfflineTitle: "守护进程离线 (503)",
		retry: "重试",
		conflictTitle: "检测到版本冲突",
		conflictDetail: (title, expected, actual) =>
			`任务「${title}」发生编辑冲突（预期版本 v${expected}，实际版本 v${actual}）。`,
		resolveInReview: "前往回顾解决",
		dismiss: "忽略",
		ack: "确认收到",
		snooze15m: "延后 15 分钟",
		triggerKinds: {
			HardDeadline: "硬性截止",
			WarningLead: "提前预警",
			WaitingFollowUp: "等待跟进",
			ScheduledDue: "计划到期",
			TimeboxExceeded: "超时提醒",
		},
	},
	priority: {
		P1: "重要",
		P2: "普通",
		P3: "不急",
	},
	alertLevel: {
		Silent: "仅视图显示",
		Nudge: "常规提醒",
		Critical: "重要弹窗",
	},
	taskStatus: {
		Inbox: "收集箱",
		Active: "可执行",
		InProgress: "进行中",
		Waiting: "等待中",
		Someday: "将来/也许",
		Done: "已完成",
		Skipped: "已跳过",
		Dropped: "已放弃",
	},
	projectStatus: {
		Active: "进行中",
		OnHold: "已搁置",
		Completed: "已完成",
		Dropped: "已放弃",
	},
	availability: {
		Ready: "就绪",
		Deferred: "已推迟",
		Blocked: "被前置阻塞",
		DependencyBroken: "依赖断裂",
		ProjectOnHold: "项目搁置",
	},
	dropReason: {
		cancelled: "已取消",
		handed_off: "已转交",
		superseded: "已被替代",
	},
	seriesAction: {
		advance_next: "推进到下一次",
		end_series: "结束整个重复系列",
	},
	childDisposition: {
		complete_remaining: "完成剩余子任务",
		drop_remaining: "放弃剩余子任务",
		detach: "脱离项目为独立任务",
	},
	recurrenceDisposition: {
		end_series: "结束关联重复规则",
		detach: "脱离项目保留规则",
	},
	recurrenceMode: {
		StrictCalendar: "严格按日历 (+)",
		CatchUpCalendar: "追赶日历 (++)",
		FromCompletion: "从完成日顺延 (.+)",
	},
	recurrenceAnchorField: {
		scheduled: "计划日期",
		hardDeadline: "硬性截止",
		deferUntil: "推迟至",
	},
	recurrenceUnit: {
		day: "天",
		week: "周",
		month: "月",
		year: "年",
	},
	datePicker: {
		placeholder: "选择日期",
		prevMonth: "上个月",
		nextMonth: "下个月",
		weekdays: ["一", "二", "三", "四", "五", "六", "日"],
		today: "今天",
		tomorrow: "明天",
		nextMonday: "下周一",
		plusOneWeek: "+1周",
		clear: "清除",
	},
	dateTimePicker: {
		datePlaceholder: "选择日期",
		timeLabel: "时间",
		tomorrowNine: "明天 9:00",
		inThreeDays: "3 天后",
		nextMonNine: "下周一 9:00",
		clear: "清除",
	},
	timeZone: {
		placeholder: "选择时区",
		searchPlaceholder: "搜索时区（如 Asia/Shanghai）...",
		searchAriaLabel: "搜索时区",
		noMatch: "未找到匹配的时区",
		selectAriaLabel: "选择时区",
	},
	deadline: {
		label: "硬性截止时间",
		kindNone: "无截止",
		kindDate: "指定日期",
		kindInstant: "精确时刻",
		dateAria: "截止日期",
		dateTimeAria: "截止日期与时间",
		tzAria: "截止时区",
		originTzAria: "原始时区",
		originLabel: "原时区",
		dateRequiredError: "请选择截止日期。",
		instantRequiredError: "请选择精确截止日期和时间。",
	},
	pagination: {
		showingOf: (visible, total) => `显示 ${visible} / 共 ${total} 项`,
		showMore: (count) => `展开更多 (${count})`,
		showAll: (total) => `显示全部 (${total})`,
	},
	todayToggle: {
		addToToday: "加入今日",
		removeFromToday: "移出今日",
		inToday: "已加入今日",
	},
	quickCapture: {
		heading: "5 秒快速收集",
		subtitle: "无需填写任何必填结构字段。按 Enter 直接保存到收集箱，按 Esc 取消。",
		closeAria: "关闭快速收集",
		titleLabel: "任务标题",
		titlePlaceholder: "记录想法、临时打断或下一步行动...",
		showDetails: "展开可选字段",
		hideDetails: "收起可选字段",
		submit: "保存到收集箱",
		submitting: "正在保存...",
		titleRequired: "请输入任务标题。",
		failed: "收集任务失败。",
		notes: "备注",
		priority: "重要程度",
		alertLevel: "提醒方式",
		project: "所属项目",
		projectStandalone: "无（独立任务）",
		area: "所属领域",
		areaFromProject: "（继承自项目）",
		tags: "标签（空格或逗号分隔，例如 @5min office）",
		tagsPlaceholder: "@5min, office",
		scheduled: "计划日期",
		deferUntil: "推迟至",
		warningLeadDays: "提前预警天数",
		todayLabel: "今日承诺",
		invalidTag: (raw) => `无效标签「${raw}」，需匹配 ^@?[a-z0-9][a-z0-9_-]{0,63}$。`,
		invalidLeadDays: "提前预警天数必须为非负整数。",
	},
	inbox: {
		title: "收集箱整理",
		subtitlePrefix: "将收集事项明确整理为可执行、等待中、将来/也许或放弃。默认提醒方式：",
		defaultAlertLabel: "默认提醒",
		searchLabel: "筛选收集箱任务",
		searchPlaceholder: "搜索收集箱...",
		quickCaptureBtn: "快速收集 (c)",
		emptyText: "收集箱已清空。随时按 c 或 Ctrl+K 快速记录。",
		selectItemAria: (title) => `选择 ${title}`,
		selectAll: (count) => `全选 (${count})`,
		clearCount: (count) => `取消选择 (${count})`,
		selectedCount: (count) => `已选 ${count} 项`,
		batchApply: (count) => `批量整理 (${count})`,
		applying: "正在应用...",
		targetStatus: "目标状态",
		waitingOnRequired: "等待对象 *",
		waitingOnPlaceholder: "等待谁或什么事项...",
		followUpAt: "跟进时间",
		dropReasonLabel: "放弃原因 *",
		project: "项目",
		area: "领域",
		todayCommitment: "今日承诺",
		todayCommitKeep: "保持不变",
		todayCommitAdd: "加入今日",
		todayCommitClear: "移出今日",
		scheduled: "计划日期",
		deferUntil: "推迟至",
		tagsOverride: "覆盖标签",
		tags: "标签",
		alertLevel: "提醒方式",
		priority: "重要程度",
		warningLeadDays: "提前预警天数",
		sendToActive: "设为可执行",
		triageBtn: "整理...",
		closeBtn: "收起",
		applyTriage: "确认整理",
		selectOneError: "请至少选择一条收集箱任务。",
		waitingOnError: "转为等待状态时必须填写等待对象 (INV-02)。",
		leadNonNegativeError: "提前预警天数必须为非负整数。",
		triageFailed: "整理任务失败。",
		batchFailed: "批量整理失败。",
		activateFailed: "转为可执行失败。",
		scheduledLabel: "计划",
		deferLabel: "推迟至",
		committedLabel: "承诺日期",
		dueLabel: "截止",
	},
	today: {
		title: "今日执行",
		localDateLine: (dateStr) => `本地日期 ${dateStr}`,
		softWip: "今日软上限 (WIP)",
		wipWarning: (count, cap) =>
			`今日任务数已超出软上限 (${count} / ${cap})。请专注完成、暂停或移出部分任务，避免过载。`,
		areaFilterAria: "按领域筛选",
		tagFilterAria: "按标签筛选",
		allAreas: "全部领域",
		activeFocus: (name) => `当前聚焦 (${name})`,
		allTags: "全部标签",
		inProgressHeading: (count) => `正在进行 (${count})`,
		inProgressEmpty: "当前没有进行中的任务。可从下方就绪任务点击开始。",
		committedHeading: (count: number) => `今日承诺 (${count})`,
		committedEmpty: "暂无今日承诺任务。",
		scheduledHeading: (count) => `计划到期 · 待拉取 (${count})`,
		scheduledEmpty: "暂无今日到期的计划任务。",
		overdueHeading: (count) => `温和逾期清理 (${count})`,
		overdueSubtitle: "此前日期承诺但未完成的事项，可在此批量无压力重新安排。",
		overdueEmpty: "没有逾期未清理的今日承诺。",
		ageLabel: "已进行",
		dueLabel: "截止",
		committedLabel: "承诺日",
		scheduledLabel: "计划",
		waitingOnLabel: "等待对象",
		followUpLabel: "跟进时间",
		advanceCommitment: (dateStr) => `提前承诺 (${dateStr})`,
		pastScheduled: "已过计划日",
		daysOverdue: (days) => `逾期 ${days} 天`,
		statusLabel: "状态",
		start: "开始",
		pause: "暂停",
		wait: "等待",
		done: "完成",
		skip: "跳过",
		drop: "放弃",
		waitingOnAria: "等待对象",
		waitingOnPlaceholder: "等待谁或什么...",
		dropReasonAria: "放弃原因",
		seriesActionAria: "重复系列处理",
		selectAll: (count) => `全选 (${count})`,
		selectOverdueAria: (title) => `选择逾期任务 ${title}`,
		selectedCount: (count) => `已选 ${count} 项`,
		applyOverdue: "应用逾期整理",
		applying: "正在应用...",
		actionLabel: "处理方式",
		overdueActions: {
			reschedule: "改期 / 加入今日",
			defer: "推迟至日期",
			wait: "转为等待",
			someday: "移入将来/也许",
			done: "标记完成",
			skip: "跳过本次",
			drop: "放弃",
		},
		rescheduleModeLabel: "改期方式",
		rescheduleToToday: "加入今日",
			rescheduleToScheduled: "改为指定计划日期",
		rescheduleScheduledDate: "新计划日期",
		deferUntil: "推迟至",
		waitingOnRequired: "等待对象 *",
		followUpAt: "跟进时间",
		dropReason: "放弃原因",
		seriesAction: "重复系列处理",
		selectOverdueError: "请至少选择一条逾期任务。",
		deferDateError: "请选择推迟日期。",
		scheduledDateError: "请选择新的计划日期。",
		waitError: "等待状态必须填写等待对象。",
		recurringBadge: "重复",
	},
	lookahead: {
		title: "前瞻视野",
		windowSummary: (startStr, endStr) => `时间窗口：${startStr} → ${endStr}`,
		buffersHeading: (count) => `项目缓冲 (${count})`,
		buffersEmpty: "暂无包含硬性截止时间的活跃或搁置项目。",
		targetVsAnchor: "内部目标 / 截止日期：",
		overdue: "已逾期",
		bufferConsumed: "缓冲已消耗",
		healthyBuffer: "缓冲健康",
		daysRemainingShort: (days) => `剩余 ${days} 天`,
		bufferOverdueText: (remDays, refDate, anchorDate) =>
			`已逾期（${remDays} 天，基准 ${refDate} vs 截止 ${anchorDate}）`,
		bufferPlannedText: (remDays, plannedDays, refDate) =>
			`剩余 ${remDays} 天 / 计划缓冲 ${plannedDays} 天（基准 ${refDate}）`,
		bufferUnplannedText: (remDays, refDate) =>
			`剩余 ${remDays} 天（基准 ${refDate}）`,
		warningsHeading: (count) => `提前预警窗口 (${count})`,
		warningsEmpty: "前瞻范围内暂无进入预警期的任务。",
		warningActive: "预警已生效",
		upcomingLead: "即将进入预警",
		warnStart: "预警开始",
		breachAt: "截止时刻",
		deadlinesHeading: (count) => `硬性截止 (${count})`,
		deadlinesEmpty: "前瞻范围内暂无硬性截止任务。",
		anchorDate: "锚定日期",
		scheduledHeading: (count) => `近期计划 (${count})`,
		scheduledEmpty: "前瞻范围内暂无计划任务。",
		scheduledLabel: "计划日期",
		followUpsHeading: (count) => `等待跟进 (${count})`,
		followUpsEmpty: "前瞻范围内暂无到期跟进的等待任务。",
		followUpDue: "需要跟进",
		waitingOn: "等待对象",
		followUpAt: "跟进时间",
		moveToActive: "转为可执行",
		done: "完成",
	},
	review: {
		title: "定期回顾",
		reviewDateLine: (dateStr) => `回顾日期 ${dateStr}`,
		inboxCountBtn: "收集箱待整理：",
		stats: {
			conflicts: "未解决冲突",
			stalledProjects: "停滞项目",
			waitingProjects: "仅剩等待项目",
			dependencyBroken: "依赖断裂",
			blockedBySomeday: "被将来/也许阻塞",
			aging: "久未推进 (进行/等待)",
			dueSomeday: "待重审将来/也许",
		},
		conflictsHeading: (count) => `未解决的版本冲突 (${count})`,
		conflictsSubtitle: "并发编辑保留为冲突副本 (INV-10)，请对比字段并明确选择保留或合并。",
		conflictsEmpty: "暂无未解决的冲突。",
		conflictBadge: "版本冲突",
		conflictHeader: (origId, origVer, copyId) => `原任务 ${origId} (v${origVer}) vs 冲突副本 ${copyId}`,
		missingOriginal: (copyId, origId) => `冲突副本 ${copyId} 引用的原任务 ${origId} 不存在。`,
		keepOriginal: "保留原版本",
		overwriteOriginal: "覆盖原版本",
		merge: "合并字段",
		cancelMerge: "取消合并",
		colField: "字段",
		colOriginal: (ver) => `原版本 (v${ver})`,
		colCopy: "冲突副本",
		fieldTitle: "标题",
		fieldStatus: "状态",
		fieldPriority: "重要程度",
		fieldAlertLevel: "提醒方式",
		fieldTags: "标签",
		fieldScheduled: "计划日期",
		fieldDeferUntil: "推迟至",
		fieldCommitted: "今日承诺",
		fieldNotes: "备注",
		mergedTitle: "合并后标题",
		useOriginal: "采用原版",
		useCopy: "采用副本",
		mergedNotes: "合并后备注",
		mergedTags: "合并后标签",
		confirmMerge: "确认合并",
		mergedTitleError: "合并后的标题不能为空。",
		stalledHeading: (count) => `停滞项目 (${count})`,
		stalledSubtitle: "处于进行中但没有任何就绪、进行中或等待子任务的活跃项目。",
		stalledEmpty: "暂无停滞的活跃项目。",
		openProjects: "前往项目视图",
		stalledBadge: "已停滞",
		waitingProjectsHeading: (count) => `仅剩等待的项目 (${count})`,
		waitingProjectsSubtitle: "完全受限于外部等待事项的活跃项目。",
		waitingProjectsEmpty: "暂无仅剩等待的项目。",
		waitingOnlyBadge: (count) => `仅剩等待 (${count})`,
		earliestFollowUp: "最早跟进时间",
		noneSet: "未设置",
		waitingOnInline: (taskTitle, waitingOn) => `${taskTitle} — 等待：${waitingOn}`,
		brokenHeading: (count) => `依赖断裂 (${count})`,
		brokenEmpty: "暂无依赖断裂的任务。",
		upstreamStatus: (title, status) => `前置「${title}」(${status})`,
		deletedStatus: "已删除",
		unlink: (title) => `解除依赖「${title}」`,
		blockedSomedayHeading: (count) => `被将来/也许阻塞 (${count})`,
		blockedSomedayEmpty: "暂无被将来/也许任务阻塞的项目。",
		parkedUpstream: (title) => `搁置中的前置：${title}`,
		activate: (title) => `激活「${title}」`,
		agingInProgressHeading: (count) => `久滞进行中 (${count})`,
		agingInProgressEmpty: "暂无超龄的进行中任务。",
		agingWaitingHeading: (count) => `久滞等待中 (${count})`,
		agingWaitingEmpty: "暂无超龄的等待任务。",
		ageWithLimit: (age, limit) => `已停留 ${age} 天（阈值 ${limit} 天）`,
		pause: "暂停",
		done: "完成",
		dueSomedayHeading: (count) => `待重审的将来/也许 (${count})`,
		dueSomedayEmpty: "暂无到期需要重审的将来/也许任务。",
		somedayAge: (age, threshold) => `已停放/距上次重审 ${age} 天（阈值 ${threshold} 天）`,
		markReviewed: "标记已重审",
		activateBtn: "激活",
		dropBtn: "放弃",
	},
	projects: {
		createProjectHeading: "新建项目",
		projectTitle: "项目名称",
		projectNotes: "项目备注",
		projectNotesPlaceholder: "目标背景或备忘...",
		area: "所属领域",
		initialStatus: "初始状态",
		internalTargetDate: "内部目标日期",
		createProjectBtn: "创建项目",
		creating: "正在创建...",
		projectTitleError: "项目名称不能为空。",
		createRecurrenceHeading: "新建重复系列",
		seriesTitle: "系列标题",
		mode: "重复模式",
		anchorField: "锚定字段",
		anchorDate: "起始锚定日期",
		everyUnit: "间隔 / 周期单位",
		unitAria: "重复周期单位",
		project: "所属项目",
		priority: "重要程度",
		alertLevel: "提醒方式",
		tags: "标签",
		tagsPlaceholder: "@5min, routine",
		createRecurrenceBtn: "创建重复系列",
		seriesTitleError: "重复系列标题不能为空。",
		anchorDateError: "请选择起始锚定日期。",
		everyError: "间隔必须为大于等于 1 的整数。",
		projectsHeading: (count) => `项目列表 (${count})`,
		projectsEmpty: "尚未创建任何项目。",
		closingPrefix: (title, status) => `正在将项目「${title}」切换为 ${status}`,
		childDisposition: "未完成子任务处理方式",
		recurrenceDisposition: "关联重复规则处理方式",
		confirmClose: (status) => `确认设为${status}`,
		targetLabel: "目标",
		deadlineLabel: "截止",
		editProject: "编辑项目",
		saveProject: "保存项目修改",
		setActive: "设为进行中",
		hold: "搁置",
		complete: "完成",
		drop: "放弃",
		dagHeading: (count) => `依赖有向图 (${count} 条边)`,
		dagSubtitle: "前置任务必须完成后，下游任务才会变为就绪（自动检测循环依赖 INV-05）。",
		upstreamLabel: "前置任务（先决条件）",
		selectUpstream: "选择前置任务...",
		downstreamLabel: "下游任务（被阻塞）",
		selectDownstream: "选择下游任务...",
		addDependency: "添加依赖",
		adding: "正在添加...",
		selectBothError: "请同时选择前置任务与下游任务。",
		remove: "移除",
		dagEmpty: "暂无依赖关系。",
		explorerHeading: (count) => `全部任务与可用性 (${count})`,
		filterProjectAria: "按项目筛选任务",
		allProjects: "全部项目",
		standaloneTasks: "独立任务",
		filterTasksAria: "搜索全部任务",
		filterTasksPlaceholder: "筛选任务...",
		dropHeading: (title) => `放弃「${title}」`,
		dropReason: "放弃原因",
		seriesAction: "重复系列处理",
		confirmDrop: "确认放弃",
		explorerEmpty: "没有符合当前条件的任务。",
		occBadge: (idx) => `第 #${idx} 次`,
		scheduledLabel: "计划",
		deferLabel: "推迟",
		start: "开始",
		done: "完成",
		skip: "跳过",
		reopen: "重新打开",
		dropBtn: "放弃",
		selectProjectHint: "请选择左侧项目以查看详情及下属任务。",
		clickToEditProject: "点击卡片查看或编辑项目详情",
		projectTasksHeading: (count) => `项目下的全部任务 (${count})`,
		projectTasksEmpty: "该项目下暂无任务，可在上方直接新建。",
		newTaskPlaceholder: "在本项目下新建任务...",
		newTaskAddBtn: "新建任务",
		newTaskAdding: "正在创建...",
		newTaskTitleError: "请输入新任务标题。",
		projectClosedNewTaskHint: "项目已结束（已完成或已放弃），需先点击上方项目卡片重新激活后才能新建或修改任务。",
	},
	settings: {
		areasHeading: "领域（责任范围）",
		areaName: "领域名称",
		areaPlaceholder: "工作、健康、财务...",
		areaDesc: "描述",
		createAreaBtn: "创建领域",
		creating: "正在创建...",
		areaNameError: "领域名称不能为空。",
		areasEmpty: "暂无领域。",
		activeFocus: "当前聚焦",
		setFocus: "设为聚焦",
		clearFocus: "取消聚焦",
		deleteBtn: "删除",
		languageHeading: "界面语言",
		languageLabel: "显示语言",
		languageHint: "即时切换中英文界面与日期格式（保存在本地浏览器）。",
		zhLabel: "中文",
		enLabel: "English",
		thresholdsHeading: "聚焦、休假与阈值设置",
		activeFocusArea: "当前聚焦领域",
		allAreasOption: "全部领域（不筛选）",
		vacationMode: "休假模式（抑制常规提醒，重要弹窗仍会触发）",
		todayWipCap: "今日任务软上限 (WIP Cap)",
		lookaheadHorizonDays: "前瞻天数",
		inProgressAgingDays: "进行中超龄阈值（天）",
		waitingAgingDays: "等待中超龄阈值（天）",
		somedayReviewDays: "将来/也许重审周期（天）",
		defaultAlertLevel: "默认提醒方式",
		alertTickIntervalMs: "提醒检查间隔（毫秒，最小 100）",
		saveSettingsBtn: "保存设置",
		saving: "正在保存...",
		savedMessage: "设置已保存。",
		errors: {
			mustBeInt: (label) => `${label} 必须为整数。`,
			minValue: (label, min) => `${label} 必须为 >= ${min} 的整数。`,
			invalidAlertLevel: "提醒方式必须为 Silent、Nudge 或 Critical。",
		},
	},
	taskEditor: {
		heading: "任务详情与编辑",
		closeAria: "关闭任务编辑",
		editBtn: "编辑",
		conflictNotice: "此记录为版本冲突副本，请在「回顾」视图中进行冲突解决。",
		statusLabel: "当前状态",
		availabilityLabel: "衍生可用性",
		versionLabel: "版本",
		createdAtLabel: "创建时间",
		updatedAtLabel: "更新时间",
		recurrenceLabel: "重复实例",
		waitingOnLabel: "等待对象",
		followUpAtLabel: "跟进时间",
		dropReasonLabel: "放弃原因",
		todayStatusLabel: "今日承诺",
		notCommitted: "未加入今日",
		committedFor: (dateStr) => `承诺日期：${dateStr}`,
		titleLabel: "标题",
		titleRequired: "任务标题不能为空。",
		notesLabel: "备注",
		projectLabel: "所属项目",
		areaLabel: "所属领域",
		tagsLabel: "标签",
		priorityLabel: "重要程度",
		alertLevelLabel: "提醒方式",
		scheduledLabel: "计划日期",
		deferUntilLabel: "推迟至",
		warningLeadLabel: "提前预警天数",
		waitingOnRequired: "等待状态必须填写等待对象。",
		saveChanges: "保存修改",
		saving: "正在保存...",
		savedNotice: "任务修改已保存。",
		transitionsHeading: "状态流转",
		transitionTo: "目标状态",
		dropReason: "放弃原因",
		seriesAction: "重复系列处理",
		supersedeSuccessor: "自动替代已有未完成的后续重复实例",
		applyTransition: "执行状态流转",
		readyRequiredHint: "仅当任务可用性为「就绪」时才可进入「进行中」。",
		dangerZone: "删除操作",
		deleteTask: "删除任务",
		confirmDeletePrompt: "确认软删除此任务？",
		confirmDelete: "确认删除",
		readonlyNotice: "任务已处于完成、跳过、放弃或删除状态，当前仅支持只读查看。如需编辑，请先将其重新激活为「可执行」。",
		derivedFromProject: (title) => `继承自所属项目「${title}」`,
	},
	projectEditor: {
		heading: "项目详情与编辑",
		closeAria: "关闭项目编辑",
		readonlyNotice: "项目已处于完成、放弃或删除状态，当前仅支持只读查看。如需编辑，请先点击下方「重新激活项目」。",
		statusLabel: "项目状态",
		versionLabel: "版本",
		titleLabel: "项目名称",
		titleRequired: "项目名称不能为空。",
		notesLabel: "项目备注",
		areaLabel: "所属领域",
		internalTargetLabel: "内部目标日期",
		saveChanges: "保存项目修改",
		saving: "正在保存...",
		savedNotice: "项目修改已保存。",
		transitionsHeading: "项目状态流转",
		reopenProject: "重新激活项目",
		setActive: "设为进行中",
		hold: "搁置",
		complete: "完成",
		drop: "放弃",
		closingPrompt: (title, status) => `正在将项目「${title}」切换为 ${status}`,
		childDisposition: "未完成子任务处理方式",
		recurrenceDisposition: "关联重复规则处理方式",
		confirmClose: (status) => `确认设为${status}`,
	},
};

export const en: Translations = {
	common: {
		appTitle: "Attention Gate",
		gtdMark: "GTD",
		loadingWorkspace: "Loading workspace...",
		waitingForDaemon: "Waiting for GTD daemon...",
		loadingTab: (tabLabel) => `Loading ${tabLabel}...`,
		none: "None",
		save: "Save",
		saving: "Saving...",
		cancel: "Cancel",
		close: "Close",
		confirm: "Confirm",
		delete: "Delete",
		edit: "Edit",
		clear: "Clear",
		keepUnchanged: "Keep unchanged",
		versionPrefix: "v",
		idPrefix: "id:",
	},
	header: {
		daemonOnline: (port) => `Daemon :${port}`,
		daemonOffline: "Daemon Offline",
		connecting: "Connecting...",
		focusAriaLabel: "Global Active Focus Area",
		focusAllAreas: "Focus: All Areas",
		focusPrefix: (name) => `Focus: ${name}`,
		vacationMode: "Vacation Mode",
		quickCaptureBtn: "Quick Capture (c)",
		navAriaLabel: "Primary Workspace Views",
		langSwitchAria: "Switch interface language",
		langZh: "中文",
		langEn: "English",
	},
	priorityStar: {
		markImportant: "Mark as important",
		unmarkImportant: "Remove important mark",
	},
	tabs: {
		inbox: "Inbox",
		today: "Today",
		lookahead: "Lookahead",
		review: "Review",
		projects: "Projects & DAG",
		settings: "Settings",
	},
	alerts: {
		daemonOfflineTitle: "Daemon Offline (503)",
		retry: "Retry",
		conflictTitle: "Version conflict recorded",
		conflictDetail: (title, expected, actual) =>
			`on task "${title}" (expected v${expected}, actual v${actual}).`,
		resolveInReview: "Resolve in Review",
		dismiss: "Dismiss",
		ack: "Ack",
		snooze15m: "Snooze 15m",
		triggerKinds: {
			HardDeadline: "HardDeadline",
			WarningLead: "WarningLead",
			WaitingFollowUp: "WaitingFollowUp",
			ScheduledDue: "ScheduledDue",
			TimeboxExceeded: "TimeboxExceeded",
		},
	},
	priority: {
		P1: "High",
		P2: "Normal",
		P3: "Low",
	},
	alertLevel: {
		Silent: "View only",
		Nudge: "Nudge",
		Critical: "Critical",
	},
	taskStatus: {
		Inbox: "Inbox",
		Active: "Active",
		InProgress: "InProgress",
		Waiting: "Waiting",
		Someday: "Someday",
		Done: "Done",
		Skipped: "Skipped",
		Dropped: "Dropped",
	},
	projectStatus: {
		Active: "Active",
		OnHold: "OnHold",
		Completed: "Completed",
		Dropped: "Dropped",
	},
	availability: {
		Ready: "Ready",
		Deferred: "Deferred",
		Blocked: "Blocked",
		DependencyBroken: "Dependency Broken",
		ProjectOnHold: "Project On Hold",
	},
	dropReason: {
		cancelled: "cancelled",
		handed_off: "handed_off",
		superseded: "superseded",
	},
	seriesAction: {
		advance_next: "advance_next",
		end_series: "end_series",
	},
	childDisposition: {
		complete_remaining: "complete_remaining",
		drop_remaining: "drop_remaining",
		detach: "detach",
	},
	recurrenceDisposition: {
		end_series: "end_series",
		detach: "detach",
	},
	recurrenceMode: {
		StrictCalendar: "StrictCalendar (+)",
		CatchUpCalendar: "CatchUpCalendar (++)",
		FromCompletion: "FromCompletion (.+)",
	},
	recurrenceAnchorField: {
		scheduled: "scheduled",
		hardDeadline: "hardDeadline",
		deferUntil: "deferUntil",
	},
	recurrenceUnit: {
		day: "day",
		week: "week",
		month: "month",
		year: "year",
	},
	datePicker: {
		placeholder: "Pick a date",
		prevMonth: "Previous month",
		nextMonth: "Next month",
		weekdays: ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"],
		today: "Today",
		tomorrow: "Tomorrow",
		nextMonday: "Next Mon",
		plusOneWeek: "+1w",
		clear: "Clear",
	},
	dateTimePicker: {
		datePlaceholder: "Pick a date",
		timeLabel: "Time",
		tomorrowNine: "Tomorrow 9:00",
		inThreeDays: "In 3 days",
		nextMonNine: "Next Mon 9:00",
		clear: "Clear",
	},
	timeZone: {
		placeholder: "Select time zone",
		searchPlaceholder: "Search time zone (e.g. America/New_York)...",
		searchAriaLabel: "Search time zone",
		noMatch: "No matching time zone",
		selectAriaLabel: "Select time zone",
	},
	deadline: {
		label: "Hard deadline",
		kindNone: "None",
		kindDate: "Anchored Date",
		kindInstant: "Exact Instant",
		dateAria: "Deadline date",
		dateTimeAria: "Deadline date and time",
		tzAria: "Deadline time zone",
		originTzAria: "Origin time zone",
		originLabel: "origin",
		dateRequiredError: "Please pick a deadline date.",
		instantRequiredError: "Please pick an instant deadline date and time.",
	},
	pagination: {
		showingOf: (visible, total) => `Showing ${visible} of ${total}`,
		showMore: (count) => `Show ${count} more`,
		showAll: (total) => `Show all (${total})`,
	},
	todayToggle: {
		addToToday: "Add to Today",
		removeFromToday: "Remove from Today",
		inToday: "In Today",
	},
	quickCapture: {
		heading: "5-Second Quick Capture",
		subtitle: "Zero required structural fields. Press Enter to save to Inbox, Esc to cancel.",
		closeAria: "Close Quick Capture",
		titleLabel: "Task title",
		titlePlaceholder: "Capture thought, interruption, or next action...",
		showDetails: "Add optional metadata",
		hideDetails: "Hide optional metadata",
		submit: "Capture to Inbox",
		submitting: "Saving...",
		titleRequired: "Title is required.",
		failed: "Failed to capture task.",
		notes: "Notes",
		priority: "Priority",
		alertLevel: "Alert Level",
		project: "Project",
		projectStandalone: "None (Standalone)",
		area: "Area",
		areaFromProject: "(derived from Project)",
		tags: "Tags (comma or space separated, e.g. @5min office)",
		tagsPlaceholder: "@5min, office",
		scheduled: "Scheduled",
		deferUntil: "Defer until",
		warningLeadDays: "Warning lead days",
		todayLabel: "Today commitment",
		invalidTag: (raw) => `Invalid tag "${raw}". Tags must match ^@?[a-z0-9][a-z0-9_-]{0,63}$.`,
		invalidLeadDays: "Warning lead days must be a non-negative integer.",
	},
	inbox: {
		title: "Inbox Triage",
		subtitlePrefix: "Clarify captured items into Active, Waiting, Someday, or Dropped. Default alert level:",
		defaultAlertLabel: "Default alert level",
		searchLabel: "Filter inbox tasks",
		searchPlaceholder: "Search inbox...",
		quickCaptureBtn: "Quick Capture (c)",
		emptyText: "Inbox is clear. Press c or Ctrl+K anytime to capture.",
		selectItemAria: (title) => `Select ${title}`,
		selectAll: (count) => `Select all (${count})`,
		clearCount: (count) => `Clear (${count})`,
		selectedCount: (count) => `${count} selected`,
		batchApply: (count) => `Batch Triage (${count})`,
		applying: "Applying...",
		targetStatus: "Target Status",
		waitingOnRequired: "Waiting On *",
		waitingOnPlaceholder: "Who or what...",
		followUpAt: "Follow-up At",
		dropReasonLabel: "Drop Reason *",
		project: "Project",
		area: "Area",
		todayCommitment: "Today Commitment",
		todayCommitKeep: "Keep unchanged",
		todayCommitAdd: "Add to Today",
		todayCommitClear: "Remove from Today",
		scheduled: "Scheduled",
		deferUntil: "Defer Until",
		tagsOverride: "Tags (override)",
		tags: "Tags",
		alertLevel: "Alert Level",
		priority: "Priority",
		warningLeadDays: "Warning lead days",
		sendToActive: "Send to Active",
		triageBtn: "Triage...",
		closeBtn: "Close",
		applyTriage: "Apply Triage",
		selectOneError: "Select at least one Inbox item first.",
		waitingOnError: "Waiting status requires non-empty Waiting On (INV-02).",
		leadNonNegativeError: "Warning lead days must be a non-negative integer.",
		triageFailed: "Failed to triage task.",
		batchFailed: "Batch triage failed.",
		activateFailed: "Failed to move task to Active.",
		scheduledLabel: "Scheduled",
		deferLabel: "Defer until",
		committedLabel: "Committed",
		dueLabel: "Due",
	},
	today: {
		title: "Today Execution",
		localDateLine: (dateStr) => `Local date ${dateStr}`,
		softWip: "Soft WIP",
		wipWarning: (count, cap) =>
			`Soft WIP cap exceeded (${count} / ${cap}). Pull carefully — finish, pause, or reschedule commitments rather than overloading Today.`,
		areaFilterAria: "Filter by Area",
		tagFilterAria: "Filter by Tag",
		allAreas: "All Areas",
		activeFocus: (name) => `Active Focus (${name})`,
		allTags: "All Tags",
		inProgressHeading: (count) => `In Progress (${count})`,
		inProgressEmpty: "No tasks currently InProgress. Start a Ready commitment below.",
		committedHeading: (count) => `Committed (${count})`,
		committedEmpty: "No committed tasks for Today.",
		scheduledHeading: (count) => `Scheduled Due — Pull Candidates (${count})`,
		scheduledEmpty: "No Ready scheduled candidates due today.",
		overdueHeading: (count) => `Low-Shame Overdue Triage (${count})`,
		overdueSubtitle: "Prior commitments from earlier dates. Reset cleanly in batch without penalty.",
		overdueEmpty: "No overdue commitments.",
		ageLabel: "Age",
		dueLabel: "Due",
		committedLabel: "Committed",
		scheduledLabel: "Scheduled",
		waitingOnLabel: "Waiting on",
		followUpLabel: "Follow-up",
		advanceCommitment: (dateStr) => `Advance Commitment (${dateStr})`,
		pastScheduled: "Past Scheduled",
		daysOverdue: (days) => `${days}d overdue`,
		statusLabel: "Status",
		start: "Start",
		pause: "Pause",
		wait: "Wait",
		done: "Done",
		skip: "Skip",
		drop: "Drop",
		waitingOnAria: "Waiting on",
		waitingOnPlaceholder: "Waiting on...",
		dropReasonAria: "Drop reason",
		seriesActionAria: "Recurrence series action",
		selectAll: (count) => `Select all (${count})`,
		selectOverdueAria: (title) => `Select overdue ${title}`,
		selectedCount: (count) => `${count} selected`,
		applyOverdue: "Apply Overdue Triage",
		applying: "Applying...",
		actionLabel: "Action",
		overdueActions: {
			reschedule: "reschedule",
			defer: "defer",
			wait: "wait",
			someday: "someday",
			done: "done",
			skip: "skip",
			drop: "drop",
		},
		rescheduleModeLabel: "Reschedule Target",
		rescheduleToToday: "Add to Today",
		rescheduleToScheduled: "Move to Scheduled Date",
		rescheduleScheduledDate: "New Scheduled Date",
		deferUntil: "Defer Until",
		waitingOnRequired: "Waiting On *",
		followUpAt: "Follow-up At",
		dropReason: "Drop Reason",
		seriesAction: "Recurring Series Action",
		selectOverdueError: "Select at least one overdue item.",
		deferDateError: "Defer requires a valid date.",
		scheduledDateError: "Reschedule to scheduled requires a valid date.",
		waitError: "Waiting requires non-empty Waiting On.",
		recurringBadge: "Recurring",
	},
	lookahead: {
		title: "Lookahead Horizon",
		windowSummary: (startStr, endStr) => `Window: ${startStr} → ${endStr}`,
		buffersHeading: (count) => `Project Buffers (${count})`,
		buffersEmpty: "No active or on-hold projects with anchored hard deadlines.",
		targetVsAnchor: "Target vs Anchor:",
		overdue: "Overdue",
		bufferConsumed: "Buffer Consumed",
		healthyBuffer: "Healthy Buffer",
		daysRemainingShort: (days) => `${days}d rem`,
		bufferOverdueText: (remDays, refDate, anchorDate) =>
			`Overdue (${remDays}d, anchor ${refDate} vs ${anchorDate})`,
		bufferPlannedText: (remDays, plannedDays, refDate) =>
			`${remDays}d/${plannedDays}d remaining (anchor ${refDate})`,
		bufferUnplannedText: (remDays, refDate) =>
			`${remDays}d remaining (anchor ${refDate})`,
		warningsHeading: (count) => `Warning Lead Window (${count})`,
		warningsEmpty: "No tasks inside warning lead horizon.",
		warningActive: "Warning Active",
		upcomingLead: "Upcoming Lead",
		warnStart: "Warn start",
		breachAt: "Breach",
		deadlinesHeading: (count) => `Hard Deadlines (${count})`,
		deadlinesEmpty: "No hard deadlines inside lookahead horizon.",
		anchorDate: "Anchor",
		scheduledHeading: (count) => `Scheduled (${count})`,
		scheduledEmpty: "No scheduled tasks inside horizon.",
		scheduledLabel: "Scheduled",
		followUpsHeading: (count) => `Waiting Follow-Ups (${count})`,
		followUpsEmpty: "No Waiting follow-ups due within horizon.",
		followUpDue: "Follow-Up Due",
		waitingOn: "Waiting on",
		followUpAt: "Follow-up",
		moveToActive: "Move to Active",
		done: "Done",
	},
	review: {
		title: "Periodic Review",
		reviewDateLine: (dateStr) => `Review date ${dateStr}`,
		inboxCountBtn: "Inbox Count:",
		stats: {
			conflicts: "Unresolved Conflicts",
			stalledProjects: "Stalled Projects",
			waitingProjects: "WaitingOnly Projects",
			dependencyBroken: "DependencyBroken",
			blockedBySomeday: "BlockedBySomeday",
			aging: "Aging InProgress / Waiting",
			dueSomeday: "Due Someday",
		},
		conflictsHeading: (count) => `Unresolved Conflicts (${count})`,
		conflictsSubtitle: "Concurrent edits preserved as conflict copies (INV-10). Compare fields and resolve explicitly.",
		conflictsEmpty: "No unresolved conflicts.",
		conflictBadge: "Version Conflict",
		conflictHeader: (origId, origVer, copyId) => `Original ${origId} (v${origVer}) vs Copy ${copyId}`,
		missingOriginal: (copyId, origId) => `Conflict copy ${copyId} references missing original ${origId}.`,
		keepOriginal: "Keep Original",
		overwriteOriginal: "Overwrite Original",
		merge: "Merge",
		cancelMerge: "Cancel Merge",
		colField: "Field",
		colOriginal: (ver) => `Original (v${ver})`,
		colCopy: "Conflict Copy",
		fieldTitle: "Title",
		fieldStatus: "Status",
		fieldPriority: "Priority",
		fieldAlertLevel: "Alert Level",
		fieldTags: "Tags",
		fieldScheduled: "Scheduled",
		fieldDeferUntil: "Defer Until",
		fieldCommitted: "Today Commitment",
		fieldNotes: "Notes",
		mergedTitle: "Merged Title",
		useOriginal: "Use Original",
		useCopy: "Use Copy",
		mergedNotes: "Merged Notes",
		mergedTags: "Merged Tags",
		confirmMerge: "Confirm Merge",
		mergedTitleError: "Merged title cannot be empty.",
		stalledHeading: (count) => `Stalled Projects (${count})`,
		stalledSubtitle: "Active projects with zero InProgress, Ready, or Waiting actions.",
		stalledEmpty: "No stalled active projects.",
		openProjects: "Open Projects",
		stalledBadge: "Stalled",
		waitingProjectsHeading: (count) => `WaitingOnly Projects (${count})`,
		waitingProjectsSubtitle: "Active projects blocked solely on delegated/external Waiting items.",
		waitingProjectsEmpty: "No WaitingOnly projects.",
		waitingOnlyBadge: (count) => `Waiting Only (${count})`,
		earliestFollowUp: "Earliest follow-up",
		noneSet: "None set",
		waitingOnInline: (taskTitle, waitingOn) => `${taskTitle} — waiting on ${waitingOn}`,
		brokenHeading: (count) => `DependencyBroken (${count})`,
		brokenEmpty: "No DependencyBroken tasks.",
		upstreamStatus: (title, status) => `Upstream "${title}" (${status})`,
		deletedStatus: "Deleted",
		unlink: (title) => `Unlink ${title}`,
		blockedSomedayHeading: (count) => `BlockedBySomeday (${count})`,
		blockedSomedayEmpty: "No tasks blocked by a Someday upstream.",
		parkedUpstream: (title) => `Parked upstream: ${title}`,
		activate: (title) => `Activate "${title}"`,
		agingInProgressHeading: (count) => `Aging InProgress (${count})`,
		agingInProgressEmpty: "No aging InProgress tasks.",
		agingWaitingHeading: (count) => `Aging Waiting (${count})`,
		agingWaitingEmpty: "No aging Waiting tasks.",
		ageWithLimit: (age, limit) => `${age}d (limit ${limit}d)`,
		pause: "Pause",
		done: "Done",
		dueSomedayHeading: (count) => `Due Someday Review (${count})`,
		dueSomedayEmpty: "No Someday tasks due for periodic review.",
		somedayAge: (age, threshold) => `${age}d since parked/reviewed (threshold ${threshold}d)`,
		markReviewed: "Mark Reviewed",
		activateBtn: "Activate",
		dropBtn: "Drop",
	},
	projects: {
		createProjectHeading: "Create Project",
		projectTitle: "Project title",
		projectNotes: "Project notes",
		projectNotesPlaceholder: "Scope, context, or outcome notes...",
		area: "Area",
		initialStatus: "Initial status",
		internalTargetDate: "Internal target date",
		createProjectBtn: "Create Project",
		creating: "Creating...",
		projectTitleError: "Project title cannot be empty.",
		createRecurrenceHeading: "Create Recurrence Series",
		seriesTitle: "Series title",
		mode: "Mode",
		anchorField: "Anchor field",
		anchorDate: "Anchor date",
		everyUnit: "Every / Unit",
		unitAria: "Recurrence unit",
		project: "Project",
		priority: "Priority",
		alertLevel: "Alert Level",
		tags: "Tags",
		tagsPlaceholder: "@5min, routine",
		createRecurrenceBtn: "Create Recurrence Series",
		seriesTitleError: "Recurrence title is required.",
		anchorDateError: "Anchor date is required.",
		everyError: "Interval 'every' must be an integer >= 1.",
		projectsHeading: (count) => `Projects (${count})`,
		projectsEmpty: "No projects created yet.",
		closingPrefix: (title, status) => `Closing "${title}" → ${status}`,
		childDisposition: "Child Task Disposition",
		recurrenceDisposition: "Recurrence Rule Disposition",
		confirmClose: (status) => `Confirm ${status}`,
		targetLabel: "Target",
		deadlineLabel: "Deadline",
		editProject: "Edit Project",
		saveProject: "Save Project",
		setActive: "Set Active",
		hold: "Hold",
		complete: "Complete",
		drop: "Drop",
		dagHeading: (count) => `Dependency DAG (${count} edges)`,
		dagSubtitle: "Upstream task must reach Done before downstream becomes Ready (INV-05 cycle detection).",
		upstreamLabel: "Upstream Task (prerequisite)",
		selectUpstream: "Select upstream...",
		downstreamLabel: "Downstream Task (blocked)",
		selectDownstream: "Select downstream...",
		addDependency: "Add Dependency",
		adding: "Adding...",
		selectBothError: "Select both an upstream and downstream task.",
		remove: "Remove",
		dagEmpty: "No dependency edges defined.",
		explorerHeading: (count) => `All Tasks & Derived Availability (${count})`,
		filterProjectAria: "Filter tasks by project",
		allProjects: "All Projects",
		standaloneTasks: "Standalone Tasks",
		filterTasksAria: "Search all tasks",
		filterTasksPlaceholder: "Filter tasks...",
		dropHeading: (title) => `Drop "${title}"`,
		dropReason: "Drop Reason",
		seriesAction: "Series Action",
		confirmDrop: "Confirm Drop",
		explorerEmpty: "No tasks match current filter.",
		occBadge: (idx) => `occ #${idx}`,
		scheduledLabel: "Scheduled",
		deferLabel: "Defer",
		start: "Start",
		done: "Done",
		skip: "Skip",
		reopen: "Reopen",
		dropBtn: "Drop",
		selectProjectHint: "Select a project on the left to inspect its details and tasks.",
		clickToEditProject: "Click bar to view or edit project details",
		projectTasksHeading: (count) => `All Tasks in Project (${count})`,
		projectTasksEmpty: "No tasks in this project yet. Create one above.",
		newTaskPlaceholder: "New task title under this project...",
		newTaskAddBtn: "Add Task",
		newTaskAdding: "Adding...",
		newTaskTitleError: "New task title cannot be empty.",
		projectClosedNewTaskHint: "Project is closed (Completed/Dropped). Reopen it above before adding or editing tasks.",
	},
	settings: {
		areasHeading: "Areas (Responsibility Domains)",
		areaName: "Area name",
		areaPlaceholder: "Work, Health, Finance...",
		areaDesc: "Description",
		createAreaBtn: "Create Area",
		creating: "Creating...",
		areaNameError: "Area name cannot be empty.",
		areasEmpty: "No Areas yet.",
		activeFocus: "Active Focus",
		setFocus: "Set Focus",
		clearFocus: "Clear Focus",
		deleteBtn: "Delete",
		languageHeading: "Language & Display",
		languageLabel: "Interface Language",
		languageHint: "Switch UI labels and date formatting immediately (stored locally).",
		zhLabel: "中文",
		enLabel: "English",
		thresholdsHeading: "Focus, Vacation & Thresholds",
		activeFocusArea: "Active Focus Area",
		allAreasOption: "All Areas (No filter)",
		vacationMode: "Vacation mode (suppresses Nudge; Critical still pierces)",
		todayWipCap: "Today WIP Cap",
		lookaheadHorizonDays: "Lookahead Horizon Days",
		inProgressAgingDays: "InProgress Aging Days",
		waitingAgingDays: "Waiting Aging Days",
		somedayReviewDays: "Someday Review Days",
		defaultAlertLevel: "Default Alert Level",
		alertTickIntervalMs: "Alert Tick Interval (ms, min 100)",
		saveSettingsBtn: "Save Settings",
		saving: "Saving...",
		savedMessage: "Settings saved.",
		errors: {
			mustBeInt: (label) => `${label} must be a whole number.`,
			minValue: (label, min) => `${label} must be an integer >= ${min}.`,
			invalidAlertLevel: "Alert level must be Silent, Nudge, or Critical.",
		},
	},
	taskEditor: {
		heading: "Task Details & Edit",
		closeAria: "Close Task Editor",
		editBtn: "Edit",
		conflictNotice: "This record is a version conflict copy. Resolve it in the Review tab.",
		statusLabel: "Lifecycle",
		availabilityLabel: "Availability",
		versionLabel: "Version",
		createdAtLabel: "Created",
		updatedAtLabel: "Updated",
		recurrenceLabel: "Recurrence",
		waitingOnLabel: "Waiting On",
		followUpAtLabel: "Follow-up At",
		dropReasonLabel: "Drop Reason",
		todayStatusLabel: "Today Commitment",
		notCommitted: "Not in Today",
		committedFor: (dateStr) => `Committed for ${dateStr}`,
		titleLabel: "Title",
		titleRequired: "Task title cannot be empty.",
		notesLabel: "Notes",
		projectLabel: "Project",
		areaLabel: "Area",
		tagsLabel: "Tags",
		priorityLabel: "Priority",
		alertLevelLabel: "Alert Level",
		scheduledLabel: "Scheduled",
		deferUntilLabel: "Defer Until",
		warningLeadLabel: "Warning Lead Days",
		waitingOnRequired: "Waiting status requires non-empty Waiting On.",
		saveChanges: "Save Changes",
		saving: "Saving...",
		savedNotice: "Changes saved.",
		transitionsHeading: "Status Transitions",
		transitionTo: "Target Status",
		dropReason: "Drop Reason",
		seriesAction: "Series Action",
		supersedeSuccessor: "Supersede open successor occurrence",
		applyTransition: "Apply Transition",
		readyRequiredHint: "Task must have Ready availability before entering InProgress.",
		dangerZone: "Delete Task",
		deleteTask: "Delete Task",
		confirmDeletePrompt: "Soft-delete this task?",
		confirmDelete: "Confirm Delete",
		readonlyNotice: "This task is Done, Skipped, Dropped, or deleted and is read-only. Reopen it to Active below before editing.",
		derivedFromProject: (title) => `Derived from project "${title}"`,
	},
	projectEditor: {
		heading: "Project Details & Edit",
		closeAria: "Close Project Editor",
		readonlyNotice: "This project is Completed, Dropped, or deleted and is read-only. Reopen it below before editing.",
		statusLabel: "Status",
		versionLabel: "Version",
		titleLabel: "Project title",
		titleRequired: "Project title cannot be empty.",
		notesLabel: "Notes",
		areaLabel: "Area",
		internalTargetLabel: "Internal target date",
		saveChanges: "Save Project",
		saving: "Saving...",
		savedNotice: "Project changes saved.",
		transitionsHeading: "Project Lifecycle",
		reopenProject: "Reopen Project",
		setActive: "Set Active",
		hold: "Hold",
		complete: "Complete",
		drop: "Drop",
		closingPrompt: (title, status) => `Closing "${title}" → ${status}`,
		childDisposition: "Child Task Disposition",
		recurrenceDisposition: "Recurrence Rule Disposition",
		confirmClose: (status) => `Confirm ${status}`,
	},
};

export function formatPriorityLabel(priority: Priority, lang: Language): string {
	return (lang === "zh" ? zh : en).priority[priority];
}

export function formatAlertLevelLabel(level: AlertLevel, lang: Language): string {
	return (lang === "zh" ? zh : en).alertLevel[level];
}

export function formatDeadline(
	deadline: AnchoredDeadline,
	_clock: ClockContext,
	lang: Language,
): string {
	if (deadline.kind === "date") {
		return formatLocalDate(getDeadlineAnchorLocalDate(deadline), lang);
	}
	const breachUtc = deadlineBreachUtc(deadline);
	return formatDateTime(breachUtc, DEFAULT_BEIJING_TZ, lang);
}

export function formatProjectBuffer(buffer: ProjectBuffer, lang: Language): string {
	const dict = lang === "zh" ? zh : en;
	const refStr = formatLocalDate(buffer.referenceDateInAnchorTz, lang);
	if (buffer.isOverdue) {
		const anchorStr = formatLocalDate(buffer.anchorDeadlineDate, lang);
		return dict.lookahead.bufferOverdueText(
			buffer.remainingBufferDays,
			refStr,
			anchorStr,
		);
	}
	if (buffer.plannedBufferDays !== null) {
		return dict.lookahead.bufferPlannedText(
			buffer.remainingBufferDays,
			buffer.plannedBufferDays,
			refStr,
		);
	}
	return dict.lookahead.bufferUnplannedText(buffer.remainingBufferDays, refStr);
}

export function formatUtcLocalized(utc: IsoUtc, _tz: IanaTimeZone, lang: Language): string {
	return formatDateTime(utc, DEFAULT_BEIJING_TZ, lang);
}

export function formatLocalizedWorkItemAge(
	firstStartedAt: IsoUtc | null,
	stateEnteredAt: IsoUtc,
	nowUtc: IsoUtc,
	lang: Language,
): string {
	const baseline = firstStartedAt ?? stateEnteredAt;
	const elapsedMs = Math.max(0, Date.parse(nowUtc) - Date.parse(baseline));
	const totalMinutes = Math.floor(elapsedMs / 60_000);
	if (totalMinutes < 60) {
		return lang === "zh" ? `${totalMinutes} 分钟` : `${totalMinutes}m`;
	}
	const totalHours = Math.floor(totalMinutes / 60);
	if (totalHours < 24) {
		const remMin = totalMinutes % 60;
		return lang === "zh" ? `${totalHours} 小时 ${remMin} 分` : `${totalHours}h ${remMin}m`;
	}
	const days = Math.floor(totalHours / 24);
	const remHours = totalHours % 24;
	return lang === "zh" ? `${days} 天 ${remHours} 小时` : `${days}d ${remHours}h`;
}

export function formatFollowUpInTz(utc: IsoUtc, _tz: IanaTimeZone, lang: Language): string {
	const local = utcToLocalDateTimeInTz(utc, DEFAULT_BEIJING_TZ);
	return `${formatLocalDate(local.date, lang)} ${local.timeHM}`;
}

export interface I18nContextValue {
	readonly lang: Language;
	readonly setLang: (next: Language) => void;
	readonly t: Translations;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readStoredLanguage(): Language {
	try {
		if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
			return "zh";
		}
		const raw = window.localStorage.getItem(LANG_STORAGE_KEY);
		return raw === "en" || raw === "zh" ? raw : "zh";
	} catch {
		return "zh";
	}
}

function writeStoredLanguage(lang: Language): void {
	try {
		if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
			window.localStorage.setItem(LANG_STORAGE_KEY, lang);
		}
	} catch {
		// Safe no-op when storage is unavailable.
	}
}

export interface I18nProviderProps {
	readonly children: ReactNode;
	readonly initialLanguage?: Language | undefined;
}

export function I18nProvider({ children, initialLanguage }: I18nProviderProps) {
	const [lang, setLangState] = useState<Language>(() => initialLanguage ?? readStoredLanguage());

	const setLang = useCallback((next: Language) => {
		setLangState(next);
		writeStoredLanguage(next);
	}, []);

	useEffect(() => {
		if (typeof document !== "undefined") {
			document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
		}
	}, [lang]);

	const value = useMemo<I18nContextValue>(
		() => ({
			lang,
			setLang,
			t: lang === "zh" ? zh : en,
		}),
		[lang, setLang],
	);

	return createElement(I18nContext.Provider, { value }, children);
}

export function useHasI18nProvider(): boolean {
	return useContext(I18nContext) !== null;
}

export function useI18n(): I18nContextValue {
	const ctx = useContext(I18nContext);
	if (ctx !== null) {
		return ctx;
	}
	return {
		lang: "zh",
		setLang: writeStoredLanguage,
		t: zh,
	};
}

export function useT(): Translations {
	return useI18n().t;
}

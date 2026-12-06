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
		readonly viewAlertLabel: string;
		readonly popupAlertLabel: string;
		readonly popupEnabled: string;
		readonly popupDisabled: string;
		readonly triggerKinds: Readonly<Record<AlertTriggerKind, string>>;
	};
	readonly priority: Readonly<Record<Priority, string>>;
	readonly alertLevel: Readonly<Record<AlertLevel, string>>;
	readonly taskStatus: Readonly<Record<TaskStatus, string>>;
	readonly projectStatus: Readonly<Record<ProjectStatus, string>>;
	readonly recurrenceStatus: {
		readonly active: string;
		readonly inactive: string;
	};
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
		readonly prevPage: string;
		readonly nextPage: string;
		readonly pageOf: (page: number, totalPages: number) => string;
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
		readonly modeQuick: string;
		readonly modeProject: string;
		readonly modeRecurrence: string;
		readonly inlineTitleLabel: string;
		readonly inlineTitlePlaceholder: string;
		readonly inlineSubmit: string;
		readonly inlineSubmitting: string;
		readonly inlineCreated: string;
		readonly projectCreated: string;
		readonly recurrenceCreated: string;
		readonly inboxListHeading: (count: number) => string;
		readonly notesLabel: string;
		readonly notesPlaceholder: string;
		readonly searchLabel: string;
		readonly searchPlaceholder: string;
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
		readonly committedHeading: (count: number) => string;
		readonly committedEmpty: string;
		readonly scheduledHeading: (count: number) => string;
		readonly scheduledEmpty: string;
		readonly dueKinds: {
			readonly scheduled: string;
			readonly hardDeadline: string;
			readonly waitingFollowUp: string;
		};
		readonly overdueHeading: (count: number) => string;
		readonly overdueSubtitle: string;
		readonly overdueEmpty: string;
		readonly overdueKinds: {
			readonly scheduled: string;
			readonly hardDeadline: string;
			readonly waitingFollowUp: string;
		};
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
		readonly setActive: string;
		readonly wait: string;
		readonly done: string;
		readonly drop: string;
		readonly overdueAddToToday: string;
		readonly overdueAddToTodayWaitingHint: string;
		readonly overdueRescheduleScheduled: string;
		readonly overdueRescheduleDeadline: string;
		readonly overdueRescheduleFollowUp: string;
		readonly overdueDropConfirmPrompt: string;
		readonly waitingOnAria: string;
		readonly waitingOnPlaceholder: string;
		readonly seriesActionAria: string;
		readonly selectAll: (count: number) => string;
		readonly selectOverdueAria: (title: string) => string;
		readonly selectedCount: (count: number) => string;
		readonly applyOverdue: string;
		readonly applying: string;
		readonly actionLabel: string;
		readonly overdueActions: {
			readonly reschedule: string;
			readonly wait: string;
			readonly someday: string;
			readonly done: string;
			readonly drop: string;
		};
		readonly rescheduleModeLabel: string;
		readonly rescheduleToToday: string;
		readonly rescheduleToScheduled: string;
		readonly rescheduleScheduledDate: string;
		readonly deferUntil: string;
		readonly waitingOnRequired: string;
		readonly followUpAt: string;
		readonly seriesAction: string;
		readonly selectOverdueError: string;
		readonly scheduledDateError: string;
		readonly followUpDateError: string;
		readonly waitError: string;
		readonly recurringBadge: string;
	};
	readonly lookahead: {
		readonly title: string;
		readonly windowSummary: (startStr: string, endStr: string) => string;
		readonly buffersHeading: (count: number) => string;
		readonly buffersEmpty: string;
		readonly hardDeadlineAnchorLabel: string;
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
			readonly exceptions: string;
			readonly activePool: string;
			readonly waitingPool: string;
			readonly inactivePool: string;
		};
		readonly sections: {
			readonly exceptionsHeading: (count: number) => string;
			readonly exceptionsSubtitle: string;
			readonly activePoolHeading: (count: number) => string;
			readonly activePoolSubtitle: string;
			readonly waitingPoolHeading: (count: number) => string;
			readonly waitingPoolSubtitle: string;
			readonly inactivePoolToggle: (count: number) => string;
			readonly inactivePoolSubtitle: string;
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
		readonly activeTasksHeading: (count: number) => string;
		readonly activeTasksEmpty: string;
		readonly activeProjectsHeading: (count: number) => string;
		readonly activeProjectsEmpty: string;
		readonly latestActivity: string;
		readonly agingBadge: (days: number) => string;
		readonly waitingProjectsHeading: (count: number) => string;
		readonly waitingProjectsSubtitle: string;
		readonly waitingProjectsEmpty: string;
		readonly waitingOnlyBadge: (count: number) => string;
		readonly earliestFollowUp: string;
		readonly noneSet: string;
		readonly waitingTasksHeading: (count: number) => string;
		readonly waitingTasksEmpty: string;
		readonly resetWaitingAging: string;
		readonly moveToInactive: string;
		readonly inactiveTasksHeading: (count: number) => string;
		readonly inactiveTasksEmpty: string;
		readonly inactiveProjectsHeading: (count: number) => string;
		readonly inactiveProjectsEmpty: string;
		readonly inactiveRecurrencesHeading: (count: number) => string;
		readonly inactiveRecurrencesEmpty: string;
		readonly dropSeriesPrompt: string;
		readonly activateBtn: string;
		readonly dropBtn: string;
		readonly clickAgainToEdit: string;
		readonly projectNoChildren: string;
	};
	readonly projects: {
		readonly browseTitle: string;
		readonly searchPlaceholder: string;
		readonly searchAria: string;
		readonly sortLabel: string;
		readonly sortCreatedAt: string;
		readonly sortName: string;
		readonly subtabProjects: (count: number) => string;
		readonly subtabTasks: (count: number) => string;
		readonly subtabRecurrences: (count: number) => string;
		readonly subtabClosed: (count: number) => string;
		readonly subtabTrash: (count: number) => string;
		readonly standaloneTasksEmpty: string;
		readonly closedEmpty: string;
		readonly typeTask: string;
		readonly typeProject: string;
		readonly typeRecurrence: string;
		readonly clickToEditRule: string;
		readonly createProjectHeading: string;
		readonly projectTitle: string;
		readonly projectNotes: string;
		readonly projectNotesPlaceholder: string;
		readonly area: string;
		readonly initialStatus: string;
		readonly createProjectBtn: string;
		readonly creating: string;
		readonly projectTitleError: string;
		readonly createRecurrenceHeading: string;
		readonly seriesTitle: string;
		readonly seriesNotes: string;
		readonly seriesNotesPlaceholder: string;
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
		readonly deadlineLabel: string;
		readonly editProject: string;
		readonly saveProject: string;
		readonly setActive: string;
		readonly hold: string;
		readonly complete: string;
		readonly drop: string;
		readonly recurrenceRulesHeading: (count: number) => string;
		readonly recurrenceRulesEmpty: string;
		readonly setRuleInactive: string;
		readonly setRuleActive: string;
		readonly deleteRule: string;
		readonly confirmDeleteRulePrompt: string;
		readonly confirmDeleteRule: string;
		readonly everyInterval: (every: number, unit: string) => string;
		readonly occurrenceCount: (count: number) => string;
		readonly explorerHeading: (count: number) => string;
		readonly filterProjectAria: string;
		readonly allProjects: string;
		readonly standaloneTasks: string;
		readonly filterTasksAria: string;
		readonly filterTasksPlaceholder: string;
		readonly dropHeading: (title: string) => string;
		readonly seriesAction: string;
		readonly confirmDrop: string;
		readonly explorerEmpty: string;
		readonly occBadge: (idx: number) => string;
		readonly scheduledLabel: string;
		readonly deferLabel: string;
		readonly setTaskActive: string;
		readonly done: string;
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
		readonly trashSubtitle: string;
		readonly trashEmpty: string;
		readonly trashTasksCount: (count: number) => string;
		readonly trashProjectsCount: (count: number) => string;
		readonly trashRulesCount: (count: number) => string;
		readonly trashDeletedTasksLabel: string;
		readonly trashDeletedProjectsLabel: string;
		readonly trashDeletedRulesLabel: string;
		readonly trashDeletedAt: string;
		readonly trashPreviousStatus: string;
		readonly recallToNewTask: string;
		readonly recallSupersede: string;
		readonly recallFailed: string;
		readonly recallSuccessorHint: string;
		readonly restoreBtn: string;
		readonly restoreProjectFailed: string;
		readonly restoreRuleFailed: string;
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
		readonly entityBadge: string;
		readonly closeAria: string;
		readonly editBtn: string;
		readonly conflictNotice: string;
		readonly statusLabel: string;
		readonly statusFieldLabel: string;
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
		readonly seriesAction: string;
		readonly supersedeSuccessor: string;
		readonly applyTransition: string;
		readonly dangerZone: string;
		readonly deleteTask: string;
		readonly confirmDeletePrompt: string;
		readonly confirmDelete: string;
		readonly readonlyNotice: string;
		readonly derivedFromProject: (title: string) => string;
	};
	readonly projectEditor: {
		readonly heading: string;
		readonly entityBadge: string;
		readonly closeAria: string;
		readonly readonlyNotice: string;
		readonly statusLabel: string;
		readonly statusFieldLabel: string;
		readonly versionLabel: string;
		readonly titleLabel: string;
		readonly titleRequired: string;
		readonly notesLabel: string;
		readonly areaLabel: string;
		readonly alertLevelLabel: string;
		readonly warningLeadLabel: string;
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
		readonly deleteProject: string;
		readonly confirmDeletePrompt: string;
		readonly confirmDelete: string;
	};
	readonly recurrenceEditor: {
		readonly heading: string;
		readonly entityBadge: string;
		readonly closeAria: string;
		readonly versionLabel: string;
		readonly statusLabel: string;
		readonly titleLabel: string;
		readonly titleRequired: string;
		readonly notesLabel: string;
		readonly areaLabel: string;
		readonly projectLabel: string;
		readonly modeLabel: string;
		readonly anchorFieldLabel: string;
		readonly anchorDateLabel: string;
		readonly anchorDateError: string;
		readonly everyLabel: string;
		readonly unitLabel: string;
		readonly everyError: string;
		readonly alertLevelLabel: string;
		readonly activeLabel: string;
		readonly closedProjectHint: string;
		readonly saveChanges: string;
		readonly saving: string;
		readonly savedNotice: string;
		readonly deleteRule: string;
		readonly confirmDeletePrompt: string;
		readonly confirmDelete: string;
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
		inbox: "新建",
		today: "今日",
		lookahead: "前瞻",
		review: "回顾",
		projects: "浏览",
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
		viewAlertLabel: "视图提醒",
		popupAlertLabel: "弹窗提醒",
		popupEnabled: "已开启",
		popupDisabled: "未开启",
		triggerKinds: {
			HardDeadline: "截止日期",
			WarningLead: "提前预警",
			WaitingFollowUp: "等待跟进",
			ScheduledDue: "开始到期",
			TimeboxExceeded: "超时提醒",
		},
	},
	priority: {
		P1: "重要",
		P2: "普通",
		P3: "不急",
	},
	alertLevel: {
		Silent: "不提醒",
		Nudge: "视图提醒",
		Critical: "弹窗提醒",
	},
	taskStatus: {
		Inbox: "收集箱",
		Active: "活跃",
		InProgress: "活跃",
		Waiting: "等待",
		Someday: "非活跃",
		Done: "已完成",
		Skipped: "已放弃",
		Dropped: "已放弃",
	},
	projectStatus: {
		Active: "活跃",
		OnHold: "非活跃",
		Completed: "已完成",
		Dropped: "已放弃",
	},
	recurrenceStatus: {
		active: "活跃",
		inactive: "非活跃",
	},
	availability: {
		Ready: "就绪",
		Deferred: "已推迟",
		Blocked: "被前置阻塞",
		DependencyBroken: "依赖断裂",
		ProjectOnHold: "项目非活跃",
	},
	dropReason: {
		cancelled: "已放弃",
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
		scheduled: "开始日期",
		hardDeadline: "截止日期",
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
		label: "截止日期",
		kindNone: "无截止",
		kindDate: "指定日期",
		kindInstant: "精确时刻",
		dateAria: "截止具体日期",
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
		prevPage: "上一页",
		nextPage: "下一页",
		pageOf: (page, totalPages) => `第 ${page} / ${totalPages} 页`,
	},
	todayToggle: {
		addToToday: "加入今日",
		removeFromToday: "移出今日",
		inToday: "已加入今日",
	},
	quickCapture: {
		heading: "5 秒快速新建",
		subtitle: "无需填写任何必填结构字段。按 Enter 直接保存，按 Esc 取消。",
		closeAria: "关闭快速新建",
		titleLabel: "任务标题",
		titlePlaceholder: "记录想法、临时打断或下一步行动...",
		showDetails: "展开可选字段",
		hideDetails: "收起可选字段",
		submit: "快速新建",
		submitting: "正在保存...",
		titleRequired: "请输入任务标题。",
		failed: "新建任务失败。",
		notes: "备注",
		priority: "重要程度",
		alertLevel: "提醒方式",
		project: "所属项目",
		projectStandalone: "无（独立任务）",
		area: "所属领域",
		areaFromProject: "（继承自项目）",
		tags: "标签（空格或逗号分隔，例如 @5min office）",
		tagsPlaceholder: "@5min, office",
		scheduled: "开始日期",
		deferUntil: "推迟至",
		warningLeadDays: "提前预警天数",
		todayLabel: "今日承诺",
		invalidTag: (raw) => `无效标签「${raw}」，需匹配 ^@?[a-z0-9][a-z0-9_-]{0,63}$。`,
		invalidLeadDays: "提前预警天数必须为非负整数。",
	},
	inbox: {
		title: "新建",
		subtitlePrefix: "创建任务、项目或周期任务，并整理收集箱待办事项。默认提醒方式：",
		defaultAlertLabel: "默认提醒",
		modeQuick: "任务",
		modeProject: "项目",
		modeRecurrence: "周期任务",
		inlineTitleLabel: "名称",
		inlineTitlePlaceholder: "输入任务名称...",
		inlineSubmit: "创建",
		inlineSubmitting: "正在创建...",
		inlineCreated: "任务已创建。",
		projectCreated: "项目已创建。",
		recurrenceCreated: "周期任务已创建。",
		inboxListHeading: (count) => `收集箱待整理 (${count})`,
		notesLabel: "备注",
		notesPlaceholder: "可选备注或执行细节...",
		searchLabel: "筛选收集箱待整理任务",
		searchPlaceholder: "搜索收集箱任务...",
		emptyText: "暂无待整理的收集箱任务。",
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
		scheduled: "开始日期",
		deferUntil: "推迟至",
		tagsOverride: "覆盖标签",
		tags: "标签",
		alertLevel: "提醒方式",
		priority: "重要程度",
		warningLeadDays: "提前预警天数",
		sendToActive: "转为活跃",
		triageBtn: "整理...",
		closeBtn: "收起",
		applyTriage: "确认整理",
		selectOneError: "请至少选择一条待整理任务。",
		waitingOnError: "转为等待状态时必须填写等待对象 (INV-02)。",
		leadNonNegativeError: "提前预警天数必须为非负整数。",
		triageFailed: "整理任务失败。",
		batchFailed: "批量整理失败。",
		activateFailed: "转为活跃失败。",
		scheduledLabel: "开始日期",
		deferLabel: "推迟至",
		committedLabel: "承诺日期",
		dueLabel: "截止",
	},
	today: {
		title: "今日执行",
		localDateLine: (dateStr) => `本地日期 ${dateStr}`,
		softWip: "今日软上限 (WIP)",
		wipWarning: (count, cap) =>
			`今日任务数已超出软上限 (${count} / ${cap})。请专注完成或移出部分任务，避免过载。`,
		areaFilterAria: "按领域筛选",
		tagFilterAria: "按标签筛选",
		allAreas: "全部领域",
		activeFocus: (name) => `当前聚焦 (${name})`,
		allTags: "全部标签",
		committedHeading: (count: number) => `今日承诺 (${count})`,
		committedEmpty: "暂无今日承诺任务。",
		scheduledHeading: (count) => `到期 (${count})`,
		scheduledEmpty: "暂无今日到期的任务。",
		dueKinds: {
			scheduled: "开始到期",
			hardDeadline: "截止到期",
			waitingFollowUp: "等待到期",
		},
		overdueHeading: (count) => `温和逾期清理 (${count})`,
		overdueSubtitle: "此前日期承诺、截止或跟进已逾期的事项，可按分类无压力清理或重新安排。",
		overdueEmpty: "没有逾期未清理的任务。",
		overdueKinds: {
			scheduled: "开始日期逾期",
			hardDeadline: "截止日期逾期",
			waitingFollowUp: "等待跟进逾期",
		},
		ageLabel: "已停留",
		dueLabel: "截止",
		committedLabel: "承诺日",
		scheduledLabel: "开始日期",
		waitingOnLabel: "等待对象",
		followUpLabel: "跟进时间",
		advanceCommitment: (dateStr) => `提前承诺 (${dateStr})`,
		pastScheduled: "已过开始日",
		daysOverdue: (days) => `逾期 ${days} 天`,
		statusLabel: "状态",
		setActive: "转为活跃",
		wait: "等待",
		done: "完成",
		drop: "放弃",
		overdueAddToToday: "纳入今日",
		overdueAddToTodayWaitingHint: "纳入今日并转为活跃",
		overdueRescheduleScheduled: "重选开始日期",
		overdueRescheduleDeadline: "重选截止日期",
		overdueRescheduleFollowUp: "重选跟进日期",
		overdueDropConfirmPrompt: "选择重复系列处理方式：",
		waitingOnAria: "等待对象",
		waitingOnPlaceholder: "等待谁或什么...",
		seriesActionAria: "重复系列处理",
		selectAll: (count) => `全选 (${count})`,
		selectOverdueAria: (title) => `选择逾期任务 ${title}`,
		selectedCount: (count) => `已选 ${count} 项`,
		applyOverdue: "应用批量清理",
		applying: "正在应用...",
		actionLabel: "处理方式",
		overdueActions: {
			reschedule: "改期 / 纳入今日",
			wait: "转为等待",
			someday: "转为非活跃",
			done: "完成",
			drop: "放弃",
		},
		rescheduleModeLabel: "改期方式",
		rescheduleToToday: "纳入今日",
		rescheduleToScheduled: "改为指定开始日期",
		rescheduleScheduledDate: "新开始日期",
		deferUntil: "推迟至",
		waitingOnRequired: "等待对象 *",
		followUpAt: "跟进时间",
		seriesAction: "重复系列处理",
		selectOverdueError: "请至少选择一条逾期任务。",
		scheduledDateError: "请选择新的开始日期。",
		followUpDateError: "请选择新的跟进日期与时间。",
		waitError: "等待状态必须填写等待对象。",
		recurringBadge: "重复",
	},
	lookahead: {
		title: "前瞻视野",
		windowSummary: (startStr, endStr) => `时间窗口：${startStr} → ${endStr}`,
		buffersHeading: (count) => `项目缓冲 (${count})`,
		buffersEmpty: "暂无包含截止日期的活跃或非活跃项目。",
		hardDeadlineAnchorLabel: "截止日期：",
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
		deadlinesHeading: (count) => `截止日期 (${count})`,
		deadlinesEmpty: "前瞻范围内暂无截止日期任务。",
		anchorDate: "截止日期",
		scheduledHeading: (count) => `近期开始 (${count})`,
		scheduledEmpty: "前瞻范围内暂无设定开始日期的任务。",
		scheduledLabel: "开始日期",
		followUpsHeading: (count) => `等待跟进 (${count})`,
		followUpsEmpty: "前瞻范围内暂无到期跟进的等待任务。",
		followUpDue: "需要跟进",
		waitingOn: "等待对象",
		followUpAt: "跟进时间",
		moveToActive: "转为活跃",
		done: "完成",
	},
	review: {
		title: "定期回顾",
		reviewDateLine: (dateStr) => `回顾日期 ${dateStr}`,
		inboxCountBtn: "收集箱：",
		stats: {
			exceptions: "异常数",
			activePool: "活跃池",
			waitingPool: "等待池",
			inactivePool: "非活跃池",
		},
		sections: {
			exceptionsHeading: (count) => `异常区 (${count})`,
			exceptionsSubtitle: "需要立即处理的版本冲突或无任何活跃/等待子任务的停滞项目。",
			activePoolHeading: (count) => `活跃池 (${count})`,
			activePoolSubtitle: "尚未纳入今日与前瞻时间轴的活跃任务与活跃项目，长期未动将提示已老化。",
			waitingPoolHeading: (count) => `等待池 (${count})`,
			waitingPoolSubtitle: "受限于外部事项的等待项目，以及未纳入时间轴的等待任务。",
			inactivePoolToggle: (count) => `非活跃池 (${count})`,
			inactivePoolSubtitle: "暂不推进的非活跃任务与非活跃项目，随时可重新激活或清理。",
		},
		conflictsHeading: (count) => `未解决冲突 (${count})`,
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
		fieldScheduled: "开始日期",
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
		stalledSubtitle: "处于活跃状态但没有任何活跃或等待子任务的项目。",
		stalledEmpty: "暂无停滞的活跃项目。",
		openProjects: "前往浏览视图",
		stalledBadge: "已停滞",
		activeTasksHeading: (count) => `未进时间轴的活跃任务 (${count})`,
		activeTasksEmpty: "暂无未进时间轴的活跃任务。",
		activeProjectsHeading: (count) => `活跃项目 (${count})`,
		activeProjectsEmpty: "暂无活跃池项目。",
		latestActivity: "最近活动",
		agingBadge: (days) => `已老化 ${days} 天`,
		waitingProjectsHeading: (count) => `仅剩等待项目 (${count})`,
		waitingProjectsSubtitle: "完全受限于外部等待事项的活跃项目。",
		waitingProjectsEmpty: "暂无仅剩等待项目。",
		waitingOnlyBadge: (count) => `仅剩等待 (${count})`,
		earliestFollowUp: "最早跟进时间",
		noneSet: "未设置",
		waitingTasksHeading: (count) => `未进时间轴的等待任务 (${count})`,
		waitingTasksEmpty: "暂无未进时间轴的等待任务。",
		resetWaitingAging: "重置老化天数",
		moveToInactive: "转为非活跃",
		inactiveTasksHeading: (count) => `非活跃任务 (${count})`,
		inactiveTasksEmpty: "暂无非活跃任务。",
		inactiveProjectsHeading: (count) => `非活跃项目 (${count})`,
		inactiveProjectsEmpty: "暂无非活跃项目。",
		inactiveRecurrencesHeading: (count) => `非活跃循环规则 (${count})`,
		inactiveRecurrencesEmpty: "暂无非活跃循环规则。",
		dropSeriesPrompt: "选择重复系列处理方式：",
		activateBtn: "转为活跃",
		dropBtn: "放弃",
		clickAgainToEdit: "再次点击进入编辑",
		projectNoChildren: "该项目下暂无任务",
	},
	projects: {
		browseTitle: "浏览",
		searchPlaceholder: "搜索标题、备注或领域...",
		searchAria: "搜索浏览内容",
		sortLabel: "排序方式",
		sortCreatedAt: "按建立时间",
		sortName: "按名称",
		subtabProjects: (count) => `项目 (${count})`,
		subtabTasks: (count) => `任务 (${count})`,
		subtabRecurrences: (count) => `循环 (${count})`,
		subtabClosed: (count) => `已结束 (${count})`,
		subtabTrash: (count) => `回收站 (${count})`,
		standaloneTasksEmpty: "暂无未结束的独立任务。",
		closedEmpty: "暂无已结束的项目、任务或停用循环规则。",
		typeTask: "任务",
		typeProject: "项目",
		typeRecurrence: "循环",
		clickToEditRule: "点击卡片查看或编辑重复规则",
		createProjectHeading: "新建项目",
		projectTitle: "名称",
		projectNotes: "备注",
		projectNotesPlaceholder: "目标背景或备忘...",
		area: "领域",
		initialStatus: "状态",
		createProjectBtn: "创建",
		creating: "正在创建...",
		projectTitleError: "名称不能为空。",
		createRecurrenceHeading: "新建周期任务",
		seriesTitle: "名称",
		seriesNotes: "备注",
		seriesNotesPlaceholder: "周期任务说明或备忘...",
		mode: "重复模式",
		anchorField: "日期类型",
		anchorDate: "开始日期",
		everyUnit: "间隔",
		unitAria: "重复周期单位",
		project: "所属项目",
		priority: "重要程度",
		alertLevel: "提醒方式",
		tags: "标签",
		tagsPlaceholder: "@5min, routine",
		createRecurrenceBtn: "创建",
		seriesTitleError: "名称不能为空。",
		anchorDateError: "请选择开始日期。",
		everyError: "间隔必须为大于等于 1 的整数。",
		projectsHeading: (count) => `项目列表 (${count})`,
		projectsEmpty: "尚未创建任何项目。",
		closingPrefix: (title, status) => `正在将项目「${title}」切换为 ${status}`,
		childDisposition: "未完成子任务处理方式",
		recurrenceDisposition: "关联重复规则处理方式",
		confirmClose: (status) => `确认设为${status}`,
		deadlineLabel: "截止",
		editProject: "编辑项目",
		saveProject: "保存项目修改",
		setActive: "设为活跃",
		hold: "设为非活跃",
		complete: "完成",
		drop: "放弃",
		recurrenceRulesHeading: (count) => `重复规则 (${count})`,
		recurrenceRulesEmpty: "暂无重复规则。",
		setRuleInactive: "设为非活跃",
		setRuleActive: "设为活跃",
		deleteRule: "删除",
		confirmDeleteRulePrompt: "确认删除此重复规则？",
		confirmDeleteRule: "确认删除",
		everyInterval: (every, unit) => `每 ${every} ${unit}`,
		occurrenceCount: (count) => `已生成 #${count}`,
		explorerHeading: (count) => `独立任务 (${count})`,
		filterProjectAria: "按项目筛选任务",
		allProjects: "全部项目",
		standaloneTasks: "独立任务",
		filterTasksAria: "搜索全部任务",
		filterTasksPlaceholder: "筛选任务...",
		dropHeading: (title) => `放弃「${title}」`,
		seriesAction: "重复系列处理",
		confirmDrop: "确认放弃",
		explorerEmpty: "没有符合当前条件的任务。",
		occBadge: (idx) => `第 #${idx} 次`,
		scheduledLabel: "开始日期",
		deferLabel: "推迟",
		setTaskActive: "转为活跃",
		done: "完成",
		reopen: "转为活跃",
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
		trashSubtitle: "轻量级软删除回收站，可一键恢复已删除项目与重复规则，或将任务召回至新建。",
		trashEmpty: "回收站暂无已删除项目。",
		trashTasksCount: (count) => `已删除任务 ${count}`,
		trashProjectsCount: (count) => `已删除项目 ${count}`,
		trashRulesCount: (count) => `已删除重复规则 ${count}`,
		trashDeletedTasksLabel: "已删除任务",
		trashDeletedProjectsLabel: "已删除项目",
		trashDeletedRulesLabel: "已删除重复规则",
		trashDeletedAt: "删除时间",
		trashPreviousStatus: "原状态",
		recallToNewTask: "召回至新建",
		recallSupersede: "召回并替代当前后续任务",
		recallFailed: "召回任务失败。",
		recallSuccessorHint: "该重复系列已有未完成的后续任务，可点击「召回并替代当前后续任务」替换后召回。",
		restoreBtn: "恢复",
		restoreProjectFailed: "恢复项目失败。",
		restoreRuleFailed: "恢复重复规则失败。",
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
		thresholdsHeading: "聚焦与阈值设置",
		activeFocusArea: "当前聚焦领域",
		allAreasOption: "全部领域（不筛选）",
		todayWipCap: "今日任务软上限 (WIP Cap)",
		lookaheadHorizonDays: "前瞻天数",
		inProgressAgingDays: "老化天数",
		waitingAgingDays: "等待超龄阈值（天）",
		somedayReviewDays: "非活跃重审周期（天）",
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
		heading: "编辑",
		entityBadge: "任务",
		closeAria: "关闭任务编辑",
		editBtn: "编辑",
		conflictNotice: "此记录为版本冲突副本，请在「回顾」视图中进行冲突解决。",
		statusLabel: "当前状态",
		statusFieldLabel: "状态",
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
		titleLabel: "名称",
		titleRequired: "名称不能为空。",
		notesLabel: "备注",
		projectLabel: "所属项目",
		areaLabel: "领域",
		tagsLabel: "标签",
		priorityLabel: "重要程度",
		alertLevelLabel: "提醒方式",
		scheduledLabel: "开始日期",
		deferUntilLabel: "推迟至",
		warningLeadLabel: "提前预警天数",
		waitingOnRequired: "等待状态必须填写等待对象。",
		saveChanges: "保存",
		saving: "正在保存...",
		savedNotice: "任务修改已保存。",
		transitionsHeading: "状态流转",
		transitionTo: "目标状态",
		seriesAction: "重复系列处理",
		supersedeSuccessor: "自动替代已有未完成的后续重复实例",
		applyTransition: "执行状态流转",
		dangerZone: "删除任务",
		deleteTask: "删除",
		confirmDeletePrompt: "确认删除此任务？",
		confirmDelete: "确认删除",
		readonlyNotice: "任务已处于已完成、已放弃或已删除状态，当前仅支持只读查看。如需编辑，请先将状态切换为「活跃」并保存。",
		derivedFromProject: (title) => `继承自项目「${title}」`,
	},
	projectEditor: {
		heading: "编辑",
		entityBadge: "项目",
		closeAria: "关闭项目编辑",
		readonlyNotice: "项目已处于已完成、已放弃或已删除状态，当前仅支持只读查看。如需编辑，请先将状态切换为「活跃」并保存。",
		statusLabel: "项目状态",
		statusFieldLabel: "状态",
		versionLabel: "版本",
		titleLabel: "名称",
		titleRequired: "名称不能为空。",
		notesLabel: "备注",
		areaLabel: "领域",
		alertLevelLabel: "提醒方式",
		warningLeadLabel: "提前预警天数",
		saveChanges: "保存",
		saving: "正在保存...",
		savedNotice: "项目修改已保存。",
		transitionsHeading: "项目状态流转",
		reopenProject: "重新激活项目",
		setActive: "设为活跃",
		hold: "设为非活跃",
		complete: "完成",
		drop: "放弃",
		closingPrompt: (title, status) => `正在将项目「${title}」切换为 ${status}`,
		childDisposition: "未完成子任务处理方式",
		recurrenceDisposition: "关联重复规则处理方式",
		confirmClose: (status) => `确认设为${status}`,
		deleteProject: "删除",
		confirmDeletePrompt: "确认删除此项目？",
		confirmDelete: "确认删除",
	},
	recurrenceEditor: {
		heading: "编辑",
		entityBadge: "周期任务",
		closeAria: "关闭周期任务编辑",
		versionLabel: "版本",
		statusLabel: "规则状态",
		titleLabel: "名称",
		titleRequired: "名称不能为空。",
		notesLabel: "备注",
		areaLabel: "领域",
		projectLabel: "所属项目",
		modeLabel: "重复模式",
		anchorFieldLabel: "日期类型",
		anchorDateLabel: "开始日期",
		anchorDateError: "请选择开始日期。",
		everyLabel: "间隔",
		unitLabel: "周期单位",
		everyError: "间隔必须为大于等于 1 的整数。",
		alertLevelLabel: "提醒方式",
		activeLabel: "状态",
		closedProjectHint: "所属项目已结束，请先将所属项目转为活跃或设为无项目后再启用。",
		saveChanges: "保存",
		saving: "正在保存...",
		savedNotice: "周期任务修改已保存。",
		deleteRule: "删除",
		confirmDeletePrompt: "确认删除此周期任务？",
		confirmDelete: "确认删除",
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
		inbox: "Create",
		today: "Today",
		lookahead: "Lookahead",
		review: "Review",
		projects: "Browse",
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
		viewAlertLabel: "View alert",
		popupAlertLabel: "Popup alert",
		popupEnabled: "On",
		popupDisabled: "Off",
		triggerKinds: {
			HardDeadline: "Deadline",
			WarningLead: "WarningLead",
			WaitingFollowUp: "WaitingFollowUp",
			ScheduledDue: "Start Date Due",
			TimeboxExceeded: "TimeboxExceeded",
		},
	},
	priority: {
		P1: "High",
		P2: "Normal",
		P3: "Low",
	},
	alertLevel: {
		Silent: "No alert",
		Nudge: "View alert",
		Critical: "Popup alert",
	},
	taskStatus: {
		Inbox: "Inbox",
		Active: "Active",
		InProgress: "Active",
		Waiting: "Waiting",
		Someday: "Inactive",
		Done: "Completed",
		Skipped: "Abandoned",
		Dropped: "Abandoned",
	},
	projectStatus: {
		Active: "Active",
		OnHold: "Inactive",
		Completed: "Completed",
		Dropped: "Abandoned",
	},
	recurrenceStatus: {
		active: "Active",
		inactive: "Inactive",
	},
	availability: {
		Ready: "Ready",
		Deferred: "Deferred",
		Blocked: "Blocked",
		DependencyBroken: "Dependency Broken",
		ProjectOnHold: "Project Inactive",
	},
	dropReason: {
		cancelled: "Abandoned",
		handed_off: "Handed off",
		superseded: "Superseded",
	},
	seriesAction: {
		advance_next: "advance_next",
		end_series: "end_series",
	},
	childDisposition: {
		complete_remaining: "Complete remaining tasks",
		drop_remaining: "Abandon remaining tasks",
		detach: "Detach as standalone tasks",
	},
	recurrenceDisposition: {
		end_series: "End recurrence rules",
		detach: "Detach recurrence rules",
	},
	recurrenceMode: {
		StrictCalendar: "StrictCalendar (+)",
		CatchUpCalendar: "CatchUpCalendar (++)",
		FromCompletion: "FromCompletion (.+)",
	},
	recurrenceAnchorField: {
		scheduled: "Start Date",
		hardDeadline: "Deadline",
		deferUntil: "Defer Until",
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
		label: "Deadline",
		kindNone: "None",
		kindDate: "Date",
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
		prevPage: "Prev",
		nextPage: "Next",
		pageOf: (page, totalPages) => `${page} / ${totalPages}`,
	},
	todayToggle: {
		addToToday: "Add to Today",
		removeFromToday: "Remove from Today",
		inToday: "In Today",
	},
	quickCapture: {
		heading: "5-Second Quick Create",
		subtitle: "Zero required structural fields. Press Enter to save, Esc to cancel.",
		closeAria: "Close Quick Create",
		titleLabel: "Task title",
		titlePlaceholder: "Capture thought, interruption, or next action...",
		showDetails: "Add optional metadata",
		hideDetails: "Hide optional metadata",
		submit: "Quick Create",
		submitting: "Saving...",
		titleRequired: "Title is required.",
		failed: "Failed to create task.",
		notes: "Notes",
		priority: "Priority",
		alertLevel: "Alert Level",
		project: "Project",
		projectStandalone: "None (Standalone)",
		area: "Area",
		areaFromProject: "(derived from Project)",
		tags: "Tags (comma or space separated, e.g. @5min office)",
		tagsPlaceholder: "@5min, office",
		scheduled: "Start Date",
		deferUntil: "Defer until",
		warningLeadDays: "Warning lead days",
		todayLabel: "Today commitment",
		invalidTag: (raw) => `Invalid tag "${raw}". Tags must match ^@?[a-z0-9][a-z0-9_-]{0,63}$.`,
		invalidLeadDays: "Warning lead days must be a non-negative integer.",
	},
	inbox: {
		title: "Create",
		subtitlePrefix: "Create tasks, projects, or recurring tasks, and triage unprocessed inbox items. Default alert level:",
		defaultAlertLabel: "Default alert level",
		modeQuick: "Task",
		modeProject: "Project",
		modeRecurrence: "Recurring Task",
		inlineTitleLabel: "Name",
		inlineTitlePlaceholder: "Enter task name...",
		inlineSubmit: "Create",
		inlineSubmitting: "Creating...",
		inlineCreated: "Task created.",
		projectCreated: "Project created.",
		recurrenceCreated: "Recurring task created.",
		inboxListHeading: (count) => `Unprocessed Tasks (${count})`,
		notesLabel: "Notes",
		notesPlaceholder: "Optional notes or context...",
		searchLabel: "Filter unprocessed tasks",
		searchPlaceholder: "Search tasks...",
		emptyText: "No unprocessed tasks in inbox.",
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
		dropReasonLabel: "Abandon Reason *",
		project: "Project",
		area: "Area",
		todayCommitment: "Today Commitment",
		todayCommitKeep: "Keep unchanged",
		todayCommitAdd: "Add to Today",
		todayCommitClear: "Remove from Today",
		scheduled: "Start Date",
		deferUntil: "Defer Until",
		tagsOverride: "Tags (override)",
		tags: "Tags",
		alertLevel: "Alert Level",
		priority: "Priority",
		warningLeadDays: "Warning lead days",
		sendToActive: "Set Active",
		triageBtn: "Triage...",
		closeBtn: "Close",
		applyTriage: "Apply Triage",
		selectOneError: "Select at least one task first.",
		waitingOnError: "Waiting status requires non-empty Waiting On (INV-02).",
		leadNonNegativeError: "Warning lead days must be a non-negative integer.",
		triageFailed: "Failed to triage task.",
		batchFailed: "Batch triage failed.",
		activateFailed: "Failed to set task Active.",
		scheduledLabel: "Start Date",
		deferLabel: "Defer until",
		committedLabel: "Committed",
		dueLabel: "Due",
	},
	today: {
		title: "Today Execution",
		localDateLine: (dateStr) => `Local date ${dateStr}`,
		softWip: "Soft WIP",
		wipWarning: (count, cap) =>
			`Soft WIP cap exceeded (${count} / ${cap}). Pull carefully — finish or reschedule commitments rather than overloading Today.`,
		areaFilterAria: "Filter by Area",
		tagFilterAria: "Filter by Tag",
		allAreas: "All Areas",
		activeFocus: (name) => `Active Focus (${name})`,
		allTags: "All Tags",
		committedHeading: (count) => `Committed for Today (${count})`,
		committedEmpty: "No committed tasks for Today.",
		scheduledHeading: (count) => `Due Today (${count})`,
		scheduledEmpty: "No items due today.",
		dueKinds: {
			scheduled: "Start Date",
			hardDeadline: "Deadline",
			waitingFollowUp: "Follow-Up",
		},
		overdueHeading: (count) => `Gentle Overdue Triage (${count})`,
		overdueSubtitle: "Overdue commitments, deadlines, or waiting follow-ups. Reset cleanly without penalty.",
		overdueEmpty: "No overdue items.",
		overdueKinds: {
			scheduled: "Start Date Overdue",
			hardDeadline: "Deadline Overdue",
			waitingFollowUp: "Follow-Up Overdue",
		},
		ageLabel: "Age",
		dueLabel: "Due",
		committedLabel: "Committed",
		scheduledLabel: "Start Date",
		waitingOnLabel: "Waiting on",
		followUpLabel: "Follow-up",
		advanceCommitment: (dateStr) => `Advance Commitment (${dateStr})`,
		pastScheduled: "Past Start Date",
		daysOverdue: (days) => `${days}d overdue`,
		statusLabel: "Status",
		setActive: "Set Active",
		wait: "Wait",
		done: "Complete",
		drop: "Abandon",
		overdueAddToToday: "Add to Today",
		overdueAddToTodayWaitingHint: "Add to Today and set Active",
		overdueRescheduleScheduled: "Reschedule Start Date",
		overdueRescheduleDeadline: "Reschedule Deadline",
		overdueRescheduleFollowUp: "Reschedule Follow-Up",
		overdueDropConfirmPrompt: "Choose recurrence series action:",
		waitingOnAria: "Waiting on",
		waitingOnPlaceholder: "Waiting on...",
		seriesActionAria: "Recurrence series action",
		selectAll: (count) => `Select all (${count})`,
		selectOverdueAria: (title) => `Select overdue ${title}`,
		selectedCount: (count) => `${count} selected`,
		applyOverdue: "Apply Overdue Triage",
		applying: "Applying...",
		actionLabel: "Action",
		overdueActions: {
			reschedule: "Reschedule / Add to Today",
			wait: "Set Waiting",
			someday: "Set Inactive",
			done: "Complete",
			drop: "Abandon",
		},
		rescheduleModeLabel: "Reschedule Target",
		rescheduleToToday: "Add to Today",
		rescheduleToScheduled: "Move to Start Date",
		rescheduleScheduledDate: "New Start Date",
		deferUntil: "Defer Until",
		waitingOnRequired: "Waiting On *",
		followUpAt: "Follow-up At",
		seriesAction: "Recurring Series Action",
		selectOverdueError: "Select at least one overdue item.",
		scheduledDateError: "Reschedule to start date requires a valid date.",
		followUpDateError: "Please select a valid follow-up date and time.",
		waitError: "Waiting requires non-empty Waiting On.",
		recurringBadge: "Recurring",
	},
	lookahead: {
		title: "Lookahead Horizon",
		windowSummary: (startStr, endStr) => `Window: ${startStr} → ${endStr}`,
		buffersHeading: (count) => `Project Buffers (${count})`,
		buffersEmpty: "No active or inactive projects with deadlines.",
		hardDeadlineAnchorLabel: "Deadline:",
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
		deadlinesHeading: (count) => `Deadlines (${count})`,
		deadlinesEmpty: "No deadlines inside lookahead horizon.",
		anchorDate: "Deadline",
		scheduledHeading: (count) => `Start Dates (${count})`,
		scheduledEmpty: "No tasks with start dates inside horizon.",
		scheduledLabel: "Start Date",
		followUpsHeading: (count) => `Waiting Follow-Ups (${count})`,
		followUpsEmpty: "No Waiting follow-ups due within horizon.",
		followUpDue: "Follow-Up Due",
		waitingOn: "Waiting on",
		followUpAt: "Follow-up",
		moveToActive: "Set Active",
		done: "Complete",
	},
	review: {
		title: "Periodic Review",
		reviewDateLine: (dateStr) => `Review date ${dateStr}`,
		inboxCountBtn: "Inbox:",
		stats: {
			exceptions: "Exceptions",
			activePool: "Active Pool",
			waitingPool: "Waiting Pool",
			inactivePool: "Inactive Pool",
		},
		sections: {
			exceptionsHeading: (count) => `Exceptions (${count})`,
			exceptionsSubtitle: "Version conflicts requiring resolution and stalled active projects with zero active or waiting tasks.",
			activePoolHeading: (count) => `Active Pool (${count})`,
			activePoolSubtitle: "Active tasks and projects outside Today and Lookahead; untouched items show an aging badge.",
			waitingPoolHeading: (count) => `Waiting Pool (${count})`,
			waitingPoolSubtitle: "Projects blocked only on Waiting tasks and standalone Waiting tasks outside the timeline.",
			inactivePoolToggle: (count) => `Inactive Pool (${count})`,
			inactivePoolSubtitle: "Inactive tasks and inactive projects ready to reactivate or abandon.",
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
		fieldScheduled: "Start Date",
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
		stalledSubtitle: "Active projects with zero Active or Waiting actions.",
		stalledEmpty: "No stalled active projects.",
		openProjects: "Open Browse",
		stalledBadge: "Stalled",
		activeTasksHeading: (count) => `Unscheduled / Horizon Active Tasks (${count})`,
		activeTasksEmpty: "No active tasks outside the timeline.",
		activeProjectsHeading: (count) => `Active Projects (${count})`,
		activeProjectsEmpty: "No active projects in this pool.",
		latestActivity: "Latest activity",
		agingBadge: (days) => `Aging ${days}d`,
		waitingProjectsHeading: (count) => `Waiting-Only Projects (${count})`,
		waitingProjectsSubtitle: "Active projects blocked solely on delegated/external Waiting items.",
		waitingProjectsEmpty: "No waiting-only projects.",
		waitingOnlyBadge: (count) => `Waiting Only (${count})`,
		earliestFollowUp: "Earliest follow-up",
		noneSet: "None set",
		waitingTasksHeading: (count) => `Waiting Tasks (${count})`,
		waitingTasksEmpty: "No waiting tasks outside the timeline.",
		resetWaitingAging: "Reset Aging",
		moveToInactive: "Set Inactive",
		inactiveTasksHeading: (count) => `Inactive Tasks (${count})`,
		inactiveTasksEmpty: "No inactive tasks.",
		inactiveProjectsHeading: (count) => `Inactive Projects (${count})`,
		inactiveProjectsEmpty: "No inactive projects.",
		inactiveRecurrencesHeading: (count) => `Inactive Recurrence Rules (${count})`,
		inactiveRecurrencesEmpty: "No inactive recurrence rules.",
		dropSeriesPrompt: "Choose recurrence series action:",
		activateBtn: "Set Active",
		dropBtn: "Abandon",
		clickAgainToEdit: "Click again to edit",
		projectNoChildren: "No tasks in this project",
	},
	projects: {
		browseTitle: "Browse",
		searchPlaceholder: "Search title, notes, or area...",
		searchAria: "Search browse items",
		sortLabel: "Sort by",
		sortCreatedAt: "Created Time",
		sortName: "Name",
		subtabProjects: (count) => `Projects (${count})`,
		subtabTasks: (count) => `Tasks (${count})`,
		subtabRecurrences: (count) => `Recurrences (${count})`,
		subtabClosed: (count) => `Closed (${count})`,
		subtabTrash: (count) => `Trash (${count})`,
		standaloneTasksEmpty: "No open standalone tasks.",
		closedEmpty: "No closed projects, tasks, or inactive recurrences.",
		typeTask: "Task",
		typeProject: "Project",
		typeRecurrence: "Recurrence",
		clickToEditRule: "Click bar to edit recurrence rule",
		createProjectHeading: "Create Project",
		projectTitle: "Name",
		projectNotes: "Notes",
		projectNotesPlaceholder: "Scope, context, or outcome notes...",
		area: "Area",
		initialStatus: "Status",
		createProjectBtn: "Create",
		creating: "Creating...",
		projectTitleError: "Name cannot be empty.",
		createRecurrenceHeading: "Create Recurring Task",
		seriesTitle: "Name",
		seriesNotes: "Notes",
		seriesNotesPlaceholder: "Recurring task notes or instructions...",
		mode: "Mode",
		anchorField: "Date Type",
		anchorDate: "Start Date",
		everyUnit: "Interval",
		unitAria: "Recurrence unit",
		project: "Project",
		priority: "Priority",
		alertLevel: "Alert Level",
		tags: "Tags",
		tagsPlaceholder: "@5min, routine",
		createRecurrenceBtn: "Create",
		seriesTitleError: "Name is required.",
		anchorDateError: "Start date is required.",
		everyError: "Interval 'every' must be an integer >= 1.",
		projectsHeading: (count) => `Projects (${count})`,
		projectsEmpty: "No projects created yet.",
		closingPrefix: (title, status) => `Closing "${title}" → ${status}`,
		childDisposition: "Child Task Disposition",
		recurrenceDisposition: "Recurrence Rule Disposition",
		confirmClose: (status) => `Confirm ${status}`,
		deadlineLabel: "Deadline",
		editProject: "Edit Project",
		saveProject: "Save Project",
		setActive: "Set Active",
		hold: "Set Inactive",
		complete: "Complete",
		drop: "Abandon",
		recurrenceRulesHeading: (count) => `Recurrence Rules (${count})`,
		recurrenceRulesEmpty: "No recurrence rules yet.",
		setRuleInactive: "Set Inactive",
		setRuleActive: "Set Active",
		deleteRule: "Delete",
		confirmDeleteRulePrompt: "Delete this recurrence rule?",
		confirmDeleteRule: "Confirm Delete",
		everyInterval: (every, unit) => `Every ${every} ${unit}`,
		occurrenceCount: (count) => `occ #${count}`,
		explorerHeading: (count) => `Standalone Tasks (${count})`,
		filterProjectAria: "Filter tasks by project",
		allProjects: "All Projects",
		standaloneTasks: "Standalone Tasks",
		filterTasksAria: "Search all tasks",
		filterTasksPlaceholder: "Filter tasks...",
		dropHeading: (title) => `Abandon "${title}"`,
		seriesAction: "Series Action",
		confirmDrop: "Confirm Abandon",
		explorerEmpty: "No tasks match current filter.",
		occBadge: (idx) => `occ #${idx}`,
		scheduledLabel: "Start Date",
		deferLabel: "Defer",
		setTaskActive: "Set Active",
		done: "Complete",
		reopen: "Set Active",
		dropBtn: "Abandon",
		selectProjectHint: "Select a project on the left to inspect its details and tasks.",
		clickToEditProject: "Click bar to view or edit project details",
		projectTasksHeading: (count) => `All Tasks in Project (${count})`,
		projectTasksEmpty: "No tasks in this project yet. Create one above.",
		newTaskPlaceholder: "New task title under this project...",
		newTaskAddBtn: "Add Task",
		newTaskAdding: "Adding...",
		newTaskTitleError: "New task title cannot be empty.",
		projectClosedNewTaskHint: "Project is closed (Completed or Abandoned). Reopen it above before adding or editing tasks.",
		trashSubtitle: "Lightweight soft-delete Trash. Restore projects and recurrence rules, or recall deleted tasks back to Create.",
		trashEmpty: "Trash is empty.",
		trashTasksCount: (count) => `Deleted tasks: ${count}`,
		trashProjectsCount: (count) => `Deleted projects: ${count}`,
		trashRulesCount: (count) => `Deleted rules: ${count}`,
		trashDeletedTasksLabel: "Deleted Tasks",
		trashDeletedProjectsLabel: "Deleted Projects",
		trashDeletedRulesLabel: "Deleted Recurrence Rules",
		trashDeletedAt: "Deleted",
		trashPreviousStatus: "Previous status",
		recallToNewTask: "Recall to Create",
		recallSupersede: "Recall & Supersede Successor",
		recallFailed: "Failed to recall task.",
		recallSuccessorHint: "An open successor exists for this recurrence series. Click 'Recall & Supersede Successor' to replace it and recall this task.",
		restoreBtn: "Restore",
		restoreProjectFailed: "Failed to restore project.",
		restoreRuleFailed: "Failed to restore recurrence rule.",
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
		thresholdsHeading: "Focus & Thresholds",
		activeFocusArea: "Active Focus Area",
		allAreasOption: "All Areas (No filter)",
		todayWipCap: "Today WIP Cap",
		lookaheadHorizonDays: "Lookahead Horizon Days",
		inProgressAgingDays: "Aging Days",
		waitingAgingDays: "Waiting Aging Days",
		somedayReviewDays: "Inactive Review Days",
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
		heading: "Edit",
		entityBadge: "Task",
		closeAria: "Close Task Editor",
		editBtn: "Edit",
		conflictNotice: "This record is a version conflict copy. Resolve it in the Review tab.",
		statusLabel: "Lifecycle",
		statusFieldLabel: "Status",
		availabilityLabel: "Availability",
		versionLabel: "Version",
		createdAtLabel: "Created",
		updatedAtLabel: "Updated",
		recurrenceLabel: "Recurrence",
		waitingOnLabel: "Waiting On",
		followUpAtLabel: "Follow-up At",
		dropReasonLabel: "Abandon Reason",
		todayStatusLabel: "Today Commitment",
		notCommitted: "Not in Today",
		committedFor: (dateStr) => `Committed for ${dateStr}`,
		titleLabel: "Name",
		titleRequired: "Name cannot be empty.",
		notesLabel: "Notes",
		projectLabel: "Project",
		areaLabel: "Area",
		tagsLabel: "Tags",
		priorityLabel: "Priority",
		alertLevelLabel: "Alert Level",
		scheduledLabel: "Start Date",
		deferUntilLabel: "Defer Until",
		warningLeadLabel: "Warning Lead Days",
		waitingOnRequired: "Waiting status requires non-empty Waiting On.",
		saveChanges: "Save",
		saving: "Saving...",
		savedNotice: "Changes saved.",
		transitionsHeading: "Status Transitions",
		transitionTo: "Target Status",
		seriesAction: "Series Action",
		supersedeSuccessor: "Supersede open successor occurrence",
		applyTransition: "Apply Transition",
		dangerZone: "Delete Task",
		deleteTask: "Delete",
		confirmDeletePrompt: "Delete this task?",
		confirmDelete: "Confirm Delete",
		readonlyNotice: "This task is Completed, Abandoned, or deleted and is read-only. Change Status to Active and save to reopen before editing.",
		derivedFromProject: (title) => `Derived from project "${title}"`,
	},
	projectEditor: {
		heading: "Edit",
		entityBadge: "Project",
		closeAria: "Close Project Editor",
		readonlyNotice: "This project is Completed, Abandoned, or deleted and is read-only. Change Status to Active and save to reopen before editing.",
		statusLabel: "Status",
		statusFieldLabel: "Status",
		versionLabel: "Version",
		titleLabel: "Name",
		titleRequired: "Name cannot be empty.",
		notesLabel: "Notes",
		areaLabel: "Area",
		alertLevelLabel: "Alert Level",
		warningLeadLabel: "Warning Lead Days",
		saveChanges: "Save",
		saving: "Saving...",
		savedNotice: "Project changes saved.",
		transitionsHeading: "Project Lifecycle",
		reopenProject: "Reopen Project",
		setActive: "Set Active",
		hold: "Set Inactive",
		complete: "Complete",
		drop: "Abandon",
		closingPrompt: (title, status) => `Closing "${title}" → ${status}`,
		childDisposition: "Child Task Disposition",
		recurrenceDisposition: "Recurrence Rule Disposition",
		confirmClose: (status) => `Confirm ${status}`,
		deleteProject: "Delete",
		confirmDeletePrompt: "Delete this project?",
		confirmDelete: "Confirm Delete",
	},
	recurrenceEditor: {
		heading: "Edit",
		entityBadge: "Recurring Task",
		closeAria: "Close Recurrence Editor",
		versionLabel: "Version",
		statusLabel: "Status",
		titleLabel: "Name",
		titleRequired: "Name cannot be empty.",
		notesLabel: "Notes",
		areaLabel: "Area",
		projectLabel: "Project",
		modeLabel: "Mode",
		anchorFieldLabel: "Date Type",
		anchorDateLabel: "Start Date",
		anchorDateError: "Start date is required.",
		everyLabel: "Interval",
		unitLabel: "Unit",
		everyError: "Interval 'every' must be an integer >= 1.",
		alertLevelLabel: "Alert Level",
		activeLabel: "Status",
		closedProjectHint: "Parent project is closed. Reopen the project or set Project to None before activating.",
		saveChanges: "Save",
		saving: "Saving...",
		savedNotice: "Recurrence rule saved.",
		deleteRule: "Delete",
		confirmDeletePrompt: "Delete this recurrence rule?",
		confirmDelete: "Confirm Delete",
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

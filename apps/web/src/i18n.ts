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
import {
	getLocaleStringByKey,
	listFlatLocaleEntries,
	setLocaleStringByKey,
	trySetLocaleStringByKey,
	type FlatLocaleEntry,
	type SetLocaleResult,
} from "./locale-path.js";
import enJsonRaw from "./locales/en.json";
import zhJsonRaw from "./locales/zh.json";

export type Language = "zh" | "en";
export type UiLang = Language;
export type LocaleJson = typeof zhJsonRaw;

const zhJson: LocaleJson = zhJsonRaw;
const enJson: LocaleJson = enJsonRaw;
let currentZhJson: LocaleJson = zhJson;
let currentEnJson: LocaleJson = enJson;

export {
	getLocaleStringByKey,
	listFlatLocaleEntries,
	setLocaleStringByKey,
	trySetLocaleStringByKey,
	zhJson,
	enJson,
	type FlatLocaleEntry,
	type SetLocaleResult,
};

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
	readonly sharedActions: LocaleJson["sharedActions"];
	readonly common: {
		readonly appTitle: string;
		readonly gtdMark: string;
		readonly workspaceLabel: string;
		readonly moreActions: string;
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
	readonly createModal: {
		readonly heading: string;
		readonly closeAria: string;
		readonly openBtn: string;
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
		readonly hourAria: string;
		readonly minuteAria: string;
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
		readonly allDay: string;
		readonly hourAria: string;
		readonly minuteAria: string;
		readonly timePlaceholder: string;
		readonly timeAria: string;
		readonly hourLabel: string;
		readonly minuteLabel: string;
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
		readonly projectTitlePlaceholder: string;
		readonly recurrenceTitlePlaceholder: string;
		readonly inlineSubmit: string;
		readonly inlineSubmitting: string;
		readonly inlineCreated: string;
		readonly projectCreated: string;
		readonly recurrenceCreated: string;
		readonly expandDetailsAria: string;
		readonly collapseDetailsAria: string;
		readonly statusLabel: string;
		readonly destInbox: string;
		readonly destTodayCommitted: string;
		readonly destTodayDue: string;
		readonly destTodayOverdue: string;
		readonly destLookahead: string;
		readonly destLookaheadFollowUps: string;
		readonly destLookaheadBuffers: string;
		readonly destReviewActive: string;
		readonly destReviewWaiting: string;
		readonly destReviewInactive: string;
		readonly destBrowseProjects: string;
		readonly destBrowseRecurrences: string;
		readonly createdAndRouted: (dest: string) => string;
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
		readonly quickAddPlaceholder: string;
		readonly quickAddSubmit: string;
		readonly quickAddAria: string;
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
		readonly sortLabel: string;
		readonly sortAging: string;
		readonly sortDeadline: string;
		readonly sortCreatedAt: string;
		readonly sortName: string;
	};
	readonly projects: {
		readonly browseTitle: string;
		readonly searchPlaceholder: string;
		readonly searchAria: string;
		readonly starredOnly: string;
		readonly sortLabel: string;
		readonly sortCreatedAt: string;
		readonly sortDeadline: string;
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
		readonly hardDeleteBtn: string;
		readonly confirmHardDeleteBtn: string;
		readonly hardDeleteFailed: string;
		readonly abandonedBadge: string;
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
		readonly themeHeading: string;
		readonly themeLabel: string;
		readonly themeLight: string;
		readonly themeDark: string;
		readonly backupHeading: string;
		readonly backupHint: string;
		readonly exportBtn: string;
		readonly exporting: string;
		readonly importLabel: string;
		readonly importConfirmBtn: string;
		readonly importing: string;
		readonly importInvalid: string;
		readonly exportSuccess: (tasks: number, projects: number, rules: number) => string;
		readonly importReady: (tasks: number, projects: number, rules: number) => string;
		readonly importSuccess: (tasks: number, projects: number, rules: number) => string;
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

export type UiMessages = Translations;

export function buildUiMessages(json: LocaleJson, lang: Language): UiMessages {
	const sa = json.sharedActions;
	const isZh = lang === "zh";

	return {
		sharedActions: sa,
		common: {
			...json.common,
			save: sa.save,
			saving: sa.saving,
			cancel: sa.cancel,
			close: sa.close,
			confirm: sa.confirm,
			delete: sa.delete,
			edit: sa.edit,
			clear: sa.clear,
			keepUnchanged: sa.keepUnchanged,
			loadingTab: isZh
				? (tabLabel) => `正在加载 ${tabLabel}...`
				: (tabLabel) => `Loading ${tabLabel}...`,
		},
		createModal: json.createModal,
		header: {
			...json.header,
			daemonOnline: isZh
				? (port) => `守护进程 :${port}`
				: (port) => `Daemon :${port}`,
			focusPrefix: isZh ? (name) => `聚焦：${name}` : (name) => `Focus: ${name}`,
		},
		priorityStar: json.priorityStar,
		tabs: json.tabs,
		alerts: {
			...json.alerts,
			conflictDetail: isZh
				? (title, expected, actual) =>
						`任务「${title}」发生编辑冲突（预期版本 v${expected}，实际版本 v${actual}）。`
				: (title, expected, actual) =>
						`on task "${title}" (expected v${expected}, actual v${actual}).`,
		},
		priority: json.priority,
		alertLevel: json.alertLevel,
		taskStatus: json.taskStatus,
		projectStatus: json.projectStatus,
		recurrenceStatus: json.recurrenceStatus,
		availability: json.availability,
		dropReason: json.dropReason,
		seriesAction: json.seriesAction,
		childDisposition: json.childDisposition,
		recurrenceDisposition: json.recurrenceDisposition,
		recurrenceMode: json.recurrenceMode,
		recurrenceAnchorField: json.recurrenceAnchorField,
		recurrenceUnit: json.recurrenceUnit,
		datePicker: {
			...json.datePicker,
			weekdays: [
				json.datePicker.weekdays[0] ?? "",
				json.datePicker.weekdays[1] ?? "",
				json.datePicker.weekdays[2] ?? "",
				json.datePicker.weekdays[3] ?? "",
				json.datePicker.weekdays[4] ?? "",
				json.datePicker.weekdays[5] ?? "",
				json.datePicker.weekdays[6] ?? "",
			],
			clear: sa.clear,
		},
		dateTimePicker: {
			...json.dateTimePicker,
			clear: sa.clear,
		},
		timeZone: json.timeZone,
		deadline: json.deadline,
		pagination: {
			...json.pagination,
			showingOf: isZh
				? (visible, total) => `显示 ${visible} / 共 ${total} 项`
				: (visible, total) => `Showing ${visible} of ${total}`,
			showMore: isZh ? (count) => `展开更多 (${count})` : (count) => `Show ${count} more`,
			showAll: isZh ? (total) => `显示全部 (${total})` : (total) => `Show all (${total})`,
			pageOf: isZh
				? (page, totalPages) => `第 ${page} / ${totalPages} 页`
				: (page, totalPages) => `${page} / ${totalPages}`,
		},
		todayToggle: {
			addToToday: sa.addToToday,
			removeFromToday: sa.removeFromToday,
			inToday: sa.inToday,
		},
		quickCapture: {
			...json.quickCapture,
			invalidTag: isZh
				? (raw) => `无效标签「${raw}」，需匹配 ^@?[a-z0-9][a-z0-9_-]{0,63}$。`
				: (raw) =>
						`Invalid tag "${raw}". Tags must match ^@?[a-z0-9][a-z0-9_-]{0,63}$.`,
		},
		inbox: {
			...json.inbox,
			inlineSubmit: sa.create,
			createdAndRouted: isZh
				? (dest) => `已新建并放入：${dest}`
				: (dest) => `Created → ${dest}`,
			todayCommitKeep: sa.keepUnchanged,
			todayCommitAdd: sa.addToToday,
			todayCommitClear: sa.removeFromToday,
			sendToActive: sa.setActive,
			inboxListHeading: isZh
				? (count) => `收集箱 (${count})`
				: (count) => `Inbox (${count})`,
			selectItemAria: (title) => (isZh ? `选择 ${title}` : `Select ${title}`),
			selectAll: isZh ? (count) => `全选 (${count})` : (count) => `Select all (${count})`,
			clearCount: isZh
				? (count) => `取消选择 (${count})`
				: (count) => `Clear (${count})`,
			selectedCount: isZh ? (count) => `已选 ${count} 项` : (count) => `${count} selected`,
			batchApply: isZh
				? (count) => `批量整理 (${count})`
				: (count) => `Batch Triage (${count})`,
		},
		today: {
			...json.today,
			setActive: sa.setActive,
			wait: sa.wait,
			done: sa.complete,
			drop: sa.abandon,
			overdueActions: {
				...json.today.overdueActions,
				someday: sa.setInactive,
				done: sa.complete,
				drop: sa.abandon,
			},
			localDateLine: isZh
				? (dateStr) => `本地日期 ${dateStr}`
				: (dateStr) => `Local date ${dateStr}`,
			wipWarning: isZh
				? (count, cap) =>
						`今日任务数已超出软上限 (${count} / ${cap})。请专注完成或移出部分任务，避免过载。`
				: (count, cap) =>
						`Soft WIP cap exceeded (${count} / ${cap}). Pull carefully — finish or reschedule commitments rather than overloading Today.`,
			activeFocus: isZh
				? (name) => `当前聚焦 (${name})`
				: (name) => `Active Focus (${name})`,
			committedHeading: isZh
				? (count) => `今日任务 (${count})`
				: (count) => `Today Tasks (${count})`,
			scheduledHeading: isZh
				? (count) => `到期 (${count})`
				: (count) => `Due Today (${count})`,
			overdueHeading: isZh
				? (count) => `逾期 (${count})`
				: (count) => `Overdue (${count})`,
			advanceCommitment: isZh
				? (dateStr) => `提前承诺 (${dateStr})`
				: (dateStr) => `Advance Commitment (${dateStr})`,
			daysOverdue: isZh ? (days) => `逾期 ${days} 天` : (days) => `${days}d overdue`,
			selectAll: isZh ? (count) => `全选 (${count})` : (count) => `Select all (${count})`,
			selectOverdueAria: isZh
				? (title) => `选择逾期任务 ${title}`
				: (title) => `Select overdue ${title}`,
			selectedCount: isZh ? (count) => `已选 ${count} 项` : (count) => `${count} selected`,
		},
		lookahead: {
			...json.lookahead,
			moveToActive: sa.setActive,
			done: sa.complete,
			windowSummary: isZh
				? (startStr, endStr) => `时间窗口：${startStr} → ${endStr}`
				: (startStr, endStr) => `Window: ${startStr} → ${endStr}`,
			buffersHeading: isZh
				? (count) => `项目缓冲 (${count})`
				: (count) => `Project Buffers (${count})`,
			daysRemainingShort: isZh ? (days) => `剩余 ${days} 天` : (days) => `${days}d rem`,
			bufferOverdueText: isZh
				? (remDays, refDate, anchorDate) =>
						`已逾期（${remDays} 天，基准 ${refDate} vs 截止 ${anchorDate}）`
				: (remDays, refDate, anchorDate) =>
						`Overdue (${remDays}d, anchor ${refDate} vs ${anchorDate})`,
			bufferPlannedText: isZh
				? (remDays, plannedDays, refDate) =>
						`剩余 ${remDays} 天 / 计划缓冲 ${plannedDays} 天（基准 ${refDate}）`
				: (remDays, plannedDays, refDate) =>
						`${remDays}d/${plannedDays}d remaining (anchor ${refDate})`,
			bufferUnplannedText: isZh
				? (remDays, refDate) => `剩余 ${remDays} 天（基准 ${refDate}）`
				: (remDays, refDate) => `${remDays}d remaining (anchor ${refDate})`,
			warningsHeading: isZh
				? (count) => `近期预警 (${count})`
				: (count) => `Upcoming Warnings (${count})`,
			deadlinesHeading: isZh
				? (count) => `近期截止 (${count})`
				: (count) => `Upcoming Deadlines (${count})`,
			scheduledHeading: isZh
				? (count) => `近期开始 (${count})`
				: (count) => `Upcoming Start Dates (${count})`,
			followUpsHeading: isZh
				? (count) => `近期跟进 (${count})`
				: (count) => `Upcoming Follow-Ups (${count})`,
		},
		review: {
			...json.review,
			resetWaitingAging: sa.resetAging,
			moveToInactive: sa.setInactive,
			activateBtn: sa.setActive,
			dropBtn: sa.abandon,
			reviewDateLine: isZh
				? (dateStr) => `回顾日期 ${dateStr}`
				: (dateStr) => `Review date ${dateStr}`,
			sections: {
				...json.review.sections,
				exceptionsHeading: isZh
					? (count) => `异常区 (${count})`
					: (count) => `Exceptions (${count})`,
				activePoolHeading: isZh
					? (count) => `活跃池 (${count})`
					: (count) => `Active Pool (${count})`,
				waitingPoolHeading: isZh
					? (count) => `等待池 (${count})`
					: (count) => `Waiting Pool (${count})`,
				inactivePoolToggle: isZh
					? (count) => `非活跃池 (${count})`
					: (count) => `Inactive Pool (${count})`,
			},
			conflictsHeading: isZh
				? (count) => `未解决冲突 (${count})`
				: (count) => `Unresolved Conflicts (${count})`,
			conflictHeader: isZh
				? (origId, origVer, copyId) => `原任务 ${origId} (v${origVer}) vs 冲突副本 ${copyId}`
				: (origId, origVer, copyId) => `Original ${origId} (v${origVer}) vs Copy ${copyId}`,
			missingOriginal: isZh
				? (copyId, origId) => `冲突副本 ${copyId} 引用的原任务 ${origId} 不存在。`
				: (copyId, origId) => `Conflict copy ${copyId} references missing original ${origId}.`,
			colOriginal: isZh
				? (ver) => `原版本 (v${ver})`
				: (ver) => `Original (v${ver})`,
			stalledHeading: isZh
				? (count) => `停滞项目 (${count})`
				: (count) => `Stalled Projects (${count})`,
			activeTasksHeading: isZh
				? (count) => `任务 (${count})`
				: (count) => `Tasks (${count})`,
			activeProjectsHeading: isZh
				? (count) => `项目 (${count})`
				: (count) => `Projects (${count})`,
			agingBadge: isZh ? (days) => `已老化 ${days} 天` : (days) => `Aging ${days}d`,
			waitingProjectsHeading: isZh
				? (count) => `项目 (${count})`
				: (count) => `Projects (${count})`,
			waitingOnlyBadge: isZh
				? (count) => `仅剩等待 (${count})`
				: (count) => `Waiting Only (${count})`,
			waitingTasksHeading: isZh
				? (count) => `任务 (${count})`
				: (count) => `Tasks (${count})`,
			inactiveTasksHeading: isZh
				? (count) => `非活跃任务 (${count})`
				: (count) => `Inactive Tasks (${count})`,
			inactiveProjectsHeading: isZh
				? (count) => `非活跃项目 (${count})`
				: (count) => `Inactive Projects (${count})`,
			inactiveRecurrencesHeading: isZh
				? (count) => `非活跃周期任务 (${count})`
				: (count) => `Inactive Recurring Tasks (${count})`,
		},
		projects: {
			...json.projects,
			createProjectBtn: sa.create,
			createRecurrenceBtn: sa.create,
			creating: sa.creating,
			complete: sa.complete,
			drop: sa.abandon,
			deleteRule: sa.delete,
			confirmDeleteRule: sa.confirmDelete,
			setTaskActive: sa.setActive,
			done: sa.complete,
			reopen: sa.reopen,
			dropBtn: sa.abandon,
			recallToNewTask: sa.recallToInbox,
			restoreBtn: sa.restore,
			subtabProjects: isZh ? (count) => `项目 (${count})` : (count) => `Projects (${count})`,
			subtabTasks: isZh ? (count) => `任务 (${count})` : (count) => `Tasks (${count})`,
			subtabRecurrences: isZh
				? (count) => `周期任务 (${count})`
				: (count) => `Recurring Tasks (${count})`,
			subtabClosed: isZh ? (count) => `已结束 (${count})` : (count) => `Closed (${count})`,
			subtabTrash: isZh ? (count) => `回收站 (${count})` : (count) => `Trash (${count})`,
			projectsHeading: isZh
				? (count) => `项目列表 (${count})`
				: (count) => `Projects (${count})`,
			closingPrefix: isZh
				? (title, status) => `正在将项目「${title}」切换为 ${status}`
				: (title, status) => `Closing "${title}" → ${status}`,
			confirmClose: isZh ? (status) => `确认设为${status}` : (status) => `Confirm ${status}`,
			recurrenceRulesHeading: isZh
				? (count) => `周期任务 (${count})`
				: (count) => `Recurring Tasks (${count})`,
			everyInterval: isZh
				? (every, unit) => `每 ${every} ${unit}`
				: (every, unit) => `Every ${every} ${unit}`,
			occurrenceCount: isZh ? (count) => `已生成 #${count}` : (count) => `occ #${count}`,
			explorerHeading: isZh
				? (count) => `独立任务 (${count})`
				: (count) => `Standalone Tasks (${count})`,
			dropHeading: isZh ? (title) => `放弃「${title}」` : (title) => `Abandon "${title}"`,
			occBadge: isZh ? (idx) => `第 #${idx} 次` : (idx) => `occ #${idx}`,
			projectTasksHeading: isZh
				? (count) => `项目下的全部任务 (${count})`
				: (count) => `All Tasks in Project (${count})`,
			trashTasksCount: isZh
				? (count) => `已删除任务 ${count}`
				: (count) => `Deleted tasks: ${count}`,
			trashProjectsCount: isZh
				? (count) => `已删除项目 ${count}`
				: (count) => `Deleted projects: ${count}`,
			trashRulesCount: isZh
				? (count) => `已删除周期任务 ${count}`
				: (count) => `Deleted recurring tasks: ${count}`,
		},
		settings: {
			...json.settings,
			creating: sa.creating,
			deleteBtn: sa.delete,
			saving: sa.saving,
			exportSuccess: isZh
				? (tasks, projects, rules) =>
						`已导出 ${tasks} 条任务、${projects} 个项目与 ${rules} 条周期任务。`
				: (tasks, projects, rules) =>
						`Exported ${tasks} tasks, ${projects} projects, and ${rules} recurring rules.`,
			importReady: isZh
				? (tasks, projects, rules) =>
						`已识别备份：${tasks} 条任务、${projects} 个项目、${rules} 条周期任务。`
				: (tasks, projects, rules) =>
						`Ready to restore: ${tasks} tasks, ${projects} projects, ${rules} recurring rules.`,
			importSuccess: isZh
				? (tasks, projects, rules) =>
						`导入成功：已恢复 ${tasks} 条任务、${projects} 个项目与 ${rules} 条周期任务。`
				: (tasks, projects, rules) =>
						`Imported ${tasks} tasks, ${projects} projects, and ${rules} recurring rules.`,
			errors: {
				...json.settings.errors,
				mustBeInt: isZh
					? (label) => `${label} 必须为整数。`
					: (label) => `${label} must be a whole number.`,
				minValue: isZh
					? (label, min) => `${label} 必须为 >= ${min} 的整数。`
					: (label, min) => `${label} must be an integer >= ${min}.`,
			},
		},
		taskEditor: {
			...json.taskEditor,
			editBtn: sa.edit,
			saveChanges: sa.save,
			saving: sa.saving,
			deleteTask: sa.delete,
			confirmDelete: sa.confirmDelete,
			committedFor: isZh
				? (dateStr) => `承诺日期：${dateStr}`
				: (dateStr) => `Committed for ${dateStr}`,
			derivedFromProject: isZh
				? (title) => `继承自项目「${title}」`
				: (title) => `Derived from project "${title}"`,
		},
		projectEditor: {
			...json.projectEditor,
			saveChanges: sa.save,
			saving: sa.saving,
			complete: sa.complete,
			drop: sa.abandon,
			deleteProject: sa.delete,
			confirmDelete: sa.confirmDelete,
			closingPrompt: isZh
				? (title, status) => `正在将项目「${title}」切换为 ${status}`
				: (title, status) => `Closing "${title}" → ${status}`,
			confirmClose: isZh ? (status) => `确认设为${status}` : (status) => `Confirm ${status}`,
		},
		recurrenceEditor: {
			...json.recurrenceEditor,
			saveChanges: sa.save,
			saving: sa.saving,
			deleteRule: sa.delete,
			confirmDelete: sa.confirmDelete,
		},
	};
}

export let zh: Translations = buildUiMessages(currentZhJson, "zh");
export let en: Translations = buildUiMessages(currentEnJson, "en");

const hmrI18nListeners = new Set<() => void>();

if (import.meta.hot) {
	import.meta.hot.accept(["./locales/zh.json", "./locales/en.json"], (modules) => {
		const nextZhMod = modules[0];
		const nextEnMod = modules[1];
		if (nextZhMod !== undefined && nextZhMod !== null) {
			const nextData =
				(nextZhMod as { readonly default?: LocaleJson }).default ??
				(nextZhMod as unknown as LocaleJson);
			currentZhJson = nextData;
			zh = buildUiMessages(currentZhJson, "zh");
		}
		if (nextEnMod !== undefined && nextEnMod !== null) {
			const nextData =
				(nextEnMod as { readonly default?: LocaleJson }).default ??
				(nextEnMod as unknown as LocaleJson);
			currentEnJson = nextData;
			en = buildUiMessages(currentEnJson, "en");
		}
		for (const listener of hmrI18nListeners) {
			listener();
		}
	});
}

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
	readonly localeJson: LocaleJson;
	readonly setLocaleOverride: (targetLang: Language, key: string, value: string) => void;
	readonly clearLocaleOverrides: (targetLang?: Language) => void;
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

function applyLocaleOverrides(
	base: LocaleJson,
	overrides: Readonly<Record<string, string>>,
): LocaleJson {
	let current = base;
	for (const [key, value] of Object.entries(overrides)) {
		const res = trySetLocaleStringByKey(current as unknown as Record<string, unknown>, key, value);
		if (res.ok) {
			current = res.data as LocaleJson;
		}
	}
	return current;
}

export interface I18nProviderProps {
	readonly children: ReactNode;
	readonly initialLanguage?: Language | undefined;
	readonly overrides?: Partial<Record<Language, Readonly<Record<string, string>>>> | undefined;
}

export function I18nProvider({ children, initialLanguage, overrides }: I18nProviderProps) {
	const [lang, setLangState] = useState<Language>(() => initialLanguage ?? readStoredLanguage());
	const [hmrRevision, setHmrRevision] = useState(0);
	const [runtimeOverrides, setRuntimeOverrides] = useState<{
		readonly zh: Readonly<Record<string, string>>;
		readonly en: Readonly<Record<string, string>>;
	}>({ zh: {}, en: {} });

	useEffect(() => {
		if (!import.meta.hot) {
			return;
		}
		const onHotUpdate = (): void => {
			setHmrRevision((n) => n + 1);
		};
		hmrI18nListeners.add(onHotUpdate);
		return () => {
			hmrI18nListeners.delete(onHotUpdate);
		};
	}, []);

	const setLang = useCallback((next: Language) => {
		setLangState(next);
		writeStoredLanguage(next);
	}, []);

	const setLocaleOverride = useCallback((targetLang: Language, key: string, value: string) => {
		setRuntimeOverrides((prev) => ({
			...prev,
			[targetLang]: {
				...prev[targetLang],
				[key]: value,
			},
		}));
	}, []);

	const clearLocaleOverrides = useCallback((targetLang?: Language) => {
		setRuntimeOverrides((prev) => {
			if (targetLang === undefined) {
				return { zh: {}, en: {} };
			}
			return { ...prev, [targetLang]: {} };
		});
	}, []);

	useEffect(() => {
		if (typeof document !== "undefined") {
			document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
		}
	}, [lang]);

	const propOverridesForLang = overrides?.[lang];
	const runtimeOverridesForLang = runtimeOverrides[lang];

	const { localeJson, t } = useMemo(() => {
		void hmrRevision;
		const hasPropOverrides =
			propOverridesForLang !== undefined && Object.keys(propOverridesForLang).length > 0;
		const hasRuntimeOverrides = Object.keys(runtimeOverridesForLang).length > 0;
		const baseJson = lang === "zh" ? currentZhJson : currentEnJson;
		if (!hasPropOverrides && !hasRuntimeOverrides) {
			return {
				localeJson: baseJson,
				t: lang === "zh" ? zh : en,
			};
		}
		const merged: Record<string, string> = {
			...(propOverridesForLang ?? {}),
			...runtimeOverridesForLang,
		};
		const nextJson = applyLocaleOverrides(baseJson, merged);
		return {
			localeJson: nextJson,
			t: buildUiMessages(nextJson, lang),
		};
	}, [lang, propOverridesForLang, runtimeOverridesForLang, hmrRevision]);

	const value = useMemo<I18nContextValue>(
		() => ({
			lang,
			setLang,
			t,
			localeJson,
			setLocaleOverride,
			clearLocaleOverrides,
		}),
		[lang, setLang, t, localeJson, setLocaleOverride, clearLocaleOverrides],
	);

	return createElement(I18nContext.Provider, { value }, children);
}

export function useHasI18nProvider(): boolean {
	return useContext(I18nContext) !== null;
}

const noopSetLocaleOverride = (): void => {};
const noopClearLocaleOverrides = (): void => {};

export function useI18n(): I18nContextValue {
	const ctx = useContext(I18nContext);
	if (ctx !== null) {
		return ctx;
	}
	return {
		lang: "zh",
		setLang: writeStoredLanguage,
		t: zh,
		localeJson: zhJson,
		setLocaleOverride: noopSetLocaleOverride,
		clearLocaleOverrides: noopClearLocaleOverrides,
	};
}

export function useT(): Translations {
	return useI18n().t;
}

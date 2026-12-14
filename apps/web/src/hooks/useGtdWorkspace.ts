import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
	createClockContext,
	msToIsoUtc,
	parseIanaTimeZone,
	parseIsoUtc,
	type AreaId,
	type ClockContext,
	type DomainSnapshot,
	type LookaheadWindow,
	type Project,
	type ProjectId,
	type RecurrenceRule,
	type RecurrenceRuleId,
	type ReviewWindow,
	type SeriesEndAction,
	type Task,
	type TaskId,
	type TaskStatus,
	type TodayWindow,
} from "@gtd/domain";
import { buildActiveAlertEntries, type ActiveAlertEntry } from "../alerts-view.js";
import {
	createGtdApiClient,
	DaemonOfflineError,
	TaskConflictError,
	type AlertsOverview,
	type BatchOverdueTriagePayloadItem,
	type CaptureTaskPayload,
	type CreateProjectPayload,
	type CreateRecurrencePayload,
	type DaemonHealthSnapshot,
	type GtdApiClient,
	type ResolveConflictPayload,
	type RestoreTaskPayload,
	type SoftDeleteProjectPayload,
	type TaskConflictPayload,
	type TransitionProjectPayload,
	type TransitionTaskPayload,
	type TriageTaskPayload,
	type UpdateProjectPayload,
	type UpdateRecurrencePayload,
	type UpdateSettingsPayload,
} from "../api.js";
import type { CaptureClarifiedTaskPayload } from "../components/CreateForms.js";
import type { AppTheme } from "../components/SettingsView.js";
import type { MutationOptions } from "../components/TaskEditor.js";
import { DEFAULT_WAITING_ON, ensureFixedAreas } from "../areas.js";
import { resolveGlobalShortcut, type WorkspaceTab } from "../keyboard.js";
import { isRecurringSeriesEndingCheckNeeded } from "../validation.js";

const THEME_STORAGE_KEY = "gtd.theme";

const THEME_COLOR_HEX: Readonly<Record<AppTheme, string>> = {
	light: "#f6f4ef",
	dark: "#0b1120",
};

function readStoredTheme(): AppTheme {
	try {
		if (typeof localStorage !== "undefined") {
			const val = localStorage.getItem(THEME_STORAGE_KEY);
			if (val === "dark" || val === "light") return val;
		}
	} catch {
		// Ignore restricted storage environments.
	}
	return "light";
}

function buildFallbackClock(): ClockContext {
	const isoRes = parseIsoUtc(new Date().toISOString());
	const tzRes = parseIanaTimeZone("UTC");
	if (!isoRes.ok || !tzRes.ok) {
		throw new Error("Failed to construct fallback clock.");
	}
	return createClockContext(isoRes.value, tzRes.value);
}

interface EditorSelection<TId> {
	readonly id: TId;
	readonly sessionId: number;
}

export type ConnectionState =
	| {
			readonly kind: "online";
			readonly revision: string | null;
			readonly lastSyncedAt: string;
	  }
	| {
			readonly kind: "reconnecting";
			readonly attempt: number;
			readonly nextRetryMs: number;
			readonly reason: string;
	  }
	| {
			readonly kind: "offline";
			readonly reason: string;
	  };

const RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000] as const;

export interface UseGtdWorkspaceOptions {
	readonly api?: GtdApiClient | undefined;
	readonly initialTab?: WorkspaceTab | undefined;
	readonly pollAlertsMs?: number | undefined;
	readonly keyboardShortcutsEnabled?: boolean | undefined;
}

export function useGtdWorkspace({
	api: apiProp,
	initialTab = "today",
	pollAlertsMs = 2000,
	keyboardShortcutsEnabled = true,
}: UseGtdWorkspaceOptions) {
	const api = useMemo(() => apiProp ?? createGtdApiClient(), [apiProp]);

	const [theme, setTheme] = useState<AppTheme>(readStoredTheme);
	const [activeTab, setActiveTab] = useState<WorkspaceTab>(initialTab);
	const [createModalOpen, setCreateModalOpen] = useState(false);

	const editorSessionCounterRef = useRef(0);
	const [taskSelection, setTaskSelection] = useState<EditorSelection<TaskId> | null>(null);
	const [projectSelection, setProjectSelection] = useState<EditorSelection<ProjectId> | null>(null);
	const [recurrenceSelection, setRecurrenceSelection] =
		useState<EditorSelection<RecurrenceRuleId> | null>(null);

	const createModalOpenRef = useRef(createModalOpen);
	createModalOpenRef.current = createModalOpen;
	const selectedTaskIdRef = useRef(taskSelection?.id ?? null);
	selectedTaskIdRef.current = taskSelection?.id ?? null;
	const selectedProjectIdRef = useRef(projectSelection?.id ?? null);
	selectedProjectIdRef.current = projectSelection?.id ?? null;
	const selectedRecurrenceIdRef = useRef(recurrenceSelection?.id ?? null);
	selectedRecurrenceIdRef.current = recurrenceSelection?.id ?? null;
	const seededAreasAttemptedRef = useRef(false);

	const [health, setHealth] = useState<DaemonHealthSnapshot | null>(null);
	const [snapshot, setSnapshot] = useState<DomainSnapshot | null>(null);
	const [todayWindow, setTodayWindow] = useState<TodayWindow | null>(null);
	const [lookaheadWindow, setLookaheadWindow] = useState<LookaheadWindow | null>(null);
	const [reviewWindow, setReviewWindow] = useState<ReviewWindow | null>(null);
	const [alerts, setAlerts] = useState<AlertsOverview | null>(null);

	const [loadingTab, setLoadingTab] = useState(true);
	const [connectionState, setConnectionState] = useState<ConnectionState>({
		kind: "online",
		revision: null,
		lastSyncedAt: new Date().toISOString(),
	});
	const [conflictBanner, setConflictBanner] = useState<TaskConflictPayload | null>(null);

	const activeTabRef = useRef(activeTab);
	activeTabRef.current = activeTab;
	const connectionStateRef = useRef(connectionState);
	connectionStateRef.current = connectionState;
	const lastRevisionRef = useRef<string | null>(null);
	const silentRefreshInFlightRef = useRef(false);

	const clock = useMemo<ClockContext>(() => {
		if (health !== null) {
			return createClockContext(health.nowUtc, health.timeZone);
		}
		return buildFallbackClock();
	}, [health]);

	useEffect(() => {
		document.documentElement.dataset.theme = theme;
		const themeMeta = document.querySelector('meta[name="theme-color"]');
		if (themeMeta !== null) {
			themeMeta.setAttribute("content", THEME_COLOR_HEX[theme]);
		}
		try {
			if (typeof localStorage !== "undefined") {
				localStorage.setItem(THEME_STORAGE_KEY, theme);
			}
		} catch {
			// Ignore restricted storage environments.
		}
	}, [theme]);

	const openTask = useCallback((taskId: TaskId): void => {
		editorSessionCounterRef.current += 1;
		setTaskSelection({ id: taskId, sessionId: editorSessionCounterRef.current });
	}, []);

	const closeTask = useCallback((): void => {
		setTaskSelection(null);
	}, []);

	const openProject = useCallback((projectId: ProjectId): void => {
		editorSessionCounterRef.current += 1;
		setProjectSelection({ id: projectId, sessionId: editorSessionCounterRef.current });
	}, []);

	const closeProject = useCallback((): void => {
		setProjectSelection(null);
	}, []);

	const openRecurrence = useCallback((ruleId: RecurrenceRuleId): void => {
		editorSessionCounterRef.current += 1;
		setRecurrenceSelection({ id: ruleId, sessionId: editorSessionCounterRef.current });
	}, []);

	const closeRecurrence = useCallback((): void => {
		setRecurrenceSelection(null);
	}, []);

	const loadTabResources = useCallback(
		async (
			tab: WorkspaceTab,
			includeHealthAndAlerts: boolean,
			options?: { readonly silent?: boolean },
		): Promise<void> => {
			const silent = options?.silent === true;
			if (!silent) {
				setLoadingTab(true);
			}
			try {
				const healthPromise = includeHealthAndAlerts ? api.getHealth() : Promise.resolve(null);
				const alertsPromise = includeHealthAndAlerts ? api.getAlerts() : Promise.resolve(null);
				const snapshotPromise = api.getSnapshot();

				const windowPromise =
					tab === "today"
						? api.getTodayWindow().then((w) => ({ kind: "today" as const, data: w }))
						: tab === "lookahead"
							? api.getLookaheadWindow().then((w) => ({ kind: "lookahead" as const, data: w }))
							: tab === "review"
								? api.getReviewWindow().then((w) => ({ kind: "review" as const, data: w }))
								: Promise.resolve(null);

				const [nextHealth, nextAlerts, nextSnapshot, nextWindow] = await Promise.all([
					healthPromise,
					alertsPromise,
					snapshotPromise,
					windowPromise,
				]);

				let finalSnapshot = nextSnapshot;
				if (!seededAreasAttemptedRef.current) {
					const created = await ensureFixedAreas(api, nextSnapshot.areas);
					seededAreasAttemptedRef.current = true;
					if (created) {
						finalSnapshot = await api.getSnapshot();
					}
				}

				if (nextHealth !== null) setHealth(nextHealth);
				if (nextAlerts !== null) setAlerts(nextAlerts);
				setSnapshot(finalSnapshot);
				if (nextWindow !== null) {
					if (nextWindow.kind === "today") setTodayWindow(nextWindow.data);
					else if (nextWindow.kind === "lookahead") setLookaheadWindow(nextWindow.data);
					else setReviewWindow(nextWindow.data);
				}
				const nextRevision =
					nextAlerts?.dataRevision ?? nextHealth?.dataRevision ?? lastRevisionRef.current;
				if (nextRevision !== null) {
					lastRevisionRef.current = nextRevision;
				}
				setConnectionState({
					kind: "online",
					revision: nextRevision,
					lastSyncedAt: new Date().toISOString(),
				});
			} catch (err) {
				if (err instanceof DaemonOfflineError) {
					const browserOffline =
						typeof navigator !== "undefined" && navigator.onLine === false;
					setConnectionState(
						browserOffline
							? { kind: "offline", reason: err.message }
							: {
									kind: "reconnecting",
									attempt: 1,
									nextRetryMs: RECONNECT_BACKOFF_MS[0],
									reason: err.message,
								},
					);
				} else {
					throw err;
				}
			} finally {
				if (!silent) {
					setLoadingTab(false);
				}
			}
		},
		[api],
	);

	useEffect(() => {
		void loadTabResources(initialTab, true);
	}, [initialTab, loadTabResources]);

	useEffect(() => {
		if (pollAlertsMs <= 0) {
			return;
		}
		let disposed = false;
		let timerId: ReturnType<typeof setTimeout> | null = null;
		let retryAttempt = 0;

		const clearTimer = (): void => {
			if (timerId !== null) {
				clearTimeout(timerId);
				timerId = null;
			}
		};

		const scheduleNext = (delayMs: number): void => {
			clearTimer();
			if (disposed) return;
			if (typeof document !== "undefined" && document.hidden) return;
			timerId = setTimeout(() => {
				void probeOnce();
			}, delayMs);
		};

		const probeOnce = async (): Promise<void> => {
			if (disposed) return;
			if (typeof navigator !== "undefined" && navigator.onLine === false) {
				clearTimer();
				setConnectionState({ kind: "offline", reason: "Browser offline." });
				return;
			}
			try {
				const nextAlerts = await api.getAlerts();
				if (disposed) return;
				setAlerts(nextAlerts);
				const prevRev = lastRevisionRef.current;
				const nextRev = nextAlerts.dataRevision ?? prevRev;
				const wasDisconnected = connectionStateRef.current.kind !== "online";
				const revChanged =
					nextAlerts.dataRevision !== undefined &&
					prevRev !== null &&
					nextAlerts.dataRevision !== prevRev;
				if (nextRev !== null) {
					lastRevisionRef.current = nextRev;
				}
				retryAttempt = 0;
				setConnectionState({
					kind: "online",
					revision: nextRev,
					lastSyncedAt: new Date().toISOString(),
				});
				if ((revChanged || wasDisconnected) && !silentRefreshInFlightRef.current) {
					silentRefreshInFlightRef.current = true;
					void loadTabResources(activeTabRef.current, false, { silent: true }).finally(() => {
						silentRefreshInFlightRef.current = false;
					});
				}
				scheduleNext(pollAlertsMs);
			} catch (err) {
				if (disposed) return;
				if (err instanceof DaemonOfflineError) {
					retryAttempt += 1;
					const delay =
						RECONNECT_BACKOFF_MS[Math.min(retryAttempt - 1, RECONNECT_BACKOFF_MS.length - 1)]!;
					setConnectionState({
						kind: "reconnecting",
						attempt: retryAttempt,
						nextRetryMs: delay,
						reason: err.message,
					});
					scheduleNext(delay);
				} else {
					scheduleNext(pollAlertsMs);
				}
			}
		};

		const onVisibilityChange = (): void => {
			if (document.hidden) {
				clearTimer();
			} else {
				retryAttempt = 0;
				void probeOnce();
			}
		};

		const onFocusOrOnline = (): void => {
			retryAttempt = 0;
			void probeOnce();
		};

		const onOffline = (): void => {
			clearTimer();
			setConnectionState({ kind: "offline", reason: "Browser offline." });
		};

		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", onVisibilityChange);
		}
		if (typeof window !== "undefined") {
			window.addEventListener("focus", onFocusOrOnline);
			window.addEventListener("online", onFocusOrOnline);
			window.addEventListener("offline", onOffline);
		}

		scheduleNext(pollAlertsMs);

		return () => {
			disposed = true;
			clearTimer();
			if (typeof document !== "undefined") {
				document.removeEventListener("visibilitychange", onVisibilityChange);
			}
			if (typeof window !== "undefined") {
				window.removeEventListener("focus", onFocusOrOnline);
				window.removeEventListener("online", onFocusOrOnline);
				window.removeEventListener("offline", onOffline);
			}
		};
	}, [api, pollAlertsMs, loadTabResources]);

	const switchTab = useCallback(
		(tab: WorkspaceTab): void => {
			setActiveTab(tab);
			void loadTabResources(tab, true);
		},
		[loadTabResources],
	);

	useLayoutEffect(() => {
		if (!keyboardShortcutsEnabled) {
			return;
		}
		const onKeyDown = (e: KeyboardEvent): void => {
			const hasModal =
				createModalOpenRef.current ||
				selectedTaskIdRef.current !== null ||
				selectedProjectIdRef.current !== null ||
				selectedRecurrenceIdRef.current !== null;
			const action = resolveGlobalShortcut(
				{
					key: e.key,
					ctrlKey: e.ctrlKey,
					metaKey: e.metaKey,
					altKey: e.altKey,
					shiftKey: e.shiftKey,
					target: e.target,
				},
				hasModal,
			);
			if (action === null) {
				return;
			}
			e.preventDefault();
			switch (action.kind) {
				case "close_modal":
					if (createModalOpenRef.current) {
						setCreateModalOpen(false);
					} else if (selectedTaskIdRef.current !== null) {
						closeTask();
					} else if (selectedProjectIdRef.current !== null) {
						closeProject();
					} else if (selectedRecurrenceIdRef.current !== null) {
						closeRecurrence();
					}
					break;
				case "switch_tab":
					switchTab(action.tab);
					break;
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [keyboardShortcutsEnabled, switchTab, closeTask, closeProject, closeRecurrence]);

	const runMutation = useCallback(
		async <T,>(fn: () => Promise<T>, options?: MutationOptions): Promise<T> => {
			try {
				const out = await fn();
				if (!options?.skipRefresh) {
					await loadTabResources(activeTab, true);
				}
				return out;
			} catch (err) {
				if (err instanceof DaemonOfflineError) {
					setConnectionState({
						kind: "reconnecting",
						attempt: 1,
						nextRetryMs: RECONNECT_BACKOFF_MS[0],
						reason: err.message,
					});
				} else if (err instanceof TaskConflictError) {
					setConflictBanner(err.conflict);
					await loadTabResources("review", true);
				}
				throw err;
			}
		},
		[activeTab, loadTabResources],
	);

	const handleRemoveFromToday = useCallback(
		async (taskId: TaskId, expectedVersion: number, currentStatus?: TaskStatus): Promise<void> => {
			const existingTask = snapshot?.tasks.find((item) => item.id === taskId);
			const isInProgress =
				currentStatus === "InProgress" || existingTask?.lifecycle.status === "InProgress";
			await runMutation(async () => {
				let freshVersion = expectedVersion;
				if (isInProgress) {
					const res = await api.transitionTask(taskId, {
						targetStatus: "Active",
						expectedVersion,
					});
					if (res.status === "applied") {
						freshVersion = res.task.version;
					}
				}
				await api.updateTask(taskId, {
					committedForDate: null,
					expectedVersion: freshVersion,
				});
			});
		},
		[api, runMutation, snapshot],
	);

	const handleTogglePriority = useCallback(
		async (task: Task): Promise<void> => {
			const nextPriority = task.priority === "P1" ? "P2" : "P1";
			await runMutation(() =>
				api.updateTask(task.id, {
					priority: nextPriority,
					expectedVersion: task.version,
				}),
			);
		},
		[api, runMutation],
	);

	const handleToggleRecurrencePriority = useCallback(
		async (rule: RecurrenceRule): Promise<void> => {
			const nextPriority = rule.priority === "P1" ? "P2" : "P1";
			await runMutation(() =>
				api.updateRecurrence(rule.id, {
					priority: nextPriority,
					expectedVersion: rule.version,
				}),
			);
		},
		[api, runMutation],
	);

	const handleAddToToday = useCallback(
		async (taskId: TaskId, expectedVersion: number, activateIfWaiting = false): Promise<void> => {
			await runMutation(async () => {
				let targetVersion = expectedVersion;
				if (activateIfWaiting) {
					const res = await api.transitionTask(taskId, {
						targetStatus: "Active",
						expectedVersion,
					});
					if (res.status === "applied") {
						targetVersion = res.task.version;
					}
				}
				await api.commitForToday(taskId, { expectedVersion: targetVersion });
			});
		},
		[api, runMutation],
	);

	const handleReviewAddToToday = useCallback(
		async (task: Task): Promise<void> => {
			await runMutation(async () => {
				let targetVersion = task.version;
				if (
					task.lifecycle.status === "Inbox" ||
					task.lifecycle.status === "Waiting" ||
					task.lifecycle.status === "Someday"
				) {
					const res = await api.transitionTask(task.id, {
						targetStatus: "Active",
						expectedVersion: task.version,
					});
					if (res.status === "applied") {
						targetVersion = res.task.version;
					}
				}
				await api.commitForToday(task.id, { expectedVersion: targetVersion });
			});
		},
		[api, runMutation],
	);

	const handleCompleteTask = useCallback(
		async (task: Task): Promise<void> => {
			await runMutation(async () => {
				let targetVersion = task.version;
				if (task.lifecycle.status === "Inbox" || task.lifecycle.status === "Someday") {
					const res = await api.transitionTask(task.id, {
						targetStatus: "Active",
						expectedVersion: task.version,
					});
					if (res.status === "applied") {
						targetVersion = res.task.version;
					}
				}
				await api.transitionTask(task.id, {
					targetStatus: "Done",
					expectedVersion: targetVersion,
				});
			});
		},
		[api, runMutation],
	);

	const handleCompleteProject = useCallback(
		async (project: Project): Promise<void> => {
			await runMutation(() =>
				api.transitionProject(project.id, {
					targetStatus: "Completed",
					expectedVersion: project.version,
					childDisposition: "complete_remaining",
					recurrenceDisposition: "end_series",
				}),
			);
		},
		[api, runMutation],
	);

	const handleSoftDeleteTaskEntity = useCallback(
		async (task: Task): Promise<void> => {
			await runMutation(() =>
				api.softDeleteTask(task.id, {
					expectedVersion: task.version,
					...(isRecurringSeriesEndingCheckNeeded(task) ? { seriesAction: "end_series" as const } : {}),
				}),
			);
		},
		[api, runMutation],
	);

	const handleReviewMoveToInactive = useCallback(
		async (task: Task): Promise<void> => {
			await runMutation(async () => {
				let targetVersion = task.version;
				if (task.lifecycle.status === "InProgress") {
					const res = await api.transitionTask(task.id, {
						targetStatus: "Active",
						expectedVersion: task.version,
					});
					if (res.status === "applied") {
						targetVersion = res.task.version;
					}
				}
				await api.transitionTask(task.id, {
					targetStatus: "Someday",
					expectedVersion: targetVersion,
				});
			});
		},
		[api, runMutation],
	);

	const handleCreateProjectTask = useCallback(
		async (projectId: ProjectId, title: string): Promise<void> => {
			await runMutation(async () => {
				const captured = await api.captureTask({ title, projectId });
				await api.triageTask(captured.task.id, {
					targetStatus: "Active",
					expectedVersion: captured.task.version,
				});
			});
		},
		[api, runMutation],
	);

	const handleCaptureClarifiedTask = useCallback(
		async (payload: CaptureClarifiedTaskPayload): Promise<void> => {
			await runMutation(async () => {
				const captured = await api.captureTask(payload.capture);
				if (payload.targetStatus !== "Inbox") {
					await api.triageTask(captured.task.id, {
						expectedVersion: captured.task.version,
						targetStatus: payload.targetStatus,
						...(payload.targetStatus === "Waiting"
							? {
									waitingOn: DEFAULT_WAITING_ON,
									followUpAt: payload.followUpAt ?? null,
								}
							: {}),
					});
				}
			});
		},
		[api, runMutation],
	);

	const handleQuickAddToToday = useCallback(
		async (title: string, areaId: AreaId): Promise<void> => {
			await runMutation(async () => {
				const captured = await api.captureTask({ title, areaId, alertLevel: "Silent" });
				const triaged = await api.triageTask(captured.task.id, {
					targetStatus: "Active",
					expectedVersion: captured.task.version,
				});
				const nextVersion =
					triaged.status === "applied" ? triaged.task.version : captured.task.version + 1;
				await api.commitForToday(captured.task.id, { expectedVersion: nextVersion });
			});
		},
		[api, runMutation],
	);

	const activeAlerts = useMemo(
		() => buildActiveAlertEntries(alerts, snapshot),
		[alerts, snapshot],
	);

	const inboxCount = useMemo(() => {
		if (snapshot === null) return 0;
		let count = 0;
		for (const tItem of snapshot.tasks) {
			if (tItem.deletedAt === null && tItem.conflictOf === null && tItem.lifecycle.status === "Inbox") {
				count += 1;
			}
		}
		return count;
	}, [snapshot]);

	const conflictCount = useMemo(() => {
		if (snapshot === null) return 0;
		let count = 0;
		for (const tItem of snapshot.tasks) {
			if (tItem.deletedAt === null && tItem.conflictOf !== null) {
				count += 1;
			}
		}
		return count;
	}, [snapshot]);

	const selectedTask = useMemo(() => {
		if (taskSelection === null || snapshot === null) {
			return null;
		}
		return (
			snapshot.tasks.find((item) => item.id === taskSelection.id && item.deletedAt === null) ?? null
		);
	}, [taskSelection, snapshot]);

	const selectedProject = useMemo(() => {
		if (projectSelection === null || snapshot === null) {
			return null;
		}
		return (
			snapshot.projects.find((item) => item.id === projectSelection.id && item.deletedAt === null) ??
			null
		);
	}, [projectSelection, snapshot]);

	const selectedRecurrence = useMemo(() => {
		if (recurrenceSelection === null || snapshot === null) {
			return null;
		}
		return (
			snapshot.recurrenceRules.find(
				(item) => item.id === recurrenceSelection.id && item.deletedAt === null,
			) ?? null
		);
	}, [recurrenceSelection, snapshot]);

	const handleAckAlert = useCallback(
		async (entry: ActiveAlertEntry): Promise<void> => {
			await runMutation(() =>
				api.ackAlert({
					taskId: entry.taskId,
					triggerKind: entry.triggerKind,
					alertEpoch: entry.alertEpoch,
					anchorKey: entry.anchorKey,
				}),
			);
		},
		[api, runMutation],
	);

	const handleSnoozeAlert = useCallback(
		async (entry: ActiveAlertEntry): Promise<void> => {
			const baseMs = alerts !== null ? Date.parse(alerts.nowUtc) : Date.now();
			const snoozedUntil = msToIsoUtc(baseMs + 15 * 60_000);
			await runMutation(() =>
				api.snoozeAlert({
					taskId: entry.taskId,
					triggerKind: entry.triggerKind,
					alertEpoch: entry.alertEpoch,
					anchorKey: entry.anchorKey,
					snoozedUntil,
				}),
			);
		},
		[alerts, api, runMutation],
	);

	const isTabReady =
		!loadingTab &&
		snapshot !== null &&
		(activeTab !== "today" || todayWindow !== null) &&
		(activeTab !== "lookahead" || lookaheadWindow !== null) &&
		(activeTab !== "review" || reviewWindow !== null);

	const retryNow = useCallback((): void => {
		void loadTabResources(activeTabRef.current, true);
	}, [loadTabResources]);

	const offlineMessage = connectionState.kind === "online" ? null : connectionState.reason;

	return {
		api,
		theme,
		setTheme,
		activeTab,
		switchTab,
		createModalOpen,
		setCreateModalOpen,
		selectedTask,
		selectedTaskSessionId: taskSelection?.sessionId ?? 0,
		openTask,
		closeTask,
		selectedProject,
		selectedProjectSessionId: projectSelection?.sessionId ?? 0,
		openProject,
		closeProject,
		selectedRecurrence,
		selectedRecurrenceSessionId: recurrenceSelection?.sessionId ?? 0,
		openRecurrence,
		closeRecurrence,
		health,
		snapshot,
		todayWindow,
		lookaheadWindow,
		reviewWindow,
		alerts,
		activeAlerts,
		inboxCount,
		conflictCount,
		loadingTab,
		isTabReady,
		connectionState,
		offlineMessage,
		retryNow,
		conflictBanner,
		setConflictBanner,
		clock,
		loadTabResources,
		runMutation,
		handleRemoveFromToday,
		handleTogglePriority,
		handleToggleRecurrencePriority,
		handleAddToToday,
		handleReviewAddToToday,
		handleCompleteTask,
		handleCompleteProject,
		handleSoftDeleteTaskEntity,
		handleReviewMoveToInactive,
		handleCreateProjectTask,
		handleCaptureClarifiedTask,
		handleQuickAddToToday,
		handleAckAlert,
		handleSnoozeAlert,
		captureTask: (payload: CaptureTaskPayload) =>
			runMutation(() => api.captureTask(payload)).then(() => undefined),
		triageTask: (taskId: TaskId, payload: TriageTaskPayload) =>
			runMutation(() => api.triageTask(taskId, payload)).then(() => undefined),
		transitionTask: (taskId: TaskId, payload: TransitionTaskPayload) =>
			runMutation(() => api.transitionTask(taskId, payload)).then(() => undefined),
		transitionTaskForEditor: (
			taskId: TaskId,
			payload: TransitionTaskPayload,
			options?: MutationOptions,
		) =>
			runMutation(async () => {
				const res = await api.transitionTask(taskId, payload);
				return res.status === "applied" ? res.task : undefined;
			}, options),
		updateTask: (taskId: TaskId, payload: TriageTaskPayload, options?: MutationOptions) =>
			runMutation(async () => {
				const res = await api.updateTask(taskId, payload);
				return res.status === "applied" ? res.task : undefined;
			}, options),
		softDeleteTaskById: (
			taskId: TaskId,
			payload: { readonly expectedVersion?: number; readonly seriesAction?: SeriesEndAction },
		) => runMutation(() => api.softDeleteTask(taskId, payload)).then(() => undefined),
		batchOverdueTriage: (items: readonly BatchOverdueTriagePayloadItem[]) =>
			runMutation(() => api.batchOverdueTriage(items)).then(() => undefined),
		resolveConflict: (originalTaskId: TaskId, payload: ResolveConflictPayload) =>
			runMutation(() => api.resolveConflict(originalTaskId, payload)).then(() => undefined),
		restoreTask: (taskId: TaskId, payload: RestoreTaskPayload) =>
			runMutation(() =>
				api.restoreTask(taskId, {
					...(payload.expectedVersion !== undefined ? { expectedVersion: payload.expectedVersion } : {}),
					...(payload.supersedeOpenSuccessor ? { supersedeOpenSuccessor: true } : {}),
				}),
			).then(() => undefined),
		restoreProject: (projectId: ProjectId, expectedVersion?: number) =>
			runMutation(() => api.restoreProject(projectId, expectedVersion)).then(() => undefined),
		restoreRecurrence: (ruleId: RecurrenceRuleId, expectedVersion?: number) =>
			runMutation(() => api.restoreRecurrence(ruleId, expectedVersion)).then(() => undefined),
		hardDeleteTask: (taskId: TaskId, expectedVersion?: number) =>
			runMutation(() => api.hardDeleteTask(taskId, expectedVersion)).then(() => undefined),
		hardDeleteProject: (projectId: ProjectId, expectedVersion?: number) =>
			runMutation(() => api.hardDeleteProject(projectId, expectedVersion)).then(() => undefined),
		hardDeleteRecurrence: (ruleId: RecurrenceRuleId, expectedVersion?: number) =>
			runMutation(() => api.hardDeleteRecurrence(ruleId, expectedVersion)).then(() => undefined),
		createProject: (payload: CreateProjectPayload) =>
			runMutation(() => api.createProject(payload)).then(() => undefined),
		updateProject: (projectId: ProjectId, payload: UpdateProjectPayload, options?: MutationOptions) =>
			runMutation(() => api.updateProject(projectId, payload).then((res) => res.project), options),
		transitionProject: (
			projectId: ProjectId,
			payload: TransitionProjectPayload,
			options?: MutationOptions,
		) =>
			runMutation(
				() => api.transitionProject(projectId, payload).then((res) => res.project),
				options,
			),
		softDeleteProject: (projectId: ProjectId, payload?: SoftDeleteProjectPayload) =>
			runMutation(() => api.softDeleteProject(projectId, payload)).then(() => undefined),
		createRecurrence: (payload: CreateRecurrencePayload) =>
			runMutation(() => api.createRecurrence(payload).then((res) => res.rule)),
		updateRecurrence: (ruleId: RecurrenceRuleId, payload: UpdateRecurrencePayload) =>
			runMutation(() => api.updateRecurrence(ruleId, payload).then((res) => res.rule)),
		updateRecurrenceVoid: (ruleId: RecurrenceRuleId, payload: UpdateRecurrencePayload) =>
			runMutation(() => api.updateRecurrence(ruleId, payload)).then(() => undefined),
		softDeleteRecurrence: (ruleId: RecurrenceRuleId, expectedVersion?: number) =>
			runMutation(() => api.softDeleteRecurrence(ruleId, expectedVersion)).then(() => undefined),
		updateSettings: (payload: UpdateSettingsPayload) =>
			runMutation(() => api.updateSettings(payload)).then(() => undefined),
		exportData: () => api.exportData(),
		importData: async (jsonl: string) => {
			const res = await api.importData(jsonl);
			await loadTabResources(activeTab, true);
			return res;
		},
	};
}

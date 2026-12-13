import {
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	createClockContext,
	msToIsoUtc,
	parseIanaTimeZone,
	parseIsoUtc,
	type AreaId,
	type ClockContext,
	type DomainSnapshot,
	type IsoUtc,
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
import { buildActiveAlertEntries, type ActiveAlertEntry } from "./alerts-view.js";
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
} from "./api.js";
import { DEFAULT_AREA_ID, DEFAULT_WAITING_ON, ensureFixedAreas } from "./areas.js";
import { CreateModal } from "./components/CreateModal.js";
import { InboxView, type CaptureClarifiedTaskPayload } from "./components/InboxView.js";
import { LookaheadView } from "./components/LookaheadView.js";
import { ProjectEditor } from "./components/ProjectEditor.js";
import { ProjectsDagView } from "./components/ProjectsDagView.js";
import { RecurrenceEditor } from "./components/RecurrenceEditor.js";
import { ReviewView } from "./components/ReviewView.js";
import { SettingsView, type AppTheme } from "./components/SettingsView.js";
import { TaskEditor } from "./components/TaskEditor.js";
import { TodayView } from "./components/TodayView.js";
import { UiBadge } from "./components/UiBadge.js";
import { I18nProvider, formatAlertLevelLabel, useHasI18nProvider, useI18n } from "./i18n.js";
import { resolveGlobalShortcut, WORKSPACE_TABS, type WorkspaceTab } from "./keyboard.js";
import { UiConfigProvider, useHasUiConfigProvider } from "./ui-config.js";
import { isRecurringSeriesEndingCheckNeeded } from "./validation.js";

const ENABLE_DEV_UI_CALIBRATOR =
	import.meta.env.DEV && import.meta.env.VITE_ENABLE_UI_CALIBRATOR === "true";

const DevUiCalibratorLazy = ENABLE_DEV_UI_CALIBRATOR
	? lazy(() =>
			import("./components/DevUiCalibrator.js").then((m) => ({
				default: m.DevUiCalibrator,
			})),
		)
	: null;

export interface AppProps {
	readonly api?: GtdApiClient | undefined;
	readonly initialTab?: WorkspaceTab | undefined;
	readonly pollAlertsMs?: number | undefined;
}

function buildFallbackClock(): ClockContext {
	const isoRes = parseIsoUtc(new Date().toISOString());
	const tzRes = parseIanaTimeZone("UTC");
	if (!isoRes.ok || !tzRes.ok) {
		throw new Error("Failed to construct fallback clock.");
	}
	return createClockContext(isoRes.value, tzRes.value);
}

export function App(props: AppProps) {
	const hasProvider = useHasI18nProvider();
	const hasUiConfig = useHasUiConfigProvider();
	let content = <AppShell {...props} />;
	if (!hasUiConfig) {
		content = <UiConfigProvider>{content}</UiConfigProvider>;
	}
	if (!hasProvider) {
		content = <I18nProvider>{content}</I18nProvider>;
	}
	return content;
}

const THEME_STORAGE_KEY = "gtd.theme";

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

function AppShell({ api: apiProp, initialTab = "today", pollAlertsMs = 2000 }: AppProps) {
	const api = useMemo(() => apiProp ?? createGtdApiClient(), [apiProp]);
	const { lang, setLang, t } = useI18n();

	const [theme, setTheme] = useState<AppTheme>(readStoredTheme);
	const [activeTab, setActiveTab] = useState<WorkspaceTab>(initialTab);
	const [createModalOpen, setCreateModalOpen] = useState(false);
	const [selectedTaskId, setSelectedTaskId] = useState<TaskId | null>(null);
	const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(null);
	const [selectedRecurrenceId, setSelectedRecurrenceId] = useState<RecurrenceRuleId | null>(null);
	const createModalOpenRef = useRef(createModalOpen);
	createModalOpenRef.current = createModalOpen;
	const selectedTaskIdRef = useRef(selectedTaskId);
	selectedTaskIdRef.current = selectedTaskId;
	const selectedProjectIdRef = useRef(selectedProjectId);
	selectedProjectIdRef.current = selectedProjectId;
	const selectedRecurrenceIdRef = useRef(selectedRecurrenceId);
	selectedRecurrenceIdRef.current = selectedRecurrenceId;
	const seededAreasAttemptedRef = useRef(false);

	const [health, setHealth] = useState<DaemonHealthSnapshot | null>(null);
	const [snapshot, setSnapshot] = useState<DomainSnapshot | null>(null);
	const [todayWindow, setTodayWindow] = useState<TodayWindow | null>(null);
	const [lookaheadWindow, setLookaheadWindow] = useState<LookaheadWindow | null>(null);
	const [reviewWindow, setReviewWindow] = useState<ReviewWindow | null>(null);
	const [alerts, setAlerts] = useState<AlertsOverview | null>(null);

	const [loadingTab, setLoadingTab] = useState(true);
	const [offlineMessage, setOfflineMessage] = useState<string | null>(null);
	const [conflictBanner, setConflictBanner] = useState<TaskConflictPayload | null>(null);

	const clock = useMemo<ClockContext>(() => {
		if (health !== null) {
			return createClockContext(health.nowUtc, health.timeZone);
		}
		return buildFallbackClock();
	}, [health]);

	useEffect(() => {
		document.documentElement.dataset.theme = theme;
		try {
			if (typeof localStorage !== "undefined") {
				localStorage.setItem(THEME_STORAGE_KEY, theme);
			}
		} catch {
			// Ignore restricted storage environments.
		}
	}, [theme]);

	const loadTabResources = useCallback(
		async (tab: WorkspaceTab, includeHealthAndAlerts: boolean): Promise<void> => {
			setLoadingTab(true);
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
				setOfflineMessage(null);
			} catch (err) {
				if (err instanceof DaemonOfflineError) {
					setOfflineMessage(err.message);
				} else {
					throw err;
				}
			} finally {
				setLoadingTab(false);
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
		const timer = setInterval(() => {
			void api
				.getAlerts()
				.then((nextAlerts) => {
					setAlerts(nextAlerts);
					setOfflineMessage(null);
				})
				.catch((err) => {
					if (err instanceof DaemonOfflineError) {
						setOfflineMessage(err.message);
					}
				});
		}, pollAlertsMs);
		return () => clearInterval(timer);
	}, [api, pollAlertsMs]);

	const switchTab = useCallback(
		(tab: WorkspaceTab): void => {
			setActiveTab(tab);
			void loadTabResources(tab, true);
		},
		[loadTabResources],
	);

	useLayoutEffect(() => {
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
						setSelectedTaskId(null);
					} else if (selectedProjectIdRef.current !== null) {
						setSelectedProjectId(null);
					} else if (selectedRecurrenceIdRef.current !== null) {
						setSelectedRecurrenceId(null);
					}
					break;
				case "switch_tab":
					switchTab(action.tab);
					break;
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [switchTab]);

	const runMutation = useCallback(
		async <T,>(fn: () => Promise<T>, options?: { readonly skipRefresh?: boolean }): Promise<T> => {
			try {
				const out = await fn();
				if (!options?.skipRefresh) {
					await loadTabResources(activeTab, true);
				}
				return out;
			} catch (err) {
				if (err instanceof DaemonOfflineError) {
					setOfflineMessage(err.message);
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
		if (selectedTaskId === null || snapshot === null) {
			return null;
		}
		return snapshot.tasks.find((item) => item.id === selectedTaskId && item.deletedAt === null) ?? null;
	}, [selectedTaskId, snapshot]);

	const selectedProject = useMemo(() => {
		if (selectedProjectId === null || snapshot === null) {
			return null;
		}
		return (
			snapshot.projects.find((item) => item.id === selectedProjectId && item.deletedAt === null) ?? null
		);
	}, [selectedProjectId, snapshot]);

	const selectedRecurrence = useMemo(() => {
		if (selectedRecurrenceId === null || snapshot === null) {
			return null;
		}
		return (
			snapshot.recurrenceRules.find(
				(item) => item.id === selectedRecurrenceId && item.deletedAt === null,
			) ?? null
		);
	}, [selectedRecurrenceId, snapshot]);

	async function handleAckAlert(entry: ActiveAlertEntry): Promise<void> {
		await runMutation(() =>
			api.ackAlert({
				taskId: entry.taskId,
				triggerKind: entry.triggerKind,
				alertEpoch: entry.alertEpoch,
				anchorKey: entry.anchorKey,
			}),
		);
	}

	async function handleSnoozeAlert(entry: ActiveAlertEntry): Promise<void> {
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
	}

	const isTabReady =
		!loadingTab &&
		snapshot !== null &&
		(activeTab !== "today" || todayWindow !== null) &&
		(activeTab !== "lookahead" || lookaheadWindow !== null) &&
		(activeTab !== "review" || reviewWindow !== null);

	const sidebarTabs = useMemo(
		() => WORKSPACE_TABS.filter((tab) => tab.id !== "settings"),
		[],
	);

	return (
		<div className="app-shell">
			<aside className="app-sidebar" data-testid="app-sidebar">
				<div className="sidebar-top">
					<div className="sidebar-brand-row">
						<div className="brand-cluster">
							<span
								className="brand-mark"
								data-i18n-key={import.meta.env.DEV ? "common.gtdMark" : undefined}
							>
								{t.common.gtdMark}
							</span>
							<strong
								className="sidebar-workspace-label"
								data-i18n-key={import.meta.env.DEV ? "common.workspaceLabel" : undefined}
							>
								{t.common.workspaceLabel}
							</strong>
						</div>
						<button
							type="button"
							className="btn btn-primary btn-sm"
							data-testid="sidebar-create-btn"
							data-i18n-key={import.meta.env.DEV ? "createModal.openBtn" : undefined}
							onClick={() => setCreateModalOpen(true)}
						>
							+ {t.createModal.openBtn}
						</button>
					</div>

					<nav className="sidebar-nav" aria-label={t.header.navAriaLabel}>
						{sidebarTabs.map((tab) => {
							const isActive = activeTab === tab.id;
							let badgeCount: number | null = null;
							if (tab.id === "inbox" && inboxCount > 0) badgeCount = inboxCount;
							if (tab.id === "review" && conflictCount > 0) badgeCount = conflictCount;

							return (
								<button
									key={tab.id}
									type="button"
									data-testid={`tab-${tab.id}`}
									data-i18n-key={import.meta.env.DEV ? `tabs.${tab.id}` : undefined}
									className={`sidebar-item ${isActive ? "sidebar-item-active" : ""}`}
									aria-current={isActive ? "page" : undefined}
									onClick={() => switchTab(tab.id)}
								>
									<span>{t.tabs[tab.id]}</span>
									{badgeCount !== null ? (
										<UiBadge
											category={tab.id === "review" ? "conflict" : "count"}
											className={`badge ${tab.id === "review" ? "badge-danger" : "badge-neutral"}`}
										>
											{badgeCount}
										</UiBadge>
									) : null}
								</button>
							);
						})}
					</nav>
				</div>

				<div className="sidebar-footer">
					<div className="sidebar-footer-row">
						<div className="chip-group sidebar-lang-group" role="group" aria-label={t.header.langSwitchAria}>
							<button
								type="button"
								data-testid="header-lang-zh"
								data-i18n-key={import.meta.env.DEV ? "header.langZh" : undefined}
								className={`chip ${lang === "zh" ? "chip-active" : ""}`}
								onClick={() => setLang("zh")}
							>
								{t.header.langZh}
							</button>
							<button
								type="button"
								data-testid="header-lang-en"
								data-i18n-key={import.meta.env.DEV ? "header.langEn" : undefined}
								className={`chip ${lang === "en" ? "chip-active" : ""}`}
								onClick={() => setLang("en")}
							>
								{t.header.langEn}
							</button>
						</div>

						<button
							type="button"
							data-testid="tab-settings"
							aria-label={t.tabs.settings}
							title={t.tabs.settings}
							aria-current={activeTab === "settings" ? "page" : undefined}
							className={`sidebar-gear-btn ${activeTab === "settings" ? "sidebar-gear-btn-active" : ""}`}
							onClick={() => switchTab("settings")}
						>
							⚙
						</button>
					</div>
				</div>
			</aside>

			<div className="app-content">
				{/* Global Daemon Offline / Conflict Banners / Active Alerts Strip */}
				<div className="alerts-strip">
				{offlineMessage !== null ? (
					<div className="alert-banner alert-banner-critical" role="alert" data-testid="daemon-offline-banner">
						<div>
							<strong>{t.alerts.daemonOfflineTitle}</strong> — {offlineMessage}
						</div>
						<button
							type="button"
							className="btn btn-ghost btn-sm"
							data-i18n-key={import.meta.env.DEV ? "alerts.retry" : undefined}
							onClick={() => void loadTabResources(activeTab, true)}
						>
							{t.alerts.retry}
						</button>
					</div>
				) : null}

				{conflictBanner !== null ? (
					<div className="alert-banner alert-banner-critical" role="alert" data-testid="conflict-recorded-banner">
						<div>
							<strong data-i18n-key={import.meta.env.DEV ? "alerts.conflictTitle" : undefined}>
								{t.alerts.conflictTitle}
							</strong>{" "}
							{t.alerts.conflictDetail(
								conflictBanner.originalTask.title,
								conflictBanner.expectedVersion,
								conflictBanner.originalVersion,
							)}
						</div>
						<div className="btn-row">
							<button
								type="button"
								className="btn btn-primary btn-sm"
								data-i18n-key={import.meta.env.DEV ? "alerts.resolveInReview" : undefined}
								onClick={() => {
									setConflictBanner(null);
									switchTab("review");
								}}
							>
								{t.alerts.resolveInReview}
							</button>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								data-i18n-key={import.meta.env.DEV ? "alerts.dismiss" : undefined}
								onClick={() => setConflictBanner(null)}
							>
								{t.alerts.dismiss}
							</button>
						</div>
					</div>
				) : null}

				{activeAlerts.length > 0 ? (
					<div className="stack-md" data-testid="active-alerts-strip">
						{activeAlerts.map((alert) => (
							<div
								key={alert.key}
								data-testid={`active-alert-${alert.taskId}`}
								className={`alert-banner ${
									alert.level === "Critical" ? "alert-banner-critical" : "alert-banner-nudge"
								}`}
								role="alert"
							>
								<div className="task-title-line">
									<UiBadge
										category="warning"
										i18nKey={`alertLevel.${alert.level}`}
										className={`badge ${
											alert.level === "Critical" ? "badge-alert-critical" : "badge-alert-nudge"
										}`}
									>
										{formatAlertLevelLabel(alert.level, lang)}
									</UiBadge>
									<UiBadge
										category="warning"
										i18nKey={`alerts.triggerKinds.${alert.triggerKind}`}
										className="badge badge-neutral"
									>
										{t.alerts.triggerKinds[alert.triggerKind]}
									</UiBadge>
									<strong>{alert.taskTitle}</strong>
								</div>
								<div className="btn-row">
									<button
										type="button"
										className="btn btn-primary btn-sm"
										data-testid={`ack-alert-${alert.taskId}`}
										data-i18n-key={import.meta.env.DEV ? "alerts.ack" : undefined}
										onClick={() => void handleAckAlert(alert)}
									>
										{t.alerts.ack}
									</button>
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										data-i18n-key={import.meta.env.DEV ? "alerts.snooze15m" : undefined}
										onClick={() => void handleSnoozeAlert(alert)}
									>
										{t.alerts.snooze15m}
									</button>
								</div>
							</div>
						))}
					</div>
				) : null}
			</div>

			<main
				className="app-main"
				data-active-tab={activeTab}
				data-loading={loadingTab ? "true" : "false"}
				data-ready={isTabReady ? activeTab : ""}
			>
				{snapshot === null ? (
					<div className="panel">
						<p className="empty-state">
							{offlineMessage !== null ? t.common.waitingForDaemon : t.common.loadingWorkspace}
						</p>
					</div>
				) : activeTab === "inbox" ? (
					<InboxView
						tasks={snapshot.tasks}
						projects={snapshot.projects}
						areas={snapshot.areas}
						clock={clock}
						defaultAlertLevel={snapshot.settings.defaultAlertLevel}
						lookaheadHorizonDays={snapshot.settings.lookaheadHorizonDays}
						onCaptureTask={(payload: CaptureTaskPayload) =>
							runMutation(() => api.captureTask(payload)).then(() => undefined)
						}
						onCaptureClarifiedTask={handleCaptureClarifiedTask}
						onTriageTask={(taskId: TaskId, payload: TriageTaskPayload) =>
							runMutation(() => api.triageTask(taskId, payload)).then(() => undefined)
						}
						onCompleteTask={handleCompleteTask}
						onAddToToday={handleReviewAddToToday}
						onMoveToInactive={handleReviewMoveToInactive}
						onTransitionTask={(taskId: TaskId, payload: TransitionTaskPayload) =>
							runMutation(() => api.transitionTask(taskId, payload)).then(() => undefined)
						}
						onSoftDeleteTask={handleSoftDeleteTaskEntity}
						onTogglePriority={handleTogglePriority}
						onOpenTask={(taskId) => setSelectedTaskId(taskId)}
					/>
				) : activeTab === "today" && todayWindow !== null ? (
					<TodayView
						today={todayWindow}
						projects={snapshot.projects}
						areas={snapshot.areas}
						clock={clock}
						onQuickAddToToday={handleQuickAddToToday}
						onTransitionTask={(taskId: TaskId, payload: TransitionTaskPayload) =>
							runMutation(() => api.transitionTask(taskId, payload)).then(() => undefined)
						}
						onAddToToday={handleAddToToday}
						onRemoveFromToday={handleRemoveFromToday}
						onMoveToInactive={handleReviewMoveToInactive}
						onSoftDeleteTask={handleSoftDeleteTaskEntity}
						onBatchOverdueTriage={(items: readonly BatchOverdueTriagePayloadItem[]) =>
							runMutation(() => api.batchOverdueTriage(items)).then(() => undefined)
						}
						onTogglePriority={handleTogglePriority}
						onOpenTask={(taskId) => setSelectedTaskId(taskId)}
					/>
				) : activeTab === "lookahead" && lookaheadWindow !== null ? (
					<LookaheadView
						lookahead={lookaheadWindow}
						tasks={snapshot.tasks}
						projects={snapshot.projects}
						clock={clock}
						onAddToToday={handleAddToToday}
						onMoveToInactive={handleReviewMoveToInactive}
						onTransitionTask={(taskId, payload) =>
							runMutation(() => api.transitionTask(taskId, payload)).then(() => undefined)
						}
						onSoftDeleteTask={handleSoftDeleteTaskEntity}
						onCompleteProject={handleCompleteProject}
						onTogglePriority={handleTogglePriority}
						onOpenTask={(taskId) => setSelectedTaskId(taskId)}
						onOpenProject={(projectId) => setSelectedProjectId(projectId)}
					/>
				) : activeTab === "review" && reviewWindow !== null ? (
					<ReviewView
						review={reviewWindow}
						tasks={snapshot.tasks}
						projects={snapshot.projects}
						areas={snapshot.areas}
						clock={clock}
						inProgressAgingDays={snapshot.settings.inProgressAgingDays}
						onTransitionTask={(taskId, payload) =>
							runMutation(() => api.transitionTask(taskId, payload)).then(() => undefined)
						}
						onCompleteTask={handleCompleteTask}
						onCompleteProject={handleCompleteProject}
						onAddToToday={handleReviewAddToToday}
						onMoveToInactive={handleReviewMoveToInactive}
						onSoftDeleteTask={handleSoftDeleteTaskEntity}
						onResolveConflict={(originalTaskId: TaskId, payload: ResolveConflictPayload) =>
							runMutation(() => api.resolveConflict(originalTaskId, payload)).then(() => undefined)
						}
						onTogglePriority={handleTogglePriority}
						onOpenTask={(taskId) => setSelectedTaskId(taskId)}
						onOpenProject={(projectId) => setSelectedProjectId(projectId)}
					/>
				) : activeTab === "projects" ? (
					<ProjectsDagView
						projects={snapshot.projects}
						areas={snapshot.areas}
						tasks={snapshot.tasks}
						recurrenceRules={snapshot.recurrenceRules}
						clock={clock}
						onCreateProjectTask={handleCreateProjectTask}
						onCompleteTask={handleCompleteTask}
						onCompleteProject={handleCompleteProject}
						onAddToToday={handleReviewAddToToday}
						onMoveToInactive={handleReviewMoveToInactive}
						onTransitionTask={(taskId, payload) =>
							runMutation(() => api.transitionTask(taskId, payload)).then(() => undefined)
						}
						onSoftDeleteTask={handleSoftDeleteTaskEntity}
						onRestoreTask={(taskId: TaskId, payload: RestoreTaskPayload) =>
							runMutation(() =>
								api.restoreTask(taskId, {
									...(payload.expectedVersion !== undefined
										? { expectedVersion: payload.expectedVersion }
										: {}),
									...(payload.supersedeOpenSuccessor ? { supersedeOpenSuccessor: true } : {}),
								}),
							).then(() => undefined)
						}
						onRestoreProject={(projectId: ProjectId, expectedVersion?: number) =>
							runMutation(() => api.restoreProject(projectId, expectedVersion)).then(
								() => undefined,
							)
						}
						onRestoreRecurrence={(ruleId: RecurrenceRuleId, expectedVersion?: number) =>
							runMutation(() => api.restoreRecurrence(ruleId, expectedVersion)).then(
								() => undefined,
							)
						}
						onHardDeleteTask={(taskId: TaskId, expectedVersion?: number) =>
							runMutation(() => api.hardDeleteTask(taskId, expectedVersion)).then(() => undefined)
						}
						onHardDeleteProject={(projectId: ProjectId, expectedVersion?: number) =>
							runMutation(() => api.hardDeleteProject(projectId, expectedVersion)).then(
								() => undefined,
							)
						}
						onHardDeleteRecurrence={(ruleId: RecurrenceRuleId, expectedVersion?: number) =>
							runMutation(() => api.hardDeleteRecurrence(ruleId, expectedVersion)).then(
								() => undefined,
							)
						}
						onTogglePriority={handleTogglePriority}
						onToggleRecurrencePriority={handleToggleRecurrencePriority}
						onOpenTask={(taskId) => setSelectedTaskId(taskId)}
						onOpenProject={(projectId) => setSelectedProjectId(projectId)}
						onOpenRecurrence={(ruleId) => setSelectedRecurrenceId(ruleId)}
					/>
				) : activeTab === "settings" ? (
					<SettingsView
						settings={snapshot.settings}
						theme={theme}
						onChangeTheme={setTheme}
						onUpdateSettings={(payload: UpdateSettingsPayload) =>
							runMutation(() => api.updateSettings(payload)).then(() => undefined)
						}
						onExportData={() => api.exportData()}
						onImportData={async (jsonl) => {
							const res = await api.importData(jsonl);
							await loadTabResources(activeTab, true);
							return res;
						}}
					/>
				) : (
					<div className="panel">
						<p className="empty-state">{t.common.loadingTab(t.tabs[activeTab])}</p>
					</div>
				)}
			</main>
			</div>

			<CreateModal
				open={createModalOpen}
				projects={snapshot?.projects ?? []}
				clock={clock}
				defaultAlertLevel={snapshot?.settings.defaultAlertLevel}
				lookaheadHorizonDays={snapshot?.settings.lookaheadHorizonDays}
				idPrefix={activeTab === "inbox" ? "modal-qc" : "inline-qc"}
				onClose={() => setCreateModalOpen(false)}
				onCaptureTask={(payload: CaptureTaskPayload) =>
					runMutation(() => api.captureTask(payload)).then(() => undefined)
				}
				onCaptureClarifiedTask={handleCaptureClarifiedTask}
				onCreateProject={(payload: CreateProjectPayload) =>
					runMutation(() => api.createProject(payload)).then(() => undefined)
				}
				onCreateRecurrence={(payload: CreateRecurrencePayload) =>
					runMutation(() => api.createRecurrence(payload).then((res) => res.rule))
				}
				onUpdateRecurrence={(ruleId: RecurrenceRuleId, payload: UpdateRecurrencePayload) =>
					runMutation(() => api.updateRecurrence(ruleId, payload).then((res) => res.rule))
				}
			/>

			<TaskEditor
				task={selectedTask}
				tasks={snapshot?.tasks ?? []}
				projects={snapshot?.projects ?? []}
				clock={clock}
				onClose={() => setSelectedTaskId(null)}
				onUpdateTask={(taskId: TaskId, payload: TriageTaskPayload, options) =>
					runMutation(async () => {
						const res = await api.updateTask(taskId, payload);
						return res.status === "applied" ? res.task : undefined;
					}, options)
				}
				onTransitionTask={(taskId: TaskId, payload: TransitionTaskPayload, options) =>
					runMutation(async () => {
						const res = await api.transitionTask(taskId, payload);
						return res.status === "applied" ? res.task : undefined;
					}, options)
				}
				onSoftDeleteTask={(
					taskId: TaskId,
					payload: { readonly expectedVersion?: number; readonly seriesAction?: SeriesEndAction },
				) => runMutation(() => api.softDeleteTask(taskId, payload)).then(() => undefined)}
				onRefresh={() => loadTabResources(activeTab, true)}
			/>

			<ProjectEditor
				project={selectedProject}
				tasks={snapshot?.tasks ?? []}
				recurrenceRules={snapshot?.recurrenceRules ?? []}
				clock={clock}
				onClose={() => setSelectedProjectId(null)}
				onUpdateProject={(projectId: ProjectId, payload: UpdateProjectPayload, options) =>
					runMutation(() => api.updateProject(projectId, payload).then((res) => res.project), options)
				}
				onTransitionProject={(projectId: ProjectId, payload: TransitionProjectPayload, options) =>
					runMutation(
						() => api.transitionProject(projectId, payload).then((res) => res.project),
						options,
					)
				}
				onSoftDeleteProject={(projectId: ProjectId, payload?: SoftDeleteProjectPayload) =>
					runMutation(() => api.softDeleteProject(projectId, payload)).then(() => undefined)
				}
				onRefresh={() => loadTabResources(activeTab, true)}
			/>

			<RecurrenceEditor
				rule={selectedRecurrence}
				projects={snapshot?.projects ?? []}
				clock={clock}
				onClose={() => setSelectedRecurrenceId(null)}
				onUpdateRecurrence={(ruleId: RecurrenceRuleId, payload: UpdateRecurrencePayload) =>
					runMutation(() => api.updateRecurrence(ruleId, payload)).then(() => undefined)
				}
				onSoftDeleteRecurrence={(ruleId: RecurrenceRuleId, expectedVersion?: number) =>
					runMutation(() => api.softDeleteRecurrence(ruleId, expectedVersion)).then(() => undefined)
				}
			/>

			{ENABLE_DEV_UI_CALIBRATOR && DevUiCalibratorLazy !== null ? (
				<Suspense fallback={null}>
					<DevUiCalibratorLazy />
				</Suspense>
			) : null}
		</div>
	);
}

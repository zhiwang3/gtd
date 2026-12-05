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
	type PlainDate,
	type ProjectId,
	type ReviewWindow,
	type TaskId,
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
	type TaskConflictPayload,
	type TransitionProjectPayload,
	type TransitionTaskPayload,
	type TriageTaskPayload,
	type UpdateSettingsPayload,
} from "./api.js";
import { InboxView } from "./components/InboxView.js";
import { LookaheadView } from "./components/LookaheadView.js";
import { ProjectsDagView } from "./components/ProjectsDagView.js";
import { QuickCaptureModal } from "./components/QuickCaptureModal.js";
import { ReviewView } from "./components/ReviewView.js";
import { SettingsView } from "./components/SettingsView.js";
import { TodayView } from "./components/TodayView.js";
import { resolveGlobalShortcut, WORKSPACE_TABS, type WorkspaceTab } from "./keyboard.js";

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

export function App({ api: apiProp, initialTab = "today", pollAlertsMs = 2000 }: AppProps) {
	const api = useMemo(() => apiProp ?? createGtdApiClient(), [apiProp]);

	const [activeTab, setActiveTab] = useState<WorkspaceTab>(initialTab);
	const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
	const quickCaptureOpenRef = useRef(quickCaptureOpen);
	quickCaptureOpenRef.current = quickCaptureOpen;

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

				if (nextHealth !== null) setHealth(nextHealth);
				if (nextAlerts !== null) setAlerts(nextAlerts);
				setSnapshot(nextSnapshot);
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
			const action = resolveGlobalShortcut(
				{
					key: e.key,
					ctrlKey: e.ctrlKey,
					metaKey: e.metaKey,
					altKey: e.altKey,
					shiftKey: e.shiftKey,
					target: e.target,
				},
				quickCaptureOpenRef.current,
			);
			if (action === null) {
				return;
			}
			e.preventDefault();
			switch (action.kind) {
				case "open_quick_capture":
					setQuickCaptureOpen(true);
					break;
				case "close_modal":
					setQuickCaptureOpen(false);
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
		async <T,>(fn: () => Promise<T>): Promise<T> => {
			try {
				const out = await fn();
				await loadTabResources(activeTab, true);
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

	const activeAlerts = useMemo(
		() => buildActiveAlertEntries(alerts, snapshot),
		[alerts, snapshot],
	);

	const inboxCount = useMemo(() => {
		if (snapshot === null) return 0;
		let count = 0;
		for (const t of snapshot.tasks) {
			if (t.deletedAt === null && t.conflictOf === null && t.lifecycle.status === "Inbox") {
				count += 1;
			}
		}
		return count;
	}, [snapshot]);

	const conflictCount = useMemo(() => {
		if (snapshot === null) return 0;
		let count = 0;
		for (const t of snapshot.tasks) {
			if (t.deletedAt === null && t.conflictOf !== null) {
				count += 1;
			}
		}
		return count;
	}, [snapshot]);

	const liveAreas = useMemo(
		() => (snapshot?.areas ?? []).filter((a) => a.deletedAt === null && a.conflictOf === null),
		[snapshot],
	);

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

	return (
		<div className="app-shell">
			<header className="app-header">
				<div className="app-header-inner">
					<div className="brand-cluster">
						<span className="brand-mark">GTD</span>
						<div>
							<h1>Attention Gate</h1>
							<span className="muted-mono">
								{health !== null
									? `Daemon :${health.port} · ${health.timeZone}`
									: offlineMessage !== null
										? "Daemon Offline"
										: "Connecting..."}
							</span>
						</div>
					</div>

					<div className="header-controls">
						{snapshot !== null ? (
							<>
								<select
									aria-label="Global Active Focus Area"
									className="header-select"
									value={snapshot.settings.activeAreaId ?? ""}
									onChange={(e) => {
										const nextArea = e.target.value ? (e.target.value as AreaId) : null;
										void runMutation(() => api.updateSettings({ activeAreaId: nextArea }));
									}}
								>
									<option value="">Focus: All Areas</option>
									{liveAreas.map((area) => (
										<option key={area.id} value={area.id}>
											Focus: {area.name}
										</option>
									))}
								</select>
								{snapshot.settings.vacationMode ? (
									<span className="badge badge-warn">Vacation Mode</span>
								) : null}
							</>
						) : null}

						<button
							type="button"
							className="btn btn-primary btn-sm"
							data-testid="open-quick-capture-btn"
							onClick={() => setQuickCaptureOpen(true)}
						>
							Quick Capture (c)
						</button>
					</div>
				</div>

				<nav className="nav-rail" aria-label="Primary Workspace Views">
					{WORKSPACE_TABS.map((tab) => {
						const isActive = activeTab === tab.id;
						let badgeCount: number | null = null;
						if (tab.id === "inbox" && inboxCount > 0) badgeCount = inboxCount;
						if (tab.id === "review" && conflictCount > 0) badgeCount = conflictCount;

						return (
							<button
								key={tab.id}
								type="button"
								data-testid={`tab-${tab.id}`}
								className={`nav-tab ${isActive ? "nav-tab-active" : ""}`}
								aria-current={isActive ? "page" : undefined}
								onClick={() => switchTab(tab.id)}
							>
								<span className="kbd-hint">{tab.shortcut}</span>
								<span>{tab.label}</span>
								{badgeCount !== null ? (
									<span className={`badge ${tab.id === "review" ? "badge-danger" : "badge-neutral"}`}>
										{badgeCount}
									</span>
								) : null}
							</button>
						);
					})}
				</nav>
			</header>

			{/* Global Daemon Offline / Conflict Banners / Active Alerts Strip */}
			<div className="alerts-strip">
				{offlineMessage !== null ? (
					<div className="alert-banner alert-banner-critical" role="alert" data-testid="daemon-offline-banner">
						<div>
							<strong>Daemon Offline (503)</strong> — {offlineMessage}
						</div>
						<button
							type="button"
							className="btn btn-ghost btn-sm"
							onClick={() => void loadTabResources(activeTab, true)}
						>
							Retry
						</button>
					</div>
				) : null}

				{conflictBanner !== null ? (
					<div className="alert-banner alert-banner-critical" role="alert" data-testid="conflict-recorded-banner">
						<div>
							<strong>Version conflict recorded</strong> on task{" "}
							<span className="mono">{conflictBanner.originalTask.title}</span> (expected v
							{conflictBanner.expectedVersion}, actual v{conflictBanner.originalVersion}).
						</div>
						<div className="btn-row">
							<button
								type="button"
								className="btn btn-primary btn-sm"
								onClick={() => {
									setConflictBanner(null);
									switchTab("review");
								}}
							>
								Resolve in Review
							</button>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								onClick={() => setConflictBanner(null)}
							>
								Dismiss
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
									<span
										className={`badge ${
											alert.level === "Critical" ? "badge-alert-critical" : "badge-alert-nudge"
										}`}
									>
										{alert.level}
									</span>
									<span className="badge badge-neutral mono">{alert.triggerKind}</span>
									<strong>{alert.taskTitle}</strong>
								</div>
								<div className="btn-row">
									<button
										type="button"
										className="btn btn-primary btn-sm"
										data-testid={`ack-alert-${alert.taskId}`}
										onClick={() => void handleAckAlert(alert)}
									>
										Ack
									</button>
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										onClick={() => void handleSnoozeAlert(alert)}
									>
										Snooze 15m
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
							{offlineMessage !== null ? "Waiting for GTD daemon..." : "Loading workspace..."}
						</p>
					</div>
				) : activeTab === "inbox" ? (
					<InboxView
						tasks={snapshot.tasks}
						projects={snapshot.projects}
						areas={snapshot.areas}
						clock={clock}
						defaultAlertLevel={snapshot.settings.defaultAlertLevel}
						onTriageTask={(taskId: TaskId, payload: TriageTaskPayload) =>
							runMutation(() => api.triageTask(taskId, payload)).then(() => undefined)
						}
						onOpenQuickCapture={() => setQuickCaptureOpen(true)}
					/>
				) : activeTab === "today" && todayWindow !== null ? (
					<TodayView
						today={todayWindow}
						projects={snapshot.projects}
						areas={snapshot.areas}
						clock={clock}
						onTransitionTask={(taskId: TaskId, payload: TransitionTaskPayload) =>
							runMutation(() => api.transitionTask(taskId, payload)).then(() => undefined)
						}
						onExtendTimebox={(taskId: TaskId, expectedVersion: number, newCapMinutes?: number | null) =>
							runMutation(() =>
								api.extendTimebox(taskId, {
									expectedVersion,
									...(newCapMinutes !== undefined ? { newTimeboxCapMinutes: newCapMinutes } : {}),
								}),
							).then(() => undefined)
						}
						onCommitForToday={(taskId: TaskId, expectedVersion: number, committedForDate: PlainDate | null) =>
							runMutation(() =>
								api.commitForToday(taskId, { expectedVersion, committedForDate }),
							).then(() => undefined)
						}
						onBatchOverdueTriage={(items: readonly BatchOverdueTriagePayloadItem[]) =>
							runMutation(() => api.batchOverdueTriage(items)).then(() => undefined)
						}
					/>
				) : activeTab === "lookahead" && lookaheadWindow !== null ? (
					<LookaheadView
						lookahead={lookaheadWindow}
						projects={snapshot.projects}
						clock={clock}
						onCommitForToday={(taskId, expectedVersion, committedForDate) =>
							runMutation(() =>
								api.commitForToday(taskId, { expectedVersion, committedForDate }),
							).then(() => undefined)
						}
						onTransitionTask={(taskId, payload) =>
							runMutation(() => api.transitionTask(taskId, payload)).then(() => undefined)
						}
					/>
				) : activeTab === "review" && reviewWindow !== null ? (
					<ReviewView
						review={reviewWindow}
						tasks={snapshot.tasks}
						projects={snapshot.projects}
						areas={snapshot.areas}
						dependencies={snapshot.dependencies}
						clock={clock}
						onSwitchTab={switchTab}
						onTransitionTask={(taskId, payload) =>
							runMutation(() => api.transitionTask(taskId, payload)).then(() => undefined)
						}
						onReviewSomeday={(taskId, expectedVersion) =>
							runMutation(() => api.reviewSomedayTask(taskId, expectedVersion)).then(() => undefined)
						}
						onResolveConflict={(originalTaskId: TaskId, payload: ResolveConflictPayload) =>
							runMutation(() => api.resolveConflict(originalTaskId, payload)).then(() => undefined)
						}
						onRemoveDependency={(upstream, downstream) =>
							runMutation(() => api.removeDependency(upstream, downstream)).then(() => undefined)
						}
					/>
				) : activeTab === "projects" ? (
					<ProjectsDagView
						projects={snapshot.projects}
						areas={snapshot.areas}
						tasks={snapshot.tasks}
						dependencies={snapshot.dependencies}
						recurrenceRules={snapshot.recurrenceRules}
						clock={clock}
						defaultAlertLevel={snapshot.settings.defaultAlertLevel}
						onCreateProject={(payload: CreateProjectPayload) =>
							runMutation(() => api.createProject(payload)).then(() => undefined)
						}
						onTransitionProject={(projectId: ProjectId, payload: TransitionProjectPayload) =>
							runMutation(() => api.transitionProject(projectId, payload)).then(() => undefined)
						}
						onCreateRecurrence={(payload: CreateRecurrencePayload) =>
							runMutation(() => api.createRecurrence(payload)).then(() => undefined)
						}
						onTransitionTask={(taskId: TaskId, payload: TransitionTaskPayload) =>
							runMutation(() => api.transitionTask(taskId, payload)).then(() => undefined)
						}
						onAddDependency={(up, down) =>
							runMutation(() => api.addDependency(up, down)).then(() => undefined)
						}
						onRemoveDependency={(up, down) =>
							runMutation(() => api.removeDependency(up, down)).then(() => undefined)
						}
					/>
				) : activeTab === "settings" ? (
					<SettingsView
						settings={snapshot.settings}
						areas={snapshot.areas}
						onCreateArea={(payload) =>
							runMutation(() => api.createArea(payload)).then(() => undefined)
						}
						onDeleteArea={(areaId, expectedVersion) =>
							runMutation(() => api.deleteArea(areaId, expectedVersion)).then(() => undefined)
						}
						onUpdateSettings={(payload: UpdateSettingsPayload) =>
							runMutation(() => api.updateSettings(payload)).then(() => undefined)
						}
					/>
				) : (
					<div className="panel">
						<p className="empty-state">Loading {activeTab}...</p>
					</div>
				)}
			</main>

			<QuickCaptureModal
				open={quickCaptureOpen}
				defaultTz={clock.tz}
				defaultAlertLevel={snapshot?.settings.defaultAlertLevel ?? "Nudge"}
				projects={snapshot?.projects ?? []}
				areas={snapshot?.areas ?? []}
				onClose={() => setQuickCaptureOpen(false)}
				onSubmit={(payload: CaptureTaskPayload) =>
					runMutation(() => api.captureTask(payload)).then(() => undefined)
				}
			/>
		</div>
	);
}

import { Suspense, lazy } from "react";
import type { GtdApiClient } from "./api.js";
import { CreateModal } from "./components/CreateModal.js";
import { AdaptiveAppShell } from "./components/adaptive/AdaptiveAppShell.js";
import { InboxView } from "./components/InboxView.js";
import { LookaheadView } from "./components/LookaheadView.js";
import { ProjectEditor } from "./components/ProjectEditor.js";
import { ProjectsDagView } from "./components/ProjectsDagView.js";
import { RecurrenceEditor } from "./components/RecurrenceEditor.js";
import { ReviewView } from "./components/ReviewView.js";
import { SettingsView } from "./components/SettingsView.js";
import { TaskEditor } from "./components/TaskEditor.js";
import { TodayView } from "./components/TodayView.js";
import { UiBadge } from "./components/UiBadge.js";
import { useGtdWorkspace } from "./hooks/useGtdWorkspace.js";
import { useViewportMode } from "./hooks/useViewportMode.js";
import { I18nProvider, formatAlertLevelLabel, useHasI18nProvider, useI18n } from "./i18n.js";
import type { WorkspaceTab } from "./keyboard.js";
import { getPlatformLayoutConfig } from "./platform/layout-config.js";
import { UiConfigProvider, useHasUiConfigProvider } from "./ui-config.js";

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

function AppShell({ api: apiProp, initialTab = "today", pollAlertsMs = 2000 }: AppProps) {
	const { lang, setLang, t } = useI18n();
	const viewportMode = useViewportMode();
	const layoutConfig = getPlatformLayoutConfig(viewportMode);

	const ws = useGtdWorkspace({
		api: apiProp,
		initialTab,
		pollAlertsMs,
		keyboardShortcutsEnabled: layoutConfig.keyboardShortcutsEnabled,
	});

	const alertsStrip = (
		<div className="alerts-strip">
			{ws.offlineMessage !== null ? (
				<div className="alert-banner alert-banner-critical" role="alert" data-testid="daemon-offline-banner">
					<div>
						<strong>{t.alerts.daemonOfflineTitle}</strong> — {ws.offlineMessage}
					</div>
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						data-i18n-key={import.meta.env.DEV ? "alerts.retry" : undefined}
						onClick={ws.retryNow}
					>
						{t.alerts.retry}
					</button>
				</div>
			) : null}

			{ws.conflictBanner !== null ? (
				<div className="alert-banner alert-banner-critical" role="alert" data-testid="conflict-recorded-banner">
					<div>
						<strong data-i18n-key={import.meta.env.DEV ? "alerts.conflictTitle" : undefined}>
							{t.alerts.conflictTitle}
						</strong>{" "}
						{t.alerts.conflictDetail(
							ws.conflictBanner.originalTask.title,
							ws.conflictBanner.expectedVersion,
							ws.conflictBanner.originalVersion,
						)}
					</div>
					<div className="btn-row">
						<button
							type="button"
							className="btn btn-primary btn-sm"
							data-i18n-key={import.meta.env.DEV ? "alerts.resolveInReview" : undefined}
							onClick={() => {
								ws.setConflictBanner(null);
								ws.switchTab("review");
							}}
						>
							{t.alerts.resolveInReview}
						</button>
						<button
							type="button"
							className="btn btn-ghost btn-sm"
							data-i18n-key={import.meta.env.DEV ? "alerts.dismiss" : undefined}
							onClick={() => ws.setConflictBanner(null)}
						>
							{t.alerts.dismiss}
						</button>
					</div>
				</div>
			) : null}

			{ws.activeAlerts.length > 0 ? (
				<div className="stack-md" data-testid="active-alerts-strip">
					{ws.activeAlerts.map((alert) => (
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
									onClick={() => void ws.handleAckAlert(alert)}
								>
									{t.alerts.ack}
								</button>
								<button
									type="button"
									className="btn btn-ghost btn-sm"
									data-i18n-key={import.meta.env.DEV ? "alerts.snooze15m" : undefined}
									onClick={() => void ws.handleSnoozeAlert(alert)}
								>
									{t.alerts.snooze15m}
								</button>
							</div>
						</div>
					))}
				</div>
			) : null}
		</div>
	);

	const syncIndicator = (
		<span
			className={`mobile-sync-dot mobile-sync-dot-${ws.connectionState.kind}`}
			data-testid="mobile-sync-indicator"
			data-sync-state={ws.connectionState.kind}
			title={ws.connectionState.kind}
			aria-label={ws.connectionState.kind}
		/>
	);

	return (
		<>
			<AdaptiveAppShell
				layoutConfig={layoutConfig}
				activeTab={ws.activeTab}
				onSwitchTab={ws.switchTab}
				onOpenCreate={() => ws.setCreateModalOpen(true)}
				inboxCount={ws.inboxCount}
				conflictCount={ws.conflictCount}
				syncIndicator={syncIndicator}
				alertsStrip={alertsStrip}
			>
				<main
					className="app-main"
					data-active-tab={ws.activeTab}
					data-loading={ws.loadingTab ? "true" : "false"}
					data-ready={ws.isTabReady ? ws.activeTab : ""}
				>
					{ws.snapshot === null ? (
						<div className="panel">
							<p className="empty-state">
								{ws.offlineMessage !== null ? t.common.waitingForDaemon : t.common.loadingWorkspace}
							</p>
						</div>
					) : ws.activeTab === "inbox" ? (
						<InboxView
							tasks={ws.snapshot.tasks}
							projects={ws.snapshot.projects}
							areas={ws.snapshot.areas}
							clock={ws.clock}
							defaultAlertLevel={ws.snapshot.settings.defaultAlertLevel}
							lookaheadHorizonDays={ws.snapshot.settings.lookaheadHorizonDays}
							onCaptureTask={ws.captureTask}
							onCaptureClarifiedTask={ws.handleCaptureClarifiedTask}
							onTriageTask={ws.triageTask}
							onCompleteTask={ws.handleCompleteTask}
							onAddToToday={ws.handleReviewAddToToday}
							onMoveToInactive={ws.handleReviewMoveToInactive}
							onTransitionTask={ws.transitionTask}
							onSoftDeleteTask={ws.handleSoftDeleteTaskEntity}
							onTogglePriority={ws.handleTogglePriority}
							onOpenTask={ws.openTask}
						/>
					) : ws.activeTab === "today" && ws.todayWindow !== null ? (
						<TodayView
							today={ws.todayWindow}
							projects={ws.snapshot.projects}
							areas={ws.snapshot.areas}
							clock={ws.clock}
							onQuickAddToToday={ws.handleQuickAddToToday}
							onTransitionTask={ws.transitionTask}
							onAddToToday={ws.handleAddToToday}
							onRemoveFromToday={ws.handleRemoveFromToday}
							onMoveToInactive={ws.handleReviewMoveToInactive}
							onSoftDeleteTask={ws.handleSoftDeleteTaskEntity}
							onBatchOverdueTriage={ws.batchOverdueTriage}
							onTogglePriority={ws.handleTogglePriority}
							onOpenTask={ws.openTask}
						/>
					) : ws.activeTab === "lookahead" && ws.lookaheadWindow !== null ? (
						<LookaheadView
							lookahead={ws.lookaheadWindow}
							tasks={ws.snapshot.tasks}
							projects={ws.snapshot.projects}
							clock={ws.clock}
							onAddToToday={ws.handleAddToToday}
							onMoveToInactive={ws.handleReviewMoveToInactive}
							onTransitionTask={ws.transitionTask}
							onSoftDeleteTask={ws.handleSoftDeleteTaskEntity}
							onCompleteProject={ws.handleCompleteProject}
							onTogglePriority={ws.handleTogglePriority}
							onOpenTask={ws.openTask}
							onOpenProject={ws.openProject}
						/>
					) : ws.activeTab === "review" && ws.reviewWindow !== null ? (
						<ReviewView
							review={ws.reviewWindow}
							tasks={ws.snapshot.tasks}
							projects={ws.snapshot.projects}
							areas={ws.snapshot.areas}
							clock={ws.clock}
							inProgressAgingDays={ws.snapshot.settings.inProgressAgingDays}
							onTransitionTask={ws.transitionTask}
							onCompleteTask={ws.handleCompleteTask}
							onCompleteProject={ws.handleCompleteProject}
							onAddToToday={ws.handleReviewAddToToday}
							onMoveToInactive={ws.handleReviewMoveToInactive}
							onSoftDeleteTask={ws.handleSoftDeleteTaskEntity}
							onResolveConflict={ws.resolveConflict}
							onTogglePriority={ws.handleTogglePriority}
							onOpenTask={ws.openTask}
							onOpenProject={ws.openProject}
						/>
					) : ws.activeTab === "projects" ? (
						<ProjectsDagView
							projects={ws.snapshot.projects}
							areas={ws.snapshot.areas}
							tasks={ws.snapshot.tasks}
							recurrenceRules={ws.snapshot.recurrenceRules}
							clock={ws.clock}
							onCreateProjectTask={ws.handleCreateProjectTask}
							onCompleteTask={ws.handleCompleteTask}
							onCompleteProject={ws.handleCompleteProject}
							onAddToToday={ws.handleReviewAddToToday}
							onMoveToInactive={ws.handleReviewMoveToInactive}
							onTransitionTask={ws.transitionTask}
							onSoftDeleteTask={ws.handleSoftDeleteTaskEntity}
							onRestoreTask={ws.restoreTask}
							onRestoreProject={ws.restoreProject}
							onRestoreRecurrence={ws.restoreRecurrence}
							onHardDeleteTask={ws.hardDeleteTask}
							onHardDeleteProject={ws.hardDeleteProject}
							onHardDeleteRecurrence={ws.hardDeleteRecurrence}
							onTogglePriority={ws.handleTogglePriority}
							onToggleRecurrencePriority={ws.handleToggleRecurrencePriority}
							onOpenTask={ws.openTask}
							onOpenProject={ws.openProject}
							onOpenRecurrence={ws.openRecurrence}
						/>
					) : ws.activeTab === "settings" ? (
						<SettingsView
							settings={ws.snapshot.settings}
							theme={ws.theme}
							onChangeTheme={ws.setTheme}
							onUpdateSettings={ws.updateSettings}
							onExportData={ws.exportData}
							onImportData={ws.importData}
						/>
					) : (
						<div className="panel">
							<p className="empty-state">{t.common.loadingTab(t.tabs[ws.activeTab])}</p>
						</div>
					)}
				</main>
			</AdaptiveAppShell>

			<CreateModal
				open={ws.createModalOpen}
				projects={ws.snapshot?.projects ?? []}
				clock={ws.clock}
				defaultAlertLevel={ws.snapshot?.settings.defaultAlertLevel}
				lookaheadHorizonDays={ws.snapshot?.settings.lookaheadHorizonDays}
				idPrefix={ws.activeTab === "inbox" ? "modal-qc" : "inline-qc"}
				onClose={() => ws.setCreateModalOpen(false)}
				onCaptureTask={ws.captureTask}
				onCaptureClarifiedTask={ws.handleCaptureClarifiedTask}
				onCreateProject={ws.createProject}
				onCreateRecurrence={ws.createRecurrence}
				onUpdateRecurrence={ws.updateRecurrence}
			/>

			<TaskEditor
				task={ws.selectedTask}
				sessionId={ws.selectedTaskSessionId}
				tasks={ws.snapshot?.tasks ?? []}
				projects={ws.snapshot?.projects ?? []}
				clock={ws.clock}
				onClose={ws.closeTask}
				onUpdateTask={ws.updateTask}
				onTransitionTask={ws.transitionTaskForEditor}
				onSoftDeleteTask={ws.softDeleteTaskById}
				onRefresh={() => ws.loadTabResources(ws.activeTab, true)}
			/>

			<ProjectEditor
				project={ws.selectedProject}
				sessionId={ws.selectedProjectSessionId}
				tasks={ws.snapshot?.tasks ?? []}
				recurrenceRules={ws.snapshot?.recurrenceRules ?? []}
				clock={ws.clock}
				onClose={ws.closeProject}
				onUpdateProject={ws.updateProject}
				onTransitionProject={ws.transitionProject}
				onSoftDeleteProject={ws.softDeleteProject}
				onRefresh={() => ws.loadTabResources(ws.activeTab, true)}
			/>

			<RecurrenceEditor
				rule={ws.selectedRecurrence}
				sessionId={ws.selectedRecurrenceSessionId}
				projects={ws.snapshot?.projects ?? []}
				clock={ws.clock}
				onClose={ws.closeRecurrence}
				onUpdateRecurrence={ws.updateRecurrenceVoid}
				onSoftDeleteRecurrence={ws.softDeleteRecurrence}
			/>

			{ENABLE_DEV_UI_CALIBRATOR && DevUiCalibratorLazy !== null ? (
				<Suspense fallback={null}>
					<DevUiCalibratorLazy />
				</Suspense>
			) : null}
		</>
	);
}

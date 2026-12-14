import type { ReactNode } from "react";
import { useI18n } from "../../i18n.js";
import { WORKSPACE_TABS, type WorkspaceTab } from "../../keyboard.js";
import type { PlatformLayoutConfig } from "../../platform/layout-config.js";
import { UiBadge } from "../UiBadge.js";

export interface AdaptiveAppShellProps {
	readonly layoutConfig: PlatformLayoutConfig;
	readonly activeTab: WorkspaceTab;
	readonly onSwitchTab: (tab: WorkspaceTab) => void;
	readonly onOpenCreate: () => void;
	readonly inboxCount: number;
	readonly conflictCount: number;
	readonly syncIndicator?: ReactNode | undefined;
	readonly alertsStrip: ReactNode;
	readonly children: ReactNode;
}

function renderDockIcon(tabId: WorkspaceTab): ReactNode {
	switch (tabId) {
		case "inbox":
			return (
				<svg className="dock-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
					<polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
					<path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
				</svg>
			);
		case "today":
			return (
				<svg className="dock-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
					<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
				</svg>
			);
		case "lookahead":
			return (
				<svg className="dock-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
					<rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
					<line x1="16" y1="2" x2="16" y2="6" />
					<line x1="8" y1="2" x2="8" y2="6" />
					<line x1="3" y1="10" x2="21" y2="10" />
				</svg>
			);
		case "review":
			return (
				<svg className="dock-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
					<path d="M9 11l3 3L22 4" />
					<path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
				</svg>
			);
		default:
			return null;
	}
}

export function AdaptiveAppShell({
	layoutConfig,
	activeTab,
	onSwitchTab,
	onOpenCreate,
	inboxCount,
	conflictCount,
	syncIndicator,
	alertsStrip,
	children,
}: AdaptiveAppShellProps) {
	const { lang, setLang, t } = useI18n();

	if (layoutConfig.navPlacement === "sidebar") {
		const sidebarTabs = WORKSPACE_TABS.filter((tab) => tab.id !== "settings");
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
								onClick={onOpenCreate}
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
										onClick={() => onSwitchTab(tab.id)}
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
								onClick={() => onSwitchTab("settings")}
							>
								⚙
							</button>
						</div>
					</div>
				</aside>

				<div className="app-content">
					{alertsStrip}
					{children}
				</div>
			</div>
		);
	}

	const leftDockTabs = layoutConfig.bottomDockTabs.slice(0, 2);
	const rightDockTabs = layoutConfig.bottomDockTabs.slice(2, 4);

	function renderDockTab(tabId: WorkspaceTab) {
		const isActive = activeTab === tabId;
		let badgeCount: number | null = null;
		if (tabId === "inbox" && inboxCount > 0) badgeCount = inboxCount;
		if (tabId === "review" && conflictCount > 0) badgeCount = conflictCount;

		return (
			<button
				key={tabId}
				type="button"
				data-testid={`tab-${tabId}`}
				data-i18n-key={import.meta.env.DEV ? `tabs.${tabId}` : undefined}
				className={`mobile-dock-tab ${isActive ? "mobile-dock-tab-active" : ""}`}
				aria-current={isActive ? "page" : undefined}
				onClick={() => onSwitchTab(tabId)}
			>
				<span className="mobile-dock-icon-wrap">
					{renderDockIcon(tabId)}
					{badgeCount !== null ? (
						<UiBadge
							category={tabId === "review" ? "conflict" : "count"}
							className={`badge mobile-dock-badge ${tabId === "review" ? "badge-danger" : "badge-neutral"}`}
						>
							{badgeCount}
						</UiBadge>
					) : null}
				</span>
				<span className="mobile-dock-label">{t.tabs[tabId]}</span>
			</button>
		);
	}

	return (
		<div className="app-shell app-shell-mobile">
			<header className="mobile-topbar" data-testid="mobile-topbar">
				<div className="mobile-topbar-left">
					<span
						className="brand-mark"
						data-i18n-key={import.meta.env.DEV ? "common.gtdMark" : undefined}
					>
						{t.common.gtdMark}
					</span>
					<h1 className="mobile-topbar-title">{t.tabs[activeTab]}</h1>
					{syncIndicator}
				</div>

				<div className="mobile-topbar-actions">
					<div className="chip-group mobile-lang-group" role="group" aria-label={t.header.langSwitchAria}>
						<button
							type="button"
							data-testid="header-lang-zh"
							data-i18n-key={import.meta.env.DEV ? "header.langZh" : undefined}
							className={`chip mobile-topbar-chip ${lang === "zh" ? "chip-active" : ""}`}
							onClick={() => setLang("zh")}
						>
							{t.header.langZh}
						</button>
						<button
							type="button"
							data-testid="header-lang-en"
							data-i18n-key={import.meta.env.DEV ? "header.langEn" : undefined}
							className={`chip mobile-topbar-chip ${lang === "en" ? "chip-active" : ""}`}
							onClick={() => setLang("en")}
						>
							{t.header.langEn}
						</button>
					</div>

					<button
						type="button"
						data-testid="tab-projects"
						data-i18n-key={import.meta.env.DEV ? "tabs.projects" : undefined}
						aria-current={activeTab === "projects" ? "page" : undefined}
						className={`mobile-topbar-btn ${activeTab === "projects" ? "mobile-topbar-btn-active" : ""}`}
						onClick={() => onSwitchTab("projects")}
					>
						{t.tabs.projects}
					</button>

					<button
						type="button"
						data-testid="tab-settings"
						aria-label={t.tabs.settings}
						title={t.tabs.settings}
						aria-current={activeTab === "settings" ? "page" : undefined}
						className={`mobile-topbar-btn mobile-topbar-gear ${activeTab === "settings" ? "mobile-topbar-btn-active" : ""}`}
						onClick={() => onSwitchTab("settings")}
					>
						⚙
					</button>
				</div>
			</header>

			<div className="app-content app-content-mobile">
				{alertsStrip}
				{children}
			</div>

			<nav
				className="mobile-bottom-dock"
				data-testid="mobile-bottom-dock"
				aria-label={t.header.navAriaLabel}
			>
				{leftDockTabs.map((tabId) => renderDockTab(tabId))}
				<div className="mobile-dock-fab-slot">
					<button
						type="button"
						className="mobile-dock-fab"
						data-testid="sidebar-create-btn"
						aria-label={t.createModal.openBtn}
						title={t.createModal.openBtn}
						onClick={onOpenCreate}
					>
						+
					</button>
				</div>
				{rightDockTabs.map((tabId) => renderDockTab(tabId))}
			</nav>
		</div>
	);
}

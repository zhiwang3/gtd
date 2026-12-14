import type { WorkspaceTab } from "../keyboard.js";

export type ViewportMode = "desktop" | "mobile";

export interface PlatformLayoutConfig {
	readonly mode: ViewportMode;
	readonly navPlacement: "sidebar" | "bottom-dock";
	readonly bottomDockTabs: readonly WorkspaceTab[];
	readonly topBarTabs: readonly WorkspaceTab[];
	readonly sheetVariant: "dialog" | "bottom-drawer";
	readonly menuVariant: "popover" | "action-sheet";
	readonly masterDetailMode: "split" | "stack";
	readonly keyboardShortcutsEnabled: boolean;
	readonly minTouchTargetPx: number;
}

export const MOBILE_BREAKPOINT_PX = 760;
export const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_BREAKPOINT_PX}px)`;

export const PLATFORM_LAYOUT_CONFIG: Readonly<Record<ViewportMode, PlatformLayoutConfig>> = {
	desktop: {
		mode: "desktop",
		navPlacement: "sidebar",
		bottomDockTabs: [],
		topBarTabs: [],
		sheetVariant: "dialog",
		menuVariant: "popover",
		masterDetailMode: "split",
		keyboardShortcutsEnabled: true,
		minTouchTargetPx: 28,
	},
	mobile: {
		mode: "mobile",
		navPlacement: "bottom-dock",
		bottomDockTabs: ["inbox", "today", "lookahead", "review"],
		topBarTabs: ["projects", "settings"],
		sheetVariant: "bottom-drawer",
		menuVariant: "action-sheet",
		masterDetailMode: "stack",
		keyboardShortcutsEnabled: false,
		minTouchTargetPx: 44,
	},
};

export function getPlatformLayoutConfig(mode: ViewportMode): PlatformLayoutConfig {
	return PLATFORM_LAYOUT_CONFIG[mode];
}

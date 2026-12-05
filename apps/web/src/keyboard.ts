export type WorkspaceTab =
	| "inbox"
	| "today"
	| "lookahead"
	| "review"
	| "projects"
	| "settings";

export const WORKSPACE_TABS: readonly {
	readonly id: WorkspaceTab;
	readonly shortcut: string;
	readonly label: string;
}[] = [
	{ id: "inbox", shortcut: "1", label: "Inbox" },
	{ id: "today", shortcut: "2", label: "Today" },
	{ id: "lookahead", shortcut: "3", label: "Lookahead" },
	{ id: "review", shortcut: "4", label: "Review" },
	{ id: "projects", shortcut: "5", label: "Projects & DAG" },
	{ id: "settings", shortcut: "6", label: "Settings" },
];

export type GlobalShortcutAction =
	| { readonly kind: "open_quick_capture" }
	| { readonly kind: "close_modal" }
	| { readonly kind: "switch_tab"; readonly tab: WorkspaceTab };

const TAB_BY_KEY: Readonly<Record<string, WorkspaceTab>> = {
	"1": "inbox",
	"2": "today",
	"3": "lookahead",
	"4": "review",
	"5": "projects",
	"6": "settings",
};

export function isEditableEventTarget(target: EventTarget | null): boolean {
	if (target === null || typeof target !== "object") {
		return false;
	}
	const maybeElement = target as {
		readonly tagName?: string;
		readonly isContentEditable?: boolean;
		readonly getAttribute?: (name: string) => string | null;
		readonly closest?: (selector: string) => unknown;
	};
	const tagName = maybeElement.tagName?.toUpperCase();
	if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
		return true;
	}
	if (maybeElement.isContentEditable === true) {
		return true;
	}
	const ceAttr = maybeElement.getAttribute?.("contenteditable");
	if (ceAttr === "" || ceAttr === "true" || ceAttr === "plaintext-only") {
		return true;
	}
	if (typeof maybeElement.closest === "function") {
		const ancestor = maybeElement.closest("[contenteditable=''], [contenteditable='true']");
		if (ancestor !== null && ancestor !== undefined) {
			return true;
		}
	}
	return false;
}

export function resolveGlobalShortcut(
	event: {
		readonly key: string;
		readonly ctrlKey: boolean;
		readonly metaKey: boolean;
		readonly altKey: boolean;
		readonly shiftKey: boolean;
		readonly target: EventTarget | null;
	},
	hasOpenModal: boolean,
): GlobalShortcutAction | null {
	if (event.key === "Escape" && hasOpenModal) {
		return { kind: "close_modal" };
	}

	if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
		return { kind: "open_quick_capture" };
	}

	if (hasOpenModal) {
		return null;
	}

	if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
		return null;
	}

	if (isEditableEventTarget(event.target)) {
		return null;
	}

	if (event.key.toLowerCase() === "c") {
		return { kind: "open_quick_capture" };
	}

	const tab = TAB_BY_KEY[event.key];
	if (tab !== undefined) {
		return { kind: "switch_tab", tab };
	}

	return null;
}

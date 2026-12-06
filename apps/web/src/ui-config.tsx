import {
	createContext,
	createElement,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
	type ReactNode,
} from "react";
import uiConfigJson from "./ui-config.json";

export const BADGE_CATEGORIES = [
	"status",
	"area",
	"project",
	"aging",
	"dueKind",
	"overdueKind",
	"recurring",
	"advance",
	"entityType",
	"buffer",
	"warning",
	"alertBar",
	"conflict",
	"count",
] as const;

export type BadgeCategory = (typeof BADGE_CATEGORIES)[number];

const BADGE_CATEGORY_SET = new Set<string>(BADGE_CATEGORIES);

export function isBadgeCategory(value: string): value is BadgeCategory {
	return BADGE_CATEGORY_SET.has(value);
}

export interface UiConfigData {
	readonly hiddenHints?: readonly string[] | undefined;
	readonly hiddenBadgeCategories?: readonly string[] | undefined;
}

export interface UiConfigContextValue {
	readonly hiddenHints: ReadonlySet<string>;
	readonly hiddenBadgeCategories: ReadonlySet<BadgeCategory>;
	readonly calibrationMode: boolean;
	readonly setCalibrationMode: (next: boolean) => void;
	readonly toggleHintHidden: (id: string) => void;
	readonly toggleBadgeCategoryHidden: (category: BadgeCategory) => void;
	readonly replaceConfig: (config: UiConfigData) => void;
}

const UiConfigContext = createContext<UiConfigContextValue | null>(null);

function toHiddenHintSet(hints: readonly string[] | undefined): ReadonlySet<string> {
	if (!Array.isArray(hints)) {
		return new Set<string>();
	}
	const out = new Set<string>();
	for (const h of hints) {
		if (typeof h === "string" && h.length > 0) {
			out.add(h);
		}
	}
	return out;
}

function toHiddenBadgeSet(categories: readonly string[] | undefined): ReadonlySet<BadgeCategory> {
	if (!Array.isArray(categories)) {
		return new Set<BadgeCategory>();
	}
	const out = new Set<BadgeCategory>();
	for (const c of categories) {
		if (typeof c === "string" && isBadgeCategory(c)) {
			out.add(c);
		}
	}
	return out;
}

let currentDefaultHiddenHints: ReadonlySet<string> = toHiddenHintSet(uiConfigJson.hiddenHints);
let currentDefaultHiddenBadges: ReadonlySet<BadgeCategory> = toHiddenBadgeSet(
	uiConfigJson.hiddenBadgeCategories,
);

const hmrUiConfigListeners = new Set<(config: UiConfigData) => void>();

if (import.meta.hot) {
	import.meta.hot.accept("./ui-config.json", (nextMod) => {
		if (nextMod !== undefined && nextMod !== null) {
			const nextData =
				(nextMod as { readonly default?: UiConfigData }).default ??
				(nextMod as unknown as UiConfigData);
			currentDefaultHiddenHints = toHiddenHintSet(nextData.hiddenHints);
			currentDefaultHiddenBadges = toHiddenBadgeSet(nextData.hiddenBadgeCategories);
			for (const listener of hmrUiConfigListeners) {
				listener(nextData);
			}
		}
	});
}

export interface UiConfigProviderProps {
	readonly children: ReactNode;
	readonly initialConfig?: UiConfigData | undefined;
	readonly initialCalibrationMode?: boolean | undefined;
}

export function UiConfigProvider({
	children,
	initialConfig,
	initialCalibrationMode = false,
}: UiConfigProviderProps) {
	const [hiddenHints, setHiddenHints] = useState<ReadonlySet<string>>(() =>
		initialConfig !== undefined
			? toHiddenHintSet(initialConfig.hiddenHints)
			: currentDefaultHiddenHints,
	);
	const [hiddenBadgeCategories, setHiddenBadgeCategories] = useState<ReadonlySet<BadgeCategory>>(
		() =>
			initialConfig !== undefined
				? toHiddenBadgeSet(initialConfig.hiddenBadgeCategories)
				: currentDefaultHiddenBadges,
	);
	const [calibrationMode, setCalibrationMode] = useState<boolean>(initialCalibrationMode);

	const toggleHintHidden = useCallback((id: string) => {
		setHiddenHints((prev) => {
			const next = new Set(prev);
			if (next.has(id)) {
				next.delete(id);
			} else {
				next.add(id);
			}
			return next;
		});
	}, []);

	const toggleBadgeCategoryHidden = useCallback((category: BadgeCategory) => {
		setHiddenBadgeCategories((prev) => {
			const next = new Set(prev);
			if (next.has(category)) {
				next.delete(category);
			} else {
				next.add(category);
			}
			return next;
		});
	}, []);

	const replaceConfig = useCallback((config: UiConfigData) => {
		if (config.hiddenHints !== undefined) {
			setHiddenHints(toHiddenHintSet(config.hiddenHints));
		}
		if (config.hiddenBadgeCategories !== undefined) {
			setHiddenBadgeCategories(toHiddenBadgeSet(config.hiddenBadgeCategories));
		}
	}, []);

	useEffect(() => {
		if (initialConfig !== undefined || !import.meta.hot) {
			return;
		}
		hmrUiConfigListeners.add(replaceConfig);
		return () => {
			hmrUiConfigListeners.delete(replaceConfig);
		};
	}, [initialConfig, replaceConfig]);

	const value = useMemo<UiConfigContextValue>(
		() => ({
			hiddenHints,
			hiddenBadgeCategories,
			calibrationMode,
			setCalibrationMode,
			toggleHintHidden,
			toggleBadgeCategoryHidden,
			replaceConfig,
		}),
		[
			hiddenHints,
			hiddenBadgeCategories,
			calibrationMode,
			toggleHintHidden,
			toggleBadgeCategoryHidden,
			replaceConfig,
		],
	);

	return createElement(UiConfigContext.Provider, { value }, children);
}

export function useHasUiConfigProvider(): boolean {
	return useContext(UiConfigContext) !== null;
}

const noop = (): void => {};

const FALLBACK_UI_CONFIG: UiConfigContextValue = {
	hiddenHints: currentDefaultHiddenHints,
	hiddenBadgeCategories: currentDefaultHiddenBadges,
	calibrationMode: false,
	setCalibrationMode: noop,
	toggleHintHidden: noop,
	toggleBadgeCategoryHidden: noop,
	replaceConfig: noop,
};

export function useUiConfig(): UiConfigContextValue {
	return useContext(UiConfigContext) ?? FALLBACK_UI_CONFIG;
}

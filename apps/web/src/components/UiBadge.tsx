import type { ReactNode } from "react";
import { useUiConfig, type BadgeCategory } from "../ui-config.js";

export interface UiBadgeProps {
	readonly category: BadgeCategory;
	readonly i18nKey?: string | undefined;
	readonly className?: string | undefined;
	readonly children?: ReactNode | undefined;
	readonly testId?: string | undefined;
	readonly title?: string | undefined;
	readonly ariaLabel?: string | undefined;
}

export function UiBadge({
	category,
	i18nKey,
	className,
	children,
	testId,
	title,
	ariaLabel,
}: UiBadgeProps) {
	const { hiddenBadgeCategories, calibrationMode } = useUiConfig();
	const isHidden = hiddenBadgeCategories.has(category);

	if (isHidden && !calibrationMode) {
		return null;
	}

	const mergedClassName = [
		className,
		isHidden && calibrationMode ? "ui-calibrator-hidden-preview" : undefined,
	]
		.filter((part): part is string => typeof part === "string" && part.length > 0)
		.join(" ");

	const devProps = import.meta.env.DEV
		? {
				"data-ui-badge-category": category,
				...(i18nKey !== undefined ? { "data-i18n-key": i18nKey } : {}),
			}
		: {};

	return (
		<span
			className={mergedClassName || undefined}
			data-testid={testId}
			title={title}
			aria-label={ariaLabel}
			{...devProps}
		>
			{children}
		</span>
	);
}

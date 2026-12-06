import type { ReactNode } from "react";
import { useUiConfig } from "../ui-config.js";

export interface UiHintProps {
	readonly id: string;
	readonly i18nKey?: string | undefined;
	readonly as?: "p" | "span" | "div" | undefined;
	readonly className?: string | undefined;
	readonly children: ReactNode;
	readonly testId?: string | undefined;
}

export function UiHint({
	id,
	i18nKey,
	as = "span",
	className,
	children,
	testId,
}: UiHintProps) {
	const { hiddenHints, calibrationMode } = useUiConfig();
	const isHidden = hiddenHints.has(id);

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
				"data-ui-hint": id,
				...(i18nKey !== undefined ? { "data-i18n-key": i18nKey } : {}),
			}
		: {};

	const Tag = as;
	return (
		<Tag
			className={mergedClassName || undefined}
			data-testid={testId}
			{...devProps}
		>
			{children}
		</Tag>
	);
}

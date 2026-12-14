import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useViewportMode } from "../../hooks/useViewportMode.js";
import { getPlatformLayoutConfig } from "../../platform/layout-config.js";
import type { RowOverflowMenuItem } from "../RowOverflowMenu.js";

export interface AdaptiveActionSheetProps {
	readonly open: boolean;
	readonly onClose: () => void;
	readonly items: readonly RowOverflowMenuItem[];
	readonly disabled?: boolean | undefined;
	readonly cancelLabel: string;
	readonly menuLabel: string;
}

export function AdaptiveActionSheet({
	open,
	onClose,
	items,
	disabled = false,
	cancelLabel,
	menuLabel,
}: AdaptiveActionSheetProps) {
	const viewportMode = useViewportMode();
	const menuVariant = getPlatformLayoutConfig(viewportMode).menuVariant;

	useEffect(() => {
		if (!open || menuVariant !== "action-sheet") {
			return;
		}
		const prevOverflow = document.body.style.overflow;
		document.body.style.overflow = "hidden";
		return () => {
			document.body.style.overflow = prevOverflow;
		};
	}, [open, menuVariant]);

	if (!open) {
		return null;
	}

	if (menuVariant === "popover") {
		return (
			<div className="menu-popover" role="menu">
				{items.map((item) => (
					<button
						key={item.key}
						type="button"
						role="menuitem"
						className={`menu-item ${item.danger === true ? "menu-item-danger" : ""}`}
						disabled={disabled || item.disabled === true}
						data-testid={item.testId}
						data-i18n-key={import.meta.env.DEV ? item.i18nKey : undefined}
						onClick={() => {
							onClose();
							void item.onClick();
						}}
					>
						{item.label}
					</button>
				))}
			</div>
		);
	}

	const sheetNode = (
		<div
			className="action-sheet-backdrop"
			role="presentation"
			onClick={(e) => {
				e.stopPropagation();
				onClose();
			}}
		>
			<div
				className="action-sheet-container"
				role="menu"
				aria-label={menuLabel}
				data-testid="mobile-action-sheet"
				onClick={(e) => e.stopPropagation()}
			>
				<div className="action-sheet-group">
					{items.map((item) => (
						<button
							key={item.key}
							type="button"
							role="menuitem"
							className={`action-sheet-item ${item.danger === true ? "action-sheet-item-danger" : ""}`}
							disabled={disabled || item.disabled === true}
							data-testid={item.testId}
							data-i18n-key={import.meta.env.DEV ? item.i18nKey : undefined}
							onClick={() => {
								onClose();
								void item.onClick();
							}}
						>
							{item.label}
						</button>
					))}
				</div>
				<button
					type="button"
					className="action-sheet-cancel"
					data-testid="mobile-action-sheet-cancel"
					onClick={onClose}
				>
					{cancelLabel}
				</button>
			</div>
		</div>
	);

	if (typeof document !== "undefined" && document.body !== null) {
		return createPortal(sheetNode, document.body);
	}
	return sheetNode;
}

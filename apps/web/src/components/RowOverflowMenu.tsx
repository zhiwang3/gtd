import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n.js";
import { AdaptiveActionSheet } from "./adaptive/AdaptiveActionSheet.js";

export interface RowOverflowMenuItem {
	readonly key: string;
	readonly label: string;
	readonly danger?: boolean | undefined;
	readonly disabled?: boolean | undefined;
	readonly i18nKey?: string | undefined;
	readonly testId?: string | undefined;
	readonly onClick: () => void | Promise<void>;
}

export interface RowOverflowMenuProps {
	readonly items: readonly RowOverflowMenuItem[];
	readonly disabled?: boolean | undefined;
	readonly testId?: string | undefined;
}

export function RowOverflowMenu({ items, disabled = false, testId }: RowOverflowMenuProps) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!open) return;

		function onOutsideDown(e: Event): void {
			const target = e.target as Node | null;
			if (
				target instanceof Element &&
				target.closest('[data-testid="mobile-action-sheet"]') !== null
			) {
				return;
			}
			if (wrapRef.current !== null && !wrapRef.current.contains(target)) {
				setOpen(false);
			}
		}

		function onKeyDown(e: KeyboardEvent): void {
			if (e.key === "Escape") {
				e.stopPropagation();
				setOpen(false);
			}
		}

		document.addEventListener("pointerdown", onOutsideDown);
		document.addEventListener("mousedown", onOutsideDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onOutsideDown);
			document.removeEventListener("mousedown", onOutsideDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open]);

	if (items.length === 0) {
		return null;
	}

	return (
		<div
			ref={wrapRef}
			className="row-overflow-wrap"
			onClick={(e) => e.stopPropagation()}
			onKeyDown={(e) => e.stopPropagation()}
		>
			<button
				type="button"
				className="more-btn"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label={t.common.moreActions}
				title={t.common.moreActions}
				disabled={disabled}
				data-testid={testId}
				onClick={() => setOpen((prev) => !prev)}
			>
				⋯
			</button>
			<AdaptiveActionSheet
				open={open}
				onClose={() => setOpen(false)}
				items={items}
				disabled={disabled}
				cancelLabel={t.common.cancel}
				menuLabel={t.common.moreActions}
			/>
		</div>
	);
}

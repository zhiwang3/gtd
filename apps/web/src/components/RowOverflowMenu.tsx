import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n.js";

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

		function onPointerDown(e: MouseEvent): void {
			if (wrapRef.current !== null && !wrapRef.current.contains(e.target as Node)) {
				setOpen(false);
			}
		}

		function onKeyDown(e: KeyboardEvent): void {
			if (e.key === "Escape") {
				e.stopPropagation();
				setOpen(false);
			}
		}

		document.addEventListener("mousedown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onPointerDown);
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
			{open ? (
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
								setOpen(false);
								void item.onClick();
							}}
						>
							{item.label}
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useViewportMode } from "../../hooks/useViewportMode.js";
import { getPlatformLayoutConfig } from "../../platform/layout-config.js";

export interface AdaptiveSheetProps {
	readonly open: boolean;
	readonly onClose: () => void;
	readonly ariaLabelledBy: string;
	readonly testId: string;
	readonly cardClassName?: string | undefined;
	readonly children: ReactNode;
}

export function AdaptiveSheet({
	open,
	onClose,
	ariaLabelledBy,
	testId,
	cardClassName,
	children,
}: AdaptiveSheetProps) {
	const viewportMode = useViewportMode();
	const sheetVariant = getPlatformLayoutConfig(viewportMode).sheetVariant;
	const drawerRef = useRef<HTMLDivElement | null>(null);
	const [kbInset, setKbInset] = useState(0);

	useEffect(() => {
		if (!open || sheetVariant !== "bottom-drawer") {
			setKbInset(0);
			return;
		}
		const prevOverflow = document.body.style.overflow;
		document.body.style.overflow = "hidden";

		const onKeyDown = (e: KeyboardEvent): void => {
			if (e.key === "Escape") {
				e.preventDefault();
				onClose();
			}
		};

		const updateViewportInset = (): void => {
			const vv = window.visualViewport;
			if (!vv) {
				setKbInset(0);
				return;
			}
			const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
			setKbInset(inset);
		};

		let focusTimer: ReturnType<typeof setTimeout> | null = null;
		const onFocusIn = (e: FocusEvent): void => {
			const target = e.target;
			if (
				target instanceof HTMLElement &&
				(target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
			) {
				if (focusTimer !== null) clearTimeout(focusTimer);
				focusTimer = setTimeout(() => {
					if (typeof target.scrollIntoView === "function") {
						target.scrollIntoView({ block: "center", behavior: "smooth" });
					}
				}, 220);
			}
		};

		window.addEventListener("keydown", onKeyDown);
		const drawerEl = drawerRef.current;
		drawerEl?.addEventListener("focusin", onFocusIn);
		const vv = window.visualViewport;
		vv?.addEventListener("resize", updateViewportInset);
		vv?.addEventListener("scroll", updateViewportInset);
		updateViewportInset();

		return () => {
			document.body.style.overflow = prevOverflow;
			window.removeEventListener("keydown", onKeyDown);
			drawerEl?.removeEventListener("focusin", onFocusIn);
			vv?.removeEventListener("resize", updateViewportInset);
			vv?.removeEventListener("scroll", updateViewportInset);
			if (focusTimer !== null) clearTimeout(focusTimer);
		};
	}, [open, sheetVariant, onClose]);

	if (!open) {
		return null;
	}

	if (sheetVariant === "dialog") {
		return (
			<div className="modal-backdrop" role="presentation" onClick={onClose}>
				<div
					className={cardClassName ? `modal-card ${cardClassName}` : "modal-card"}
					role="dialog"
					aria-modal="true"
					aria-labelledby={ariaLabelledBy}
					data-testid={testId}
					onClick={(e) => e.stopPropagation()}
				>
					{children}
				</div>
			</div>
		);
	}

	const drawerNode = (
		<div className="sheet-backdrop" role="presentation" onClick={onClose}>
			<div
				ref={drawerRef}
				className="sheet-drawer"
				style={{ ["--kb-inset" as string]: `${kbInset}px` }}
				role="dialog"
				aria-modal="true"
				aria-labelledby={ariaLabelledBy}
				data-testid={testId}
				onClick={(e) => e.stopPropagation()}
			>
				<div className="sheet-grabber" aria-hidden="true" />
				{children}
			</div>
		</div>
	);

	if (typeof document !== "undefined" && document.body !== null) {
		return createPortal(drawerNode, document.body);
	}
	return drawerNode;
}

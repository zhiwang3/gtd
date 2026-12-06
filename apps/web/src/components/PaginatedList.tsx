import { useEffect, useState, type ReactNode } from "react";
import { useT } from "../i18n.js";

export interface PaginatedListProps<T> {
	readonly items: readonly T[];
	readonly mode?: "more" | "paged" | undefined;
	readonly pageSize?: number | undefined;
	readonly initialLimit?: number;
	readonly step?: number;
	readonly emptyText: string;
	readonly getKey: (item: T) => string;
	readonly renderItem: (item: T) => ReactNode;
	readonly className?: string;
	readonly testIdPrefix?: string | undefined;
}

export function PaginatedList<T>({
	items,
	mode = "more",
	pageSize,
	initialLimit = 25,
	step = 50,
	emptyText,
	getKey,
	renderItem,
	className = "item-list",
	testIdPrefix,
}: PaginatedListProps<T>) {
	const t = useT();
	const [limit, setLimit] = useState(initialLimit);
	const [page, setPage] = useState(0);

	const effectiveSize = Math.max(1, pageSize ?? 5);
	const totalPages = Math.max(1, Math.ceil(items.length / effectiveSize));
	const safePage = Math.min(page, totalPages - 1);

	useEffect(() => {
		if (mode === "paged") {
			setPage((prev) => Math.min(prev, Math.max(0, totalPages - 1)));
		} else {
			setLimit(initialLimit);
		}
	}, [mode, totalPages, initialLimit, items.length]);

	if (items.length === 0) {
		return <p className="empty-state">{emptyText}</p>;
	}

	if (mode === "paged") {
		const start = safePage * effectiveSize;
		const visible = items.slice(start, start + effectiveSize);
		return (
			<div>
				<div className={className}>
					{visible.map((item) => (
						<div key={getKey(item)}>{renderItem(item)}</div>
					))}
				</div>
				{items.length > effectiveSize ? (
					<div
						className="pagination-bar"
						data-testid={testIdPrefix ? `${testIdPrefix}-pagination` : undefined}
					>
						<span className="muted-mono">
							{t.pagination.showingOf(visible.length, items.length)}
						</span>
						<div className="btn-row">
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								disabled={safePage === 0}
								data-testid={testIdPrefix ? `${testIdPrefix}-prev` : undefined}
								onClick={() => setPage(Math.max(0, safePage - 1))}
							>
								{t.pagination.prevPage}
							</button>
							<span
								className="muted-mono"
								data-testid={testIdPrefix ? `${testIdPrefix}-page-info` : undefined}
							>
								{t.pagination.pageOf(safePage + 1, totalPages)}
							</span>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								disabled={safePage >= totalPages - 1}
								data-testid={testIdPrefix ? `${testIdPrefix}-next` : undefined}
								onClick={() => setPage(Math.min(totalPages - 1, safePage + 1))}
							>
								{t.pagination.nextPage}
							</button>
						</div>
					</div>
				) : null}
			</div>
		);
	}

	const visible = items.length > limit ? items.slice(0, limit) : items;
	const remaining = items.length - visible.length;

	return (
		<div>
			<div className={className}>
				{visible.map((item) => (
					<div key={getKey(item)}>{renderItem(item)}</div>
				))}
			</div>
			{remaining > 0 ? (
				<div className="pagination-bar">
					<span className="muted-mono">{t.pagination.showingOf(visible.length, items.length)}</span>
					<div className="btn-row">
						<button
							type="button"
							className="btn btn-ghost btn-sm"
							onClick={() => setLimit((prev) => prev + step)}
						>
							{t.pagination.showMore(Math.min(step, remaining))}
						</button>
						<button
							type="button"
							className="btn btn-ghost btn-sm"
							onClick={() => setLimit(items.length)}
						>
							{t.pagination.showAll(items.length)}
						</button>
					</div>
				</div>
			) : null}
		</div>
	);
}

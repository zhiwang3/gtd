import { useEffect, useState, type ReactNode } from "react";
import { useT } from "../i18n.js";

export interface PaginatedListProps<T> {
	readonly items: readonly T[];
	readonly initialLimit?: number;
	readonly step?: number;
	readonly emptyText: string;
	readonly getKey: (item: T) => string;
	readonly renderItem: (item: T) => ReactNode;
	readonly className?: string;
}

export function PaginatedList<T>({
	items,
	initialLimit = 25,
	step = 50,
	emptyText,
	getKey,
	renderItem,
	className = "item-list",
}: PaginatedListProps<T>) {
	const t = useT();
	const [limit, setLimit] = useState(initialLimit);

	useEffect(() => {
		setLimit(initialLimit);
	}, [initialLimit, items.length]);

	if (items.length === 0) {
		return <p className="empty-state">{emptyText}</p>;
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

export interface ItemSubtitleProps {
	readonly dateText?: string | null | undefined;
	readonly dateOverdue?: boolean | undefined;
	readonly notes?: string | null | undefined;
	readonly testId?: string | undefined;
}

/**
 * Conditional subtitle matching Variant C:
 * - When a date/schedule string is present, show date first and collapse notes to an `≡` indicator with tooltip.
 * - When undated, show a 1-line truncated muted note preview if notes exist.
 */
export function ItemSubtitle({
	dateText,
	dateOverdue = false,
	notes,
	testId,
}: ItemSubtitleProps) {
	const trimmedDate = dateText?.trim() ?? "";
	const trimmedNotes = notes?.trim() ?? "";

	if (trimmedDate.length > 0) {
		return (
			<div className="row-subtitle" data-testid={testId}>
				<span className={dateOverdue ? "subtitle-date subtitle-date-overdue" : "subtitle-date"}>
					{trimmedDate}
				</span>
				{trimmedNotes.length > 0 ? (
					<span
						className="note-dot-icon"
						title={trimmedNotes}
						aria-label={trimmedNotes}
						data-testid={testId ? `${testId}-note-indicator` : undefined}
					>
						≡
					</span>
				) : null}
			</div>
		);
	}

	if (trimmedNotes.length > 0) {
		return (
			<div className="row-subtitle" data-testid={testId}>
				<span
					className="subtitle-note"
					title={trimmedNotes}
					data-testid={testId ? `${testId}-note-preview` : undefined}
				>
					{trimmedNotes}
				</span>
			</div>
		);
	}

	return null;
}

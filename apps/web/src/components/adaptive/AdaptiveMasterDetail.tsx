import type { ReactNode } from "react";

export interface AdaptiveMasterDetailProps {
	readonly mode: "split" | "stack";
	readonly hasSelection: boolean;
	readonly showDetailOnMobile: boolean;
	readonly onBackToList: () => void;
	readonly backLabel: string;
	readonly listContent: ReactNode;
	readonly detailContent: ReactNode;
}

export function AdaptiveMasterDetail({
	mode,
	hasSelection,
	showDetailOnMobile,
	onBackToList,
	backLabel,
	listContent,
	detailContent,
}: AdaptiveMasterDetailProps) {
	if (mode === "split") {
		return (
			<div className="project-master-detail" data-testid="browse-projects-panel">
				{listContent}
				{detailContent}
			</div>
		);
	}

	const showingDetail = showDetailOnMobile && hasSelection;

	return (
		<div className="project-master-detail project-master-detail-stack" data-testid="browse-projects-panel">
			{showingDetail ? (
				<>
					<div className="master-detail-back-bar">
						<button
							type="button"
							className="btn btn-ghost btn-sm master-detail-back-btn"
							data-testid="master-detail-back"
							onClick={onBackToList}
						>
							← {backLabel}
						</button>
					</div>
					{detailContent}
				</>
			) : (
				listContent
			)}
		</div>
	);
}

# Mobile responsive and M2 navigation

Adapts the Web UI for 393×852 mobile viewports (iPhone 15 Pro) with an M2 bottom dock, top bar for secondary navigation, bottom-drawer editors, iOS action sheets, and zero horizontal overflow or dock occlusion.

## Sub-features

- `mobile-m2-dock`: Fixed bottom dock (`[data-testid="mobile-bottom-dock"]`) houses Inbox (`tab-inbox` with badge), Today (`tab-today`), centered Create (`sidebar-create-btn`), Lookahead (`tab-lookahead`), and Review (`tab-review` with conflict badge).
- `mobile-topbar`: Sticky top bar (`[data-testid="mobile-topbar"]`) displays the active view title, language toggle (`header-lang-zh` / `header-lang-en`), sync indicator, All (`tab-projects`), and Settings (`tab-settings`).
- `mobile-bottom-sheets`: Create modal and Task, Project, and Recurrence editors render as 100dvh-safe bottom drawers with sticky header/footer and visualViewport keyboard clearance.
- `mobile-action-sheet`: Row overflow menus (`RowOverflowMenu`) render as portal iOS Action Sheets (`role="menu"`) with >=48px rows and a Cancel footer button.
- `mobile-master-detail`: Browse Projects switches from a split grid to list-then-detail drilldown with `[data-testid="master-detail-back"]`.
- `mobile-layout-safety`: All views pass `assertNoHorizontalOverflow`, `assertNoOcclusion` against `mobile-bottom-dock`, and `assertTouchTargets` (>=44px) at 393×852.

## How to get to it (user POV)

- Open the Web UI on a viewport `<= 760px` wide (such as iPhone 15 Pro `393×852`) or via Tailscale Serve HTTPS PWA URL.

## Driving it with verify-gtd-harness

Preconditions: Isolated stack launched with `--seed` and `doctor` returning `HEALTHY`.

- **Verify mobile chrome & no horizontal overflow**: Run `browser --mobile --viewport 393x852` visiting `[data-testid="tab-inbox"]`, `[data-testid="tab-today"]`, `[data-testid="tab-lookahead"]`, `[data-testid="tab-review"]`, `[data-testid="tab-projects"]`, and `[data-testid="tab-settings"]`, running `assertNoHorizontalOverflow` on each tab.
- **Verify bottom dock occlusion & touch targets**: Run `assertTouchTargets` on `[data-testid="mobile-bottom-dock"] button`, and `assertNoOcclusion` on bottom pagination/items against `[data-testid="mobile-bottom-dock"]`.
- **Verify bottom drawer & action sheet**: Click `[data-testid="sidebar-create-btn"]`, assert `[data-testid="create-modal"]` has no horizontal overflow, close with `Escape`, open `[data-testid^="today-more-"]`, and assert `role="menu"` items fit within `393×852`.
- **Capture proof**: Save `mobile-today.png` and `mobile-today.aria.txt`, confirming `consoleErrors: []` and `pageErrors: []`.

## Gotchas

- Always pass `--mobile` (or `--viewport 393x852`) to `verify-gtd-harness.mjs browser` when testing mobile layout; default viewport is `1440x900`.
- `tab-*`, `sidebar-create-btn`, and `tab-settings` keep identical `data-testid` values across desktop and mobile because only the active viewport's navigation tree mounts.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(SCRIPT_DIR, "..");
const REPO_ROOT = path.resolve(WEB_ROOT, "../..");
const DAEMON_MAIN = path.resolve(REPO_ROOT, "apps/daemon/dist/main.js");
const SEED_SCRIPT = path.resolve(WEB_ROOT, "scripts/seed-demo-data.mjs");
const CHROME_PATH =
	process.env.GTD_CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs, intervalMs = 80, label = "condition") {
	const deadline = Date.now() + timeoutMs;
	let lastErr;
	while (Date.now() < deadline) {
		try {
			const val = await predicate();
			if (val) return val;
		} catch (err) {
			lastErr = err;
		}
		await sleep(intervalMs);
	}
	throw new Error(
		`Timed out waiting for ${label} after ${timeoutMs} ms${lastErr ? `: ${lastErr.message}` : ""}`,
	);
}

function readLiveDaemonPortInfo(dataDir) {
	const portPath = path.join(dataDir, "daemon.port");
	if (!fs.existsSync(portPath)) return null;
	try {
		const info = JSON.parse(fs.readFileSync(portPath, "utf8"));
		if (!info || typeof info.pid !== "number" || typeof info.port !== "number" || !info.authToken) {
			return null;
		}
		process.kill(info.pid, 0);
		return info;
	} catch {
		return null;
	}
}

async function daemonHttpJson(portInfo, method, route, body) {
	const headers = {
		Authorization: `Bearer ${portInfo.authToken}`,
	};
	if (body !== undefined) {
		headers["Content-Type"] = "application/json";
	}
	const res = await fetch(`http://127.0.0.1:${portInfo.port}${route}`, {
		method,
		headers,
		body: body !== undefined ? JSON.stringify(body) : undefined,
	});
	const data = await res.json();
	return { status: res.status, data };
}

async function assertNoHorizontalOverflow(page, label) {
	const report = await page.evaluate(() => {
		const innerWidth = window.innerWidth;
		const scrollWidth = document.documentElement.scrollWidth;
		const offenders = [];
		const isClippedByAncestor = (el) => {
			let cur = el.parentElement;
			while (cur && cur !== document.documentElement) {
				const ox = window.getComputedStyle(cur).overflowX;
				if (ox === "auto" || ox === "scroll" || ox === "hidden" || ox === "clip") {
					return true;
				}
				cur = cur.parentElement;
			}
			return false;
		};
		for (const el of [document.body, ...document.body.querySelectorAll("*")]) {
			const style = window.getComputedStyle(el);
			if (style.display === "none" || style.visibility === "hidden") continue;
			const rect = el.getBoundingClientRect();
			if (rect.width === 0 || rect.height === 0) continue;
			if (style.position === "fixed" && (rect.left >= innerWidth || rect.right <= 0)) continue;
			if (rect.right > innerWidth + 1 && !isClippedByAncestor(el)) {
				offenders.push({
					tag: el.tagName.toLowerCase(),
					className: typeof el.className === "string" ? el.className : "",
					testId: el.getAttribute("data-testid"),
					right: Math.round(rect.right * 100) / 100,
					innerWidth,
				});
				if (offenders.length >= 15) break;
			}
		}
		return { scrollWidth, innerWidth, offenders };
	});
	assert.ok(
		report.scrollWidth <= report.innerWidth + 1 && report.offenders.length === 0,
		`[${label}] Horizontal overflow: ${JSON.stringify(report)}`,
	);
}

async function assertTouchTargets(page, selector, minPx, label) {
	const report = await page.evaluate(
		({ sel, min }) => {
			const els = Array.from(document.querySelectorAll(sel));
			const failures = [];
			let checked = 0;
			for (const el of els) {
				const style = window.getComputedStyle(el);
				if (style.display === "none" || style.visibility === "hidden") continue;
				const rect = el.getBoundingClientRect();
				if (rect.width === 0 && rect.height === 0) continue;
				checked += 1;
				if (rect.width + 0.5 < min || rect.height + 0.5 < min) {
					failures.push({
						tag: el.tagName.toLowerCase(),
						className: typeof el.className === "string" ? el.className : "",
						testId: el.getAttribute("data-testid"),
						width: Math.round(rect.width * 100) / 100,
						height: Math.round(rect.height * 100) / 100,
					});
				}
			}
			return { checked, failures };
		},
		{ sel: selector, min: minPx },
	);
	assert.ok(report.checked > 0, `[${label}] No visible elements matched ${selector}`);
	assert.deepEqual(report.failures, [], `[${label}] Touch targets < ${minPx}px: ${JSON.stringify(report.failures)}`);
}

async function assertNoOcclusion(page, targetSelector, label) {
	const loc = page.locator(targetSelector).first();
	await loc.waitFor({ state: "visible", timeout: 8_000 });
	await loc.scrollIntoViewIfNeeded();
	const res = await page.evaluate((sel) => {
		const targetEl = document.querySelector(sel);
		if (!targetEl) return { ok: false, reason: `Missing ${sel}` };
		const rect = targetEl.getBoundingClientRect();
		const cx = Math.min(window.innerWidth - 1, Math.max(0, rect.left + rect.width / 2));
		const cy = Math.min(window.innerHeight - 1, Math.max(0, rect.top + rect.height / 2));
		const topEl = document.elementFromPoint(cx, cy);
		const hitSelf = topEl !== null && (targetEl === topEl || targetEl.contains(topEl));
		const dock = document.querySelector('[data-testid="mobile-bottom-dock"]');
		const dockRect = dock ? dock.getBoundingClientRect() : null;
		const overlap = dockRect !== null && rect.bottom > dockRect.top + 1;
		return {
			ok: hitSelf && !overlap,
			targetBottom: rect.bottom,
			dockTop: dockRect ? dockRect.top : null,
			hitSelf,
		};
	}, targetSelector);
	assert.ok(res.ok, `[${label}] Occlusion detected: ${JSON.stringify(res)}`);
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-live-mobile-e2e-"));
process.env.GTD_DATA_DIR = tempDir;

let daemonChild = null;
let viteServer = null;
let browser = null;

try {
	assert.equal(fs.existsSync(DAEMON_MAIN), true, `Missing built daemon at ${DAEMON_MAIN}`);
	assert.equal(fs.existsSync(CHROME_PATH), true, `Missing Chrome at ${CHROME_PATH}`);

	const seedRes = spawnSync(process.execPath, [SEED_SCRIPT, "--db", path.join(tempDir, "gtd.db")], {
		cwd: REPO_ROOT,
		env: { ...process.env, GTD_DATA_DIR: tempDir },
		encoding: "utf8",
	});
	assert.equal(seedRes.status, 0, `Seed failed: ${seedRes.stderr || seedRes.stdout}`);

	daemonChild = spawn(process.execPath, [DAEMON_MAIN], {
		env: {
			...process.env,
			GTD_DATA_DIR: tempDir,
			GTD_PORT: "0",
			ALERT_TICK_INTERVAL_MS: "1000",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});

	const portInfo = await waitFor(() => readLiveDaemonPortInfo(tempDir), 10_000, 50, "daemon.port");

	viteServer = await createServer({
		configFile: path.resolve(WEB_ROOT, "vite.config.ts"),
		root: WEB_ROOT,
		logLevel: "silent",
		server: {
			host: "127.0.0.1",
			port: 0,
			strictPort: false,
		},
	});
	await viteServer.listen();
	const vitePort = viteServer.httpServer.address().port;
	const webUrl = `http://127.0.0.1:${vitePort}`;

	browser = await chromium.launch({
		executablePath: CHROME_PATH,
		headless: true,
	});
	const context = await browser.newContext({
		viewport: { width: 393, height: 852 },
		isMobile: true,
		hasTouch: true,
		deviceScaleFactor: 3,
	});
	const page = await context.newPage();

	const consoleErrors = [];
	const pageErrors = [];
	let expectConflict409 = false;
	page.on("console", (msg) => {
		if (msg.type() === "error") {
			const text = msg.text();
			if (expectConflict409 && text.includes("409 (Conflict)")) {
				return;
			}
			consoleErrors.push(text);
		}
	});
	page.on("pageerror", (err) => {
		pageErrors.push(err.message);
	});

	await page.goto(webUrl, { waitUntil: "networkidle" });
	await page.waitForSelector('main[data-ready="today"]');

	// 1. M2 shell chrome & touch targets & sync indicator
	assert.equal(await page.locator('[data-testid="app-sidebar"]').count(), 0);
	assert.equal(await page.locator('[data-testid="mobile-topbar"]').count(), 1);
	assert.equal(await page.locator('[data-testid="mobile-bottom-dock"]').count(), 1);
	assert.equal(
		await page.locator('[data-testid="mobile-sync-indicator"]').getAttribute("data-sync-state"),
		"online",
	);
	await assertNoHorizontalOverflow(page, "today-initial");
	await assertTouchTargets(page, '[data-testid="mobile-bottom-dock"] button', 44, "dock");
	await assertTouchTargets(page, '[data-testid="mobile-topbar"] button', 44, "topbar");
	await assertTouchTargets(page, '.check-circle', 44, "today-check-circle");
	await assertTouchTargets(page, '.priority-star-btn', 44, "today-star");
	await assertTouchTargets(page, '.more-btn', 44, "today-more");
	await assertNoOcclusion(page, '[data-testid="today-overdue-section"]', "today-overdue");

	// 2. ActionSheet + TodayView overdue inline reschedule with DatePicker bottom sheet
	const firstOverdueMore = page.locator('[data-testid^="overdue-more-"]').first();
	await firstOverdueMore.click();
	await page.waitForSelector('[data-testid="mobile-action-sheet"]');
	await assertNoHorizontalOverflow(page, "action-sheet");
	await assertTouchTargets(page, '[data-testid="mobile-action-sheet"] button', 48, "action-sheet-items");
	const rescheduleBtn = page.locator('[data-testid="mobile-action-sheet"] [role="menuitem"]').first();
	await rescheduleBtn.click();
	const inlineForm = page.locator('[data-testid^="overdue-inline-form-"]').first();
	await inlineForm.waitFor({ state: "visible" });
	await assertNoHorizontalOverflow(page, "today-inline-prompt");
	const pickerTrigger = inlineForm.locator(".picker-trigger").first();
	if ((await pickerTrigger.count()) > 0) {
		await pickerTrigger.click();
		await inlineForm.locator(".picker-popover").waitFor({ state: "visible" });
		await assertNoHorizontalOverflow(page, "mobile-datepicker-sheet");
		await inlineForm.locator(".picker-popover .picker-chips button").first().click();
	}
	await inlineForm.locator('[data-testid^="overdue-inline-confirm-"]').click();
	await inlineForm.waitFor({ state: "hidden" });

	// 3. Create bottom drawer (task / project / recurrence)
	await page.locator('[data-testid="sidebar-create-btn"]').click();
	await page.waitForSelector('[data-testid="create-modal"]');
	await assertNoHorizontalOverflow(page, "create-modal-quick");
	await page.locator('[data-testid="new-task-mode-project"]').click();
	await assertNoHorizontalOverflow(page, "create-modal-project");
	await page.locator('[data-testid="new-task-mode-recurrence"]').click();
	await assertNoHorizontalOverflow(page, "create-modal-recurrence");
	await page.locator('[data-testid="new-task-mode-quick"]').click();
	await page.locator('[data-testid="create-modal"] input[type="text"]').first().fill("Mobile Created Task");
	await page.locator('[data-testid="create-modal"] button[type="submit"]').first().click();
	await page.locator('[data-testid="create-modal"]').waitFor({ state: "hidden" });

	// 4. TaskEditor bottom drawer + soft keyboard viewport simulation + remote 409 conflict + cross-device sync
	await page.locator('[data-testid="tab-inbox"]').click();
	await page.waitForSelector('main[data-ready="inbox"]');
	await assertNoHorizontalOverflow(page, "inbox");

	// Remote write while page stays open on Inbox (no reload) -> auto-sync within 5s via dataRevision
	const remoteCreated = await daemonHttpJson(portInfo, "POST", "/tasks", {
		title: "Synced From Desktop",
	});
	assert.equal(remoteCreated.status, 201);
	await page.waitForFunction(
		() => document.querySelector('[data-testid="inbox-view"]')?.textContent?.includes("Synced From Desktop"),
		null,
		{ timeout: 6_000 },
	);
	const firstInboxCard = page.locator('[data-testid^="inbox-item-"]').first();
	const firstInboxTestId = await firstInboxCard.getAttribute("data-testid");
	const firstInboxTaskId = firstInboxTestId.replace("inbox-item-", "");
	await firstInboxCard.locator(".task-title").click();
	await page.waitForSelector('[data-testid="task-editor-modal"]');
	await assertNoHorizontalOverflow(page, "task-editor-sheet");

	// Simulate soft keyboard shrinking viewport height to 500px
	await page.locator("#te-title").focus();
	await page.setViewportSize({ width: 393, height: 500 });
	await sleep(280);
	const kbRects = await page.evaluate(() => {
		const input = document.getElementById("te-title")?.getBoundingClientRect();
		const footer = document
			.querySelector('[data-testid="task-editor-modal"] .editor-footer-actions')
			?.getBoundingClientRect();
		return { input, footer, innerHeight: window.innerHeight };
	});
	assert.ok(kbRects.input && kbRects.footer);
	assert.ok(
		kbRects.input.top >= 0 && kbRects.input.bottom <= kbRects.footer.top + 1 && kbRects.input.bottom <= 500,
		`Focused input occluded under simulated keyboard: ${JSON.stringify(kbRects)}`,
	);
	await page.setViewportSize({ width: 393, height: 852 });

	// Create concurrent remote edit on the open task to verify 409 conflict & Review merge on mobile
	const snapBeforeConflict = await daemonHttpJson(portInfo, "GET", "/snapshot");
	const targetTask = snapBeforeConflict.data.tasks.find((t) => t.id === firstInboxTaskId);
	assert.ok(targetTask);
	const remotePatch = await daemonHttpJson(portInfo, "PATCH", `/tasks/${encodeURIComponent(firstInboxTaskId)}`, {
		expectedVersion: targetTask.version,
		notes: "Remote desktop edit",
	});
	assert.equal(remotePatch.status, 200);

	await page.locator("#te-notes").fill("Mobile conflicting edit");
	expectConflict409 = true;
	await page.locator('[data-testid="task-editor-save"]').click();
	await page.waitForSelector('[data-testid="conflict-recorded-banner"]');
	expectConflict409 = false;
	await assertNoHorizontalOverflow(page, "conflict-banner-and-review");

	// 5. Lookahead & expanded project children (.review-child-task-row)
	await page.locator('[data-testid="tab-lookahead"]').click();
	await page.waitForSelector('main[data-ready="lookahead"]');
	await assertNoHorizontalOverflow(page, "lookahead");
	const firstBuffer = page.locator('[data-testid^="project-buffer-"]').first();
	if ((await firstBuffer.count()) > 0) {
		await firstBuffer.click();
		await assertNoHorizontalOverflow(page, "lookahead-expanded-children");
	}

	// 6. Review conflict merge & expanded project children
	await page.locator('[data-testid="tab-review"]').click();
	await page.waitForSelector('main[data-ready="review"]');
	await assertNoHorizontalOverflow(page, "review");
	const mergeBtn = page.locator('[data-testid^="conflict-item-"] .btn-primary').first();
	await mergeBtn.click();
	await page.waitForSelector('[data-testid^="conflict-merge-form-"]');
	await assertNoHorizontalOverflow(page, "review-conflict-merge-form");
	await page.locator('[data-testid^="conflict-merge-form-"] .picker-trigger').first().click();
	await page.locator('[data-testid^="conflict-merge-form-"] .picker-popover').first().waitFor({ state: "visible" });
	await assertNoHorizontalOverflow(page, "review-conflict-merge-datepicker");
	await page.locator('[data-testid^="conflict-merge-form-"] .picker-popover .picker-chips button').first().click();
	await page.locator('[data-testid^="conflict-merge-form-"] button[type="submit"]').first().click();
	await page.waitForSelector('[data-testid^="conflict-item-"]', { state: "detached" }).catch(() => {});

	// 7. Projects master-detail drilldown + ProjectEditor + RecurrenceEditor + Trash permanent delete
	await page.locator('[data-testid="tab-projects"]').click();
	await page.waitForSelector('main[data-ready="projects"]');
	await assertNoHorizontalOverflow(page, "browse-projects-list");
	assert.equal(await page.locator('[data-testid="project-detail-panel"]').count(), 0);
	await page.locator('[data-testid^="project-card-"]').first().click();
	await page.waitForSelector('[data-testid="project-detail-panel"]');
	await page.waitForSelector('[data-testid="master-detail-back"]');
	await assertNoHorizontalOverflow(page, "browse-project-detail");

	// Open ProjectEditor
	await page.locator('[data-testid^="open-project-editor-"]').first().click();
	await page.waitForSelector('[data-testid="project-editor-modal"]');
	await assertNoHorizontalOverflow(page, "project-editor-sheet");
	await page.keyboard.press("Escape");
	await page.locator('[data-testid="project-editor-modal"]').waitFor({ state: "hidden" });

	// Back to list
	await page.locator('[data-testid="master-detail-back"]').click();
	await page.waitForSelector('[data-testid="projects-list-panel"]');

	// Recurrences subtab + RecurrenceEditor
	await page.locator('[data-testid="browse-subtab-recurrences"]').click();
	await page.waitForSelector('[data-testid="browse-recurrences-panel"]');
	await assertNoHorizontalOverflow(page, "browse-recurrences");
	const firstRecCard = page.locator('[data-testid^="recurrence-card-"]').first();
	if ((await firstRecCard.count()) > 0) {
		await firstRecCard.click();
		await page.waitForSelector('[data-testid="recurrence-editor-modal"]');
		await assertNoHorizontalOverflow(page, "recurrence-editor-sheet");
		await page.keyboard.press("Escape");
		await page.locator('[data-testid="recurrence-editor-modal"]').waitFor({ state: "hidden" });
	}

	// Trash subtab + permanent delete confirm
	await page.locator('[data-testid="browse-subtab-trash"]').click();
	await page.waitForSelector('[data-testid="browse-trash-panel"]');
	await assertNoHorizontalOverflow(page, "browse-trash");
	const firstHardDel = page.locator('[data-testid^="hard-delete-task-"]').first();
	if ((await firstHardDel.count()) > 0) {
		await firstHardDel.click();
		await assertNoHorizontalOverflow(page, "browse-trash-confirm");
		await page.locator('[data-testid^="confirm-hard-delete-task-"]').first().click();
	}

	// 8. Settings + Dark mode + EN/ZH toggle
	await page.locator('[data-testid="tab-settings"]').click();
	await page.waitForSelector('main[data-ready="settings"]');
	await assertNoHorizontalOverflow(page, "settings-light");
	await page.locator('[data-testid="theme-btn-dark"]').click();
	assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
	assert.equal(
		await page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.getAttribute("content")),
		"#0b1120",
	);
	await assertNoHorizontalOverflow(page, "settings-dark");
	await page.locator('[data-testid="header-lang-en"]').click();
	assert.equal(await page.evaluate(() => document.documentElement.lang), "en");
	await assertNoHorizontalOverflow(page, "settings-dark-en");
	await page.locator('[data-testid="header-lang-zh"]').click();
	await page.locator('[data-testid="theme-btn-light"]').click();

	assert.deepEqual(consoleErrors, [], `Console errors: ${JSON.stringify(consoleErrors)}`);
	assert.deepEqual(pageErrors, [], `Page errors: ${JSON.stringify(pageErrors)}`);

	console.log(
		JSON.stringify(
			{
				status: "PASS",
				viewport: { width: 393, height: 852 },
				consoleErrors: 0,
				pageErrors: 0,
			},
			null,
			2,
		),
	);
} finally {
	if (browser) {
		await browser.close().catch(() => {});
	}
	if (viteServer) {
		await viteServer.close().catch(() => {});
	}
	if (daemonChild && daemonChild.exitCode === null) {
		const portInfo = readLiveDaemonPortInfo(tempDir);
		if (portInfo) {
			try {
				await daemonHttpJson(portInfo, "POST", "/shutdown", {});
			} catch {
				daemonChild.kill("SIGTERM");
			}
		} else {
			daemonChild.kill("SIGTERM");
		}
		await Promise.race([
			new Promise((resolve) => daemonChild.once("close", resolve)),
			sleep(5000),
		]);
	}
	fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

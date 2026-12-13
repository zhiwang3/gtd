import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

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

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(SCRIPT_DIR, "..");
const REPO_ROOT = path.resolve(WEB_ROOT, "../..");
const DAEMON_MAIN = path.resolve(REPO_ROOT, "apps/daemon/dist/main.js");
const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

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

function addDaysYmd(ymd, deltaDays) {
	const [y, m, d] = ymd.split("-").map(Number);
	const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
	return dt.toISOString().slice(0, 10);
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

async function pickCalendarDate(page, triggerSelector, targetYmd) {
	const trigger = page.locator(triggerSelector);
	await trigger.click();
	const pickerRoot = trigger.locator("..");
	const popover = pickerRoot.locator(".picker-popover");
	await popover.waitFor({ state: "visible" });

	const targetBtn = popover.locator(`button[data-date="${targetYmd}"]`);
	if ((await targetBtn.count()) > 0) {
		await targetBtn.click();
		return;
	}

	const firstDayBtn = popover.locator("button[data-date]").first();
	const currentMonthPrefix = (await firstDayBtn.getAttribute("data-date")).slice(0, 7);
	const targetMonthPrefix = targetYmd.slice(0, 7);
	const navIndex = targetMonthPrefix > currentMonthPrefix ? 1 : 0;

	for (let step = 0; step < 24; step += 1) {
		if ((await targetBtn.count()) > 0) {
			await targetBtn.click();
			return;
		}
		await popover.locator(".calendar-header button").nth(navIndex).click();
	}
	throw new Error(`Could not navigate DatePicker ${triggerSelector} to ${targetYmd}`);
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-live-web-e2e-"));
process.env.GTD_DATA_DIR = tempDir;

const LOCALE_ZH_PATH = path.resolve(WEB_ROOT, "src/locales/zh.json");
const LOCALE_EN_PATH = path.resolve(WEB_ROOT, "src/locales/en.json");
const UI_CONFIG_PATH = path.resolve(WEB_ROOT, "src/ui-config.json");
const ORIGINAL_ZH_JSON = fs.readFileSync(LOCALE_ZH_PATH, "utf8");
const ORIGINAL_EN_JSON = fs.readFileSync(LOCALE_EN_PATH, "utf8");
const ORIGINAL_UI_CONFIG_JSON = fs.readFileSync(UI_CONFIG_PATH, "utf8");

const ORIGINAL_ENABLE_UI_CALIBRATOR = process.env.VITE_ENABLE_UI_CALIBRATOR;
delete process.env.VITE_ENABLE_UI_CALIBRATOR;

let daemonChild = null;
let viteServer = null;
let calibratorViteServer = null;
let browser = null;

try {
	assert.equal(fs.existsSync(DAEMON_MAIN), true, `Missing built daemon at ${DAEMON_MAIN}`);
	assert.equal(fs.existsSync(CHROME_PATH), true, `Missing Chrome at ${CHROME_PATH}`);

	daemonChild = spawn(process.execPath, [DAEMON_MAIN], {
		env: {
			...process.env,
			GTD_DATA_DIR: tempDir,
			GTD_PORT: "0",
			ALERT_TICK_INTERVAL_MS: "1000",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});

	let daemonStderr = "";
	daemonChild.stderr.setEncoding("utf8");
	daemonChild.stderr.on("data", (chunk) => {
		daemonStderr += chunk;
	});

	const portInfo = await waitFor(
		() => {
			if (daemonChild.exitCode !== null) {
				throw new Error(`Daemon exited (${daemonChild.exitCode}): ${daemonStderr}`);
			}
			return readLiveDaemonPortInfo(tempDir);
		},
		10_000,
		50,
		"daemon.port discovery",
	);

	const healthRes = await daemonHttpJson(portInfo, "GET", "/health");
	assert.equal(healthRes.status, 200);
	const daemonTz = healthRes.data.timeZone;

	const todayRes = await daemonHttpJson(portInfo, "GET", "/windows/today");
	assert.equal(todayRes.status, 200);
	const todayLocal = todayRes.data.localDate;
	const yesterdayLocal = addDaysYmd(todayLocal, -2);
	const targetDate = addDaysYmd(todayLocal, 3);
	const deadlineDate = addDaysYmd(todayLocal, 10);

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
	const viteAddr = viteServer.httpServer.address();
	const webUrl = `http://127.0.0.1:${viteAddr.port}`;

	browser = await chromium.launch({
		executablePath: CHROME_PATH,
		headless: true,
	});
	const context = await browser.newContext();
	const page = await context.newPage();

	const consoleErrors = [];
	const pageErrors = [];
	const http4xx5xx = [];
	page.on("console", (msg) => {
		if (msg.type() === "error") {
			consoleErrors.push(msg.text());
		}
	});
	page.on("pageerror", (err) => {
		pageErrors.push(err.message);
	});
	page.on("response", (res) => {
		if (res.status() >= 400 && !res.url().includes("/tasks/")) {
			http4xx5xx.push(`${res.status()} ${res.url()}`);
		}
	});

	await page.goto(webUrl, { waitUntil: "domcontentloaded" });
	await page.waitForSelector('main[data-ready="today"]');

	// Assert default zh language, zero native date/time inputs, hidden timezone, hidden InProgress/Ready, Round 8 header cleanup, and seeded 4 fixed areas
	assert.equal(await page.evaluate(() => document.documentElement.lang), "zh-CN");
	assert.equal(await page.locator('input[type="date"], input[type="datetime-local"], input[type="time"]').count(), 0);
	assert.equal(await page.locator('[data-testid="today-inprogress-section"]').count(), 0);
	assert.equal(await page.locator('[data-testid="today-view"] h2').count(), 0);
	assert.equal(await page.locator('[data-testid="today-view"] .task-meta-line').count(), 0);
	assert.equal(await page.locator(".kbd-hint").count(), 0);
	assert.equal(await page.locator(".brand-cluster .muted-mono").count(), 0);
	assert.equal(await page.locator('[data-testid="app-sidebar"]').count(), 1);
	assert.ok((await page.locator('[data-testid="sidebar-create-btn"]').textContent())?.includes("新建"));
	assert.equal(await page.locator('[data-testid="tab-inbox"]').textContent(), "收集箱");
	assert.equal(await page.locator('[data-testid="tab-projects"]').textContent(), "全部");
	assert.equal(await page.locator('[data-testid="tab-settings"]').textContent(), "⚙");
	assert.equal(await page.locator('[data-testid="open-quick-capture-btn"]').count(), 0);
	assert.equal(await page.locator('[data-testid="dev-calibrator-toggle"]').count(), 0);
	assert.equal(await page.locator('[data-testid="wip-meter"]').count(), 0);
	const sidebarText = await page.locator('[data-testid="app-sidebar"]').textContent();
	assert.ok(sidebarText && !sidebarText.includes(daemonTz) && !sidebarText.includes("Asia/Shanghai"), `Sidebar must hide timezone, got: ${sidebarText}`);

	const initialSnap = await daemonHttpJson(portInfo, "GET", "/snapshot");
	const seededAreaIds = initialSnap.data.areas.filter((a) => a.deletedAt === null).map((a) => a.id).sort();
	assert.deepEqual(seededAreaIds, ["area-life", "area-other", "area-study", "area-work"]);

	// 1. Verify QuickCapture hotkeys ('c' / 'Ctrl+K') are removed; create Live Alpha & Live Beta via Create ('1') + Inbox isolation check
	await page.keyboard.press("c");
	assert.equal(await page.locator('[data-testid="quick-capture-modal"]').count(), 0);
	await page.keyboard.press("Control+k");
	assert.equal(await page.locator('[data-testid="quick-capture-modal"]').count(), 0);

	await page.keyboard.press("1");
	await page.waitForSelector('main[data-ready="inbox"]');
	await page.waitForSelector('[data-testid="inline-quick-create-form"]');
	assert.equal(await page.locator('[data-testid="inline-qc-details"]').count(), 0);
	const taskExpandToggle = page.locator('[data-testid="inline-qc-expand-toggle"]');
	assert.equal(await taskExpandToggle.textContent(), "▾");
	assert.equal(await taskExpandToggle.getAttribute("aria-expanded"), "false");
	await taskExpandToggle.click();
	assert.equal(await taskExpandToggle.textContent(), "▴");
	assert.equal(await taskExpandToggle.getAttribute("aria-expanded"), "true");
	assert.equal(await page.locator('[data-testid="inline-qc-alert"]').count(), 0);

	const taskDateRowRects = await page.evaluate(() => {
		const grid = document.querySelector('[data-testid="inline-quick-create-form"] .detail-grid');
		const schedLabel = grid?.querySelector('label[for="inline-qc-scheduled"]')?.getBoundingClientRect();
		const schedCtrl = document.getElementById("inline-qc-scheduled")?.getBoundingClientRect();
		const dlLabel = grid?.querySelector('label[for="inline-qc-dl-date"]')?.getBoundingClientRect();
		const dlCtrl = document.getElementById("inline-qc-dl-date")?.getBoundingClientRect();
		return { schedLabel, schedCtrl, dlLabel, dlCtrl };
	});
	assert.ok(taskDateRowRects.schedCtrl && taskDateRowRects.dlCtrl && taskDateRowRects.schedLabel && taskDateRowRects.dlLabel);
	assert.ok(taskDateRowRects.dlCtrl.left > taskDateRowRects.schedCtrl.right, "Deadline must sit beside Start Date on the same row");
	assert.ok(
		Math.abs(taskDateRowRects.schedLabel.top - taskDateRowRects.dlLabel.top) <= 1,
		`Task date labels misaligned: ${taskDateRowRects.schedLabel.top} vs ${taskDateRowRects.dlLabel.top}`,
	);
	assert.ok(
		Math.abs(taskDateRowRects.schedCtrl.top - taskDateRowRects.dlCtrl.top) <= 1,
		`Task date controls misaligned: ${taskDateRowRects.schedCtrl.top} vs ${taskDateRowRects.dlCtrl.top}`,
	);
	assert.ok(
		Math.abs(taskDateRowRects.schedCtrl.height - taskDateRowRects.dlCtrl.height) <= 1,
		`Task date control heights differ: ${taskDateRowRects.schedCtrl.height} vs ${taskDateRowRects.dlCtrl.height}`,
	);
	await taskExpandToggle.click();
	assert.equal(await page.locator('[data-testid="inline-qc-details"]').count(), 0);

	await page.fill("#inline-qc-title", "Live Alpha");
	await page.click('[data-testid="inline-qc-submit"]');
	await page.locator('[data-testid="inline-qc-success"]', { hasText: "已新建并放入：收集箱" }).waitFor({ state: "visible" });
	await page.locator('[data-testid^="inbox-item-"]', { hasText: "Live Alpha" }).waitFor({ state: "visible" });

	await page.fill("#inline-qc-title", "Live Beta");
	await page.click('[data-testid="inline-qc-submit"]');
	await page.locator('[data-testid="inline-qc-success"]', { hasText: "已新建并放入：收集箱" }).waitFor({ state: "visible" });
	await page.locator('[data-testid^="inbox-item-"]', { hasText: "Live Beta" }).waitFor({ state: "visible" });

	// Create an Inbox task with today's scheduled & committed dates -> verify Inbox isolation in Today & Lookahead, and Today-only Top Quick-Add Bar!
	const isoProbeRes = await daemonHttpJson(portInfo, "POST", "/tasks", {
		title: "Inbox Isolation Probe",
		scheduled: todayLocal,
		committedForDate: todayLocal,
	});
	assert.equal(isoProbeRes.status, 201);

	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	assert.equal(await page.locator('text="Inbox Isolation Probe"').count(), 0);
	const todayQuickForm = page.locator('[data-testid="today-quick-add-form"]');
	await todayQuickForm.waitFor({ state: "visible" });
	assert.equal(await todayQuickForm.locator('[data-testid="today-quick-add-expand-toggle"]').count(), 0);
	assert.equal(await todayQuickForm.locator('[data-testid="today-quick-add-submit"]').textContent(), "加入今日");
	await page.fill('[data-testid="today-quick-add-input"]', "Today Quick Probe");
	await page.click('[data-testid="today-quick-add-submit"]');
	await page.locator('[data-testid="today-quick-add-success"]', { hasText: "已新建并放入：今日 · 今日任务" }).waitFor({ state: "visible" });
	const todayQuickRow = page.locator('[data-testid="today-committed-section"] [data-testid^="today-item-"]', { hasText: "Today Quick Probe" });
	await todayQuickRow.waitFor({ state: "visible" });
	await todayQuickRow.locator('[data-testid^="today-complete-"]').click();
	await todayQuickRow.waitFor({ state: "detached" });

	await page.keyboard.press("3");
	await page.waitForSelector('main[data-ready="lookahead"]');
	assert.equal(await page.locator('text="Inbox Isolation Probe"').count(), 0);
	assert.equal(await page.locator('[data-testid="today-quick-add-form"]').count(), 0);

	// 2. Settings ('6'): verify hidden h2, area CRUD, nudge window, vacationMode, & 3 hidden fields (#set-wip-cap, #set-default-alert, #set-tick-ms), set todayWipCap = 2 via daemon and verify Save preserves it
	const wipPatchRes = await daemonHttpJson(portInfo, "PATCH", "/settings", { todayWipCap: 2 });
	assert.equal(wipPatchRes.status, 200);
	await page.keyboard.press("6");
	await page.waitForSelector('main[data-ready="settings"]');
	assert.equal(await page.locator('[data-testid="settings-view"] h2').count(), 0);
	assert.equal(await page.locator('[data-testid="create-area-form"]').count(), 0);
	assert.equal(await page.locator("#set-nudge-start, #set-nudge-end, #set-vacation").count(), 0);
	assert.equal(await page.locator("#set-wip-cap, #set-default-alert, #set-tick-ms").count(), 0);
	assert.equal(await page.locator('label[for="set-ip-aging"]').textContent(), "老化天数");
	assert.equal(await page.locator("#set-ip-aging").inputValue(), "7");
	assert.equal(await page.locator("#set-someday-days").inputValue(), "14");
	assert.equal(await page.locator('[data-testid^="settings-area-"]').count(), 5);
	await page.click('[data-testid="settings-form"] button[type="submit"]');
	await page.waitForSelector('text="设置已保存。"');
	const snapAfterSettingsSave = await daemonHttpJson(portInfo, "GET", "/snapshot");
	assert.equal(snapAfterSettingsSave.data.settings.todayWipCap, 2);

	// 3. Switch to Create ('1'): verify no h2, "收集箱" heading, 3 creation tabs (任务/项目/周期任务), no quick-capture button, no Recycle Bin
	await page.keyboard.press("1");
	await page.waitForSelector('main[data-ready="inbox"]');
	assert.equal(await page.locator('[data-testid="inbox-view"] h2').count(), 0);
	assert.ok((await page.locator('[data-testid="inbox-tasks-section"] h3').textContent())?.startsWith("收集箱 ("));
	assert.equal(await page.locator('[data-testid="inbox-open-quick-capture"]').count(), 0);
	await page.waitForSelector('text="Live Alpha"');
	await page.waitForSelector('text="Live Beta"');
	assert.equal(await page.locator('[data-testid="inbox-recycle-bin"]').count(), 0);
	assert.equal(await page.locator('[data-testid="inbox-batch-form"]').count(), 0);
	assert.equal(await page.locator('[data-testid^="edit-task-"]').count(), 0);
	assert.equal(await page.locator('button:has-text("整理...")').count(), 0);
	assert.equal(await page.locator('[data-testid="inbox-view"] [data-testid^="new-task-mode-"]').count(), 0);
	// Sidebar "+ 新建" modal exposes all 3 creation modes (Task / Project / Recurrence)
	await page.click('[data-testid="sidebar-create-btn"]');
	await page.locator('[data-testid="create-modal"]').waitFor({ state: "visible" });
	assert.equal(await page.locator('[data-testid="create-modal"] [data-testid^="new-task-mode-"]').count(), 3);
	await page.keyboard.press("Escape");
	await page.locator('[data-testid="create-modal"]').waitFor({ state: "detached" });

	// Soft-delete Inbox Isolation Probe in TaskEditor -> recall from Browse Trash back to Create ('1')
	const probeCard = page.locator('[data-testid^="inbox-item-"]', { hasText: "Inbox Isolation Probe" });
	await probeCard.click();
	const taskEditor = page.locator('[data-testid="task-editor-modal"]');
	await taskEditor.waitFor({ state: "visible" });
	assert.equal(await taskEditor.locator('[data-testid="task-editor-entity-badge"]').textContent(), "任务");
	const taskEditorText = await taskEditor.textContent();
	assert.ok(taskEditorText && !/ID:|创建时间|更新时间/.test(taskEditorText), `Unexpected metadata in TaskEditor: ${taskEditorText}`);
	assert.equal(await taskEditor.locator(".editor-footer-actions .btn-sm").count(), 0);
	const taskFooterBtns = await taskEditor.locator(".editor-footer-actions button").evaluateAll((els) =>
		els.map((el) => Math.round(el.getBoundingClientRect().height)),
	);
	assert.equal(taskFooterBtns.length, 2);
	assert.equal(taskFooterBtns[0], taskFooterBtns[1]);
	assert.equal(await taskEditor.locator('[data-testid="task-editor-transition-form"]').count(), 0);
	const probeStatusValues = await taskEditor
		.locator('[data-testid="task-editor-status"] input[type="radio"]')
		.evaluateAll((els) => els.map((el) => el.value));
	assert.deepEqual(probeStatusValues, ["Inbox", "Active", "Waiting", "Someday", "Done", "Dropped"]);
	assert.equal(await taskEditor.locator('[data-testid="task-editor-status-Done"]').isDisabled(), true);
	// Inbox status hides scheduled, deadline, leadDays, followUp
	assert.equal(await taskEditor.locator("#te-scheduled, #te-dl-date, #te-lead, #te-follow-up").count(), 0);
	await taskEditor.locator('[data-testid="task-editor-delete"]').click();
	assert.equal(await taskEditor.locator('[data-testid="task-editor-delete-zone"] select').count(), 0);
	assert.equal(await taskEditor.locator('[data-testid="task-editor-confirm-delete"]').textContent(), "确认");
	assert.equal(await taskEditor.locator('[data-testid="task-editor-delete-zone"] button').count(), 2);
	await taskEditor.locator('[data-testid="task-editor-confirm-delete"]').click();
	await taskEditor.waitFor({ state: "detached" });
	await probeCard.waitFor({ state: "detached" });

	// Also seed an Active task with scheduled=targetDate, soft-delete it, and verify Trash Restore returns it to Active (not Inbox)
	const activeRestoreCreateRes = await daemonHttpJson(portInfo, "POST", "/tasks", {
		title: "Restore Original Active Probe",
		scheduled: targetDate,
	});
	assert.equal(activeRestoreCreateRes.status, 201);
	const activeRestoreTriageRes = await daemonHttpJson(
		portInfo,
		"POST",
		`/tasks/${activeRestoreCreateRes.data.task.id}/triage`,
		{
			expectedVersion: activeRestoreCreateRes.data.task.version,
			targetStatus: "Active",
		},
	);
	assert.equal(activeRestoreTriageRes.status, 200);
	const activeRestoreDelRes = await daemonHttpJson(
		portInfo,
		"DELETE",
		`/tasks/${activeRestoreCreateRes.data.task.id}`,
		{ expectedVersion: activeRestoreTriageRes.data.task.version },
	);
	assert.equal(activeRestoreDelRes.status, 200);

	await page.keyboard.press("5");
	await page.waitForSelector('main[data-ready="projects"]');
	await page.click('[data-testid="browse-subtab-trash"]');
	const trashBody = page.locator('[data-testid="browse-trash-panel"]');
	await trashBody.waitFor({ state: "visible" });
	const trashProbeRow = trashBody.locator('[data-testid^="trash-task-"]', { hasText: "Inbox Isolation Probe" });
	await trashProbeRow.waitFor({ state: "visible" });
	assert.equal(await trashProbeRow.locator('[data-testid^="recall-task-"]').textContent(), "恢复");
	await trashProbeRow.locator('[data-testid^="recall-task-"]').click();
	await trashProbeRow.waitFor({ state: "detached" });

	const trashActiveRow = trashBody.locator('[data-testid^="trash-task-"]', {
		hasText: "Restore Original Active Probe",
	});
	await trashActiveRow.waitFor({ state: "visible" });
	assert.equal(await trashActiveRow.locator('[data-testid^="recall-task-"]').textContent(), "恢复");
	await trashActiveRow.locator('[data-testid^="recall-task-"]').click();
	await trashActiveRow.waitFor({ state: "detached" });

	const snapAfterActiveRestore = await daemonHttpJson(portInfo, "GET", "/snapshot");
	const restoredActiveTask = snapAfterActiveRestore.data.tasks.find(
		(t) => t.id === activeRestoreCreateRes.data.task.id,
	);
	assert.ok(restoredActiveTask, "Restored Active probe missing");
	assert.equal(restoredActiveTask.deletedAt, null);
	assert.equal(restoredActiveTask.lifecycle.status, "Active");
	assert.equal(restoredActiveTask.scheduled, targetDate);

	await page.click('[data-testid="browse-subtab-tasks"]');
	await page
		.locator('[data-testid="browse-tasks-panel"] [data-testid^="browse-task-"]', {
			hasText: "Restore Original Active Probe",
		})
		.waitFor({ state: "visible" });
	// Clean up restored Active probe so Lookahead/other checks remain unaffected
	await daemonHttpJson(portInfo, "POST", `/tasks/${restoredActiveTask.id}/transition`, {
		expectedVersion: restoredActiveTask.version,
		targetStatus: "Done",
	});

	// Clean up probe back in New Task ('1') by abandoning via unified Status selector + Save (auto-closes)
	await page.keyboard.press("1");
	await page.waitForSelector('main[data-ready="inbox"]');
	await probeCard.waitFor({ state: "visible" });
	await probeCard.click();
	await taskEditor.waitFor({ state: "visible" });
	assert.equal(await taskEditor.locator("#te-trans-drop-reason").count(), 0);
	await taskEditor.locator('[data-testid="task-editor-status-Dropped"]').click();
	await taskEditor.locator('[data-testid="task-editor-save"]').click();
	await taskEditor.waitFor({ state: "detached" });
	await probeCard.waitFor({ state: "detached" });

	// Click Live Alpha bar -> switch status to Active -> verify conditional Start Date & Hard Deadline appear (leadDays hidden until deadline set) -> Save auto-closes
	const alphaCard = page.locator('[data-testid^="inbox-item-"]', { hasText: "Live Alpha" });
	await alphaCard.locator('[data-testid="alert-color-bar-none"]').waitFor({ state: "visible" });
	const noneBarBg = await alphaCard
		.locator('[data-testid="alert-color-bar-none"]')
		.evaluate((el) => getComputedStyle(el).backgroundColor);
	assert.equal(noneBarBg, "rgba(0, 0, 0, 0)");
	await alphaCard.click();
	await taskEditor.waitFor({ state: "visible" });
	assert.equal(await taskEditor.locator('[data-testid="task-editor-add-today"], #te-priority, #te-tags, #te-defer').count(), 0);
	await taskEditor.locator('[data-testid="task-editor-status-Active"]').click();
	await taskEditor.locator("#te-scheduled").waitFor({ state: "visible" });
	assert.equal(await taskEditor.locator("#te-lead").count(), 0);
	await pickCalendarDate(page, "#te-dl-date", todayLocal);
	await taskEditor.locator("#te-lead").waitFor({ state: "visible" });
	await taskEditor.locator("#te-dl-date").click();
	await page.locator('.picker-popover button:has-text("清除")').click();
	assert.equal(await taskEditor.locator("#te-lead").count(), 0);
	await pickCalendarDate(page, "#te-scheduled", todayLocal);
	await taskEditor.locator('[data-testid="task-editor-save"]').click();
	await taskEditor.waitFor({ state: "detached" });
	await alphaCard.waitFor({ state: "detached" });

	// Click Live Beta bar -> switch status to Active + set scheduled = todayLocal -> Save auto-closes
	const betaCard = page.locator('[data-testid^="inbox-item-"]', { hasText: "Live Beta" });
	await betaCard.click();
	await taskEditor.waitFor({ state: "visible" });
	await taskEditor.locator('[data-testid="task-editor-status-Active"]').click();
	await pickCalendarDate(page, "#te-scheduled", todayLocal);
	await taskEditor.locator('[data-testid="task-editor-save"]').click();
	await taskEditor.waitFor({ state: "detached" });
	await betaCard.waitFor({ state: "detached" });

	// Capture Live Gamma via expanded Task create in Create ('1'): default area-other & Active, pick area-work, set scheduled = todayLocal -> reveals PopupAlertDotToggle (Nudge) and routes directly to Today · Due Today
	const inlineForm = page.locator('[data-testid="inline-quick-create-form"]');
	await page.click('[data-testid="inline-qc-expand-toggle"]');
	await page.locator('[data-testid="inline-qc-details"]').waitFor({ state: "visible" });
	assert.equal(await inlineForm.locator('input[type="date"]').count(), 0);
	assert.equal(await inlineForm.locator('[data-testid="inline-qc-area-area-other"]').isChecked(), true);
	assert.equal(await inlineForm.locator('[data-testid="inline-qc-status-Active"]').isChecked(), true);
	assert.equal(await inlineForm.locator('[data-testid="inline-qc-alert"]').count(), 0);
	await page.click('[data-testid="inline-qc-area-area-work"]');
	await pickCalendarDate(page, "#inline-qc-scheduled", todayLocal);
	const inlineDot = inlineForm.locator('[data-testid="inline-qc-alert"]');
	await inlineDot.waitFor({ state: "visible" });
	assert.equal(await inlineDot.getAttribute("aria-checked"), "false");
	await page.fill("#inline-qc-title", "Live Gamma");
	await page.click('[data-testid="inline-qc-submit"]');
	await page.locator('[data-testid="inline-qc-success"]', { hasText: "已新建并放入：今日 · 到期" }).waitFor({ state: "visible" });
	await page.click('[data-testid="inline-qc-expand-toggle"]');

	// Switch to Today to inspect view alert bar and star Live Gamma right in Due Today!
	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	const gammaDueCard = page.locator('[data-testid^="scheduled-candidate-"]', { hasText: "Live Gamma" });
	await gammaDueCard.waitFor({ state: "visible" });
	await gammaDueCard.locator('[data-testid="alert-color-bar-view"]').waitFor({ state: "visible" });
	const gammaStar = gammaDueCard.locator('[data-testid^="priority-star-"]');
	assert.equal(await gammaStar.textContent(), "☆");
	await gammaStar.click();
	await waitFor(async () => (await gammaStar.textContent()) === "★", 3000, 50, "Due Today star toggle");

	// Also seed a task with hardDeadline = todayLocal (Due Today: 硬截止到期)
	const dueDlRes = await daemonHttpJson(portInfo, "POST", "/tasks", {
		title: "Today Hard Deadline Candidate",
		hardDeadline: { kind: "date", date: todayLocal, tz: daemonTz },
	});
	assert.equal(dueDlRes.status, 201);
	await daemonHttpJson(portInfo, "POST", `/tasks/${dueDlRes.data.task.id}/triage`, {
		expectedVersion: dueDlRes.data.task.version,
		targetStatus: "Active",
	});

	// 4. Today ('2'): verify Round 8 headings ("今日任务", "到期"), hidden h2 & .task-meta-line, hidden Ready, pull Alpha, Beta, Gamma -> triggers Soft WIP 3 / 2, and Focus sync
	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	assert.equal(await page.locator('[data-testid="wip-meter"]').count(), 0);
	assert.equal(await page.locator('[data-testid="today-inprogress-section"]').count(), 0);
	assert.equal(await page.locator('[data-testid="today-view"] h2').count(), 0);
	assert.equal(await page.locator('[data-testid="today-view"] .task-meta-line').count(), 0);
	assert.equal(await page.locator('button:has-text("开始"), button:has-text("暂停")').count(), 0);
	assert.equal(await page.locator('[data-testid^="edit-task-"]').count(), 0);
	assert.ok((await page.locator('[data-testid="today-committed-section"] h3').textContent())?.startsWith("今日任务 ("));

	const dueSection = page.locator('[data-testid="today-scheduled-section"]');
	assert.ok((await dueSection.locator("h3").textContent())?.startsWith("到期"));
	await dueSection.locator('[data-testid^="scheduled-candidate-"]', { hasText: "Live Alpha" }).locator('[data-testid^="due-kind-badge-"]').filter({ hasText: "到期" }).waitFor({ state: "visible" });
	await dueSection.locator('[data-testid^="scheduled-candidate-"]', { hasText: "Today Hard Deadline Candidate" }).locator('[data-testid^="due-kind-badge-"]').filter({ hasText: "到期" }).waitFor({ state: "visible" });

	for (const title of ["Live Alpha", "Live Beta", "Live Gamma"]) {
		const cand = page.locator('[data-testid^="scheduled-candidate-"]', { hasText: title });
		await cand.locator('[data-testid^="today-toggle-"]').click();
		await cand.waitFor({ state: "detached" });
	}
	const wipBanner = await page.waitForSelector('[data-testid="wip-warning-banner"]');
	const wipBannerText = await wipBanner.textContent();
	assert.ok(wipBannerText && wipBannerText.includes("3 / 2"), `Expected WIP 3 / 2 in banner, got: ${wipBannerText}`);
	const todayMainInitial = await page.locator("main").textContent();
	assert.ok(todayMainInitial && !/就绪|Ready|计划|今日承诺/.test(todayMainInitial), `Today must hide Ready/计划/今日承诺, got: ${todayMainInitial}`);

	// Sidebar Area Focus <select> is removed; setting Focus inside Settings filters TodayView automatically
	assert.equal(await page.locator(".sidebar-focus-select").count(), 0);
	const alphaIdForFocus = (await daemonHttpJson(portInfo, "GET", "/snapshot")).data.tasks.find((t) => t.title === "Live Alpha").id;
	await page.keyboard.press("6");
	await page.waitForSelector('main[data-ready="settings"]');
	await page.click('[data-testid="settings-area-area-work"]');
	await page.click('[data-testid="settings-form"] button[type="submit"]');
	await page.waitForSelector('text="设置已保存。"');
	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	await page.locator(`[data-testid="today-item-${alphaIdForFocus}"]`).waitFor({ state: "detached" });
	await page.locator('[data-testid="today-committed-section"]', { hasText: "Live Gamma" }).waitFor({ state: "visible" });
	await page.keyboard.press("6");
	await page.waitForSelector('main[data-ready="settings"]');
	await page.click('[data-testid="settings-area-all"]');
	await page.click('[data-testid="settings-form"] button[type="submit"]');
	await page.waitForSelector('text="设置已保存。"');
	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	await page.locator('[data-testid="today-committed-section"]', { hasText: "Live Alpha" }).waitFor({ state: "visible" });

	// Click Live Alpha bar in Today -> edit notes in TaskEditor (auto-closes on Save)
	const alphaTodayRow = page.locator('[data-testid^="today-item-"]', { hasText: "Live Alpha" });
	await alphaTodayRow.click();
	await taskEditor.waitFor({ state: "visible" });
	await taskEditor.locator("#te-notes").fill("Updated in TaskEditor");
	await taskEditor.locator('[data-testid="task-editor-save"]').click();
	await taskEditor.waitFor({ state: "detached" });
	// Dated task with notes collapses notes into "≡" indicator in ItemSubtitle
	await alphaTodayRow.locator('[data-testid$="-note-indicator"]').waitFor({ state: "visible" });

	// Transition Live Gamma to Waiting via TaskEditor -> verifies Today committed shows [Done, Remove, ★] cleanly and waitingOn === "外部"
	const gammaTodayRow = page.locator('[data-testid^="today-item-"]', { hasText: "Live Gamma" });
	assert.equal(await gammaTodayRow.locator('button:has-text("等待")').count(), 0);
	assert.equal(await gammaTodayRow.locator('button:has-text("放弃")').count(), 0);
	await gammaTodayRow.click();
	await taskEditor.waitFor({ state: "visible" });
	await taskEditor.locator('[data-testid="task-editor-status-Waiting"]').click();
	await taskEditor.locator('[data-testid="task-editor-save"]').click();
	await taskEditor.waitFor({ state: "detached" });
	await waitFor(
		async () => {
			const snap = await daemonHttpJson(portInfo, "GET", "/snapshot");
			const g = snap.data.tasks.find((t) => t.title === "Live Gamma");
			return g && g.lifecycle.status === "Waiting" && g.lifecycle.waitingOn === "外部";
		},
		4000,
		80,
		"Gamma Waiting auto waitingOn=外部",
	);
	assert.equal(await gammaTodayRow.locator('[data-testid^="today-activate-"]').count(), 0);

	// 5. Gentle Overdue Triage (all 3 kinds: scheduled, hardDeadline, waitingFollowUp)
	const overdueSchedRes = await daemonHttpJson(portInfo, "POST", "/tasks", {
		title: "Overdue Expense Report",
		committedForDate: yesterdayLocal,
	});
	assert.equal(overdueSchedRes.status, 201);
	await daemonHttpJson(portInfo, "POST", `/tasks/${overdueSchedRes.data.task.id}/triage`, {
		expectedVersion: overdueSchedRes.data.task.version,
		targetStatus: "Active",
	});

	const overdueDlRes = await daemonHttpJson(portInfo, "POST", "/tasks", {
		title: "Overdue Filing Deadline",
		hardDeadline: { kind: "date", date: yesterdayLocal, tz: daemonTz },
	});
	assert.equal(overdueDlRes.status, 201);
	await daemonHttpJson(portInfo, "POST", `/tasks/${overdueDlRes.data.task.id}/triage`, {
		expectedVersion: overdueDlRes.data.task.version,
		targetStatus: "Active",
	});

	const overdueFuRes = await daemonHttpJson(portInfo, "POST", "/tasks", {
		title: "Overdue Vendor FollowUp",
	});
	assert.equal(overdueFuRes.status, 201);
	await daemonHttpJson(portInfo, "POST", `/tasks/${overdueFuRes.data.task.id}/triage`, {
		expectedVersion: overdueFuRes.data.task.version,
		targetStatus: "Waiting",
		waitingOn: "外部",
		followUpAt: `${yesterdayLocal}T01:00:00.000Z`,
	});

	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	assert.equal(await page.locator('[data-testid="overdue-triage-form"]').count(), 0);
	assert.ok((await page.locator('[data-testid="today-overdue-section"] h3').textContent())?.startsWith("逾期 ("));
	assert.equal(await page.locator('[data-testid="today-view"] .task-meta-line').count(), 0);

	// 5a) Scheduled overdue -> single-row Add to Today ([改期, 加入今日 (primary), 完成, ★])
	const overdueSchedRow = page.locator('[data-testid^="overdue-item-"]', { hasText: "Overdue Expense Report" });
	await overdueSchedRow.locator('[data-testid^="overdue-kind-badge-"]').filter({ hasText: "开始日期逾期" }).waitFor({ state: "visible" });
	assert.equal(await overdueSchedRow.locator('input[type="checkbox"]').count(), 0);
	assert.equal(await overdueSchedRow.locator('[data-testid^="overdue-wait-"]').count(), 0);
	assert.equal(await overdueSchedRow.locator('[data-testid^="overdue-drop-"]').count(), 0);
	await overdueSchedRow.locator('[data-testid^="overdue-today-"]').click();
	await overdueSchedRow.waitFor({ state: "detached" });
	await page.locator('[data-testid="today-committed-section"]', { hasText: "Overdue Expense Report" }).waitFor({ state: "visible" });

	// 5b) HardDeadline overdue -> per-item Reschedule Deadline (via ⋯ menu, moves to deadlineDate -> Lookahead)
	const overdueDlRow = page.locator('[data-testid^="overdue-item-"]', { hasText: "Overdue Filing Deadline" });
	await overdueDlRow.locator('[data-testid^="overdue-kind-badge-"]').filter({ hasText: "截止日期逾期" }).waitFor({ state: "visible" });
	await overdueDlRow.locator('[data-testid^="overdue-more-"]').click();
	await overdueDlRow.locator('[data-testid^="overdue-reschedule-dl-"]').click();
	const dlForm = overdueDlRow.locator('[data-testid^="overdue-inline-form-"]');
	await pickCalendarDate(page, `#overdue-item-dl-${overdueDlRes.data.task.id}-date`, deadlineDate);
	await dlForm.locator('[data-testid^="overdue-inline-confirm-"]').click();
	await overdueDlRow.waitFor({ state: "detached" });

	// 5c) WaitingFollowUp overdue -> verify NO Wait button, click Add to Today -> enters Committed & becomes Active!
	const overdueFuRow = page.locator('[data-testid^="overdue-item-"]', { hasText: "Overdue Vendor FollowUp" });
	await overdueFuRow.locator('[data-testid^="overdue-kind-badge-"]').filter({ hasText: "跟进日期逾期" }).waitFor({ state: "visible" });
	assert.equal(await overdueFuRow.locator('[data-testid^="overdue-wait-"]').count(), 0);
	await overdueFuRow.locator('[data-testid^="overdue-today-"]').click();
	await overdueFuRow.waitFor({ state: "detached" });
	const committedFuRow = page.locator('[data-testid="today-committed-section"] [data-testid^="today-item-"]', { hasText: "Overdue Vendor FollowUp" });
	await committedFuRow.waitFor({ state: "visible" });
	await waitFor(
		async () => {
			const snap = await daemonHttpJson(portInfo, "GET", "/snapshot");
			const fu = snap.data.tasks.find((t) => t.title === "Overdue Vendor FollowUp");
			return fu && fu.lifecycle.status === "Active";
		},
		4000,
		80,
		"Overdue waitingFollowUp Add to Today activates Waiting->Active",
	);

	// 6. Create Project & Recurrence in Global Create Modal (+ 新建), then manage in Browse ('5') + RecurrenceEditor
	await page.click('[data-testid="sidebar-create-btn"]');
	const createModal = page.locator('[data-testid="create-modal"]');
	await createModal.waitFor({ state: "visible" });

	// 6a) Create Recurrence Rules in Create Modal -> Recurring Task tab (hidden mode, Date Type + Start Date)
	await createModal.locator('[data-testid="new-task-mode-recurrence"]').click();
	await createModal.locator('[data-testid="create-recurrence-form"]').waitFor({ state: "visible" });
	assert.equal(await createModal.locator("#rec-mode").count(), 0);
	assert.equal(await createModal.locator('[data-testid="rec-create-priority-star"]').count(), 0);
	assert.equal(await createModal.locator('[data-testid="rec-create-alert"]').getAttribute("role"), "switch");
	assert.equal(await createModal.locator('[data-testid="rec-create-alert"]').getAttribute("aria-checked"), "false");
	assert.equal(await createModal.locator('#rec-anchor-field option[value="deferUntil"]').count(), 0);

	await createModal.locator("#rec-title").fill("Daily Filter Check");
	await createModal.locator("#rec-notes").fill("Filter check routine");
	await pickCalendarDate(page, "#rec-anchor-date", todayLocal);
	await createModal.locator("#rec-every").fill("1");
	await createModal.locator('[data-testid="create-recurrence-form"] button[type="submit"]').click();
	await createModal.waitFor({ state: "detached" });

	await page.click('[data-testid="sidebar-create-btn"]');
	await createModal.waitFor({ state: "visible" });
	await createModal.locator('[data-testid="new-task-mode-recurrence"]').click();
	await createModal.locator('[data-testid="create-recurrence-form"]').waitFor({ state: "visible" });
	await createModal.locator("#rec-title").fill("Disposable Rule");
	await pickCalendarDate(page, "#rec-anchor-date", todayLocal);
	await createModal.locator('[data-testid="create-recurrence-form"] button[type="submit"]').click();
	await createModal.waitFor({ state: "detached" });

	// 6b) Create Projects in Create Modal -> Project tab (always expanded without collapse toggle, auto-closes on create)
	await page.click('[data-testid="sidebar-create-btn"]');
	await createModal.waitFor({ state: "visible" });
	await createModal.locator('[data-testid="new-task-mode-project"]').click();
	await createModal.locator('[data-testid="create-project-form"]').waitFor({ state: "visible" });
	assert.equal(await createModal.locator('[data-testid="proj-create-expand-toggle"]').count(), 0);
	await createModal.locator('[data-testid="proj-create-details"]').waitFor({ state: "visible" });
	assert.equal(await createModal.locator("#proj-lead").count(), 0);
	assert.equal(await createModal.locator('[data-testid="proj-create-alert"]').count(), 0);
	assert.equal(await createModal.locator('[data-testid="proj-create-status-Active"]').isChecked(), true);
	await createModal.locator("#proj-title").fill("Buffer Launch");
	await createModal.locator('[data-testid="proj-create-area-area-work"]').click();
	await pickCalendarDate(page, "#proj-dl-date", deadlineDate);
	await createModal.locator("#proj-lead").waitFor({ state: "visible" });
	await createModal.locator('[data-testid="proj-create-alert"]').waitFor({ state: "visible" });
	assert.equal(await createModal.locator('[data-testid="proj-create-alert"]').getAttribute("aria-checked"), "false");
	await createModal.locator("#proj-lead").fill("3");
	await createModal.locator('[data-testid="create-project-form"] button[type="submit"]').click();
	await createModal.waitFor({ state: "detached" });

	await page.click('[data-testid="sidebar-create-btn"]');
	await createModal.waitFor({ state: "visible" });
	await createModal.locator('[data-testid="new-task-mode-project"]').click();
	await createModal.locator('[data-testid="create-project-form"]').waitFor({ state: "visible" });
	await createModal.locator("#proj-title").fill("Disposable Project");
	await createModal.locator('[data-testid="create-project-form"] button[type="submit"]').click();
	await createModal.waitFor({ state: "detached" });

	// 6c) Switch to Browse ('5') -> verify Round 8 no h2, no redundant subtab h3, "周期任务" subtab, Search & Sort, RecurrenceEditor, Projects, Closed, Trash
	await page.keyboard.press("5");
	await page.waitForSelector('main[data-ready="projects"]');
	assert.equal(await page.locator('[data-testid="projects-view"] h2').count(), 0);
	assert.equal(await page.locator('[data-testid="projects-list-panel"] h3').count(), 0);
	assert.ok((await page.locator('[data-testid="browse-subtab-recurrences"]').textContent())?.startsWith("周期任务 ("));
	assert.equal(await page.locator('[data-testid="dag-section"], [data-testid="add-dependency-form"], #proj-target').count(), 0);
	assert.equal(await page.locator('[data-testid^="edit-project-"], [data-testid^="edit-task-"]').count(), 0);
	const browseTextInitial = await page.locator("main").textContent();
	assert.ok(browseTextInitial && !/就绪|Ready/.test(browseTextInitial), `Browse must hide Ready, got: ${browseTextInitial}`);

	// Verify all 5 Browse subtabs share exact uniform panel width & x-offset (no scrollbar jump)
	const subtabPanelSelectors = [
		["projects", '[data-testid="browse-projects-panel"]'],
		["tasks", '[data-testid="browse-tasks-panel"]'],
		["recurrences", '[data-testid="browse-recurrences-panel"]'],
		["closed", '[data-testid="browse-closed-panel"]'],
		["trash", '[data-testid="browse-trash-panel"]'],
	];
	const measuredPanels = [];
	for (const [subId, panelSel] of subtabPanelSelectors) {
		await page.click(`[data-testid="browse-subtab-${subId}"]`);
		await page.waitForSelector(panelSel);
		const rect = await page.locator(panelSel).boundingBox();
		assert.ok(rect && rect.width > 0, `Expected non-zero rect for ${panelSel}`);
		measuredPanels.push({ subId, width: rect.width, x: rect.x });
	}
	for (const entry of measuredPanels) {
		assert.ok(
			Math.abs(entry.width - measuredPanels[0].width) <= 0.5 &&
				Math.abs(entry.x - measuredPanels[0].x) <= 0.5,
			`Browse panel width/offset mismatch across subtabs: ${JSON.stringify(measuredPanels)}`,
		);
	}
	await page.click('[data-testid="browse-subtab-projects"]');

	// Recurrences sub-tab: open RecurrenceEditor, toggle active->inactive->active (auto-close), delete Disposable Rule
	await page.click('[data-testid="browse-subtab-recurrences"]');
	const recPanel = page.locator('[data-testid="browse-recurrences-panel"]');
	await recPanel.waitFor({ state: "visible" });
	assert.equal(await recPanel.locator("h3").count(), 0);
	const recRuleCard = recPanel.locator('[data-testid^="recurrence-rule-"]', { hasText: "Daily Filter Check" });
	await recRuleCard.waitFor({ state: "visible" });
	// Toggle Recurrence Rule star (P2 -> P1) + verify Starred-Only filter & deadline sort
	await recRuleCard.locator('[data-testid^="recurrence-priority-star-"]').click();
	await page.waitForSelector('[data-testid="browse-starred-only-toggle"]');
	await page.click('[data-testid="browse-starred-only-toggle"]');
	await recRuleCard.waitFor({ state: "visible" });
	await page.locator('[data-testid^="recurrence-rule-"]', { hasText: "Disposable Rule" }).waitFor({ state: "detached" });
	await page.click('[data-testid="browse-starred-only-toggle"]');
	await page.selectOption('[data-testid="browse-sort-select"]', "deadline");
	await page.selectOption('[data-testid="browse-sort-select"]', "createdAt");
	await recRuleCard.click();
	const recEditor = page.locator('[data-testid="recurrence-editor-modal"]');
	await recEditor.waitFor({ state: "visible" });
	assert.equal(await recEditor.locator('[data-testid="recurrence-editor-entity-badge"]').textContent(), "周期任务");
	const recEditorText = await recEditor.textContent();
	assert.ok(recEditorText && !/ID:/.test(recEditorText), `Unexpected metadata in RecurrenceEditor: ${recEditorText}`);
	assert.equal(await recEditor.locator(".editor-footer-actions .btn-sm").count(), 0);
	assert.equal(await recEditor.locator("#re-mode").count(), 0);
	await recEditor.locator('[data-testid="recurrence-editor-active-false"]').click();
	await recEditor.locator('[data-testid="recurrence-editor-save"]').click();
	await recEditor.waitFor({ state: "detached" });
	await waitFor(
		async () => {
			const snap = await daemonHttpJson(portInfo, "GET", "/snapshot");
			const rule = snap.data.recurrenceRules.find((r) => r.title === "Daily Filter Check");
			return rule && rule.active === false;
		},
		4000,
		80,
		"Daily Filter Check toggled inactive",
	);

	// Inactive (paused) recurrence rules stay out of Closed sub-tab
	await page.click('[data-testid="browse-subtab-closed"]');
	assert.equal(await page.locator('[data-testid="browse-closed-panel"] h3').count(), 0);
	assert.equal(await page.locator('[data-testid="browse-closed-panel"] [data-testid^="closed-rule-"]').count(), 0);

	await page.click('[data-testid="browse-subtab-recurrences"]');
	await recRuleCard.click();
	await recEditor.waitFor({ state: "visible" });
	await recEditor.locator('[data-testid="recurrence-editor-active-true"]').click();
	await recEditor.locator('[data-testid="recurrence-editor-save"]').click();
	await recEditor.waitFor({ state: "detached" });
	await waitFor(
		async () => {
			const snap = await daemonHttpJson(portInfo, "GET", "/snapshot");
			const rule = snap.data.recurrenceRules.find((r) => r.title === "Daily Filter Check");
			return rule && rule.active === true;
		},
		4000,
		80,
		"Daily Filter Check toggled active",
	);

	const dispRuleCard = recPanel.locator('[data-testid^="recurrence-rule-"]', { hasText: "Disposable Rule" });
	await dispRuleCard.waitFor({ state: "visible" });
	await dispRuleCard.click();
	await recEditor.waitFor({ state: "visible" });
	await recEditor.locator('[data-testid="recurrence-editor-delete"]').click();
	assert.equal(await recEditor.locator('[data-testid="recurrence-editor-confirm-delete"]').textContent(), "确认");
	assert.equal(await recEditor.locator('[data-testid="recurrence-editor-delete-zone"] button').count(), 2);
	await recEditor.locator('[data-testid="recurrence-editor-confirm-delete"]').click();
	await recEditor.waitFor({ state: "detached" });
	await dispRuleCard.waitFor({ state: "detached" });

	// Tasks sub-tab: search & complete occurrence #1 via TaskEditor (auto-close) -> occurrence #2 generated
	await page.click('[data-testid="browse-subtab-tasks"]');
	assert.equal(await page.locator('[data-testid="browse-tasks-panel"] h3').count(), 0);
	await page.fill('[data-testid="browse-search-input"]', "Daily Filter Check");
	const occ1Row = page.locator('[data-testid^="browse-task-"]', {
		hasText: "Daily Filter Check",
	}).filter({ hasText: "#1" });
	await occ1Row.waitFor({ state: "visible" });
	await occ1Row.click();
	await taskEditor.waitFor({ state: "visible" });
	await taskEditor.locator('[data-testid="task-editor-status-Done"]').click();
	await taskEditor.locator('[data-testid="task-editor-save"]').click();
	await taskEditor.waitFor({ state: "detached" });

	const occ2Row = page.locator('[data-testid^="browse-task-"]', {
		hasText: "Daily Filter Check",
	}).filter({ hasText: "#2" });
	await occ2Row.waitFor({ state: "visible" });
	await page.fill('[data-testid="browse-search-input"]', "");

	// Projects sub-tab: select Buffer Launch, add Launch Task 1, complete via TaskEditor (auto-close, reopen verify read-only & unlock), rename project, delete Disposable Project
	await page.click('[data-testid="browse-subtab-projects"]');
	await page.selectOption('[data-testid="browse-sort-select"]', "name");
	const projCard = page.locator('[data-testid^="project-card-"]', { hasText: "Buffer Launch" });
	await projCard.waitFor({ state: "visible" });
	await projCard.click();

	await page.fill('[data-testid="project-new-task-input"]', "Launch Task 1");
	await page.click('[data-testid="project-new-task-submit"]');
	const projTaskRow = page.locator('[data-testid^="project-task-"]', { hasText: "Launch Task 1" });
	await projTaskRow.waitFor({ state: "visible" });

	await projTaskRow.click();
	await taskEditor.waitFor({ state: "visible" });
	assert.equal(await taskEditor.locator('[data-testid="te-area-area-work"]').isChecked(), true);
	assert.equal(await taskEditor.locator('[data-testid="te-area-area-work"]').isDisabled(), true);
	await taskEditor.locator('[data-testid="task-editor-status-Done"]').click();
	await taskEditor.locator('[data-testid="task-editor-save"]').click();
	await taskEditor.waitFor({ state: "detached" });

	// Reopen completed task from project task list -> verify read-only, switch Status to Active to verify unlock, then press Escape (leaves task Done so Buffer Launch stays stalled for Review check)
	await projTaskRow.click();
	await taskEditor.waitFor({ state: "visible" });
	await taskEditor.locator('[data-testid="task-editor-readonly-notice"]').waitFor({ state: "visible" });
	assert.equal(await taskEditor.locator("#te-title").isDisabled(), true);
	await taskEditor.locator('[data-testid="task-editor-status-Active"]').click();
	assert.equal(await taskEditor.locator("#te-title").isDisabled(), false);
	await page.keyboard.press("Escape");
	await taskEditor.waitFor({ state: "detached" });

	await page.locator('[data-testid="project-tasks-list"] [data-testid^="project-task-"]', {
		hasText: "Launch Task 1",
	}).waitFor({ state: "visible" });

	// Open ProjectEditor from selected project bar -> rename to Buffer Launch v2 (no #pe-target, auto-closes on Save)
	await page.click('[data-testid^="open-project-editor-"]');
	const projectEditor = page.locator('[data-testid="project-editor-modal"]');
	await projectEditor.waitFor({ state: "visible" });
	const projEditorText = await projectEditor.textContent();
	assert.ok(projEditorText && !/ID:/.test(projEditorText), `Unexpected metadata in ProjectEditor: ${projEditorText}`);
	assert.equal(await projectEditor.locator(".editor-footer-actions .btn-sm").count(), 0);
	assert.equal(await projectEditor.locator("#pe-target").count(), 0);
	await projectEditor.locator("#pe-title").fill("Buffer Launch v2");
	await projectEditor.locator('[data-testid="project-editor-save"]').click();
	await projectEditor.waitFor({ state: "detached" });
	await page.locator('[data-testid^="project-card-"]', { hasText: "Buffer Launch v2" }).waitFor({ state: "visible" });

	// Soft-delete Disposable Project with minimal Confirm/Cancel
	const dispProjCard = page.locator('[data-testid^="project-card-"]', { hasText: "Disposable Project" });
	await dispProjCard.waitFor({ state: "visible" });
	await dispProjCard.click();
	await page.click('[data-testid^="open-project-editor-"]', { timeout: 3000 });
	await projectEditor.waitFor({ state: "visible" });
	await projectEditor.locator('[data-testid="project-editor-delete"]').click();
	assert.equal(await projectEditor.locator('[data-testid="project-editor-delete-zone"] select').count(), 0);
	assert.equal(await projectEditor.locator('[data-testid="project-editor-confirm-delete"]').textContent(), "确认");
	assert.equal(await projectEditor.locator('[data-testid="project-editor-delete-zone"] button').count(), 2);
	await projectEditor.locator('[data-testid="project-editor-confirm-delete"]').click();
	await projectEditor.waitFor({ state: "detached" });
	await dispProjCard.waitFor({ state: "detached" });

	// 7. Lookahead ('3'): verify Round 8 no h2, renamed headings, Buffer Launch v2 buffer (no gauge/reference line/daemonTz), Overdue Filing Deadline moved here, and Waiting confined to follow-ups
	const waitNonFollowUpRes = await daemonHttpJson(portInfo, "POST", "/tasks", {
		title: "Waiting Scheduled No FollowUp",
		scheduled: targetDate,
	});
	assert.equal(waitNonFollowUpRes.status, 201);
	await daemonHttpJson(portInfo, "POST", `/tasks/${waitNonFollowUpRes.data.task.id}/triage`, {
		expectedVersion: waitNonFollowUpRes.data.task.version,
		targetStatus: "Waiting",
		waitingOn: "外部",
	});

	await page.keyboard.press("3");
	await page.waitForSelector('main[data-ready="lookahead"]');
	assert.equal(await page.locator('[data-testid="lookahead-view"] h2').count(), 0);
	assert.ok((await page.locator('[data-testid="lookahead-warnings-section"] h3').textContent())?.startsWith("近期预警 ("));
	assert.ok((await page.locator('[data-testid="lookahead-deadlines-section"] h3').textContent())?.startsWith("近期截止 ("));
	assert.ok((await page.locator('[data-testid="lookahead-followups-section"] h3').textContent())?.startsWith("近期跟进 ("));
	assert.equal(await page.locator('[data-testid="lookahead-scheduled-section"]', { hasText: "Waiting Scheduled No FollowUp" }).count(), 0);
	assert.equal(await page.locator('[data-testid="lookahead-scheduled-section"]', { hasText: "Live Alpha" }).count(), 0);
	await page.locator('[data-testid="lookahead-deadlines-section"]', { hasText: "Overdue Filing Deadline" }).waitFor({ state: "visible" });

	const bufferRow = page.locator('[data-testid^="project-buffer-"]', { hasText: "Buffer Launch v2" });
	await bufferRow.waitFor({ state: "visible" });
	assert.equal(await bufferRow.locator(".buffer-gauge, .wip-bar-track").count(), 0);
	const bufferTextZh = await bufferRow.textContent();
	assert.ok(bufferTextZh && bufferTextZh.includes("截止日期：") && !/基准|剩余 \d+ 天/.test(bufferTextZh) && !bufferTextZh.includes(daemonTz), `Unexpected Lookahead buffer text: ${bufferTextZh}`);
	await bufferRow.click();
	await page.locator('[data-testid^="lookahead-project-children-"]').waitFor({ state: "visible" });
	assert.equal(await projectEditor.count(), 0);
	await bufferRow.click();
	await projectEditor.waitFor({ state: "visible" });
	await page.keyboard.press("Escape");
	await projectEditor.waitFor({ state: "detached" });

	// 8. Version conflict + 4-Section MECE Review ('4')
	const snapAfterProjects = await daemonHttpJson(portInfo, "GET", "/snapshot");
	const alphaTask = snapAfterProjects.data.tasks.find((t) => t.title === "Live Alpha" && t.conflictOf === null);
	assert.ok(alphaTask, "Expected Live Alpha task in snapshot");

	const bumpRes = await daemonHttpJson(portInfo, "PATCH", `/tasks/${alphaTask.id}`, {
		expectedVersion: alphaTask.version,
		notes: "Authoritative note v+1",
	});
	assert.equal(bumpRes.status, 200);

	const conflictRes = await daemonHttpJson(portInfo, "PATCH", `/tasks/${alphaTask.id}`, {
		expectedVersion: alphaTask.version,
		title: "Live Alpha (Remote Conflict)",
	});
	assert.equal(conflictRes.status, 409);

	// Seed MECE pool fixtures: standalone Active, standalone Waiting, Waiting-only Project, OnHold Project, Someday task, Inactive Recurrence
	const apTaskRes = await daemonHttpJson(portInfo, "POST", "/tasks", { title: "Active Pool Standalone" });
	assert.equal(apTaskRes.status, 201);
	await daemonHttpJson(portInfo, "POST", `/tasks/${apTaskRes.data.task.id}/triage`, {
		expectedVersion: apTaskRes.data.task.version,
		targetStatus: "Active",
	});

	const wpTaskRes = await daemonHttpJson(portInfo, "POST", "/tasks", { title: "Waiting Pool Standalone" });
	assert.equal(wpTaskRes.status, 201);
	await daemonHttpJson(portInfo, "POST", `/tasks/${wpTaskRes.data.task.id}/triage`, {
		expectedVersion: wpTaskRes.data.task.version,
		targetStatus: "Waiting",
		waitingOn: "外部",
	});

	const wpProjRes = await daemonHttpJson(portInfo, "POST", "/projects", { title: "Waiting Only Review Project" });
	assert.equal(wpProjRes.status, 201);
	const wpProjChildRes = await daemonHttpJson(portInfo, "POST", "/tasks", {
		title: "Waiting Only Child",
		projectId: wpProjRes.data.project.id,
	});
	assert.equal(wpProjChildRes.status, 201);
	await daemonHttpJson(portInfo, "POST", `/tasks/${wpProjChildRes.data.task.id}/triage`, {
		expectedVersion: wpProjChildRes.data.task.version,
		targetStatus: "Waiting",
		waitingOn: "外部",
	});

	const holdProjRes = await daemonHttpJson(portInfo, "POST", "/projects", {
		title: "Inactive Held Project",
		status: "OnHold",
	});
	assert.equal(holdProjRes.status, 201);

	const pausedRuleRes = await daemonHttpJson(portInfo, "POST", "/recurrence", {
		title: "Inactive Review Rule",
		mode: "StrictCalendar",
		anchorField: "scheduled",
		anchorDate: todayLocal,
		every: 1,
		unit: "week",
		areaId: "area-other",
	});
	assert.equal(pausedRuleRes.status, 201);
	await daemonHttpJson(portInfo, "PATCH", `/recurrence/${pausedRuleRes.data.rule.id}`, {
		expectedVersion: pausedRuleRes.data.rule.version,
		active: false,
	});

	// Seed extra Active standalone tasks so Review Active Pool tasks paginate (>5) cleanly
	for (let k = 1; k <= 5; k += 1) {
		const extraRes = await daemonHttpJson(portInfo, "POST", "/tasks", { title: `Review Paged Extra ${k}` });
		assert.equal(extraRes.status, 201);
		await daemonHttpJson(portInfo, "POST", `/tasks/${extraRes.data.task.id}/triage`, {
			expectedVersion: extraRes.data.task.version,
			targetStatus: "Active",
		});
	}

	await page.keyboard.press("4");
	await page.waitForSelector('main[data-ready="review"]');
	assert.equal(await page.locator('[data-testid="review-view"] h2').count(), 0);
	assert.equal(await page.locator('[data-testid="review-inbox-badge"]').count(), 0);
	assert.equal(await page.locator('button:has-text("前往浏览视图")').count(), 0);
	await page.waitForSelector('[data-testid="review-exceptions-section"]');
	await page.waitForSelector('[data-testid="review-active-pool-section"]');
	await page.waitForSelector('[data-testid="review-waiting-pool-section"]');
	await page.waitForSelector('[data-testid="review-inactive-pool-section"]');
	assert.ok((await page.locator('[data-testid="review-active-tasks-list"] h3').textContent())?.startsWith("任务 ("));
	assert.ok((await page.locator('[data-testid="review-active-projects-list"] h3').textContent())?.startsWith("项目 ("));
	assert.ok((await page.locator('[data-testid="review-waiting-projects-section"] h3').textContent())?.startsWith("项目 ("));
	assert.ok((await page.locator('[data-testid="review-waiting-tasks-list"] h3').textContent())?.startsWith("任务 ("));

	// Conflict panel is red at top when > 0 conflicts, then completely hides once resolved
	const conflictSection = page.locator('[data-testid="review-conflicts-section"]');
	await conflictSection.waitFor({ state: "visible" });
	assert.ok((await conflictSection.getAttribute("class"))?.includes("panel-accent-danger"));
	const conflictCard = conflictSection.locator('[data-testid^="conflict-item-"]', {
		hasText: "Live Alpha (Remote Conflict)",
	});
	await conflictCard.waitFor({ state: "visible" });
	await conflictCard.locator('button:has-text("合并字段")').click();
	const mergeForm = conflictCard.locator('[data-testid^="conflict-merge-form-"]');
	await mergeForm.locator('input[type="text"]').first().fill("Live Alpha (Merged)");
	await mergeForm.locator('button:has-text("确认合并")').click();
	await conflictSection.waitFor({ state: "detached" });

	// Active Pool: verify 5-item pagination (6 tasks -> page 1 of 2), Tasks ordered before Projects, no "已重审" button
	const activeTasksPanel = page.locator('[data-testid="review-active-tasks-list"]');
	assert.equal(await activeTasksPanel.locator('[data-testid^="active-pool-task-"]').count(), 5);
	await activeTasksPanel.locator('[data-testid="review-active-tasks-page-info"]').filter({ hasText: "第 1 / 2 页" }).waitFor({ state: "visible" });
	await activeTasksPanel.locator('[data-testid="review-active-tasks-next"]').click();
	await activeTasksPanel.locator('[data-testid="review-active-tasks-page-info"]').filter({ hasText: "第 2 / 2 页" }).waitFor({ state: "visible" });
	await activeTasksPanel.locator('[data-testid="review-active-tasks-prev"]').click();
	const apCard = activeTasksPanel.locator('[data-testid^="active-pool-task-"]', {
		hasText: "Active Pool Standalone",
	});
	await apCard.waitFor({ state: "visible" });
	assert.equal(await page.locator('button:has-text("已重审")').count(), 0);
	await apCard.locator('[data-testid^="review-active-more-"]').click();
	await apCard.locator('[data-testid^="review-active-inactive-"]').click();
	await apCard.waitFor({ state: "detached" });
	// Now only 5 tasks remain -> pagination bar disappears cleanly
	assert.equal(await activeTasksPanel.locator('[data-testid="review-active-tasks-pagination"]').count(), 0);

	// Waiting Pool: verify Waiting-Only Project moved here, and first click expands its waiting child; Reset Aging sends PATCH /tasks/:id
	const waitingProjCard = page.locator('[data-testid="review-waiting-pool-section"] [data-testid^="waiting-project-"]', {
		hasText: "Waiting Only Review Project",
	});
	await waitingProjCard.waitFor({ state: "visible" });
	assert.equal(await waitingProjCard.locator('[data-testid^="review-project-children-"]').count(), 0);
	await waitingProjCard.click();
	await waitingProjCard.locator('[data-testid^="review-project-children-"]', { hasText: "Waiting Only Child" }).waitFor({ state: "visible" });
	const wpCard = page.locator('[data-testid="review-waiting-tasks-list"] [data-testid^="waiting-pool-task-"]', {
		hasText: "Waiting Pool Standalone",
	});
	await wpCard.waitFor({ state: "visible" });
	assert.equal(await wpCard.locator('[data-testid^="review-reset-aging-"]').count(), 0);

	// Inactive Incubation Pool: collapsed by default, expanding shows Someday task (no aging badge), OnHold project, and inactive rule
	const inactiveToggle = page.locator('[data-testid="review-inactive-toggle"]');
	assert.equal(await inactiveToggle.getAttribute("aria-expanded"), "false");
	assert.equal(await page.locator('[data-testid="review-inactive-expanded"]').count(), 0);
	await inactiveToggle.click();
	const inactiveExpanded = page.locator('[data-testid="review-inactive-expanded"]');
	await inactiveExpanded.waitFor({ state: "visible" });
	const inactiveTaskCard = inactiveExpanded.locator('[data-testid^="inactive-pool-task-"]', {
		hasText: "Active Pool Standalone",
	});
	await inactiveTaskCard.waitFor({ state: "visible" });
	assert.equal(await inactiveTaskCard.locator('[data-testid^="aging-"]').count(), 0);

	// Two-click inactive OnHold project: 1st click expands children (no editor), 2nd click opens ProjectEditor
	const inactiveProjCard = inactiveExpanded.locator('[data-testid^="inactive-pool-project-"]', {
		hasText: "Inactive Held Project",
	});
	await inactiveProjCard.click();
	assert.equal(await projectEditor.count(), 0);
	await inactiveProjCard.locator('[data-testid^="review-project-children-"]').waitFor({ state: "visible" });
	await inactiveProjCard.click();
	await projectEditor.waitFor({ state: "visible" });
	await page.keyboard.press("Escape");
	await projectEditor.waitFor({ state: "detached" });

	// Inactive Pool excludes inactive recurrence rules
	assert.equal(await inactiveExpanded.locator('[data-testid="review-inactive-recurrences-list"]').count(), 0);

	// Two-click Stalled Project card ("Buffer Launch v2") in Exceptions: 1st click expands children + hint, 2nd click opens ProjectEditor -> close via Status + Save -> reopen via Status + Save
	const stalledProjCard = page.locator('[data-testid="review-exceptions-section"] [data-testid^="stalled-project-"]', {
		hasText: "Buffer Launch v2",
	});
	await stalledProjCard.waitFor({ state: "visible" });
	await stalledProjCard.locator('[data-testid="alert-color-bar-view"]').waitFor({ state: "visible" });
	await stalledProjCard.click();
	assert.equal(await projectEditor.count(), 0);
	await stalledProjCard.locator('[data-testid^="review-project-edit-hint-"]').waitFor({ state: "visible" });
	await stalledProjCard.locator('[data-testid^="review-project-children-"]').waitFor({ state: "visible" });
	await stalledProjCard.locator(".task-row").click();
	await projectEditor.waitFor({ state: "visible" });
	assert.equal(await projectEditor.locator('[data-testid="project-editor-entity-badge"]').textContent(), "项目");
	assert.equal(await projectEditor.locator('[data-testid="project-editor-alert"]').getAttribute("aria-checked"), "false");
	assert.equal(await projectEditor.locator("#pe-lead").inputValue(), "3");
	await projectEditor.locator('[data-testid="project-editor-status-Completed"]').click();
	await projectEditor.locator('[data-testid="project-editor-save"]').click();
	await projectEditor.waitFor({ state: "detached" });

	// 8b. Browse Closed reopen verify read-only & unlock back to Active, plus Browse Trash one-click restore
	await page.keyboard.press("5");
	await page.waitForSelector('main[data-ready="projects"]');
	await page.click('[data-testid="browse-subtab-closed"]');
	const closedProjRow = page.locator('[data-testid="browse-closed-panel"] [data-testid^="closed-project-"]', {
		hasText: "Buffer Launch v2",
	});
	await closedProjRow.waitFor({ state: "visible" });
	await closedProjRow.click();
	await projectEditor.waitFor({ state: "visible" });
	await projectEditor.locator('[data-testid="project-editor-readonly-notice"]').waitFor({ state: "visible" });
	assert.equal(await projectEditor.locator("#pe-title").isDisabled(), true);
	await projectEditor.locator('[data-testid="project-editor-status-Active"]').click();
	assert.equal(await projectEditor.locator("#pe-title").isDisabled(), false);
	await projectEditor.locator('[data-testid="project-editor-save"]').click();
	await projectEditor.waitFor({ state: "detached" });

	await page.click('[data-testid="browse-subtab-trash"]');
	const trashPanel = page.locator('[data-testid="browse-trash-panel"]');
	await trashPanel.waitFor({ state: "visible" });
	const trashProjRow = trashPanel.locator('[data-testid^="trash-project-"]', { hasText: "Disposable Project" });
	await trashProjRow.waitFor({ state: "visible" });
	await trashProjRow.locator('[data-testid^="restore-project-"]').click();
	await trashProjRow.waitFor({ state: "detached" });
	const trashRuleRow = trashPanel.locator('[data-testid^="trash-rule-"]', { hasText: "Disposable Rule" });
	await trashRuleRow.waitFor({ state: "visible" });
	await trashRuleRow.locator('[data-testid^="restore-rule-"]').click();
	await trashRuleRow.waitFor({ state: "detached" });

	// Confirm restored project and recurrence appear back in active Browse sub-tabs
	await page.click('[data-testid="browse-subtab-projects"]');
	await page.locator('[data-testid^="project-card-"]', { hasText: "Disposable Project" }).waitFor({ state: "visible" });
	await page.click('[data-testid="browse-subtab-recurrences"]');
	await page.locator('[data-testid^="recurrence-rule-"]', { hasText: "Disposable Rule" }).waitFor({ state: "visible" });

	// 9. Critical alert using DateTimePicker + PopupAlertDotToggle in expanded Create ('1') -> Ack in UI
	await page.keyboard.press("1");
	await page.waitForSelector('main[data-ready="inbox"]');
	await page.click('[data-testid="inline-qc-expand-toggle"]');
	await page.fill("#inline-qc-title", "Critical Wire Deadline");
	await pickCalendarDate(page, "#inline-qc-dl-date", yesterdayLocal);
	await page.selectOption('[data-testid="inline-qc-dl-time-hour"]', "09");
	await page.selectOption('[data-testid="inline-qc-dl-time-minute"]', "00");
	const critInlineDot = page.locator('[data-testid="inline-qc-alert"]');
	await critInlineDot.waitFor({ state: "visible" });
	await critInlineDot.click();
	assert.equal(await critInlineDot.getAttribute("aria-checked"), "true");
	await page.click('[data-testid="inline-qc-submit"]');
	await page.locator('[data-testid="inline-qc-success"]', { hasText: "已新建并放入：今日 · 逾期" }).waitFor({ state: "visible" });

	const alertBanner = page.locator('[data-testid^="active-alert-"]', {
		hasText: "Critical Wire Deadline",
	});
	await alertBanner.waitFor({ state: "visible", timeout: 10_000 });
	await alertBanner.locator('[data-testid^="ack-alert-"]').click();
	await alertBanner.waitFor({ state: "detached", timeout: 10_000 });

	const alertsAfterAck = await daemonHttpJson(portInfo, "GET", "/alerts");
	const critSnap = await daemonHttpJson(portInfo, "GET", "/snapshot");
	const critTask = critSnap.data.tasks.find((t) => t.title === "Critical Wire Deadline");
	assert.ok(critTask, "Critical task missing");
	const ackedRow = alertsAfterAck.data.states.find((s) => s.taskId === critTask.id);
	assert.ok(ackedRow && ackedRow.ackedAt !== null, "Expected ackedAt persisted in daemon DB");

	// 10. Verify Dark Mode + JSONL Export + Switch language to English -> assert Round 8 EN parity, ZERO 年|月|日, ZERO Ready, ZERO Vacation Mode, and Aging Days label
	await page.keyboard.press("6");
	await page.waitForSelector('main[data-ready="settings"]');
	await page.click('[data-testid="theme-btn-dark"]');
	assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
	assert.equal(await page.evaluate(() => localStorage.getItem("gtd.theme")), "dark");
	await page.click('[data-testid="theme-btn-light"]');
	assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
	await page.click('[data-testid="settings-export-btn"]');
	await page.locator('[data-testid="settings-backup-status"]').waitFor({ state: "visible" });
	await page.click('[data-testid="lang-btn-en"]');
	assert.equal(await page.evaluate(() => localStorage.getItem("gtd.lang")), "en");
	assert.ok((await page.locator('[data-testid="tab-inbox"]').textContent())?.startsWith("Inbox"));
	assert.ok((await page.locator('[data-testid="sidebar-create-btn"]').textContent())?.includes("New"));
	assert.equal(await page.locator('[data-testid="tab-projects"]').textContent(), "All");
	assert.equal(await page.locator('label[for="set-ip-aging"]').textContent(), "Aging Days");
	assert.equal(await page.locator('text=/Vacation/i').count(), 0);

	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	const todayMainText = await page.locator("main").textContent();
	assert.ok(todayMainText && !/[年月日]/.test(todayMainText), `Unexpected CJK date char in Today EN: ${todayMainText}`);
	assert.ok(todayMainText && !/\bReady\b|Scheduled|Committed for Today/.test(todayMainText), `Unexpected Ready/Scheduled/old heading in Today EN: ${todayMainText}`);
	assert.ok(todayMainText.includes("Today Tasks") && todayMainText.includes("Due Today") && todayMainText.includes("Overdue"), `Missing Today EN headings: ${todayMainText}`);

	await page.keyboard.press("3");
	await page.waitForSelector('main[data-ready="lookahead"]');
	const lookaheadMainText = await page.locator("main").textContent();
	assert.ok(lookaheadMainText && !/[年月日]/.test(lookaheadMainText), `Unexpected CJK date char in Lookahead EN: ${lookaheadMainText}`);
	assert.ok(
		lookaheadMainText.includes("Upcoming Warnings") &&
			lookaheadMainText.includes("Upcoming Deadlines") &&
			lookaheadMainText.includes("Upcoming Start Dates") &&
			lookaheadMainText.includes("Upcoming Follow-Ups"),
		`Missing Round 9 Lookahead EN headings: ${lookaheadMainText}`,
	);
	const bufferRowEn = page.locator('[data-testid^="project-buffer-"]', { hasText: "Buffer Launch v2" });
	assert.equal(await bufferRowEn.locator(".buffer-gauge, .wip-bar-track").count(), 0);
	const bufferTextEn = await bufferRowEn.textContent();
	assert.ok(bufferTextEn && bufferTextEn.includes("Deadline:") && !/remaining|anchor/i.test(bufferTextEn), `Unexpected Lookahead EN buffer text: ${bufferTextEn}`);

	// 11. Reload page and assert persisted English language, persisted data, & 0 errors
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.waitForSelector('main[data-ready]');
	assert.equal(await page.evaluate(() => document.documentElement.lang), "en");

	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	await page.waitForSelector('text="Live Alpha (Merged)"');
	await page.waitForSelector('[data-testid="wip-warning-banner"]');

	await page.keyboard.press("3");
	await page.waitForSelector('main[data-ready="lookahead"]');
	await page.waitForSelector('text="Buffer Launch v2"');

	await page.keyboard.press("4");
	await page.waitForSelector('main[data-ready="review"]');
	assert.equal(await page.locator('[data-testid="review-conflicts-section"]').count(), 0);
	assert.equal(await page.locator('[data-testid="review-inbox-badge"]').count(), 0);
	assert.equal(await page.locator('button:has-text("Open Browse")').count(), 0);
	const reviewMainText = await page.locator("main").textContent();
	assert.ok(reviewMainText && !/[年月日]/.test(reviewMainText), `Unexpected CJK date char in Review EN: ${reviewMainText}`);
	assert.ok(reviewMainText.includes("Exceptions") && reviewMainText.includes("Active Pool") && reviewMainText.includes("Waiting Pool") && reviewMainText.includes("Inactive Pool"));
	assert.ok((await page.locator('[data-testid="review-active-tasks-list"] h3').textContent())?.startsWith("Tasks ("));
	assert.ok((await page.locator('[data-testid="review-active-projects-list"] h3').textContent())?.startsWith("Projects ("));
	assert.ok((await page.locator('[data-testid="review-waiting-projects-section"] h3').textContent())?.startsWith("Projects ("));
	assert.ok((await page.locator('[data-testid="review-waiting-tasks-list"] h3').textContent())?.startsWith("Tasks ("));

	await page.keyboard.press("5");
	await page.waitForSelector('main[data-ready="projects"]');
	assert.ok((await page.locator('[data-testid="browse-subtab-recurrences"]').textContent())?.startsWith("Recurring Tasks ("));
	await page.click('[data-testid="browse-subtab-tasks"]');
	await page.locator('[data-testid^="browse-task-"]', { hasText: "Daily Filter Check" }).filter({ hasText: "occ #2" }).waitFor({ state: "visible" });

	// 11b. Verify DevUiCalibrator is hidden in normal dev, then restart Vite with VITE_ENABLE_UI_CALIBRATOR="true" for calibrator E2E persistence
	assert.equal(await page.locator('[data-testid="dev-calibrator-toggle"]').count(), 0);
	await viteServer.close();
	viteServer = null;

	process.env.VITE_ENABLE_UI_CALIBRATOR = "true";
	calibratorViteServer = await createServer({
		configFile: path.resolve(WEB_ROOT, "vite.config.ts"),
		root: WEB_ROOT,
		logLevel: "silent",
		server: {
			host: "127.0.0.1",
			port: 0,
			strictPort: false,
		},
	});
	await calibratorViteServer.listen();
	const calibratorAddr = calibratorViteServer.httpServer.address();
	const calibratorWebUrl = `http://127.0.0.1:${calibratorAddr.port}`;
	await page.goto(calibratorWebUrl, { waitUntil: "domcontentloaded" });
	await page.waitForSelector('main[data-ready="today"]');
	await page.click('[data-testid="header-lang-en"]');

	const dueKindBadgeCountBefore = await page
		.locator('[data-testid="today-scheduled-section"] [data-ui-badge-category="dueKind"]')
		.count();
	assert.ok(dueKindBadgeCountBefore > 0, "Expected visible dueKind badges in Today before calibration");

	await page.click('[data-testid="dev-calibrator-toggle"]');
	await page.locator('[data-testid="dev-calibrator-panel"]').waitFor({ state: "visible" });

	// Pick Mode: click tab-today -> selects tabs.today -> rename and save to disk
	await page.click('[data-testid="tab-today"]');
	assert.equal(
		await page.locator('[data-testid="dev-calibrator-key-select"]').inputValue(),
		"tabs.today",
	);
	await page.fill('[data-testid="dev-calibrator-value-input"]', "Today Calibrated");
	const localePostPromise = page.waitForResponse(
		(res) => res.url().includes("/__dev-ui-calibrator/locale") && res.status() === 200,
	);
	await page.click('[data-testid="dev-calibrator-save-copy"]');
	await localePostPromise;
	await page.locator('[data-testid="tab-today"]', { hasText: "Today Calibrated" }).waitFor({
		state: "visible",
	});

	// Switch to Lookahead via hotkey '3', click visible UiHint lookahead.windowSummary in Pick Mode and hide it
	await page.keyboard.press("3");
	await page.waitForSelector('main[data-ready="lookahead"]');
	await page.locator('[data-ui-hint="lookahead.windowSummary"]').waitFor({ state: "visible" });
	await page.click('[data-ui-hint="lookahead.windowSummary"]');
	const hintConfigPostPromise = page.waitForResponse(
		(res) => res.url().includes("/__dev-ui-calibrator/config") && res.status() === 200,
	);
	await page.click('[data-testid="dev-calibrator-toggle-hint"]');
	await hintConfigPostPromise;
	assert.ok(
		(await page.locator('[data-ui-hint="lookahead.windowSummary"]').getAttribute("class"))?.includes(
			"ui-calibrator-hidden-preview",
		),
	);

	// Hide entire "dueKind" badge category
	const badgeConfigPostPromise = page.waitForResponse(
		(res) => res.url().includes("/__dev-ui-calibrator/config") && res.status() === 200,
	);
	await page.click('[data-testid="dev-calibrator-badge-dueKind"]');
	await badgeConfigPostPromise;

	// Reload page and verify all 3 changes persisted from disk (calibrationMode resets to false)
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.waitForSelector('main[data-ready="today"]');
	await page.locator('[data-testid="tab-today"]', { hasText: "Today Calibrated" }).waitFor({
		state: "visible",
	});
	assert.equal(
		await page
			.locator('[data-testid="today-scheduled-section"] [data-ui-badge-category="dueKind"]')
			.count(),
		0,
	);
	await page.keyboard.press("3");
	await page.waitForSelector('main[data-ready="lookahead"]');
	assert.equal(await page.locator('[data-ui-hint="lookahead.windowSummary"]').count(), 0);
	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');

	assert.equal(await page.locator('input[type="date"], input[type="datetime-local"], input[type="time"]').count(), 0);
	assert.equal(consoleErrors.length, 0, `Console errors detected: ${consoleErrors.join(" | ")} (HTTP: ${http4xx5xx.join(" | ")})`);
	assert.equal(pageErrors.length, 0, `Page errors detected: ${pageErrors.join(" | ")}`);
	assert.equal(http4xx5xx.length, 0, `Unexpected HTTP >= 400 responses: ${http4xx5xx.join(" | ")}`);

	// 11b. Verify 23-item polish E2E: solid child complete circle, Waiting -> Someday, Finished Abandoned badge, Trash Hard Delete, and persisted sort across reload
	await page.click('[data-testid="header-lang-zh"]');
	await page.locator('[data-testid="tab-projects"]', { hasText: "全部" }).waitFor({ state: "visible" });
	await page.click('[data-testid="sidebar-create-btn"]');
	await createModal.waitFor({ state: "visible" });
	await createModal.locator('[data-testid="new-task-mode-project"]').click();
	await createModal.locator("#proj-title").fill("E2E Polish Project");
	await createModal.locator('[data-testid="create-project-form"] button[type="submit"]').click();
	await createModal.waitFor({ state: "detached" });

	await page.keyboard.press("5");
	await page.waitForSelector('main[data-ready="projects"]');
	const e2eProjCard = page.locator('[data-testid^="project-card-"]', { hasText: "E2E Polish Project" });
	await e2eProjCard.waitFor({ state: "visible" });
	await e2eProjCard.click();
	const detailPanelE2e = page.locator('[data-testid="project-detail-panel"]');
	await detailPanelE2e.locator('[data-testid="project-new-task-input"]').fill("E2E Solid Circle Child");
	await detailPanelE2e.locator('[data-testid="project-new-task-form"]').dispatchEvent("submit");
	const childRowE2e = detailPanelE2e.locator('[data-testid^="project-task-"]', { hasText: "E2E Solid Circle Child" });
	await childRowE2e.waitFor({ state: "visible" });
	await childRowE2e.locator('button.check-circle').click();
	await childRowE2e.locator('button.check-circle-completed').waitFor({ state: "visible" });

	// Create Waiting task -> transition directly to Someday via TaskEditor -> drop another task to check Abandoned badge -> soft-delete + hard-delete in Trash
	const waitCreated = await daemonHttpJson(portInfo, "POST", "/tasks", {
		id: "e2e-wait-someday",
		title: "E2E Wait Direct Someday",
	});
	assert.equal(waitCreated.status, 201);
	const waitTriage = await daemonHttpJson(portInfo, "POST", "/tasks/e2e-wait-someday/triage", {
		expectedVersion: 1,
		targetStatus: "Waiting",
		waitingOn: "Bob",
	});
	assert.equal(waitTriage.status, 200);
	const dropCreated = await daemonHttpJson(portInfo, "POST", "/tasks", {
		id: "e2e-drop-badge",
		title: "E2E Drop Badge Task",
	});
	assert.equal(dropCreated.status, 201);
	const dropTrans = await daemonHttpJson(portInfo, "POST", "/tasks/e2e-drop-badge/transition", {
		expectedVersion: 1,
		targetStatus: "Dropped",
		dropReason: "cancelled",
	});
	assert.equal(dropTrans.status, 200);
	const permDelCreated = await daemonHttpJson(portInfo, "POST", "/tasks", {
		id: "e2e-perm-del",
		title: "E2E Hard Delete Me",
	});
	assert.equal(permDelCreated.status, 201);
	const permDelRes = await daemonHttpJson(portInfo, "DELETE", "/tasks/e2e-perm-del", { expectedVersion: 1 });
	assert.equal(permDelRes.status, 200);

	await page.reload();
	await page.waitForSelector('main[data-ready]');
	await page.keyboard.press("5");
	await page.waitForSelector('main[data-ready="projects"]');

	// Check Finished tab isolates E2E Solid Circle Child and shows Abandoned badge on E2E Drop Badge Task
	await page.click('[data-testid="browse-subtab-closed"]');
	const closedPanelE2e = page.locator('[data-testid="browse-closed-panel"]');
	await closedPanelE2e.locator('[data-testid="closed-abandoned-badge-e2e-drop-badge"]', { hasText: "放弃" }).waitFor({ state: "visible" });
	assert.equal(await closedPanelE2e.locator('[data-testid^="closed-task-"]', { hasText: "E2E Solid Circle Child" }).count(), 0);

	// Check Trash Hard Delete permanently removes e2e-perm-del
	await page.click('[data-testid="browse-subtab-trash"]');
	const hardRow = page.locator('[data-testid="trash-task-e2e-perm-del"]');
	await hardRow.waitFor({ state: "visible" });
	await hardRow.locator('button', { hasText: "彻底删除" }).click();
	await hardRow.locator('button', { hasText: "确认彻底删除" }).click();
	await hardRow.waitFor({ state: "detached" });

	// Test Waiting -> Someday via TaskEditor and persisted Browse sort across reload
	await page.click('[data-testid="browse-subtab-tasks"]');
	await page.locator('[data-testid="browse-task-e2e-wait-someday"]').click();
	const teWait = page.locator('[data-testid="task-editor-modal"]');
	await teWait.waitFor({ state: "visible" });
	await teWait.locator('[data-testid="task-editor-status-Someday"]').click();
	await teWait.locator('[data-testid="task-editor-save"]').click();
	await teWait.waitFor({ state: "detached" });

	await page.click('[data-testid="browse-subtab-projects"]');
	await page.selectOption('[data-testid="browse-sort-select"]', "name");
	await page.reload();
	await page.waitForSelector('main[data-ready]');
	await page.keyboard.press("5");
	await page.waitForSelector('main[data-ready="projects"]');
	assert.equal(await page.locator('[data-testid="browse-sort-select"]').inputValue(), "name");

	// 12. Smoke-test seed-demo-data.mjs against an isolated temp DB (and verify daemon.lock guard)
	const seedSmokeDb = path.join(tempDir, "seed-smoke", "smoke.db");
	const seedRaw = execFileSync(
		process.execPath,
		[path.resolve(SCRIPT_DIR, "seed-demo-data.mjs"), "--db", seedSmokeDb],
		{ encoding: "utf8" },
	);
	const seedSummary = JSON.parse(seedRaw.trim());
	assert.equal(seedSummary.status, "SEEDED");
	assert.equal(seedSummary.counts.areas, 4);
	assert.equal(seedSummary.counts.inbox, 3);
	assert.equal(seedSummary.counts.todayCommitted, 3);
	assert.equal(seedSummary.counts.todayDue, 3);
	assert.equal(seedSummary.counts.todayOverdue, 3);
	assert.equal(seedSummary.counts.lookaheadTasks, 4);
	assert.equal(seedSummary.counts.lookaheadProjectBuffers, 1);
	assert.equal(seedSummary.counts.reviewStalledProjects, 1);
	assert.equal(seedSummary.counts.reviewActivePoolTasks, 7);
	assert.equal(seedSummary.counts.reviewActivePoolProjects, 2);
	assert.equal(seedSummary.counts.reviewWaitingPoolTasks, 6);
	assert.equal(seedSummary.counts.reviewWaitingOnlyProjects, 1);
	assert.equal(seedSummary.counts.reviewInactivePoolTasks, 3);
	assert.equal(seedSummary.counts.reviewInactivePoolProjects, 1);
	assert.equal(seedSummary.counts.trashProjects, 1);
	assert.equal(seedSummary.counts.trashRecurrences, 1);
	assert.throws(
		() =>
			execFileSync(
				process.execPath,
				[path.resolve(SCRIPT_DIR, "seed-demo-data.mjs"), "--db", path.join(tempDir, "gtd.db")],
				{ encoding: "utf8", stdio: "pipe" },
			),
		/Daemon lock detected/,
	);

	console.log(
		JSON.stringify(
			{
				status: "PASS",
				webUrl,
				daemonPort: portInfo.port,
				daemonTz,
				todayLocal,
				wipBannerText: wipBannerText.trim(),
				bufferVerifiedZh: bufferTextZh.trim(),
				bufferVerifiedEn: bufferTextEn.trim(),
				ackedAt: ackedRow.ackedAt,
				seedCounts: seedSummary.counts,
				consoleErrors: consoleErrors.length,
				pageErrors: pageErrors.length,
			},
			null,
			2,
		),
	);
} finally {
	if (browser !== null) {
		await browser.close();
	}
	if (calibratorViteServer !== null) {
		await calibratorViteServer.close();
	}
	if (viteServer !== null) {
		await viteServer.close();
	}
	if (ORIGINAL_ENABLE_UI_CALIBRATOR === undefined) {
		delete process.env.VITE_ENABLE_UI_CALIBRATOR;
	} else {
		process.env.VITE_ENABLE_UI_CALIBRATOR = ORIGINAL_ENABLE_UI_CALIBRATOR;
	}
	if (daemonChild !== null && daemonChild.exitCode === null) {
		const portInfo = readLiveDaemonPortInfo(tempDir);
		if (portInfo !== null) {
			try {
				await daemonHttpJson(portInfo, "POST", "/shutdown", {});
			} catch {
				daemonChild.kill();
			}
		} else {
			daemonChild.kill();
		}
		await new Promise((resolve) => daemonChild.once("close", resolve));
	}
	fs.rmSync(tempDir, { recursive: true, force: true });
	fs.writeFileSync(LOCALE_ZH_PATH, ORIGINAL_ZH_JSON, "utf8");
	fs.writeFileSync(LOCALE_EN_PATH, ORIGINAL_EN_JSON, "utf8");
	fs.writeFileSync(UI_CONFIG_PATH, ORIGINAL_UI_CONFIG_JSON, "utf8");
}

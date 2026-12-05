import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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

async function selectTimeZone(page, triggerSelector, tz) {
	const trigger = page.locator(triggerSelector);
	await trigger.click();
	const pickerRoot = trigger.locator("..");
	const popover = pickerRoot.locator(".tz-popover");
	await popover.waitFor({ state: "visible" });

	const search = popover.locator('input[role="combobox"]');
	// Verify invalid zone typing does not change or emit invalid zone
	await search.fill("Mars/Olympus");
	await popover.locator(".tz-empty").waitFor({ state: "visible" });

	// Search real daemon timezone and pick it
	await search.fill(tz);
	const opt = popover.locator(`button[role="option"][data-tz="${tz}"]`);
	await opt.waitFor({ state: "visible" });
	await opt.click();
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-live-web-e2e-"));
process.env.GTD_DATA_DIR = tempDir;

let daemonChild = null;
let viteServer = null;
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

	// Assert default zh language and zero native date/time inputs
	assert.equal(await page.evaluate(() => document.documentElement.lang), "zh-CN");
	assert.equal(await page.locator('input[type="date"], input[type="datetime-local"], input[type="time"]').count(), 0);

	// 1. Keyboard quick-capture 2 tasks ('c' and 'Ctrl+K')
	await page.keyboard.press("c");
	await page.waitForSelector('[data-testid="quick-capture-modal"]');
	await page.keyboard.type("Live Alpha");
	await page.keyboard.press("Enter");
	await page.waitForSelector('[data-testid="quick-capture-modal"]', { state: "detached" });

	await page.keyboard.press("Control+k");
	await page.waitForSelector('[data-testid="quick-capture-modal"]');
	await page.keyboard.type("Live Beta");
	await page.keyboard.press("Enter");
	await page.waitForSelector('[data-testid="quick-capture-modal"]', { state: "detached" });

	// 2. Switch to Settings ('6') to verify nudge window inputs are hidden & set todayWipCap = 2
	await page.keyboard.press("6");
	await page.waitForSelector('main[data-ready="settings"]');
	assert.equal(await page.locator("#set-nudge-start, #set-nudge-end").count(), 0);
	await page.fill("#set-wip-cap", "2");
	await page.click('[data-testid="settings-form"] button[type="submit"]');
	await page.waitForSelector('text="设置已保存。"');

	// 3. Switch to Inbox ('1') and triage via Today toggle & DatePicker
	await page.keyboard.press("1");
	await page.waitForSelector('main[data-ready="inbox"]');
	await page.waitForSelector('text="Live Alpha"');
	await page.waitForSelector('text="Live Beta"');

	const alphaCard = page.locator('[data-testid^="inbox-item-"]', { hasText: "Live Alpha" });
	await alphaCard.locator('button:has-text("整理...")').click();
	const alphaEditor = page.locator('[data-testid^="inbox-editor-"]');
	await alphaEditor.locator('[data-testid^="triage-today-"]').click();
	await alphaEditor.locator('button:has-text("确认整理")').click();
	await alphaCard.waitFor({ state: "detached" });

	const betaCard = page.locator('[data-testid^="inbox-item-"]', { hasText: "Live Beta" });
	await betaCard.locator('button:has-text("整理...")').click();
	const betaEditor = page.locator('[data-testid^="inbox-editor-"]');
	// Pick scheduled = todayLocal via DatePicker so it appears as Scheduled Due pull candidate in Today!
	await pickCalendarDate(page, '[data-testid^="inbox-editor-"] button[id^="triage-sched-"]', todayLocal);
	await betaEditor.locator('button:has-text("确认整理")').click();
	await betaCard.waitFor({ state: "detached" });

	// Capture a 3rd task Gamma via 'c' and toggle Today directly in QuickCapture optional metadata
	await page.keyboard.press("c");
	await page.waitForSelector('[data-testid="quick-capture-modal"]');
	await page.keyboard.type("Live Gamma");
	await page.click('[data-testid="qc-toggle-details"]');
	assert.equal(await page.locator('#quick-capture-modal input[type="date"]').count(), 0);
	await page.click('[data-testid="qc-today-toggle"]');
	await page.click('[data-testid="quick-capture-modal"] button[type="submit"]');
	await page.waitForSelector('[data-testid="quick-capture-modal"]', { state: "detached" });

	const gammaCard = page.locator('[data-testid^="inbox-item-"]', { hasText: "Live Gamma" });
	await gammaCard.locator('button:has-text("设为可执行")').click();
	await gammaCard.waitFor({ state: "detached" });

	// 4. Switch to Today ('2'), pull Live Beta via Today toggle button -> triggers Soft WIP warning (> 2)
	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	const betaCandidate = page.locator('[data-testid^="scheduled-candidate-"]', { hasText: "Live Beta" });
	await betaCandidate.locator('[data-testid^="today-toggle-"]').click();
	const wipBanner = await page.waitForSelector('[data-testid="wip-warning-banner"]');
	const wipBannerText = await wipBanner.textContent();
	assert.ok(wipBannerText && wipBannerText.includes("3 / 2"), `Expected WIP 3 / 2 in banner, got: ${wipBannerText}`);

	// Open TaskEditor from Today to edit Live Alpha notes via PATCH /tasks/:id
	const alphaTodayRow = page.locator('[data-testid^="today-item-"]', { hasText: "Live Alpha" });
	await alphaTodayRow.locator('[data-testid^="edit-task-"]').click();
	const taskEditor = page.locator('[data-testid="task-editor-modal"]');
	await taskEditor.waitFor({ state: "visible" });
	await taskEditor.locator("#te-notes").fill("Updated in TaskEditor");
	await taskEditor.locator('[data-testid="task-editor-save"]').click();
	await taskEditor.locator('text="任务修改已保存。"').waitFor({ state: "visible" });
	await page.keyboard.press("Escape");
	await taskEditor.waitFor({ state: "detached" });

	// 5. Seed an overdue task via daemon API -> activate in Inbox -> Batch Overdue Triage in Today (no committed date input!)
	const overdueCreateRes = await daemonHttpJson(portInfo, "POST", "/tasks", {
		title: "Overdue Expense Report",
		committedForDate: yesterdayLocal,
	});
	assert.equal(overdueCreateRes.status, 201);

	await page.keyboard.press("1");
	await page.waitForSelector('main[data-ready="inbox"]');
	const overdueInbCard = page.locator('[data-testid^="inbox-item-"]', { hasText: "Overdue Expense Report" });
	await overdueInbCard.locator('button:has-text("设为可执行")').click();
	await overdueInbCard.waitFor({ state: "detached" });

	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	const overdueRow = page.locator('[data-testid^="overdue-item-"]', { hasText: "Overdue Expense Report" });
	await overdueRow.waitFor({ state: "visible" });
	await overdueRow.locator('input[type="checkbox"]').check();
	await page.selectOption("#overdue-action-kind", "reschedule");
	await page.selectOption("#overdue-resched-mode", "today");
	await page.click('[data-testid="overdue-triage-form"] button[type="submit"]');
	await overdueRow.waitFor({ state: "detached" });
	await page.locator('[data-testid="today-committed-section"]', { hasText: "Overdue Expense Report" }).waitFor({ state: "visible" });

	// 6. Projects & DAG: Create & complete recurring task -> edit task via TaskEditor -> Create & edit Project
	await page.keyboard.press("5");
	await page.waitForSelector('main[data-ready="projects"]');
	assert.equal(await page.locator("#rec-alert").inputValue(), "Silent");
	await page.fill("#rec-title", "Daily Filter Check");
	await page.selectOption("#rec-mode", "StrictCalendar");
	await pickCalendarDate(page, "#rec-anchor-date", todayLocal);
	await page.fill("#rec-every", "1");
	await page.click('[data-testid="create-recurrence-form"] button[type="submit"]');

	const occ1Row = page.locator('[data-testid^="explorer-task-"]', {
		hasText: "Daily Filter Check",
	}).filter({ hasText: "#1" });
	await occ1Row.waitFor({ state: "visible" });
	await occ1Row.locator('button:has-text("完成")').click();

	const occ2Row = page.locator('[data-testid^="explorer-task-"]', {
		hasText: "Daily Filter Check",
	}).filter({ hasText: "#2" });
	await occ2Row.waitFor({ state: "visible" });

	// Open TaskEditor from Projects & DAG
	await occ2Row.locator('[data-testid^="edit-task-"]').click();
	await taskEditor.waitFor({ state: "visible" });
	await page.keyboard.press("Escape");
	await taskEditor.waitFor({ state: "detached" });

	// Create Project with DatePicker + TimeZoneSelect -> Edit Project via PATCH /projects/:id
	await page.fill("#proj-title", "Buffer Launch");
	await pickCalendarDate(page, "#proj-target", targetDate);
	await page.selectOption("#proj-dl-kind", "date");
	await pickCalendarDate(page, "#proj-dl-date", deadlineDate);
	await selectTimeZone(page, "#proj-dl-tz", daemonTz);
	await page.click('[data-testid="create-project-form"] button[type="submit"]');
	const projCard = page.locator('[data-testid^="project-card-"]', { hasText: "Buffer Launch" });
	await projCard.waitFor({ state: "visible" });

	await projCard.locator('[data-testid^="edit-project-"]').click();
	const projEditForm = projCard.locator('[data-testid^="project-editor-"]');
	await projEditForm.waitFor({ state: "visible" });
	await projEditForm.locator('input[type="text"]').first().fill("Buffer Launch v2");
	await projEditForm.locator('button[type="submit"]').click();
	await projEditForm.waitFor({ state: "detached" });
	await page.locator('[data-testid^="project-card-"]', { hasText: "Buffer Launch v2" }).waitFor({ state: "visible" });

	// 7. Lookahead: verify Buffer Launch v2 buffer
	await page.keyboard.press("3");
	await page.waitForSelector('main[data-ready="lookahead"]');
	const bufferRow = page.locator('[data-testid^="project-buffer-"]', { hasText: "Buffer Launch v2" });
	await bufferRow.waitFor({ state: "visible" });
	const bufferTextZh = await bufferRow.textContent();
	assert.ok(bufferTextZh && bufferTextZh.includes("7 天"), `Expected 7 天 buffer in Lookahead, got: ${bufferTextZh}`);

	// 8. Create a version conflict via daemon API -> open Review -> resolve conflict in UI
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
	assert.equal(conflictRes.data.status, "conflict");

	await page.keyboard.press("4");
	await page.waitForSelector('main[data-ready="review"]');
	const conflictCard = page.locator('[data-testid^="conflict-item-"]', {
		hasText: "Live Alpha (Remote Conflict)",
	});
	await conflictCard.waitFor({ state: "visible" });
	await conflictCard.locator('button:has-text("合并字段")').click();
	const mergeForm = conflictCard.locator('[data-testid^="conflict-merge-form-"]');
	await mergeForm.locator('input[type="text"]').first().fill("Live Alpha (Merged)");
	await mergeForm.locator('button:has-text("确认合并")').click();
	await conflictCard.waitFor({ state: "detached" });

	// 9. Create/trigger a Critical alert using DateTimePicker + TimeZoneSelect -> click Ack in UI
	await page.keyboard.press("c");
	await page.waitForSelector('[data-testid="quick-capture-modal"]');
	await page.keyboard.type("Critical Wire Deadline");
	await page.click('[data-testid="qc-toggle-details"]');
	await page.selectOption("#qc-alert", "Critical");
	await page.selectOption("#qc-dl-kind", "instant");
	await pickCalendarDate(page, "#qc-dl-dt", yesterdayLocal);
	await selectTimeZone(page, "#qc-dl-tz", daemonTz);
	await page.click('[data-testid="quick-capture-modal"] button[type="submit"]');
	await page.waitForSelector('[data-testid="quick-capture-modal"]', { state: "detached" });

	await page.keyboard.press("1");
	await page.waitForSelector('main[data-ready="inbox"]');
	const critInb = page.locator('[data-testid^="inbox-item-"]', { hasText: "Critical Wire Deadline" });
	await critInb.locator('button:has-text("设为可执行")').click();
	await critInb.waitFor({ state: "detached" });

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

	// 10. Switch language to English in Settings -> assert ZERO 年|月|日 in rendered date text across views
	await page.keyboard.press("6");
	await page.waitForSelector('main[data-ready="settings"]');
	await page.click('[data-testid="lang-btn-en"]');
	assert.equal(await page.evaluate(() => localStorage.getItem("gtd.lang")), "en");

	// Check Today, Lookahead, Review, Projects in English mode for zero 年|月|日 and proper English date/buffer text
	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	const todayMainText = await page.locator("main").textContent();
	assert.ok(todayMainText && !/[年月日]/.test(todayMainText), `Unexpected CJK date char in Today EN: ${todayMainText}`);

	await page.keyboard.press("3");
	await page.waitForSelector('main[data-ready="lookahead"]');
	const lookaheadMainText = await page.locator("main").textContent();
	assert.ok(lookaheadMainText && !/[年月日]/.test(lookaheadMainText), `Unexpected CJK date char in Lookahead EN: ${lookaheadMainText}`);
	const bufferRowEn = page.locator('[data-testid^="project-buffer-"]', { hasText: "Buffer Launch v2" });
	const bufferTextEn = await bufferRowEn.textContent();
	assert.ok(bufferTextEn && bufferTextEn.includes("/7d remaining"), `Expected 7d/7d remaining in Lookahead EN, got: ${bufferTextEn}`);

	// 11. Reload page and assert persisted English language, persisted data, & 0 uncaught console/page errors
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
	const remainingConflicts = await page.locator('[data-testid^="conflict-item-"]').count();
	assert.equal(remainingConflicts, 0);

	await page.keyboard.press("5");
	await page.waitForSelector('main[data-ready="projects"]');
	await page.locator('[data-testid^="explorer-task-"]', { hasText: "Daily Filter Check" }).filter({ hasText: "occ #2" }).waitFor({ state: "visible" });

	assert.equal(await page.locator('input[type="date"], input[type="datetime-local"], input[type="time"]').count(), 0);
	assert.equal(consoleErrors.length, 0, `Console errors detected: ${consoleErrors.join(" | ")} (HTTP: ${http4xx5xx.join(" | ")})`);
	assert.equal(pageErrors.length, 0, `Page errors detected: ${pageErrors.join(" | ")}`);
	assert.equal(http4xx5xx.length, 0, `Unexpected HTTP >= 400 responses: ${http4xx5xx.join(" | ")}`);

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
	if (viteServer !== null) {
		await viteServer.close();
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
}

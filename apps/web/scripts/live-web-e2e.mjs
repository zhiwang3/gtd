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

	// Switch to Settings ('6') to set todayWipCap = 2 so we can exceed it cleanly
	await page.keyboard.press("6");
	await page.waitForSelector('main[data-ready="settings"]');
	await page.fill("#set-wip-cap", "2");
	await page.click('[data-testid="settings-form"] button[type="submit"]');
	await page.waitForSelector('text="Settings saved."');

	// Switch to Inbox ('1') and verify both captured tasks are visible
	await page.keyboard.press("1");
	await page.waitForSelector('main[data-ready="inbox"]');
	await page.waitForSelector('text="Live Alpha"');
	await page.waitForSelector('text="Live Beta"');

	// 2. Inbox triage to Active / Today
	const alphaCard = page.locator('[data-testid^="inbox-item-"]', { hasText: "Live Alpha" });
	await alphaCard.getByRole("button", { name: "Triage..." }).click();
	const alphaEditor = page.locator('[data-testid^="inbox-editor-"]');
	await alphaEditor.locator('input[type="date"]').nth(2).fill(todayLocal);
	await alphaEditor.getByRole("button", { name: "Apply Triage" }).click();
	await alphaCard.waitFor({ state: "detached" });

	const betaCard = page.locator('[data-testid^="inbox-item-"]', { hasText: "Live Beta" });
	await betaCard.getByRole("button", { name: "Triage..." }).click();
	const betaEditor = page.locator('[data-testid^="inbox-editor-"]');
	// Set scheduled = todayLocal so it appears as a Scheduled Due pull candidate in Today!
	await betaEditor.locator('input[type="date"]').nth(0).fill(todayLocal);
	await betaEditor.getByRole("button", { name: "Apply Triage" }).click();
	await betaCard.waitFor({ state: "detached" });

	// Capture a 3rd task Gamma via 'c' and commit it to Today as well
	await page.keyboard.press("c");
	await page.waitForSelector('[data-testid="quick-capture-modal"]');
	await page.keyboard.type("Live Gamma");
	await page.click('button:has-text("Add optional metadata")');
	await page.fill("#qc-commit", todayLocal);
	await page.click('button:has-text("Capture to Inbox")');
	await page.waitForSelector('[data-testid="quick-capture-modal"]', { state: "detached" });

	const gammaCard = page.locator('[data-testid^="inbox-item-"]', { hasText: "Live Gamma" });
	await gammaCard.getByRole("button", { name: "Send to Active" }).click();
	await gammaCard.waitFor({ state: "detached" });

	// 3. Switch to Today ('2') & pull Live Beta from Scheduled Due -> triggers Soft WIP warning (> 2)
	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	const betaCandidate = page.locator('[data-testid^="scheduled-candidate-"]', { hasText: "Live Beta" });
	await betaCandidate.getByRole("button", { name: "Commit to Today" }).click();
	const wipBanner = await page.waitForSelector('[data-testid="wip-warning-banner"]');
	const wipBannerText = await wipBanner.textContent();
	assert.ok(wipBannerText && wipBannerText.includes("3 / 2"), `Expected WIP 3 / 2 in banner, got: ${wipBannerText}`);

	// 4. Create & triage an overdue task -> execute Batch Overdue Triage
	await page.keyboard.press("c");
	await page.waitForSelector('[data-testid="quick-capture-modal"]');
	await page.keyboard.type("Overdue Expense Report");
	await page.click('button:has-text("Add optional metadata")');
	await page.fill("#qc-commit", yesterdayLocal);
	await page.click('button:has-text("Capture to Inbox")');
	await page.waitForSelector('[data-testid="quick-capture-modal"]', { state: "detached" });

	await page.keyboard.press("1");
	await page.waitForSelector('main[data-ready="inbox"]');
	const overdueInbCard = page.locator('[data-testid^="inbox-item-"]', { hasText: "Overdue Expense Report" });
	await overdueInbCard.getByRole("button", { name: "Send to Active" }).click();
	await overdueInbCard.waitFor({ state: "detached" });

	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	const overdueRow = page.locator('[data-testid^="overdue-item-"]', { hasText: "Overdue Expense Report" });
	await overdueRow.waitFor({ state: "visible" });
	await overdueRow.locator('input[type="checkbox"]').check();
	await page.selectOption("#overdue-action-kind", "reschedule");
	await page.fill("#overdue-resched-date", todayLocal);
	await page.click('[data-testid="overdue-triage-form"] button[type="submit"]');
	await overdueRow.waitFor({ state: "detached" });
	await page.locator('[data-testid="today-committed-section"]', { hasText: "Overdue Expense Report" }).waitFor({ state: "visible" });

	// 5. Create & complete a recurring task -> verify new occurrence (#2) appears
	await page.keyboard.press("5");
	await page.waitForSelector('main[data-ready="projects"]');
	await page.fill("#rec-title", "Daily Filter Check");
	await page.selectOption("#rec-mode", "StrictCalendar");
	await page.fill("#rec-anchor-date", todayLocal);
	await page.fill("#rec-every", "1");
	await page.click('[data-testid="create-recurrence-form"] button[type="submit"]');

	const occ1Row = page.locator('[data-testid^="explorer-task-"]', {
		hasText: "Daily Filter Check",
	}).filter({ hasText: "occ #1" });
	await occ1Row.waitFor({ state: "visible" });
	await occ1Row.getByRole("button", { name: "Done" }).click();

	const occ2Row = page.locator('[data-testid^="explorer-task-"]', {
		hasText: "Daily Filter Check",
	}).filter({ hasText: "occ #2" });
	await occ2Row.waitFor({ state: "visible" });

	// 6. Create Project with Buffer & verify Project Buffer days in Lookahead view
	await page.fill("#proj-title", "Buffer Launch");
	await page.fill("#proj-target", targetDate);
	await page.selectOption("#proj-dl-kind", "date");
	await page.fill("#proj-dl-date", deadlineDate);
	await page.fill("#proj-dl-tz", daemonTz);
	await page.click('[data-testid="create-project-form"] button[type="submit"]');
	await page.locator('[data-testid^="project-card-"]', { hasText: "Buffer Launch" }).waitFor({ state: "visible" });

	await page.keyboard.press("3");
	await page.waitForSelector('main[data-ready="lookahead"]');
	const bufferRow = page.locator('[data-testid^="project-buffer-"]', { hasText: "Buffer Launch" });
	await bufferRow.waitFor({ state: "visible" });
	const bufferText = await bufferRow.textContent();
	assert.ok(bufferText && bufferText.includes("/7d remaining"), `Expected 7d planned buffer in Lookahead, got: ${bufferText}`);

	// 7. Create a version conflict via daemon API -> open Review -> resolve conflict in UI
	const snapAfterProjects = await daemonHttpJson(portInfo, "GET", "/snapshot");
	const alphaTask = snapAfterProjects.data.tasks.find((t) => t.title === "Live Alpha" && t.conflictOf === null);
	assert.ok(alphaTask, "Expected Live Alpha task in snapshot");

	// Bump version once cleanly, then send stale expectedVersion to trigger conflict copy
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
	await conflictCard.getByRole("button", { name: "Merge" }).click();
	const mergeForm = conflictCard.locator('[data-testid^="conflict-merge-form-"]');
	await mergeForm.locator('input[type="text"]').first().fill("Live Alpha (Merged)");
	await mergeForm.getByRole("button", { name: "Confirm Merge" }).click();
	await conflictCard.waitFor({ state: "detached" });

	// 8. Create/trigger a Critical alert -> click Ack in UI
	await page.keyboard.press("c");
	await page.waitForSelector('[data-testid="quick-capture-modal"]');
	await page.keyboard.type("Critical Wire Deadline");
	await page.click('button:has-text("Add optional metadata")');
	await page.selectOption("#qc-alert", "Critical");
	await page.selectOption("#qc-dl-kind", "instant");
	await page.fill("#qc-dl-dt", new Date(Date.now() - 1000).toISOString());
	await page.fill("#qc-dl-tz", daemonTz);
	await page.click('button:has-text("Capture to Inbox")');
	await page.waitForSelector('[data-testid="quick-capture-modal"]', { state: "detached" });

	await page.keyboard.press("1");
	await page.waitForSelector('main[data-ready="inbox"]');
	const critInb = page.locator('[data-testid^="inbox-item-"]', { hasText: "Critical Wire Deadline" });
	await critInb.getByRole("button", { name: "Send to Active" }).click();
	await critInb.waitFor({ state: "detached" });

	const alertBanner = page.locator('[data-testid^="active-alert-"]', {
		hasText: "Critical Wire Deadline",
	});
	await alertBanner.waitFor({ state: "visible", timeout: 10_000 });
	await alertBanner.getByRole("button", { name: "Ack" }).click();
	await alertBanner.waitFor({ state: "detached", timeout: 10_000 });

	const alertsAfterAck = await daemonHttpJson(portInfo, "GET", "/alerts");
	const critSnap = await daemonHttpJson(portInfo, "GET", "/snapshot");
	const critTask = critSnap.data.tasks.find((t) => t.title === "Critical Wire Deadline");
	assert.ok(critTask, "Critical task missing");
	const ackedRow = alertsAfterAck.data.states.find((s) => s.taskId === critTask.id);
	assert.ok(ackedRow && ackedRow.ackedAt !== null, "Expected ackedAt persisted in daemon DB");

	// 9. Reload page and assert persisted state & 0 uncaught console/page errors
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.waitForSelector('main[data-ready]');

	await page.keyboard.press("2");
	await page.waitForSelector('main[data-ready="today"]');
	await page.waitForSelector('text="Live Alpha (Merged)"');
	await page.waitForSelector('[data-testid="wip-warning-banner"]');

	await page.keyboard.press("3");
	await page.waitForSelector('main[data-ready="lookahead"]');
	await page.waitForSelector('text="Buffer Launch"');

	await page.keyboard.press("4");
	await page.waitForSelector('main[data-ready="review"]');
	const remainingConflicts = await page.locator('[data-testid^="conflict-item-"]').count();
	assert.equal(remainingConflicts, 0);

	await page.keyboard.press("5");
	await page.waitForSelector('main[data-ready="projects"]');
	await page.locator('[data-testid^="explorer-task-"]', { hasText: "Daily Filter Check" }).filter({ hasText: "occ #2" }).waitFor({ state: "visible" });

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
				bufferVerified: bufferText.trim(),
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

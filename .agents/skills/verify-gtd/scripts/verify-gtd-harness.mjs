#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "../../../..");
const WEB_ROOT = path.resolve(REPO_ROOT, "apps/web");
const DAEMON_MAIN = path.resolve(REPO_ROOT, "apps/daemon/dist/main.js");
const CLI_BIN = path.resolve(REPO_ROOT, "apps/cli/dist/bin.js");
const SEED_SCRIPT = path.resolve(REPO_ROOT, "apps/web/scripts/seed-demo-data.mjs");
const DEFAULT_CHROME_PATH =
	process.env.GTD_CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

function resolveUserRealDataDir() {
	if (process.platform === "win32" && process.env.LOCALAPPDATA?.trim()) {
		return path.resolve(path.join(process.env.LOCALAPPDATA.trim(), "gtd"));
	}
	if (process.env.XDG_DATA_HOME?.trim()) {
		return path.resolve(path.join(process.env.XDG_DATA_HOME.trim(), "gtd"));
	}
	return path.resolve(path.join(os.homedir(), ".gtd"));
}

function stateFilePath(runId) {
	return path.join(os.tmpdir(), `gtd-verify-state-${runId}.json`);
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(pid) {
	if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function readDaemonPortInfo(dataDir) {
	const portPath = path.join(dataDir, "daemon.port");
	if (!fs.existsSync(portPath)) return null;
	try {
		const info = JSON.parse(fs.readFileSync(portPath, "utf8"));
		if (!info || typeof info.pid !== "number" || typeof info.port !== "number" || !info.authToken) {
			return null;
		}
		if (!isPidAlive(info.pid)) return null;
		return info;
	} catch {
		return null;
	}
}

async function waitFor(predicate, timeoutMs, intervalMs, label) {
	const deadline = Date.now() + timeoutMs;
	let lastErr = null;
	while (Date.now() < deadline) {
		try {
			const result = await predicate();
			if (result) return result;
		} catch (err) {
			lastErr = err;
		}
		await sleep(intervalMs);
	}
	throw new Error(
		`Timed out waiting for ${label} after ${timeoutMs}ms${lastErr ? `: ${lastErr.message}` : ""}`,
	);
}

function parseFlags(argv) {
	const flags = {};
	const positional = [];
	const passthrough = [];
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--") {
			passthrough.push(...argv.slice(i + 1));
			break;
		}
		if (arg.startsWith("--")) {
			const key = arg.slice(2);
			const next = argv[i + 1];
			if (next === undefined || next.startsWith("--")) {
				flags[key] = true;
			} else {
				flags[key] = next;
				i += 1;
			}
		} else {
			positional.push(arg);
		}
	}
	return { flags, positional, passthrough };
}

function requireRunId(flags) {
	const runId = typeof flags["run-id"] === "string" ? flags["run-id"].trim() : "";
	if (!runId || !/^[a-zA-Z0-9._-]+$/.test(runId)) {
		throw new Error("Missing or invalid --run-id <alphanumeric-id>");
	}
	return runId;
}

function loadState(runId) {
	const p = stateFilePath(runId);
	if (!fs.existsSync(p)) {
		throw new Error(`No active verification run found for --run-id ${runId} (missing ${p})`);
	}
	return JSON.parse(fs.readFileSync(p, "utf8"));
}

async function runServeViteInternal(flags) {
	const dataDir = flags["data-dir"];
	const readyFile = flags["ready-file"];
	if (!dataDir || !readyFile) {
		throw new Error("Internal _serve-vite requires --data-dir and --ready-file");
	}
	process.env.GTD_DATA_DIR = dataDir;
	const { createServer } = await import("vite");
	const server = await createServer({
		configFile: path.resolve(WEB_ROOT, "vite.config.ts"),
		root: WEB_ROOT,
		server: {
			host: "127.0.0.1",
			port: 0,
			strictPort: false,
		},
		logLevel: "error",
	});
	await server.listen();
	const addr = server.httpServer?.address();
	const webPort = typeof addr === "object" && addr !== null ? addr.port : 0;
	if (!webPort) {
		throw new Error("Vite server did not bind to a port");
	}
	fs.writeFileSync(
		readyFile,
		JSON.stringify({ pid: process.pid, port: webPort, webUrl: `http://127.0.0.1:${webPort}` }),
		"utf8",
	);
	const stop = async () => {
		try {
			await server.close();
		} finally {
			process.exit(0);
		}
	};
	process.on("SIGINT", () => void stop());
	process.on("SIGTERM", () => void stop());
	setInterval(() => {}, 60_000);
}

async function cmdLaunch(flags) {
	const runId = requireRunId(flags);
	const statePath = stateFilePath(runId);
	if (fs.existsSync(statePath)) {
		throw new Error(
			`Run ${runId} already has state at ${statePath}. Run cleanup --run-id ${runId} first or choose a new --run-id.`,
		);
	}
	if (!fs.existsSync(DAEMON_MAIN)) {
		throw new Error(`Missing built daemon at ${DAEMON_MAIN}. Run npm run typecheck first.`);
	}

	const dataDir = path.join(os.tmpdir(), `gtd-verify-data-${runId}`);
	const realDir = resolveUserRealDataDir();
	if (path.resolve(dataDir).toLowerCase() === realDir.toLowerCase()) {
		throw new Error(`Refusing to use real user data directory: ${realDir}`);
	}
	fs.mkdirSync(dataDir, { recursive: true });

	const evidenceDir = flags["evidence-dir"]
		? path.resolve(String(flags["evidence-dir"]))
		: path.join(os.tmpdir(), `gtd-verify-evidence-${runId}`);
	fs.mkdirSync(evidenceDir, { recursive: true });

	const dbPath = path.join(dataDir, "gtd.db");
	if (flags.seed === true) {
		const seedRes = spawnSync(process.execPath, [SEED_SCRIPT, "--db", dbPath], {
			cwd: REPO_ROOT,
			env: { ...process.env, GTD_DATA_DIR: dataDir },
			encoding: "utf8",
		});
		if (seedRes.status !== 0) {
			throw new Error(`Seed script failed (${seedRes.status}): ${seedRes.stderr || seedRes.stdout}`);
		}
	}

	const daemonLog = path.join(dataDir, "daemon.log");
	const daemonOutFd = fs.openSync(daemonLog, "a");
	const daemonChild = spawn(process.execPath, [DAEMON_MAIN], {
		cwd: REPO_ROOT,
		env: {
			...process.env,
			GTD_DATA_DIR: dataDir,
			GTD_PORT: "0",
			ALERT_TICK_INTERVAL_MS: "1000",
		},
		detached: true,
		stdio: ["ignore", daemonOutFd, daemonOutFd],
	});
	daemonChild.unref();
	fs.closeSync(daemonOutFd);

	const portInfo = await waitFor(
		() => readDaemonPortInfo(dataDir),
		12_000,
		80,
		"daemon.port discovery",
	);

	await waitFor(
		async () => {
			const res = await fetch(`http://127.0.0.1:${portInfo.port}/windows/today`, {
				headers: { Authorization: `Bearer ${portInfo.authToken}` },
			});
			return res.status === 200;
		},
		8_000,
		100,
		"daemon /windows/today readiness",
	);

	const viteReadyFile = path.join(dataDir, "vite.ready.json");
	const viteLog = path.join(dataDir, "vite.log");
	const viteOutFd = fs.openSync(viteLog, "a");
	const viteChild = spawn(
		process.execPath,
		[
			fileURLToPath(import.meta.url),
			"_serve-vite",
			"--data-dir",
			dataDir,
			"--ready-file",
			viteReadyFile,
		],
		{
			cwd: REPO_ROOT,
			env: {
				...process.env,
				GTD_DATA_DIR: dataDir,
			},
			detached: true,
			stdio: ["ignore", viteOutFd, viteOutFd],
		},
	);
	viteChild.unref();
	fs.closeSync(viteOutFd);

	const viteInfo = await waitFor(
		() => {
			if (!fs.existsSync(viteReadyFile)) return null;
			return JSON.parse(fs.readFileSync(viteReadyFile, "utf8"));
		},
		15_000,
		100,
		"Vite server readiness",
	);

	await waitFor(
		async () => {
			const res = await fetch(`${viteInfo.webUrl}/api/health`);
			if (res.status !== 200) return false;
			const body = await res.json();
			return body && body.pid === portInfo.pid;
		},
		10_000,
		100,
		"Vite /api/health proxy readiness",
	);

	const state = {
		runId,
		dataDir,
		dbPath,
		evidenceDir,
		seeded: flags.seed === true,
		daemonPid: portInfo.pid,
		daemonPort: portInfo.port,
		daemonToken: portInfo.authToken,
		vitePid: viteInfo.pid,
		webPort: viteInfo.port,
		webUrl: viteInfo.webUrl,
		startedAt: new Date().toISOString(),
	};
	fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
	console.log(JSON.stringify({ status: "READY", ...state, daemonToken: "[redacted]" }, null, 2));
}

async function cmdDoctor(flags) {
	const runId = requireRunId(flags);
	const state = loadState(runId);
	const checks = {};
	const errors = [];

	const realDir = resolveUserRealDataDir();
	checks.isolatedDataDir = path.resolve(state.dataDir).toLowerCase() !== realDir.toLowerCase();
	if (!checks.isolatedDataDir) {
		errors.push(`Data dir matches real user dir ${realDir}`);
	}

	checks.daemonPidAlive = isPidAlive(state.daemonPid);
	if (!checks.daemonPidAlive) errors.push(`Daemon PID ${state.daemonPid} is not alive`);

	checks.vitePidAlive = isPidAlive(state.vitePid);
	if (!checks.vitePidAlive) errors.push(`Vite PID ${state.vitePid} is not alive`);

	try {
		const res = await fetch(`http://127.0.0.1:${state.daemonPort}/health`, {
			headers: { Authorization: `Bearer ${state.daemonToken}` },
		});
		const body = await res.json();
		checks.daemonHealth = res.status === 200 && body.pid === state.daemonPid;
		checks.timeZone = body.timeZone ?? null;
		if (!checks.daemonHealth) errors.push(`Daemon /health mismatch: status=${res.status}`);
	} catch (err) {
		checks.daemonHealth = false;
		errors.push(`Daemon /health unreachable: ${err.message}`);
	}

	try {
		const res = await fetch(`${state.webUrl}/api/health`);
		const body = await res.json();
		checks.viteProxyHealth = res.status === 200 && body.pid === state.daemonPid;
		if (!checks.viteProxyHealth) errors.push(`Vite /api/health mismatch: status=${res.status}`);
	} catch (err) {
		checks.viteProxyHealth = false;
		errors.push(`Vite /api/health unreachable: ${err.message}`);
	}

	try {
		const res = await fetch(`${state.webUrl}/`);
		const html = await res.text();
		checks.webHtmlReady = res.status === 200 && html.includes('id="root"');
		if (!checks.webHtmlReady) errors.push(`Web root HTML missing #root (status=${res.status})`);
	} catch (err) {
		checks.webHtmlReady = false;
		errors.push(`Web root unreachable: ${err.message}`);
	}

	checks.chromeAvailable = fs.existsSync(DEFAULT_CHROME_PATH);
	if (!checks.chromeAvailable) errors.push(`Chrome not found at ${DEFAULT_CHROME_PATH}`);

	const ok = errors.length === 0;
	console.log(
		JSON.stringify(
			{
				status: ok ? "HEALTHY" : "UNHEALTHY",
				runId: state.runId,
				webUrl: state.webUrl,
				dataDir: state.dataDir,
				evidenceDir: state.evidenceDir,
				daemonPid: state.daemonPid,
				vitePid: state.vitePid,
				checks,
				errors,
			},
			null,
			2,
		),
	);
	if (!ok) process.exit(1);
}

function parseViewportFlag(raw, isMobile) {
	if (typeof raw === "string" && raw.trim().length > 0) {
		const m = /^(\d+)x(\d+)$/i.exec(raw.trim());
		if (!m) {
			throw new Error(`Invalid --viewport "${raw}". Expected <width>x<height>, e.g. 393x852.`);
		}
		return { width: Number(m[1]), height: Number(m[2]) };
	}
	return isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 };
}

async function cmdBrowser(flags) {
	const runId = requireRunId(flags);
	const state = loadState(runId);
	const actionsArg = flags.actions;
	if (!actionsArg || typeof actionsArg !== "string") {
		throw new Error("Missing --actions <json-array-or-file-path>");
	}
	const isMobile = flags.mobile === true;
	const viewport = parseViewportFlag(flags.viewport, isMobile);
	const rawActions = (
		fs.existsSync(actionsArg) ? fs.readFileSync(actionsArg, "utf8") : actionsArg
	).replace(/^\uFEFF/, "");
	const actions = JSON.parse(rawActions);
	if (!Array.isArray(actions)) {
		throw new Error("--actions must be a JSON array of step objects");
	}

	const { chromium } = await import("playwright-core");

	const browser = await chromium.launch({
		executablePath: DEFAULT_CHROME_PATH,
		headless: true,
	});
	const consoleErrors = [];
	const pageErrors = [];
	const transcript = [];

	try {
		const context = await browser.newContext({
			viewport,
			...(isMobile
				? {
						isMobile: true,
						hasTouch: true,
						deviceScaleFactor: 3,
					}
				: {}),
		});
		const page = await context.newPage();
		page.on("console", (msg) => {
			if (msg.type() === "error") consoleErrors.push(msg.text());
		});
		page.on("pageerror", (err) => {
			pageErrors.push(String(err));
		});

		await page.goto(state.webUrl, { waitUntil: "networkidle" });

		let failureMessage = null;
		try {
			for (let idx = 0; idx < actions.length; idx += 1) {
				const step = actions[idx];
				const entry = { index: idx, op: step.op, selector: step.selector ?? null };
				if (step.op === "click") {
					await page.locator(step.selector).first().click();
				} else if (step.op === "fill") {
					await page.locator(step.selector).first().fill(String(step.value ?? ""));
				} else if (step.op === "select") {
					await page.locator(step.selector).first().selectOption(String(step.value ?? ""));
				} else if (step.op === "press") {
					await page.keyboard.press(String(step.key));
				} else if (step.op === "waitFor") {
					await page.locator(step.selector).first().waitFor({ state: step.state ?? "visible" });
				} else if (step.op === "assertVisible") {
					await page.locator(step.selector).first().waitFor({ state: "visible", timeout: 8_000 });
				} else if (step.op === "assertHidden") {
					await page.locator(step.selector).first().waitFor({ state: "hidden", timeout: 8_000 });
				} else if (step.op === "assertText") {
					const expected = String(step.contains);
					const text = await waitFor(
						async () => {
							const current = await page.locator(step.selector).first().innerText();
							return current.includes(expected) ? current : null;
						},
						step.timeoutMs ?? 8_000,
						100,
						`text containing ${JSON.stringify(expected)} on ${step.selector}`,
					);
					entry.observedText = text.slice(0, 200);
				} else if (step.op === "scrollIntoView") {
					await page.locator(step.selector).first().scrollIntoViewIfNeeded();
				} else if (step.op === "setViewport") {
					await page.setViewportSize({
						width: Number(step.width),
						height: Number(step.height),
					});
				} else if (step.op === "assertNoHorizontalOverflow") {
					const rootSelector = step.selector ?? "body";
					const overflowReport = await page.evaluate((sel) => {
						const innerWidth = window.innerWidth;
						const scrollWidth = document.documentElement.scrollWidth;
						const root = document.querySelector(sel) ?? document.body;
						const offenders = [];
						const isClippedByAncestor = (el) => {
							let cur = el.parentElement;
							while (cur && cur !== document.documentElement) {
								const style = window.getComputedStyle(cur);
								const ox = style.overflowX;
								if (ox === "auto" || ox === "scroll" || ox === "hidden" || ox === "clip") {
									return true;
								}
								cur = cur.parentElement;
							}
							return false;
						};
						const nodes = [root, ...root.querySelectorAll("*")];
						for (const el of nodes) {
							const style = window.getComputedStyle(el);
							if (style.display === "none" || style.visibility === "hidden") continue;
							const rect = el.getBoundingClientRect();
							if (rect.width === 0 || rect.height === 0) continue;
							if (style.position === "fixed" && (rect.left >= innerWidth || rect.right <= 0)) {
								continue;
							}
							if (rect.right > innerWidth + 1 && !isClippedByAncestor(el)) {
								offenders.push({
									tag: el.tagName.toLowerCase(),
									className: typeof el.className === "string" ? el.className : "",
									testId: el.getAttribute("data-testid"),
									right: Math.round(rect.right * 100) / 100,
									innerWidth,
								});
								if (offenders.length >= 25) break;
							}
						}
						return { scrollWidth, innerWidth, offenders };
					}, rootSelector);
					entry.overflow = overflowReport;
					if (
						overflowReport.scrollWidth > overflowReport.innerWidth + 1 ||
						overflowReport.offenders.length > 0
					) {
						transcript.push(entry);
						throw new Error(
							`Horizontal overflow detected (scrollWidth=${overflowReport.scrollWidth}, innerWidth=${overflowReport.innerWidth}, offenders=${JSON.stringify(overflowReport.offenders)})`,
						);
					}
				} else if (step.op === "assertNoOcclusion") {
					const bySelector = step.by ?? '[data-testid="mobile-bottom-dock"]';
					const target = page.locator(step.selector).first();
					await target.waitFor({ state: "visible", timeout: 8_000 });
					await target.scrollIntoViewIfNeeded();
					const occlusion = await page.evaluate(
						({ targetSel, occluderSel }) => {
							const targetEl = document.querySelector(targetSel);
							if (!targetEl) return { ok: false, reason: `Missing target ${targetSel}` };
							const targetRect = targetEl.getBoundingClientRect();
							const cx = Math.min(window.innerWidth - 1, Math.max(0, targetRect.left + targetRect.width / 2));
							const cy = Math.min(window.innerHeight - 1, Math.max(0, targetRect.top + targetRect.height / 2));
							const topEl = document.elementFromPoint(cx, cy);
							const hitSelfOrDescendant =
								topEl !== null && (targetEl === topEl || targetEl.contains(topEl));

							const occluderEl = document.querySelector(occluderSel);
							let occluderOverlap = false;
							let occluderTop = null;
							if (occluderEl) {
								const style = window.getComputedStyle(occluderEl);
								const occRect = occluderEl.getBoundingClientRect();
								if (style.display !== "none" && style.visibility !== "hidden" && occRect.height > 0) {
									occluderTop = occRect.top;
									if (targetRect.bottom > occRect.top + 1) {
										occluderOverlap = true;
									}
								}
							}
							return {
								ok: hitSelfOrDescendant && !occluderOverlap,
								targetBottom: Math.round(targetRect.bottom * 100) / 100,
								occluderTop,
								occluderOverlap,
								hitSelfOrDescendant,
								hitTag: topEl ? topEl.tagName.toLowerCase() : null,
								hitTestId: topEl ? topEl.getAttribute("data-testid") : null,
							};
						},
						{ targetSel: step.selector, occluderSel: bySelector },
					);
					entry.occlusion = occlusion;
					if (!occlusion.ok) {
						transcript.push(entry);
						throw new Error(`Element occlusion detected for ${step.selector}: ${JSON.stringify(occlusion)}`);
					}
				} else if (step.op === "assertTouchTargets") {
					const minPx = Number(step.min ?? 44);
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
										min,
									});
								}
							}
							return { checked, failures };
						},
						{ sel: step.selector, min: minPx },
					);
					entry.touchTargets = report;
					if (report.checked === 0) {
						transcript.push(entry);
						throw new Error(`No visible elements matched assertTouchTargets selector: ${step.selector}`);
					}
					if (report.failures.length > 0) {
						transcript.push(entry);
						throw new Error(`Touch target size below ${minPx}px: ${JSON.stringify(report.failures)}`);
					}
				} else if (step.op === "reload") {
					await page.reload({ waitUntil: "networkidle" });
				} else if (step.op === "screenshot") {
					const outPath = path.resolve(state.evidenceDir, String(step.file ?? `step-${idx}.png`));
					fs.mkdirSync(path.dirname(outPath), { recursive: true });
					await page.screenshot({ path: outPath, fullPage: true });
					entry.artifact = outPath;
				} else if (step.op === "ariaSnapshot") {
					const outPath = path.resolve(state.evidenceDir, String(step.file ?? `step-${idx}.aria.txt`));
					fs.mkdirSync(path.dirname(outPath), { recursive: true });
					const snap = await page.locator(step.selector ?? "body").first().ariaSnapshot();
					fs.writeFileSync(outPath, snap, "utf8");
					entry.artifact = outPath;
				} else {
					throw new Error(`Unknown browser op at step ${idx}: ${step.op}`);
				}
				transcript.push(entry);
			}
		} catch (err) {
			failureMessage = err instanceof Error ? err.message : String(err);
		}

		const result = {
			status: failureMessage === null && consoleErrors.length === 0 && pageErrors.length === 0 ? "PASS" : "FAIL",
			runId,
			webUrl: state.webUrl,
			viewport,
			isMobile,
			stepsExecuted: transcript.length,
			failureMessage,
			consoleErrors,
			pageErrors,
			transcript,
		};

		if (flags.out) {
			const outPath = path.resolve(state.evidenceDir, String(flags.out));
			fs.mkdirSync(path.dirname(outPath), { recursive: true });
			fs.writeFileSync(outPath, JSON.stringify(result, null, 2), "utf8");
			result.savedTranscript = outPath;
		}
		console.log(JSON.stringify(result, null, 2));
		if (result.status !== "PASS") process.exit(1);
	} finally {
		await browser.close();
	}
}

async function cmdCli(flags, passthrough) {
	const runId = requireRunId(flags);
	const state = loadState(runId);
	if (!fs.existsSync(CLI_BIN)) {
		throw new Error(`Missing built CLI at ${CLI_BIN}. Run npm run typecheck first.`);
	}
	if (passthrough.length === 0) {
		throw new Error("Provide CLI arguments after `--`, e.g. cli --run-id demo -- add \"Buy milk\"");
	}
	const res = spawnSync(process.execPath, [CLI_BIN, ...passthrough], {
		cwd: REPO_ROOT,
		env: {
			...process.env,
			GTD_DATA_DIR: state.dataDir,
		},
		encoding: "utf8",
	});
	const payload = {
		command: `gtd ${passthrough.join(" ")}`,
		runId,
		dataDir: state.dataDir,
		exitCode: res.status ?? 1,
		stdout: res.stdout ?? "",
		stderr: res.stderr ?? "",
	};
	if (flags.save) {
		const outPath = path.resolve(state.evidenceDir, String(flags.save));
		fs.mkdirSync(path.dirname(outPath), { recursive: true });
		fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), "utf8");
		payload.savedEvidence = outPath;
	}
	console.log(JSON.stringify(payload, null, 2));
	if (payload.exitCode !== 0) process.exit(payload.exitCode);
}

async function cmdCleanup(flags) {
	const runId = requireRunId(flags);
	const statePath = stateFilePath(runId);
	if (!fs.existsSync(statePath)) {
		console.log(JSON.stringify({ status: "NOOP", runId, message: "No active state file found." }, null, 2));
		return;
	}
	const state = JSON.parse(fs.readFileSync(statePath, "utf8"));

	if (isPidAlive(state.vitePid)) {
		try {
			process.kill(state.vitePid, "SIGTERM");
		} catch {
			// Ignore if already exited
		}
	}

	if (isPidAlive(state.daemonPid)) {
		try {
			await fetch(`http://127.0.0.1:${state.daemonPort}/shutdown`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${state.daemonToken}`,
					"Content-Type": "application/json",
				},
				body: "{}",
			});
		} catch {
			try {
				process.kill(state.daemonPid, "SIGTERM");
			} catch {
				// Ignore
			}
		}
	}

	await waitFor(
		() => !isPidAlive(state.daemonPid) && !isPidAlive(state.vitePid),
		6_000,
		100,
		"daemon and Vite shutdown",
	).catch(() => {
		if (isPidAlive(state.daemonPid)) {
			try {
				process.kill(state.daemonPid, "SIGKILL");
			} catch {}
		}
		if (isPidAlive(state.vitePid)) {
			try {
				process.kill(state.vitePid, "SIGKILL");
			} catch {}
		}
	});

	if (state.dataDir && fs.existsSync(state.dataDir)) {
		fs.rmSync(state.dataDir, { recursive: true, force: true });
	}
	fs.rmSync(statePath, { force: true });

	const survivingEvidence = [];
	if (state.evidenceDir && fs.existsSync(state.evidenceDir)) {
		const walk = (dir) => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const full = path.join(dir, entry.name);
				if (entry.isDirectory()) walk(full);
				else survivingEvidence.push(full);
			}
		};
		walk(state.evidenceDir);
	}

	console.log(
		JSON.stringify(
			{
				status: "CLEANED",
				runId,
				stoppedDaemonPid: state.daemonPid,
				stoppedVitePid: state.vitePid,
				removedDataDir: state.dataDir,
				evidenceDir: state.evidenceDir,
				survivingEvidenceCount: survivingEvidence.length,
				survivingEvidence,
			},
			null,
			2,
		),
	);
}

async function main() {
	const [subcommand, ...rest] = process.argv.slice(2);
	const { flags, passthrough } = parseFlags(rest);
	if (subcommand === "_serve-vite") {
		await runServeViteInternal(flags);
		return;
	}
	if (subcommand === "launch") {
		await cmdLaunch(flags);
		return;
	}
	if (subcommand === "doctor") {
		await cmdDoctor(flags);
		return;
	}
	if (subcommand === "browser") {
		await cmdBrowser(flags);
		return;
	}
	if (subcommand === "cli") {
		await cmdCli(flags, passthrough);
		return;
	}
	if (subcommand === "cleanup") {
		await cmdCleanup(flags);
		return;
	}
	console.error(
		"Usage: node .agents/skills/verify-gtd/scripts/verify-gtd-harness.mjs <launch|doctor|browser|cli|cleanup> --run-id <id> [options]",
	);
	process.exit(1);
}

main().catch((err) => {
	console.error(`[verify-gtd-harness] ${err.message}`);
	process.exit(1);
});

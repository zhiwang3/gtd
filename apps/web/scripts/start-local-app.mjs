import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(SCRIPT_DIR, "..");
const REPO_ROOT = path.resolve(WEB_ROOT, "../..");
const DAEMON_MAIN = path.resolve(REPO_ROOT, "apps/daemon/dist/main.js");
const DAEMON_HTTP_JS = path.resolve(REPO_ROOT, "apps/daemon/dist/http.js");

function resolveGtdDataDir() {
	const explicit = process.env["GTD_DATA_DIR"]?.trim();
	if (explicit) return path.resolve(explicit);
	if (process.platform === "win32" && process.env["LOCALAPPDATA"]?.trim()) {
		return path.resolve(path.join(process.env["LOCALAPPDATA"].trim(), "gtd"));
	}
	if (process.env["XDG_DATA_HOME"]?.trim()) {
		return path.resolve(path.join(process.env["XDG_DATA_HOME"].trim(), "gtd"));
	}
	return path.resolve(path.join(os.homedir(), ".gtd"));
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

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForDaemon(dataDir, child, timeoutMs = 10_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (child !== null && child.exitCode !== null) {
			throw new Error(`Daemon exited unexpectedly with code ${child.exitCode}`);
		}
		const info = readLiveDaemonPortInfo(dataDir);
		if (info !== null) {
			return info;
		}
		await sleep(100);
	}
	throw new Error(`Timed out waiting for daemon.port in ${dataDir}`);
}

const dataDir = resolveGtdDataDir();
let spawnedDaemon = null;
let viteServer = null;

async function shutdown(signal) {
	console.log(`\n[start-local-app] Shutting down (${signal})...`);
	if (viteServer !== null) {
		await viteServer.close();
		viteServer = null;
	}
	if (spawnedDaemon !== null && spawnedDaemon.exitCode === null) {
		const info = readLiveDaemonPortInfo(dataDir);
		if (info !== null) {
			try {
				await fetch(`http://127.0.0.1:${info.port}/shutdown`, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${info.authToken}`,
						"Content-Type": "application/json",
					},
					body: "{}",
				});
			} catch {
				spawnedDaemon.kill();
			}
		} else {
			spawnedDaemon.kill();
		}
		await new Promise((resolve) => spawnedDaemon.once("close", resolve));
		spawnedDaemon = null;
	}
	process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

let portInfo = readLiveDaemonPortInfo(dataDir);
if (portInfo !== null && fs.existsSync(DAEMON_HTTP_JS)) {
	const distMtimeMs = fs.statSync(DAEMON_HTTP_JS).mtimeMs;
	const startedAtMs = Date.parse(portInfo.startedAt);
	if (Number.isFinite(startedAtMs) && distMtimeMs > startedAtMs) {
		try {
			await fetch(`http://127.0.0.1:${portInfo.port}/shutdown`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${portInfo.authToken}`,
					"Content-Type": "application/json",
				},
				body: "{}",
			});
		} catch {
			try {
				process.kill(portInfo.pid);
			} catch {
				// Ignore if already exited.
			}
		}
		const waitStopDeadline = Date.now() + 5000;
		while (Date.now() < waitStopDeadline && readLiveDaemonPortInfo(dataDir) !== null) {
			await sleep(100);
		}
		portInfo = null;
	}
}
if (portInfo === null) {
	if (!fs.existsSync(DAEMON_MAIN)) {
		throw new Error(`Built daemon not found at ${DAEMON_MAIN}. Run npm run typecheck first.`);
	}
	spawnedDaemon = spawn(process.execPath, [DAEMON_MAIN], {
		env: {
			...process.env,
			GTD_DATA_DIR: dataDir,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	spawnedDaemon.stderr.on("data", (chunk) => {
		process.stderr.write(`[daemon] ${chunk}`);
	});
	portInfo = await waitForDaemon(dataDir, spawnedDaemon);
}

viteServer = await createServer({
	configFile: path.resolve(WEB_ROOT, "vite.config.ts"),
	root: WEB_ROOT,
});
await viteServer.listen();
const addr = viteServer.httpServer?.address();
const webPort = typeof addr === "object" && addr !== null ? addr.port : 5173;

console.log(
	JSON.stringify(
		{
			status: "READY",
			webUrl: `http://127.0.0.1:${webPort}`,
			daemonUrl: `http://127.0.0.1:${portInfo.port}`,
			daemonPid: portInfo.pid,
			spawnedDaemon: spawnedDaemon !== null,
			dataDir,
		},
		null,
		2,
	),
);

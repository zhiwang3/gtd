import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { preview } from "vite";
import {
	createDaemonProxyMiddleware,
	createDevUiCalibratorMiddleware,
	gtdDaemonProxyPlugin,
	resolveAllowedHosts,
} from "../vite.config.js";

function startServer(handler: http.RequestListener): Promise<{
	readonly server: http.Server;
	readonly port: number;
	close(): Promise<void>;
}> {
	return new Promise((resolve, reject) => {
		const server = http.createServer(handler);
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address();
			if (addr === null || typeof addr === "string") {
				reject(new Error("Missing port"));
				return;
			}
			resolve({
				server,
				port: addr.port,
				close: () =>
					new Promise<void>((res) => {
						server.close(() => res());
						server.closeAllConnections?.();
					}),
			});
		});
	});
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop()!;
		await fn();
	}
});

describe("gtdDaemonProxyPlugin middleware", () => {
	it("returns 503 DAEMON_OFFLINE when daemon.port is missing or pid is dead", async () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-proxy-test-"));
		cleanups.push(async () => fs.rmSync(tempDir, { recursive: true, force: true }));

		const mw = createDaemonProxyMiddleware({ dataDir: tempDir });
		const proxySrv = await startServer((req, res) => {
			mw(req, res, () => {
				res.writeHead(404);
				res.end("not api");
			});
		});
		cleanups.push(proxySrv.close);

		const res1 = await fetch(`http://127.0.0.1:${proxySrv.port}/api/health`);
		expect(res1.status).toBe(503);
		const body1 = (await res1.json()) as { error: { code: string } };
		expect(body1.error.code).toBe("DAEMON_OFFLINE");

		// Write dead PID port file
		fs.writeFileSync(
			path.join(tempDir, "daemon.port"),
			JSON.stringify({
				pid: 9999999,
				host: "127.0.0.1",
				port: 49999,
				dbPath: ":memory:",
				startedAt: new Date().toISOString(),
				authToken: "dead-token",
			}),
			"utf8",
		);
		const res2 = await fetch(`http://127.0.0.1:${proxySrv.port}/api/health`);
		expect(res2.status).toBe(503);
		const body2 = (await res2.json()) as { error: { code: string } };
		expect(body2.error.code).toBe("DAEMON_OFFLINE");
	});

	it("injects Host, Origin, and Bearer token, and automatically replays POST requests once on 401 token rotation", async () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-proxy-replay-"));
		cleanups.push(async () => fs.rmSync(tempDir, { recursive: true, force: true }));

		let activeToken = "token-v2";
		let requestCount = 0;
		const seenHeaders: Array<{ host: string | undefined; auth: string | undefined; origin: string | undefined }> = [];

		const mockDaemon = await startServer((req, res) => {
			requestCount += 1;
			seenHeaders.push({
				host: req.headers["host"],
				auth: req.headers["authorization"],
				origin: req.headers["origin"],
			});
			const chunks: Buffer[] = [];
			req.on("data", (c: Buffer) => chunks.push(c));
			req.on("end", () => {
				const bodyStr = Buffer.concat(chunks).toString("utf8");
				if (req.headers["authorization"] !== `Bearer ${activeToken}`) {
					res.writeHead(401, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Rotated" } }));
					return;
				}
				res.writeHead(201, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true, path: req.url, echoed: JSON.parse(bodyStr) }));
			});
		});
		cleanups.push(mockDaemon.close);

		// Initially write stale token-v1 into daemon.port while daemon expects token-v2
		fs.writeFileSync(
			path.join(tempDir, "daemon.port"),
			JSON.stringify({
				pid: process.pid,
				host: "127.0.0.1",
				port: mockDaemon.port,
				dbPath: ":memory:",
				startedAt: new Date().toISOString(),
				authToken: "token-v1",
			}),
			"utf8",
		);

		const mw = createDaemonProxyMiddleware({ dataDir: tempDir });
		const proxySrv = await startServer((req, res) => {
			mw(req, res, () => {
				res.writeHead(404);
				res.end("not api");
			});
		});
		cleanups.push(proxySrv.close);

		// Simulate token file update right before or during 401 by wrapping middleware call?
		// Wait: on first attempt proxy reads token-v1, gets 401; let's update daemon.port inside mockDaemon on 1st 401!
		mockDaemon.server.removeAllListeners("request");
		mockDaemon.server.on("request", (req, res) => {
			requestCount += 1;
			seenHeaders.push({
				host: req.headers["host"],
				auth: req.headers["authorization"],
				origin: req.headers["origin"],
			});
			const chunks: Buffer[] = [];
			req.on("data", (c: Buffer) => chunks.push(c));
			req.on("end", () => {
				const bodyStr = Buffer.concat(chunks).toString("utf8");
				if (req.headers["authorization"] !== `Bearer ${activeToken}`) {
					// Rotate daemon.port on disk as if restarted daemon finished writing its new port file
					fs.writeFileSync(
						path.join(tempDir, "daemon.port"),
						JSON.stringify({
							pid: process.pid,
							host: "127.0.0.1",
							port: mockDaemon.port,
							dbPath: ":memory:",
							startedAt: new Date().toISOString(),
							authToken: activeToken,
						}),
						"utf8",
					);
					res.writeHead(401, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Rotated" } }));
					return;
				}
				res.writeHead(201, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true, path: req.url, echoed: JSON.parse(bodyStr) }));
			});
		});

		const res = await fetch(`http://127.0.0.1:${proxySrv.port}/api/tasks?foo=1`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
			body: JSON.stringify({ title: "Replay me" }),
		});

		expect(res.status).toBe(201);
		const json = (await res.json()) as { ok: boolean; path: string; echoed: { title: string } };
		expect(json).toEqual({
			ok: true,
			path: "/tasks?foo=1",
			echoed: { title: "Replay me" },
		});
		expect(requestCount).toBe(2);
		expect(seenHeaders[0]).toEqual({
			host: `127.0.0.1:${mockDaemon.port}`,
			auth: "Bearer token-v1",
			origin: `http://127.0.0.1:${mockDaemon.port}`,
		});
		expect(seenHeaders[1]).toEqual({
			host: `127.0.0.1:${mockDaemon.port}`,
			auth: "Bearer token-v2",
			origin: `http://127.0.0.1:${mockDaemon.port}`,
		});
	});
});

describe("devUiCalibratorPlugin middleware", () => {
	it("writes locale keys, rejects unknown/prototype keys with 400, writes ui-config.json, and rejects GET with 405", async () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-calibrator-test-"));
		cleanups.push(async () => fs.rmSync(tempDir, { recursive: true, force: true }));

		const localesDir = path.join(tempDir, "locales");
		fs.mkdirSync(localesDir, { recursive: true });
		const zhPath = path.join(localesDir, "zh.json");
		const enPath = path.join(localesDir, "en.json");
		const uiConfigPath = path.join(tempDir, "ui-config.json");

		fs.writeFileSync(
			zhPath,
			JSON.stringify(
				{
					sharedActions: { save: "保存" },
					tabs: { today: "今日", inbox: "新建" },
				},
				null,
				"\t",
			) + "\n",
			"utf8",
		);
		fs.writeFileSync(
			enPath,
			JSON.stringify(
				{
					sharedActions: { save: "Save" },
					tabs: { today: "Today", inbox: "Create" },
				},
				null,
				"\t",
			) + "\n",
			"utf8",
		);
		fs.writeFileSync(
			uiConfigPath,
			JSON.stringify({ hiddenHints: [], hiddenBadgeCategories: [] }, null, "\t") + "\n",
			"utf8",
		);

		const mw = createDevUiCalibratorMiddleware({ localesDir, uiConfigPath });
		const srv = await startServer((req, res) => {
			mw(req, res, () => {
				res.writeHead(404);
				res.end("not calibrator");
			});
		});
		cleanups.push(srv.close);

		const baseUrl = `http://127.0.0.1:${srv.port}`;

		// 1. Non-calibrator path passes through to next()
		const passthroughRes = await fetch(`${baseUrl}/other`);
		expect(passthroughRes.status).toBe(404);

		// 2. GET on /__dev-ui-calibrator/* returns 405 Method Not Allowed
		const getLocaleRes = await fetch(`${baseUrl}/__dev-ui-calibrator/locale`);
		expect(getLocaleRes.status).toBe(405);
		expect(getLocaleRes.headers.get("allow")).toBe("POST");

		const getConfigRes = await fetch(`${baseUrl}/__dev-ui-calibrator/config`);
		expect(getConfigRes.status).toBe(405);

		// 3. Valid POST /__dev-ui-calibrator/locale updates disk cleanly
		const okLocaleRes = await fetch(`${baseUrl}/__dev-ui-calibrator/locale`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ lang: "zh", key: "tabs.today", value: "今日聚焦" }),
		});
		expect(okLocaleRes.status).toBe(200);
		expect(await okLocaleRes.json()).toEqual({
			ok: true,
			lang: "zh",
			key: "tabs.today",
			value: "今日聚焦",
		});
		const zhDiskRaw = fs.readFileSync(zhPath, "utf8");
		expect(zhDiskRaw.endsWith("\n")).toBe(true);
		expect(zhDiskRaw).toContain("\t\"today\": \"今日聚焦\"");
		expect(JSON.parse(zhDiskRaw).tabs.today).toBe("今日聚焦");

		// 4. Unknown keys, non-leaf keys, and prototype pollution keys are rejected with 400
		for (const badKey of [
			"tabs.nonexistent",
			"tabs",
			"__proto__.polluted",
			"constructor.prototype",
			"tabs.prototype",
			"",
		]) {
			const badRes = await fetch(`${baseUrl}/__dev-ui-calibrator/locale`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ lang: "zh", key: badKey, value: "X" }),
			});
			expect(badRes.status).toBe(400);
		}
		expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();

		// 5. POST /__dev-ui-calibrator/config deduplicates, sorts, and preserves omitted fields
		const badConfigRes = await fetch(`${baseUrl}/__dev-ui-calibrator/config`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ hiddenHints: [123] }),
		});
		expect(badConfigRes.status).toBe(400);

		const cfgRes1 = await fetch(`${baseUrl}/__dev-ui-calibrator/config`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				hiddenHints: ["today.overdueSubtitle", "inbox.subtitle", "today.overdueSubtitle"],
				hiddenBadgeCategories: ["area", "aging", "area"],
			}),
		});
		expect(cfgRes1.status).toBe(200);
		expect(await cfgRes1.json()).toEqual({
			ok: true,
			config: {
				hiddenHints: ["inbox.subtitle", "today.overdueSubtitle"],
				hiddenBadgeCategories: ["aging", "area"],
			},
		});

		const cfgRes2 = await fetch(`${baseUrl}/__dev-ui-calibrator/config`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ hiddenBadgeCategories: ["status"] }),
		});
		expect(cfgRes2.status).toBe(200);
		expect(JSON.parse(fs.readFileSync(uiConfigPath, "utf8"))).toEqual({
			hiddenHints: ["inbox.subtitle", "today.overdueSubtitle"],
			hiddenBadgeCategories: ["status"],
		});
	});
});

function requestWithHostHeader(
	port: number,
	reqPath: string,
	hostHeader: string,
): Promise<{ readonly statusCode: number; readonly body: string }> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				hostname: "127.0.0.1",
				port,
				path: reqPath,
				method: "GET",
				headers: { host: hostHeader },
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (c: Buffer) => chunks.push(c));
				res.on("end", () => {
					resolve({
						statusCode: res.statusCode ?? 0,
						body: Buffer.concat(chunks).toString("utf8"),
					});
				});
			},
		);
		req.on("error", reject);
		req.end();
	});
}

describe("Tailscale Serve preview allowedHosts", () => {
	it("defaults to .ts.net, merges GTD_ALLOWED_HOSTS, allows *.ts.net on preview /api/health, and blocks evil hosts with 403", async () => {
		expect(resolveAllowedHosts({})).toEqual([".ts.net"]);
		expect(resolveAllowedHosts({ GTD_ALLOWED_HOSTS: "custom.local, box.internal" })).toEqual([
			".ts.net",
			"custom.local",
			"box.internal",
		]);

		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtd-preview-host-test-"));
		cleanups.push(async () => fs.rmSync(tempDir, { recursive: true, force: true }));
		const distDir = path.join(tempDir, "dist");
		fs.mkdirSync(distDir, { recursive: true });
		fs.writeFileSync(path.join(distDir, "index.html"), "<html><body>ok</body></html>", "utf8");

		const mockDaemon = await startServer((req, res) => {
			if (req.url === "/health") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true, pid: process.pid }));
				return;
			}
			res.writeHead(404);
			res.end();
		});
		cleanups.push(mockDaemon.close);

		fs.writeFileSync(
			path.join(tempDir, "daemon.port"),
			JSON.stringify({
				pid: process.pid,
				host: "127.0.0.1",
				port: mockDaemon.port,
				dbPath: ":memory:",
				startedAt: new Date().toISOString(),
				authToken: "preview-test-token",
			}),
			"utf8",
		);

		const previewServer = await preview({
			configFile: false,
			root: tempDir,
			build: { outDir: "dist" },
			plugins: [gtdDaemonProxyPlugin({ dataDir: tempDir })],
			preview: {
				host: "127.0.0.1",
				port: 0,
				strictPort: false,
				allowedHosts: resolveAllowedHosts({}),
			},
		});
		cleanups.push(
			() =>
				new Promise<void>((resolve) => {
					previewServer.httpServer.close(() => resolve());
					previewServer.httpServer.closeAllConnections?.();
				}),
		);

		const addr = previewServer.httpServer.address();
		if (addr === null || typeof addr === "string") {
			throw new Error("Missing preview port");
		}

		const tsRes = await requestWithHostHeader(addr.port, "/api/health", "my-pc.tailnet-abc.ts.net");
		expect(tsRes.statusCode).toBe(200);
		expect(JSON.parse(tsRes.body)).toMatchObject({ ok: true, pid: process.pid });

		const evilRes = await requestWithHostHeader(addr.port, "/api/health", "evil.example.com");
		expect(evilRes.statusCode).toBe(403);
	});
});

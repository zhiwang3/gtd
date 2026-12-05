import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDaemonProxyMiddleware } from "../vite.config.js";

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

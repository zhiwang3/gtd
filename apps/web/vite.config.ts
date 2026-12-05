import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Connect, type Plugin } from "vite";

export interface DaemonPortDiscoveryInfo {
	readonly pid: number;
	readonly host: "127.0.0.1";
	readonly port: number;
	readonly dbPath: string;
	readonly startedAt: string;
	readonly authToken: string;
}

export interface GtdDaemonProxyOptions {
	readonly dataDir?: string | undefined;
}

const MAX_PROXY_BODY_BYTES = 2 * 1024 * 1024;
const FORWARDED_REQUEST_HEADERS = [
	"accept",
	"content-type",
	"if-none-match",
	"if-modified-since",
] as const;

function nonBlank(value: string | undefined): string | undefined {
	if (value === undefined) {
		return undefined;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

export function resolveGtdDataDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
	const explicit = nonBlank(env["GTD_DATA_DIR"]);
	if (explicit !== undefined) {
		return path.resolve(explicit);
	}
	if (process.platform === "win32") {
		const localAppData = nonBlank(env["LOCALAPPDATA"]);
		if (localAppData !== undefined) {
			return path.resolve(path.join(localAppData, "gtd"));
		}
	} else {
		const xdg = nonBlank(env["XDG_DATA_HOME"]);
		if (xdg !== undefined) {
			return path.resolve(path.join(xdg, "gtd"));
		}
	}
	return path.resolve(path.join(os.homedir(), ".gtd"));
}

function isProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) {
		return false;
	}
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ESRCH") {
			return false;
		}
		return true;
	}
}

export function readLiveDaemonPortInfo(dataDir: string): DaemonPortDiscoveryInfo | null {
	const portPath = path.join(dataDir, "daemon.port");
	let raw: string;
	try {
		raw = fs.readFileSync(portPath, "utf8");
	} catch {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return null;
	}
	const obj = parsed as Record<string, unknown>;
	const pid = obj["pid"];
	const host = obj["host"];
	const port = obj["port"];
	const dbPath = obj["dbPath"];
	const startedAt = obj["startedAt"];
	const authToken = obj["authToken"];

	if (
		typeof pid !== "number" ||
		!Number.isInteger(pid) ||
		pid <= 0 ||
		host !== "127.0.0.1" ||
		typeof port !== "number" ||
		!Number.isInteger(port) ||
		port <= 0 ||
		port > 65535 ||
		typeof dbPath !== "string" ||
		typeof startedAt !== "string" ||
		typeof authToken !== "string" ||
		authToken.trim().length === 0
	) {
		return null;
	}
	if (!isProcessAlive(pid)) {
		return null;
	}
	return { pid, host: "127.0.0.1", port, dbPath, startedAt, authToken };
}

function sendProxyJsonError(
	res: http.ServerResponse,
	statusCode: number,
	code: string,
	message: string,
): void {
	if (res.headersSent) {
		res.end();
		return;
	}
	const payload = JSON.stringify({ error: { code, message } });
	res.writeHead(statusCode, {
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-store",
	});
	res.end(payload);
}

function readBufferedRequestBody(req: http.IncomingMessage): Promise<Buffer> {
	return new Promise<Buffer>((resolve, reject) => {
		const chunks: Buffer[] = [];
		let totalBytes = 0;
		let done = false;

		req.on("data", (chunk: Buffer) => {
			if (done) {
				return;
			}
			totalBytes += chunk.length;
			if (totalBytes > MAX_PROXY_BODY_BYTES) {
				done = true;
				reject(new Error("Request body exceeds proxy buffer limit."));
				return;
			}
			chunks.push(chunk);
		});

		req.on("error", (err) => {
			if (!done) {
				done = true;
				reject(err);
			}
		});

		req.on("end", () => {
			if (!done) {
				done = true;
				resolve(Buffer.concat(chunks, totalBytes));
			}
		});
	});
}

interface UpstreamReply {
	readonly statusCode: number;
	readonly headers: http.IncomingHttpHeaders;
	readonly body: Buffer;
}

function forwardToDaemon(
	portInfo: DaemonPortDiscoveryInfo,
	method: string,
	targetPath: string,
	sourceHeaders: http.IncomingHttpHeaders,
	body: Buffer,
): Promise<UpstreamReply> {
	return new Promise<UpstreamReply>((resolve, reject) => {
		const headers: Record<string, string> = {
			host: `127.0.0.1:${portInfo.port}`,
			origin: `http://127.0.0.1:${portInfo.port}`,
			authorization: `Bearer ${portInfo.authToken}`,
		};

		for (const key of FORWARDED_REQUEST_HEADERS) {
			const val = sourceHeaders[key];
			if (typeof val === "string" && val.length > 0) {
				headers[key] = val;
			} else if (Array.isArray(val) && val[0]) {
				headers[key] = val[0];
			}
		}

		if (body.length > 0) {
			headers["content-length"] = String(body.length);
		}

		const upstreamReq = http.request(
			{
				hostname: "127.0.0.1",
				port: portInfo.port,
				path: targetPath,
				method,
				headers,
			},
			(upstreamRes) => {
				const chunks: Buffer[] = [];
				upstreamRes.on("data", (chunk: Buffer) => {
					chunks.push(chunk);
				});
				upstreamRes.on("error", reject);
				upstreamRes.on("end", () => {
					resolve({
						statusCode: upstreamRes.statusCode ?? 502,
						headers: upstreamRes.headers,
						body: Buffer.concat(chunks),
					});
				});
			},
		);

		upstreamReq.on("error", reject);
		if (body.length > 0) {
			upstreamReq.write(body);
		}
		upstreamReq.end();
	});
}

function writeUpstreamReply(res: http.ServerResponse, reply: UpstreamReply): void {
	const outHeaders: Record<string, string> = {
		"Cache-Control": "no-store",
	};
	const contentType = reply.headers["content-type"];
	if (typeof contentType === "string") {
		outHeaders["Content-Type"] = contentType;
	}
	const allow = reply.headers["allow"];
	if (typeof allow === "string") {
		outHeaders["Allow"] = allow;
	}
	res.writeHead(reply.statusCode, outHeaders);
	res.end(reply.body);
}

export function createDaemonProxyMiddleware(
	options?: GtdDaemonProxyOptions,
): Connect.NextHandleFunction {
	return (req, res, next) => {
		const reqUrl = req.url ?? "/";
		const isApiPath =
			reqUrl === "/api" || reqUrl.startsWith("/api/") || reqUrl.startsWith("/api?");
		if (!isApiPath) {
			next();
			return;
		}

		void (async () => {
			let body: Buffer;
			try {
				body = await readBufferedRequestBody(req);
			} catch (err) {
				const msg = err instanceof Error ? err.message : "Failed to read request body.";
				sendProxyJsonError(res, 413, "PAYLOAD_TOO_LARGE", msg);
				return;
			}

			const dataDir = options?.dataDir ?? resolveGtdDataDir();
			const firstPortInfo = readLiveDaemonPortInfo(dataDir);
			if (firstPortInfo === null) {
				sendProxyJsonError(
					res,
					503,
					"DAEMON_OFFLINE",
					`GTD daemon is offline (no live daemon.port found in ${dataDir}). Start the daemon and retry.`,
				);
				return;
			}

			const rest = reqUrl.slice("/api".length);
			const targetPath = rest.length === 0 || rest.startsWith("?") ? `/${rest}` : rest;
			const method = (req.method ?? "GET").toUpperCase();

			let reply: UpstreamReply;
			try {
				reply = await forwardToDaemon(firstPortInfo, method, targetPath, req.headers, body);
			} catch {
				const refreshed = readLiveDaemonPortInfo(dataDir);
				if (
					refreshed !== null &&
					(refreshed.port !== firstPortInfo.port ||
						refreshed.authToken !== firstPortInfo.authToken ||
						refreshed.pid !== firstPortInfo.pid)
				) {
					try {
						const retryReply = await forwardToDaemon(
							refreshed,
							method,
							targetPath,
							req.headers,
							body,
						);
						writeUpstreamReply(res, retryReply);
						return;
					} catch {
						// Fall through to 503 offline response.
					}
				}
				sendProxyJsonError(
					res,
					503,
					"DAEMON_OFFLINE",
					`Cannot reach GTD daemon on 127.0.0.1:${firstPortInfo.port}. Ensure the daemon is running.`,
				);
				return;
			}

			// Automatic 401 replay after re-reading daemon.port once for rotated authToken.
			if (reply.statusCode === 401) {
				const refreshed = readLiveDaemonPortInfo(dataDir);
				if (refreshed === null) {
					sendProxyJsonError(
						res,
						503,
						"DAEMON_OFFLINE",
						"GTD daemon restarted or stopped while refreshing auth token.",
					);
					return;
				}
				try {
					const replayed = await forwardToDaemon(refreshed, method, targetPath, req.headers, body);
					writeUpstreamReply(res, replayed);
					return;
				} catch {
					sendProxyJsonError(
						res,
						503,
						"DAEMON_OFFLINE",
						`Cannot reach GTD daemon on 127.0.0.1:${refreshed.port} during 401 replay.`,
					);
					return;
				}
			}

			writeUpstreamReply(res, reply);
		})().catch((error: unknown) => {
			const msg = error instanceof Error ? error.message : "Unexpected Vite daemon proxy failure.";
			sendProxyJsonError(res, 502, "PROXY_ERROR", msg);
		});
	};
}

export function gtdDaemonProxyPlugin(options?: GtdDaemonProxyOptions): Plugin {
	const middleware = createDaemonProxyMiddleware(options);
	return {
		name: "gtd-daemon-proxy",
		configureServer(server) {
			server.middlewares.use(middleware);
		},
		configurePreviewServer(server) {
			server.middlewares.use(middleware);
		},
	};
}

export default defineConfig({
	plugins: [react(), gtdDaemonProxyPlugin()],
	server: {
		host: "127.0.0.1",
		port: 5173,
		strictPort: false,
	},
	preview: {
		host: "127.0.0.1",
		port: 4173,
		strictPort: false,
	},
});

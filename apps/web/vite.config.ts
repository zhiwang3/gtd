import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Connect, type Plugin } from "vite";
import { trySetLocaleStringByKey } from "./src/locale-path.js";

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

const MAX_PROXY_BODY_BYTES = 5 * 1024 * 1024;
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

export interface DevUiCalibratorOptions {
	readonly localesDir?: string | undefined;
	readonly uiConfigPath?: string | undefined;
}

const DEFAULT_WEB_SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "src");

function sendJsonResponse(
	res: http.ServerResponse,
	statusCode: number,
	payload: unknown,
	extraHeaders?: Readonly<Record<string, string>>,
): void {
	if (res.headersSent) {
		res.end();
		return;
	}
	res.writeHead(statusCode, {
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-store",
		...extraHeaders,
	});
	res.end(JSON.stringify(payload));
}

function isStringArray(value: unknown): value is readonly string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function dedupeAndSort(items: readonly string[]): string[] {
	return [...new Set(items)].sort();
}

export function createDevUiCalibratorMiddleware(
	options?: DevUiCalibratorOptions,
): Connect.NextHandleFunction {
	const localesDir = path.resolve(options?.localesDir ?? path.join(DEFAULT_WEB_SRC_DIR, "locales"));
	const uiConfigPath = path.resolve(
		options?.uiConfigPath ?? path.join(DEFAULT_WEB_SRC_DIR, "ui-config.json"),
	);

	return (req, res, next) => {
		const reqUrl = req.url ?? "/";
		const pathname = reqUrl.split("?")[0] ?? reqUrl;
		if (
			pathname !== "/__dev-ui-calibrator" &&
			!pathname.startsWith("/__dev-ui-calibrator/")
		) {
			next();
			return;
		}

		const method = (req.method ?? "GET").toUpperCase();
		if (method !== "POST") {
			sendJsonResponse(
				res,
				405,
				{ error: { code: "METHOD_NOT_ALLOWED", message: "Only POST is allowed." } },
				{ Allow: "POST" },
			);
			return;
		}

		if (
			pathname !== "/__dev-ui-calibrator/locale" &&
			pathname !== "/__dev-ui-calibrator/config"
		) {
			sendJsonResponse(res, 404, {
				error: { code: "NOT_FOUND", message: `Unknown calibrator endpoint: ${pathname}` },
			});
			return;
		}

		void (async () => {
			let bodyBuf: Buffer;
			try {
				bodyBuf = await readBufferedRequestBody(req);
			} catch (err) {
				const msg = err instanceof Error ? err.message : "Failed to read request body.";
				sendProxyJsonError(res, 413, "PAYLOAD_TOO_LARGE", msg);
				return;
			}

			let body: unknown;
			try {
				body = JSON.parse(bodyBuf.toString("utf8"));
			} catch {
				sendProxyJsonError(res, 400, "INVALID_JSON", "Request body must be valid JSON.");
				return;
			}
			if (typeof body !== "object" || body === null || Array.isArray(body)) {
				sendProxyJsonError(res, 400, "INVALID_BODY", "Request body must be a JSON object.");
				return;
			}
			const obj = body as Record<string, unknown>;

			if (pathname === "/__dev-ui-calibrator/locale") {
				const lang = obj["lang"];
				const key = obj["key"];
				const value = obj["value"];
				if (
					(lang !== "zh" && lang !== "en") ||
					typeof key !== "string" ||
					typeof value !== "string"
				) {
					sendProxyJsonError(
						res,
						400,
						"INVALID_LOCALE_PAYLOAD",
						"Payload must contain lang ('zh' | 'en'), key (string), and value (string).",
					);
					return;
				}

				const targetPath = path.join(localesDir, `${lang}.json`);
				let parsedLocale: unknown;
				try {
					parsedLocale = JSON.parse(fs.readFileSync(targetPath, "utf8"));
				} catch (err) {
					const msg = err instanceof Error ? err.message : "Failed to read locale JSON.";
					sendProxyJsonError(res, 500, "LOCALE_READ_ERROR", msg);
					return;
				}
				if (
					typeof parsedLocale !== "object" ||
					parsedLocale === null ||
					Array.isArray(parsedLocale)
				) {
					sendProxyJsonError(res, 500, "LOCALE_INVALID", "Locale JSON root is invalid.");
					return;
				}

				const updated = trySetLocaleStringByKey(
					parsedLocale as Record<string, unknown>,
					key,
					value,
				);
				if (!updated.ok) {
					sendProxyJsonError(res, 400, "INVALID_LOCALE_KEY", updated.error);
					return;
				}

				fs.writeFileSync(targetPath, `${JSON.stringify(updated.data, null, "\t")}\n`, "utf8");
				sendJsonResponse(res, 200, { ok: true, lang, key, value });
				return;
			}

			// POST /__dev-ui-calibrator/config
			const hasHiddenHints = Object.prototype.hasOwnProperty.call(obj, "hiddenHints") && obj["hiddenHints"] !== undefined;
			const hasHiddenBadges =
				Object.prototype.hasOwnProperty.call(obj, "hiddenBadgeCategories") &&
				obj["hiddenBadgeCategories"] !== undefined;

			if (hasHiddenHints && !isStringArray(obj["hiddenHints"])) {
				sendProxyJsonError(
					res,
					400,
					"INVALID_CONFIG_PAYLOAD",
					"hiddenHints must be an array of strings.",
				);
				return;
			}
			if (hasHiddenBadges && !isStringArray(obj["hiddenBadgeCategories"])) {
				sendProxyJsonError(
					res,
					400,
					"INVALID_CONFIG_PAYLOAD",
					"hiddenBadgeCategories must be an array of strings.",
				);
				return;
			}

			let existingHints: readonly string[] = [];
			let existingBadges: readonly string[] = [];
			if (fs.existsSync(uiConfigPath)) {
				try {
					const existingRaw = JSON.parse(fs.readFileSync(uiConfigPath, "utf8")) as Record<
						string,
						unknown
					>;
					if (isStringArray(existingRaw["hiddenHints"])) {
						existingHints = existingRaw["hiddenHints"];
					}
					if (isStringArray(existingRaw["hiddenBadgeCategories"])) {
						existingBadges = existingRaw["hiddenBadgeCategories"];
					}
				} catch {
					// Fallback to empty defaults if existing file cannot be parsed.
				}
			}

			const nextConfig = {
				hiddenHints: dedupeAndSort(
					hasHiddenHints ? (obj["hiddenHints"] as readonly string[]) : existingHints,
				),
				hiddenBadgeCategories: dedupeAndSort(
					hasHiddenBadges
						? (obj["hiddenBadgeCategories"] as readonly string[])
						: existingBadges,
				),
			};

			fs.mkdirSync(path.dirname(uiConfigPath), { recursive: true });
			fs.writeFileSync(uiConfigPath, `${JSON.stringify(nextConfig, null, "\t")}\n`, "utf8");
			sendJsonResponse(res, 200, { ok: true, config: nextConfig });
		})().catch((error: unknown) => {
			const msg =
				error instanceof Error ? error.message : "Unexpected dev UI calibrator failure.";
			sendProxyJsonError(res, 500, "CALIBRATOR_ERROR", msg);
		});
	};
}

export function devUiCalibratorPlugin(options?: DevUiCalibratorOptions): Plugin {
	const middleware = createDevUiCalibratorMiddleware(options);
	return {
		name: "gtd-dev-ui-calibrator",
		configureServer(server) {
			server.middlewares.use(middleware);
		},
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

export function resolveAllowedHosts(
	env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
	const base = [".ts.net"];
	const extra = nonBlank(env["GTD_ALLOWED_HOSTS"]);
	if (extra !== undefined) {
		for (const item of extra.split(",")) {
			const trimmed = item.trim();
			if (trimmed.length > 0 && !base.includes(trimmed)) {
				base.push(trimmed);
			}
		}
	}
	return base;
}

const allowedHosts = resolveAllowedHosts();

export default defineConfig({
	plugins: [react(), gtdDaemonProxyPlugin(), devUiCalibratorPlugin()],
	server: {
		host: "127.0.0.1",
		port: 5173,
		strictPort: false,
		allowedHosts,
	},
	preview: {
		host: "127.0.0.1",
		port: 4173,
		strictPort: false,
		allowedHosts,
	},
});

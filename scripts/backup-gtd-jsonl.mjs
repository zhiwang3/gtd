import fs from "node:fs";
import path from "node:path";
import { resolveDaemonConfig } from "../apps/daemon/dist/index.js";
import { probeDaemonLiveness } from "../apps/daemon/dist/lock.js";
import { exportDatabaseToJsonl, openDatabase } from "../packages/storage/dist/index.js";

const DEFAULT_BACKUP_PATH = "gtd-backup.jsonl";

/**
 * Parse CLI arguments `--out` and `--data-dir`.
 */
function parseArgs(argv) {
	let outPath = DEFAULT_BACKUP_PATH;
	let dataDir;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--out" && i + 1 < argv.length) {
			outPath = argv[i + 1];
			i += 1;
		} else if (arg === "--data-dir" && i + 1 < argv.length) {
			dataDir = argv[i + 1];
			i += 1;
		} else {
			throw new Error(`Unknown or incomplete argument: ${arg}`);
		}
	}
	return {
		outPath: path.resolve(outPath),
		dataDir,
	};
}

/**
 * Write UTF-8 text atomically via a temporary file in the destination folder.
 */
function writeTextAtomic(targetPath, content) {
	const dir = path.dirname(targetPath);
	const tmpPath = path.join(dir, `.${path.basename(targetPath)}.tmp.${process.pid}`);
	try {
		fs.writeFileSync(tmpPath, content, "utf8");
		fs.renameSync(tmpPath, targetPath);
	} catch (err) {
		try {
			fs.rmSync(tmpPath, { force: true });
		} catch {
			// ignore cleanup error
		}
		throw err;
	}
}

async function exportViaLiveDaemon(portInfo) {
	const res = await fetch(`http://${portInfo.host}:${portInfo.port}/export-data`, {
		method: "GET",
		headers: {
			Authorization: `Bearer ${portInfo.authToken}`,
		},
		signal: AbortSignal.timeout(15_000),
	});
	if (!res.ok) {
		return null;
	}
	const data = await res.json();
	if (typeof data?.jsonl !== "string") {
		return null;
	}
	return data;
}

async function main() {
	const { outPath, dataDir } = parseArgs(process.argv.slice(2));
	const config = resolveDaemonConfig(dataDir !== undefined ? { dataDir } : {});
	fs.mkdirSync(path.dirname(outPath), { recursive: true });

	const probe = await probeDaemonLiveness(config.dataDir);
	if (probe.status === "running" && probe.portInfo !== null) {
		const liveData = await exportViaLiveDaemon(probe.portInfo).catch(() => null);
		if (liveData !== null) {
			writeTextAtomic(outPath, liveData.jsonl);
			const stat = fs.statSync(outPath);
			process.stdout.write(
				`${JSON.stringify(
					{
						status: "OK",
						mode: "daemon",
						outPath,
						bytes: stat.size,
						lineCount: liveData.lineCount,
						rowCounts: liveData.rowCounts,
						exportedAt: liveData.exportedAt,
					},
					null,
					2,
				)}\n`,
			);
			return;
		}
	}

	const db = openDatabase(config.dbPath);
	try {
		const res = exportDatabaseToJsonl(db, outPath, { includeEphemeral: false });
		const stat = fs.statSync(outPath);
		process.stdout.write(
			`${JSON.stringify(
				{
					status: "OK",
					mode: "sqlite",
					outPath,
					bytes: stat.size,
					lineCount: res.lineCount,
					rowCounts: res.rowCounts,
					exportedAt: res.exportedAt,
				},
				null,
				2,
			)}\n`,
		);
	} finally {
		db.close();
	}
}

main().catch((err) => {
	process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
	process.exit(1);
});

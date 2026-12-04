import { startDaemon } from "./daemon.js";

async function main(): Promise<void> {
	let shuttingDown = false;
	let daemonRef: Awaited<ReturnType<typeof startDaemon>> | null = null;

	const shutdown = (signal: string): void => {
		if (shuttingDown || daemonRef === null) {
			return;
		}
		shuttingDown = true;
		void daemonRef.stop().then(
			() => {
				process.stdout.write(
					`${JSON.stringify({ event: "daemon_stopped", signal, pid: process.pid })}\n`,
				);
				process.exit(0);
			},
			(error) => {
				const msg = error instanceof Error ? error.stack ?? error.message : String(error);
				process.stderr.write(`[gtd-daemon] shutdown error: ${msg}\n`);
				process.exit(1);
			},
		);
	};

	const daemon = await startDaemon({
		onAlertEngineError: (error) => {
			const msg = error instanceof Error ? error.stack ?? error.message : String(error);
			process.stderr.write(`[gtd-daemon] alert engine error: ${msg}\n`);
		},
		onShutdownRequested: () => shutdown("HTTP"),
	});
	daemonRef = daemon;

	process.on("SIGINT", () => shutdown("SIGINT"));
	process.on("SIGTERM", () => shutdown("SIGTERM"));

	process.stdout.write(
		`${JSON.stringify({
			event: "daemon_started",
			pid: process.pid,
			host: daemon.config.host,
			port: daemon.port,
			baseUrl: daemon.baseUrl,
			dataDir: daemon.config.dataDir,
			dbPath: daemon.config.dbPath,
			timeZone: daemon.config.timeZone,
			alertTickIntervalMs: daemon.config.alertTickIntervalMs,
			startedAt: daemon.startedAt,
		})}\n`,
	);
}

main().catch((error) => {
	const msg = error instanceof Error ? error.stack ?? error.message : String(error);
	process.stderr.write(`[gtd-daemon] startup failed: ${msg}\n`);
	process.exit(1);
});

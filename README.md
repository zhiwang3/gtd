# agennt_gtd

**English** | [简体中文](README.zh-CN.md)

In this tutorial, you set up **agennt_gtd** on your machine and complete a full GTD cycle from capturing a task to exporting a portable backup.

## Prerequisites

Install these tools before you start:

- Node.js 22.0.0 or newer (provides the built-in `node:sqlite` module)
- Git
- Google Chrome (optional, needed only for headless browser tests)

## Install and build the workspace

1. Clone the repository and open the project folder.

```bash
git clone https://github.com/zhiwang3/gtd.git
cd gtd
```

2. Install dependencies and compile all workspace packages.

```bash
npm install
npm run typecheck
```

Both commands exit with status `0` when all six workspace packages finish compiling into their `dist` folders.

## Start the local app

1. Start the local daemon and the Vite Web UI together.

```bash
node apps/web/scripts/start-local-app.mjs
```

The script stays running and prints a JSON block with `webUrl`, `daemonUrl`, and `dataDir`.

2. Run the seed script in a second terminal when you want populated views to explore.

```bash
node apps/web/scripts/seed-demo-data.mjs
```

> Do not run the seed script against a directory that holds your personal database. Set `GTD_DATA_DIR` to a temporary folder first when testing with sample data.

3. Open the `webUrl` printed in the first terminal in your browser.

You see the **New** button in the left sidebar above five main views: **Inbox**, **Today**, **Lookahead**, **Review**, and **All**.

## Complete your first today task

1. Select **New** in the left sidebar.

2. Type a task title, such as `Prepare quarterly checklist`, and select **Create** or press `Enter`.

The modal closes after creation, and the new task appears in the workspace.

3. Open **Inbox** or **Review** and select **Add to Today** on that task, or open the task card to set today as its date.

4. Switch to **Today** and select the empty circle on the left side of the task card.

The task marks as completed and leaves the active **Today** list.

## Create a project and finish a child task

1. Select **New** again and switch to the **Project** tab.

2. Enter a project name, such as `Publish handbook`, and select **Create**.

The modal closes, and the project enters the active project list.

3. Switch to **All** and select the `Publish handbook` card.

4. Enter a child task title in the quick input under the project header and press `Enter`.

5. Select the empty circle on the left side of the new child task.

The circle turns solid to show completion while staying visible inside the project detail panel. Completed child tasks remain inside the project panel instead of cluttering outer finished lists.

## Export a clean JSONL backup

You can export a portable UTF-8 JSONL snapshot from the Web UI or from the terminal.

### Export from the Web UI

1. Select the **Settings** gear icon in the bottom-left corner of the sidebar.

2. Select **Export JSONL Backup**.

Your browser downloads a `.jsonl` backup containing areas, projects, recurrence rules, tasks, and user settings.

### Export from the terminal

1. Run the backup script in a new terminal with an output path.

```bash
node scripts/backup-gtd-jsonl.mjs --out gtd-backup.jsonl
```

The script prints exported byte size, line count, and row counts per table to stdout. It excludes ephemeral event logs and alert delivery rows from the backup file. You can schedule this command with your operating system scheduler to overwrite a fixed backup path daily.

## Verify tests and stop the app

1. Run the workspace test suite.

```bash
npm test
```

All workspace test files pass once the domain core, SQLite storage, HTTP daemon, and Web UI pass validation.

2. Return to the terminal running `start-local-app.mjs` and press `Ctrl+C`.

The script stops the Vite server and any daemon process started during this session.

## Run the desktop and mobile host with Tailscale Serve

Run the Windows host script to serve the same local SQLite database to your desktop browser and your iPhone over your private tailnet. No public port is exposed.

### Start the host manually

1. Run the host startup script from the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/start-mobile-host.ps1
```

The script starts the local daemon on `127.0.0.1`, starts `vite preview` on `http://127.0.0.1:4173`, and runs `tailscale serve --bg --https=443 http://127.0.0.1:4173`. If Tailscale is missing, the script prints the installation steps and stops after starting the local host.

2. Open `http://127.0.0.1:4173` on your desktop browser, or open the printed `https://<host>.<tailnet>.ts.net` URL on your desktop and iPhone.

3. In iPhone Safari, select **Share** and then **Add to Home Screen** to install the full-screen PWA.

Both clients stay in sync through the daemon revision cursor and reconnect after background suspension.

### Change the preview port

Port `4173` is the default `vite preview` port and is not required. If another process uses port `4173`, `scripts/start-mobile-host.ps1` scans ports `4174` through `4193`, picks the first free port, and points Tailscale Serve to that port. Your iPhone URL does not change because Tailscale Serve keeps HTTPS port `443`.

To choose a fixed port, pass `-PreviewPort`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/start-mobile-host.ps1 -PreviewPort 4200
```

To fail instead of falling back when the port is busy, add `-StrictPort`.

### Enable Windows login auto-start

After a Windows reboot, background Node processes stop until you restart them. Install the user-level startup launcher so the daemon, `vite preview`, and Tailscale Serve start automatically at login without administrator privileges.

1. Run the auto-start installer from the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-windows-autostart.ps1
```

The script writes `gtd-mobile-host.vbs` to `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`. At Windows login, the launcher waits 10 seconds for system services, then runs `scripts/start-mobile-host.ps1` with no visible console window.

2. To pass a custom port or delay, add `-PreviewPort` or `-DelaySeconds`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-windows-autostart.ps1 -PreviewPort 4200 -DelaySeconds 15
```

3. To remove auto-start, run the installer with `-Uninstall`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-windows-autostart.ps1 -Uninstall
```

The script deletes `gtd-mobile-host.vbs` from the Startup folder.

## Next steps

Continue with the architecture docs and verification guides:

- Read the [Product Brief](docs/en/brief.md) to learn about task state rules and attention windows.
- Read the [Architecture Guide](docs/en/architecture.md) to review layer boundaries and single-writer SQLite locking.
- Read the [Implementation Plan](docs/en/implementation-plan.md) for development milestones.
- Read the [Verification Skill](.agents/skills/verify-gtd/SKILL.md) to run live Chrome end-to-end tests and the 1,000-task render benchmark.

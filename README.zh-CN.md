# agennt_gtd

**简体中文** | [English](README.md)

本地优先的 **GTD 个人承诺与注意力门控系统**（`TypeScript` + `node:sqlite` + `React` + `Vite`）。

系统围绕确定性领域核（`packages/domain`）、ACID WAL 模式 SQLite 存储（`packages/storage`）、常驻本地 HTTP 守护进程与分级提醒引擎（`apps/daemon`）、轻量终端 CLI（`apps/cli`）以及中英文双语键盘优先 Web UI（`apps/web`）构建。

## 环境要求

- **Node.js `>= 22.0.0`**（使用内置 `node:sqlite`）
- **Google Chrome**（可选，仅在运行无头 Chrome E2E 与性能基准时需要）

在 Windows PowerShell 中，若 `node` 未加入默认 `PATH`，请先在当前会话前置：

```powershell
$env:Path = "C:\Users\zongpc\AppData\Local\Programs\nodejs;$env:Path"
```

## 快速开始

1. 安装依赖并编译全部工作区包：

```powershell
npm install
npm run typecheck
```

2. （可选）注入真实中文演示数据（覆盖收件箱、今日、前瞻、回顾、已结束与回收站）：

```powershell
node apps/web/scripts/seed-demo-data.mjs
```

3. 一键启动本地守护进程与 Vite Web UI：

```powershell
node apps/web/scripts/start-local-app.mjs
```

脚本会输出包含 `webUrl`（例如 `http://127.0.0.1:5173`）、`daemonUrl` 与 `dataDir` 的 JSON。在浏览器打开 `webUrl` 即可使用；按 `Ctrl+C` 可优雅关闭 Vite 与由脚本拉起的守护进程。

> **开发态 UI 校准浮层（可选）：** 默认隐藏。如需开启仅本地生效的文案与显隐校准工具，请在启动前设置 `$env:VITE_ENABLE_UI_CALIBRATOR = "true"`。生产构建（`vite build`）绝对不包含该浮层。

## 工作区结构

- `packages/domain` — 零 I/O 纯函数领域核、MECE 注意力窗口（`Today`、`Lookahead`、`Review`）、周期推进与提醒策略。
- `packages/storage` — `node:sqlite` WAL 仓储、Schema V1 → V2 迁移、冲突安全软删除与无损 JSONL 导出/导入。
- `packages/app` — 应用服务层，在 `BEGIN IMMEDIATE` 写锁内协调事务、冲突副本生成与多进程串行化。
- `apps/daemon` — 本地回环 HTTP/JSON 服务（`daemon.port` Bearer 鉴权 + CSRF/DNS 重绑定防护）与 `AlertEngine`（`Silent`、`Nudge`、`Critical`）。
- `apps/cli` — 终端薄壳（`gtd`），依据 `daemon.lock` / `daemon.port` 路由在线请求或离线直连 SQLite。
- `apps/web` — React + Vite Web UI（`新建`、`今日`、`前瞻`、`浏览`、`回顾`、`设置`），通过 Vite `/api` 代理自动鉴权。

## CLI 常用命令

执行 `npm run typecheck` 后，可通过 `apps/cli/dist/bin.js` 运行终端命令：

```powershell
node apps/cli/dist/bin.js add "核对季度报税清单"
node apps/cli/dist/bin.js inbox
node apps/cli/dist/bin.js today
node apps/cli/dist/bin.js lookahead
node apps/cli/dist/bin.js review
node apps/cli/dist/bin.js done <task-id>
node apps/cli/dist/bin.js wait <task-id> --on "Alex" --follow-up 2026-12-10
node apps/cli/dist/bin.js drop <task-id> --reason cancelled
node apps/cli/dist/bin.js ack <task-id>
node apps/cli/dist/bin.js conflicts
```

## 数据目录与备份

默认 SQLite 数据库路径：
- **Windows：** `%LOCALAPPDATA%\gtd\gtd.db`
- **Linux / macOS：** `$XDG_DATA_HOME/gtd/gtd.db` 或 `~/.gtd/gtd.db`
- **自定义覆盖：** 设置 `GTD_DATA_DIR=<dir>` 或向 CLI/脚本传入 `--db <path>`。

无损 JSONL 导出与恢复：

```powershell
node apps/cli/dist/bin.js export --out backup.jsonl
node apps/cli/dist/bin.js import --in backup.jsonl --replace
```

> 守护进程运行时 `import --replace` 会拒绝直接覆写数据库，请先停止守护进程。

## 验证与基准测试

```powershell
npm run typecheck
npm test
npm run build --workspace=@gtd/web
node apps/web/scripts/live-web-e2e.mjs
node apps/web/scripts/perf-web-bench.mjs
```

更多深度验证脚本：
- `node packages/domain/scripts/live-bfs.mjs`（状态空间不变量穷举）
- `node apps/daemon/scripts/live-daemon-alert.mjs` 与 `perf-daemon-bench.mjs`
- `node apps/cli/scripts/live-cli-e2e.mjs` 与 `perf-cli-bench.mjs`
- 项目本地 Agent 验证指南：[verify-gtd](.agents/skills/verify-gtd/SKILL.md)

## 文档

- [产品规格简述（v1.0）](docs/brief.md)
- [系统架构设计](docs/architecture.md)
- [分期实施计划](docs/implementation-plan.md)

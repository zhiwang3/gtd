# agennt_gtd

**简体中文** | [English](README.md)

通过本教程，你在本地搭建并运行 **agennt_gtd**，完成一次从新建任务、拆分项目到导出备份的完整 GTD 日常闭环。

## 准备环境

开始前，确认本机已安装以下工具：

- Node.js 22.0.0 或更高版本（提供内置的 `node:sqlite` 数据库引擎）
- Git 命令行工具
- Google Chrome 浏览器（可选，仅在运行无头浏览器端到端测试时需要）

## 安装与编译工作区

1. 克隆仓库并进入项目根目录。

```bash
git clone https://github.com/zhiwang3/gtd.git
cd gtd
```

2. 安装依赖并编译全部工作区包。

```bash
npm install
npm run typecheck
```

两条命令退出码均为 `0` 后，六个工作区包与应用的 `dist` 编译产物全部就绪。

## 启动本地服务

1. 一键启动本地守护进程与前端开发服务器。

```bash
node apps/web/scripts/start-local-app.mjs
```

启动脚本会保持运行并向终端输出一段 JSON。你可以在输出中看到前端地址 `webUrl`、守护进程地址 `daemonUrl` 以及本地数据目录 `dataDir`。

2. 如果你希望先用演示数据熟悉各视图，打开第二个终端执行注入命令。

```bash
node apps/web/scripts/seed-demo-data.mjs
```

> 请勿在已有真实个人数据的目录上直接覆盖。如果需要独立试用环境，执行命令前先设置环境变量 `GTD_DATA_DIR` 指向临时目录。

3. 在浏览器中打开终端输出的 `webUrl`。

你会看到左侧边栏的 **新建** 按钮与五个核心视图：**收集箱**、**今日**、**前瞻**、**回顾** 和 **全部**。

## 完成第一条今日任务

1. 点击左侧边栏的 **新建** 打开新建弹窗。

2. 在名称栏输入一条具体任务，例如 `整理季度工作复盘`，然后点击 **新建** 或按 Enter 键提交。

弹窗会自动关闭，新任务会进入默认视图。

3. 如果该任务需要今天处理，打开 **收集箱** 或 **回顾**，点击任务右侧的 **加入今日**，或直接打开任务卡片勾选日期。

4. 切换到 **今日** 视图，点击这条任务左侧的空心完成圆圈。

任务会立即标记为已完成并从 **今日** 待办列表移出。

## 创建项目并推进子任务

1. 再次点击左侧边栏的 **新建**，切换到 **项目** 标签页。

2. 输入项目名称 `发布个人知识库`，点击 **新建**。

弹窗自动关闭后，项目进入活跃列表。

3. 切换到 **全部** 视图，点击刚创建的 `发布个人知识库` 卡片进入项目详情。

4. 在项目底部的快速输入框中录入子任务 `核对首页目录`，按 Enter 键创建。

5. 点击 `核对首页目录` 左侧的空心完成圆圈。

圆圈会变为实心完成状态并保留在项目子任务列表中，方便你随时回看项目进度。未闭合的项目外层已结束列表不会混入子任务，避免干扰顶层浏览。

## 导出洁净的 JSONL 备份

你可以通过界面或命令行将当前数据导出为可跨机器恢复的 UTF-8 JSONL 文件。

### 从界面导出

1. 点击左侧边栏左下角的 **设置** 齿轮图标。

2. 点击 **导出 JSONL 备份**。

浏览器会自动下载包含领域、项目、周期规则、任务与用户设置的 `.jsonl` 备份文件。

### 从命令行导出

1. 在新终端中执行备份脚本并指定输出路径。

```bash
node scripts/backup-gtd-jsonl.mjs --out gtd-backup.jsonl
```

命令会在终端打印导出的字节数、总行数与各表记录数，并生成剔除了临时事件与提醒日志的洁净备份文件。如果你希望每日定时覆盖备份，可用操作系统的定时任务工具周期调用这条命令。

## 运行测试并停止服务

1. 验证全量单元测试。

```bash
npm test
```

全部测试套件返回通过后，代表领域状态机、SQLite 存储、本地守护进程与 Web 界面均通过校验。

2. 验证完成后，回到运行 `start-local-app.mjs` 的终端按下 `Ctrl+C`。

脚本会优雅停止 Vite 开发服务器以及由本次会话拉起的守护进程。

## 使用 Tailscale Serve 同时运行桌面端与移动端

运行 Windows 宿主机启动脚本，在私有 Tailscale 内网中让桌面浏览器与 iPhone 访问同一份本地 SQLite 数据库。整个过程不暴露任何公网端口。

### 手动启动宿主机服务

1. 在仓库根目录运行宿主机启动脚本：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/start-mobile-host.ps1
```

脚本会幂等拉起绑定在 `127.0.0.1` 的本地守护进程与 `vite preview`（默认 `http://127.0.0.1:4173`），并执行 `tailscale serve --bg --https=443 http://127.0.0.1:4173`。如果本机尚未安装 Tailscale，脚本会在拉起本地服务后打印安装步骤。

2. 在桌面浏览器打开 `http://127.0.0.1:4173`，或在桌面端与 iPhone 直接打开终端打印的 `https://<host>.<tailnet>.ts.net`。

3. 在 iPhone Safari 中点击 **分享**，再选择 **添加到主屏幕**，即可作为全屏 PWA 使用。

双端通过守护进程的事件游标保持同步，应用从后台切回后会自动重连。

### 端口选择与冲突回退

`4173` 只是 `vite preview` 的默认端口，并非强制要求。如果 `4173` 已被其他进程占用，`scripts/start-mobile-host.ps1` 会自动顺延探测 `4174` 至 `4193`，选择第一个空闲端口启动，并把 Tailscale Serve 指向该端口。因为 Tailscale Serve 对外固定使用 HTTPS `443` 端口，手机端地址保持不变。

如需指定固定端口，传入 `-PreviewPort`：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/start-mobile-host.ps1 -PreviewPort 4200
```

如需在端口被占用时直接报错而非顺延回退，追加 `-StrictPort`。

### 配置 Windows 开机自启动

Windows 重启后，后台 Node 进程不会自动恢复。安装用户级开机启动脚本后，系统登录时会自动拉起守护进程、`vite preview` 与 Tailscale Serve，且无需管理员权限。

1. 在仓库根目录运行自启动安装脚本：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-windows-autostart.ps1
```

脚本会在 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` 写入 `gtd-mobile-host.vbs`。Windows 登录时，启动器会先等待 10 秒让网络与 Tailscale 服务就绪，再静默调用 `scripts/start-mobile-host.ps1`，不弹出命令行黑窗。

2. 如需自定义端口或启动延迟秒数，传入 `-PreviewPort` 或 `-DelaySeconds`：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-windows-autostart.ps1 -PreviewPort 4200 -DelaySeconds 15
```

3. 如需卸载开机自启动，带 `-Uninstall` 运行安装脚本：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-windows-autostart.ps1 -Uninstall
```

脚本会从启动目录删除 `gtd-mobile-host.vbs`。

## 下一步

完成入门教程后，阅读下列设计文档与工具指南：

- 阅读 [产品规格简述](docs/brief.md) 了解状态机约束与注意点窗口设计。
- 阅读 [系统架构设计](docs/architecture.md) 了解四层模块职责与单进程写锁机制。
- 阅读 [分期实施计划](docs/implementation-plan.md) 查看迭代演进路线。
- 阅读 [本地端到端验证指南](.agents/skills/verify-gtd/SKILL.md) 运行完整的浏览器端到端回归与千条任务渲染性能压测。

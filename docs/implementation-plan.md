# GTD 任务管理系统分期实施计划

## 1. 变更总览与交付顺序

本计划基于 [brief.md](file:///e:/Antigravity/agennt_gtd/docs/brief.md) 与修订定稿后的 [architecture.md](file:///e:/Antigravity/agennt_gtd/docs/architecture.md)，从零搭建全栈 TypeScript GTD 任务管理系统，共拆分为 6 个可独立验证的 PR。全部 PR 落地顺序如下。

1. `PR-01`，工程脚手架与运行环境准备。
2. `PR-02`，Phase 1 纯领域核与确定性状态机验证。
3. `PR-03`，Phase 2 SQLite WAL 持久化、并发事务、冲突恢复与无损导出。
4. `PR-04`，Phase 3 本地守护进程 API 与确定性提醒引擎。
5. `PR-05`，Phase 4a 轻量 CLI 薄壳（需人工审阅门控）。
6. `PR-06`，Phase 4b 键盘优先 Web UI（需人工审阅门控）。

## 2. PR 依赖图与并行边界

`PR-01` 从主干起步并完成前置环境与工作区初始化；`PR-02`、`PR-03`、`PR-04` 依次串联收敛内层核心；`PR-05` 与 `PR-06` 均只依赖 `PR-04` 暴露的稳定应用与 HTTP 契约，触碰互不重叠的 `apps/cli` 与 `apps/web` 目录，可在 `PR-04` 合入后并行交付。

```mermaid
flowchart LR
	PR01["PR-01 工程脚手架"] --> PR02["PR-02 纯领域核"]
	PR02 --> PR03["PR-03 存储与应用层"]
	PR03 --> PR04["PR-04 守护进程与提醒"]
	PR04 --> PR05["PR-05 轻量 CLI"]
	PR04 --> PR06["PR-06 Web UI"]
```

| PR 编号 | 上游依赖 | 是否从主干独立分支 | 允许修改的文件范围 | 是否人工审阅门控 |
| :--- | :--- | :--- | :--- | :--- |
| `PR-01` | 无 | 是（自当前主干拉出） | `.gitignore`, `package.json`, `tsconfig.base.json`, `vitest.config.ts`, `packages/*/package.json`, `apps/*/package.json` | 否 |
| `PR-02` | `PR-01` | 否（等待 `PR-01`） | `packages/domain/**` | 否 |
| `PR-03` | `PR-02` | 否（等待 `PR-02`） | `packages/storage/**`, `packages/app/**` | 否 |
| `PR-04` | `PR-03` | 否（等待 `PR-03`） | `apps/daemon/**` | 否 |
| `PR-05` | `PR-04` | 否（等待 `PR-04`，与 `PR-06` 并行） | `apps/cli/**` | 是（终端交互变更） |
| `PR-06` | `PR-04` | 否（等待 `PR-04`，与 `PR-05` 并行） | `apps/web/**` | 是（图形界面交互变更） |

---

## 3. 分期 PR 检查清单

### PR-01 工程脚手架与运行环境准备

- [x] 依赖：无（本仓首次工程初始化）。
- [x] 涉及文件：`.gitignore`、`package.json`、`tsconfig.base.json`、`vitest.config.ts`，以及 `packages/domain`、`packages/storage`、`packages/app`、`apps/daemon`、`apps/cli`、`apps/web` 六个子包的最小 `package.json` 与 `tsconfig.json`。
- [x] 单一变更目标：在当前 Windows 主机安装 Node.js 22+ LTS（实装用户态 `v26.14.0`），初始化 Git 仓库、严格模式 TypeScript 工作区（开启 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`）与 Vitest 测试基础设施。
- [x] 可见结果：运行 `npm run typecheck` 与 `npm test` 均零错误退出，工作区各子包边界可被 TypeScript Project References 正确解析。
- [x] Unit：执行 `npm run typecheck`、`npm test` 与 `npm test --workspace=@gtd/domain`，全部零错误退出（Vitest v5.1.2）。
- [x] Live：在本机执行 `node --version` 与 `node -e "import('node:sqlite').then(m => console.log(typeof m.DatabaseSync))"`，实测输出 `v26.14.0` 与 `function`。
- [x] Perf：清空编译产物后实测冷运行 `npm run typecheck` 耗时 `601.8 ms`（纯 `tsc -b` 耗时 `231.5 ms`），远低于 `5000 ms` 失败阈值。

### PR-02 Phase 1 纯领域核与确定性状态机验证

- [x] 依赖：`PR-01` 已合入。
- [x] 涉及文件：`packages/domain/src/**`、`packages/domain/test/**`、`packages/domain/scripts/**`。
- [x] 单一变更目标：实现 [architecture.md](file:///e:/Antigravity/agennt_gtd/docs/architecture.md) 第 4 至 8 节定义的全部品牌类型、8 态 `TaskLifecycle`（含 `timeboxBaselineAt` 及 `InProgress`/`Waiting` 跳过重复实例迁出边）、5 态 `computeAvailability`、全量项目与上游重开守卫、DAG 环检测、三类重复（含锚点与月底截断规则）、锚定时区 DST 算术、三类注意力窗、`ResolveConflict` 与 `evaluateAlertTick` 唤醒聚合策略。
- [x] 可见结果：`packages/domain` 零运行时外部依赖导出完整领域 API，包含全量默认阈值常量，所有状态迁移、跨时区 DST 边界、冲突隔离与重复任务推进行为均可被纯函数测试直接驱动验证。
- [x] Unit：执行 `npm run typecheck` 与 `npm test --workspace=@gtd/domain`，3 个测试文件共 23 项测试全部通过（275 ms），覆盖全部存储态迁移、项目 `Completed`/`Dropped`/`OnHold` 处置策略、上游重开降级下游 `InProgress`（含 `RestoreTask` 跨软删除恢复 INV-06 守卫）、INV-01 至 INV-10 全量不变量、三类重复（含提前完成、`FromCompletion` 跳过、删除与重开冲突）、`America/New_York` 及 `America/Havana` 午夜 DST 跳空折叠、东西跨时区旅行以及 `alertEpoch` 递增测试。
- [x] Live：运行 `node packages/domain/scripts/live-bfs.mjs`（拆分为 4 个正交状态机切片彻底跑空队列：`task-lifecycle-and-dependencies` 274 态、`project-area-and-dispositions` 210 态、`recurrence-series-lifecycle` 105 态、`conflict-isolation-and-resolution` 186 态），合计探索 775 个可达状态、4,152 条转移边（`queueRemaining: 0`，64.13 ms），实测 0 死锁、0 非法态、0 条 INV-01 至 INV-10 违例。
- [x] Perf：在 10,000 条合成任务（含 200 项目与 993 依赖边）下先测空循环基线 p50 `0.0305 ms`，再连续测量 50 轮 `computeAvailability` + `buildTodayWindow` + `buildLookaheadWindow` + `buildReviewWindow`（冷首轮 `16.493 ms`），合并计算 min `5.114 ms`、p50 `5.974 ms`、p95 `7.382 ms`、max `9.401 ms`，远低于 `30 ms` 失败阈值（0 错误）。

### PR-03 Phase 2 SQLite WAL 持久化、并发事务、冲突恢复与无损导出

- [x] 依赖：`PR-02` 已合入。
- [x] 涉及文件：`packages/storage/src/**`、`packages/storage/test/**`、`packages/storage/tsconfig.json`、`packages/app/src/**`、`packages/app/test/**`、`packages/app/scripts/**`、`packages/app/tsconfig.json`。
- [x] 单一变更目标：基于 `node:sqlite` 落地连接初始化秩序（先 `busy_timeout = 5000` 再 `WAL` 与 `foreign_keys = ON`）、`PRAGMA user_version` 增量迁移器、锁内取快照与取时钟的 `BEGIN IMMEDIATE` 单事务命令执行器、同事务 `domain_events` 追加写入、局部唯一索引 `idx_tasks_recurrence_occurrence` 与 `idx_tasks_recurrence_single_open`、`packages/app` 冲突副本生成与 `ResolveConflict` 用例、以及带版本头与 `PRAGMA defer_foreign_keys = ON` 的唯一临时文件原子 JSONL 导入导出器。
- [x] 可见结果：任意任务或项目变更在锁内原子读取快照与时间并落盘，并发版本冲突生成保留标签的独立冲突副本，导出再导入到全新库或安全替换非空库后全表实体与 `domain_events.seq` 行级一致。
- [x] Unit：执行 `npm run typecheck` 与 `npm test --workspace=@gtd/storage --workspace=@gtd/app`，`@gtd/storage` 6 项测试（911 ms）与 `@gtd/app` 9 项测试（1.38 s）共 15 项全绿，验证双进程并发建环与同时推进/重开下的写偏斜防护、事务中途抛错全量回滚、重复任务版本过时写入生成 `conflict_of` 不撞唯一索引、软删除与恢复不重用 `occurrenceIndex`、删除活跃 `Area` 同步清理焦点配置，以及非空库导入前自动安全备份机制。
- [x] Live：运行 `node packages/app/scripts/live-e2e-storage.mjs` 连接真实临时 SQLite 库，依次执行捕获、分诊、建依赖、完成重复任务、并发版本冲突、解决冲突与软删除，随后导出为 `.jsonl` 文件并导入至全新空库以及执行一次非空库 `replace: true` 安全替换；实测生成安全备份 `.jsonl` 且新旧两库全部 10 张表（`areas: 1`、`projects: 1`、`recurrence_rules: 1`、`tasks: 6`、`task_tags: 5`、`task_dependencies: 1`、`domain_events: 18` 含 `seq`、`alert_states: 1`、`alert_deliveries: 1`、`user_settings: 1`）行级比对 100% 一致，且 `tmpResiduals: 0`。
- [x] Perf：运行 `node packages/app/scripts/perf-storage-bench.mjs` 预置 10,000 条任务、200 个项目、4 个领域与 2,000 条依赖边于真实 SQLite WAL 库，空查询 `SELECT 1`（100 轮）p50/p95 均为 `0.001 ms`；30 轮窗口查询实测 `getTodayWindow` p95 `38.065 ms`、`getLookaheadWindow` p95 `37.645 ms`、`getReviewWindow` p95 `36.245 ms`（均低于 `50 ms` 阈值，0 错误）；5 轮 10,000 条全量 JSONL 导出（32,206 行，8,964,061 字节）p50 `103.301 ms`、p95 `109.282 ms`（远低于 `1500 ms` 阈值，0 错误、0 临时文件残留）。

### PR-04 Phase 3 本地守护进程 API 与确定性提醒引擎

- [x] 依赖：`PR-03` 已合入。
- [x] 涉及文件：`apps/daemon/src/**`、`apps/daemon/test/**`、`apps/daemon/scripts/**`、`apps/daemon/tsconfig.json`，以及 `packages/app/src/service.ts`、`packages/app/src/index.ts`、`packages/app/test/app.test.ts`（显式时区校验修复，消除静默回退 UTC）。
- [x] 单一变更目标：实现仅监听 `127.0.0.1` 的 HTTP JSON 服务、OS 级 `daemon.lock` 与端口发现文件、可配置心跳周期（`ALERT_TICK_INTERVAL_MS` 默认 `15000`，测试可配 `1000`）、分离式 `alert_states` 与 `alert_deliveries`（含 `delivery_status` 失败重试与唤醒聚合）、`AlertChannel` 接口以及异步非阻塞 Windows 原生桌面通知适配器 `OsDesktopAlertChannel`（UTF-16LE `-EncodedCommand`、XML 转义、`Critical` 附加 `scenario="alarm"`），并修复 `packages/app` 中 `defaultClockProvider` 静默回退 UTC 的时区配置边界。
- [x] 可见结果：守护进程在后台稳定暴露 REST/JSON 接口与运行健康检查，锁文件准确标识存活状态，到期提醒经非阻塞队列分发并在重启或休眠恢复后执行唤醒聚合而不重复发送已确认或已发射阶梯。
- [x] Unit：执行 `npm run typecheck` 与 `npm test`（9 个测试文件共 51 项测试全绿，其中 `@gtd/daemon` 4 个文件 12 项、`@gtd/app` 10 项），覆盖 HTTP 边界反序列化与安全防线（`Host` 白名单防 DNS 重绑定、`Origin`/`Sec-Fetch-Site`/回环 CORS 预检、变更请求强制 `Content-Type: application/json`、`daemon.port` 每运行期 `authToken` 恒定时间校验与 `401`/`403`/`415` 状态码）、`daemon.lock` 互斥与陈旧锁恢复、`alert_states` 与 `alert_deliveries` 分离、`delivery_status = 'failed'` 重试与 `system_alert` 审计日志、`Critical` 穿透 `activeAreaId` 与 `vacationMode`、唤醒聚合折叠逾期阶梯、冲突副本屏蔽、`Ack`/`Snooze`/`Reopen` 重新触发、`OsDesktopAlertChannel` XML/UTF-16LE 编码与真实异步调用，以及 `GTD_TZ` 非法时区显式报错。
- [x] Live：运行 `node apps/daemon/scripts/live-daemon-alert.mjs` 以 `ALERT_TICK_INTERVAL_MS=1000` 启动真实 `apps/daemon/dist/main.js` 进程，校验未鉴权 `GET /health` 返回 `401` 后凭 `daemon.port` 中的 `authToken` 经 HTTP 开启 `vacationMode = true` 并写入中文特殊字符标题 `紧急报税 <A&B> "核对" '确认'` 的 `Critical` 任务；实测 `OsDesktopAlertChannel` WinRT 发送返回退出码 `0`、`deliveryStatus: "sent"`、`lastError: null`（Windows Focus Assist 可能按系统通知设置静音横幅），强杀并重启守护进程后第 `0` 阶梯未重复发送（`attemptCount` 保持 `1`），调用 `POST /alerts/ack` 后 `ackedAt` 落盘且后续阶梯停止，优雅关闭后 `daemon.lock` 与 `daemon.port` 清理完毕。
- [x] Perf：运行 `node apps/daemon/scripts/perf-daemon-bench.mjs` 先测空载基线 RSS `52.08 MB` 与 `SELECT 1` 空查询基线 `0.001 ms` p50/p95，再预置 5,000 条活跃任务连续运行 1,000 次 `AlertEngine.runTick()` 心跳（952 次静默、48 次触发、271 次异步投递落盘、0 错误）；实测单次心跳 p50 `2.969 ms`、p95 `6.35 ms`（远低于 `25 ms` 阈值），峰值 RSS `99.68 MB`、结束 RSS `98.27 MB`（低于 `120 MB` 阈值）。

### PR-05 Phase 4a 轻量 CLI 薄壳

- [x] 依赖：`PR-04` 已合入，与 `PR-06` 互不阻塞。
- [x] 涉及文件：`apps/cli/package.json`、`apps/cli/tsconfig.json`、`apps/cli/src/**`、`apps/cli/test/**`、`apps/cli/scripts/**`。
- [x] 单一变更目标：交付终端薄壳命令 `add`、`inbox`、`today`、`done`、`skip`、`drop`、`wait`、`ack`、`review`、`conflicts`、`export` 与 `import`（外加 `triage`、`start`、`lookahead`、`project`、`area`、`dep`、`recur`、`status` 辅助命令），严格遵循 `daemon.lock` 路由策略（锁文件存在时只走 HTTP 重试而绝不退回直连 SQLite；`POST`/`PATCH`/`DELETE` 仅在确定未提交的 `ECONNREFUSED`/`503` 重试且创建类命令附带客户端 UUID，超时或断开报错不重试；`401` 自动重读 `daemon.port` 重试一次；Windows 大小写不敏感路径校验与 `probeDaemonLiveness` 防 PID 复用陈旧锁；隐藏 `--timebox` 并支持 `--priority high|normal|low` 直白展示；`import --replace` 在守护进程存活时拒绝直接覆写）。
- [x] 可见结果：用户在终端可通过单行命令在 5 秒内完成零结构字段快记、查看今日与回顾窗、处理冲突副本或确认提醒，在线与离线双路径共享同一套领域不变量校验。
- [x] Unit：执行 `npm run typecheck` 与 `npm test`（`domain` 24 项、`daemon` 14 项、`cli` 12 项全绿），覆盖全部子命令参数解析、客户端 UUID 与非幂等超时阻断重试、`503`/`ECONNREFUSED` 重试、Windows 混合大小写 `--db`、PID 复用陈旧锁清理与 `starting` 窗口等待、`401` 令牌轮换重试、隐藏 `--timebox` 与 `High/Normal/Low` 展示、移除 `Nudge` 时段限制及默认 `Silent` 提醒级别。
- [x] Live：运行 `node apps/cli/scripts/live-cli-e2e.mjs`（以及 `live-bfs.mjs` 775 态、`live-daemon-alert.mjs` PASS），验证守护进程运行态（`401` 代理轮换恢复、`--priority high`、`import --replace` 阻断）与关闭态全闭环且无 `--timebox`。
- [x] Perf：运行 `node apps/cli/scripts/perf-cli-bench.mjs`，`node -e ""` 10 次冷启动基线 median `46.58 ms`（p95 `51.8 ms`），10 次冷启动 `gtd add "perf probe"` 在线 median `133.92 ms`（p95 `141.16 ms`）、离线 median `112.45 ms`（p95 `118.49 ms`），均低于 `250 ms` 阈值（0 错误、10/10 落盘）。
- [ ] 人工审阅门控：命令语法、冲突交互、终端表格密度与错误提示文案须经操作者实操审阅后方可合入。

### PR-06 Phase 4b 键盘优先 Web UI

- [x] 依赖：`PR-04` 已合入，与 `PR-05` 互不阻塞。
- [x] 涉及文件：`apps/web/package.json`、`apps/web/tsconfig.json`、`apps/web/vite.config.ts`、`apps/web/index.html`、`apps/web/src/**`、`apps/web/test/**`、`apps/web/scripts/**`、`package-lock.json`。
- [x] 单一变更目标：构建键盘优先的 Vite React 前端与自动鉴权 Vite 代理（读取 `daemon.port` 自动注入 `Authorization: Bearer` 与 `Host`/`changeOrigin` 并在 `401` 时自动重读重放），交付中英文双语切换（`zh`/`en`，无中英混杂日期）、全局 5 秒快记弹窗（`c` 与 `Ctrl+K`，默认提醒为 `Silent`、隐藏时区并默认 `Asia/Shanghai`）、前端用户心智语义映射层（活跃/非活跃/已完成/已放弃/删除，放弃默认 `cancelled`）、任务行右侧星标切换重要/不重要（`★`/`☆`）、固定 4 项单选职责领域（生活/工作/学习/其他，默认其他；绑定项目时从属项目并锁定不可改）、`Today` 合并今日承诺（取消独立进行中状态入口、支持 `Waiting -> Active`、“到期”聚合计划/硬截止/等待到期、“温和逾期清理”按 3 类逾期提供对应动作）、前瞻排除今日与逾期且隔离 `Waiting`、`Inbox` 隔离与轻量回收站（一键召回至收集箱）、项目直建关联任务及全量关联任务展示、停用 `internalTargetDate` 与 `DAG`、共享 `ProjectEditor` 与 `TaskEditor` 状态只读锁定、循环规则活跃/非活跃切换与软删除、`Settings` 专注领域单选与 `todayToggle`。
- [x] 可见结果：浏览器打开本地地址即可通过中/英文流完成捕获、收件箱召回与分诊、点选详情编辑、星标切重要度、在项目内新建关联任务、今日承诺、3 类温和逾期清理、冲突合并与回顾全周期，且刷新后 100% 与后端持久化一致。
- [x] Unit：执行 `npm run typecheck`、`npm run build --workspace=@gtd/web`（45 个模块 133 ms 构建）与 `vitest run`（13 个测试文件共 89 项测试全绿，3.02 s；其中 `apps/web/test/ui.test.tsx` 18/18、`apps/web/test/proxy.test.ts` 2/2），并验证全状态穷举 `live-bfs.mjs`（775 状态、`queueRemaining: 0`、`invariantViolations: 0`）及 10k 任务域基准 p95 `11.769 ms`（阈值 `30 ms`）。
- [x] Live：运行 `node apps/web/scripts/live-web-e2e.mjs` 同时启动真实 `apps/daemon` 与 `apps/web`，驱动真实无头 Chrome 走通全流程并输出 `status: "PASS"`、`consoleErrors: 0`、`pageErrors: 0`（覆盖 `zh`/`en` 切换、收集箱隔离与回收站召回至收集箱、今日承诺、3 类逾期分诊、`Waiting -> Active`、项目与循环规则启停/软删除、Lookahead 仅未来展示、关闭 DAG 与 `internalTargetDate`、`ProjectEditor`/`TaskEditor` 及 `Ack` 持久化），同步复测 `live-daemon-alert.mjs` 与 `live-cli-e2e.mjs` 均返回 `PASS`。
- [x] Perf：运行 `node apps/web/scripts/perf-web-bench.mjs` 在 `vite preview` + 真实 Chrome 中测 7 轮基线（p50 `80.03 ms`、p95 `100.31 ms`）与 1,000 条任务交互渲染：Today 窗 p50 `100.24 ms`、p95 `140.08 ms`，切换 Review 窗 p50 `80.26 ms`、p95 `119.93 ms`，均低于 `200 ms` 失败阈值（0 错误）。
- [ ] 人工审阅门控：前端键盘快捷键映射、视觉信息密度、冲突合并与逾期分诊流交互体验须经操作者实操审阅后方可合入。

---

## 4. 待证明与未覆盖项

本计划落盘时以下事项仍待后续对应 PR 验证或属于二期范围，当前未做实验证明。

- **离桌物理级 `Break-Glass` 强推送送达**。依据决策 3B，一期仅实现本机桌面通知；手机端推送到达率、锁屏穿透与远程回执需在二期接入外部 `AlertChannel` 适配器后实测。
- **本机 Node.js 22+ `node:sqlite` 与 Windows 原生通知链路**。当前主机尚未安装 Node.js 运行时，实际二进制兼容、WinRT AUMID 注册与 Windows Focus Assist 下的真实弹窗行为将在 `PR-01` 与 `PR-04` 实机验证。
- **多端网络实时同步传输层**。一期仅提供冲突安全数据底座（`version`、`conflict_of`、`deleted_at`、`ResolveConflict`）与 JSONL 全量导出导入，跨设备增量同步协议未纳入本期验证范围。

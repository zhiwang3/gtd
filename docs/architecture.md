# GTD 任务管理系统架构设计

本文档基于 [brief.md](file:///e:/Antigravity/agennt_gtd/docs/brief.md) 与已确认的架构决策，定义 GTD 个人承诺与注意力门控系统的边界划分、核心契约、状态机规则、并发与故障恢复机制及默认阈值基线。本轮仅交付架构定稿，不编写生产代码。

## 1. 系统定位与已锁定决策

本系统面向个人深度使用，以确定性规则承载快速捕获、批量分诊、可执行性门控、情境拉动执行、周期回顾与老化干预闭环。

| 决策项 | 选定方案 | 核心约束 |
| :--- | :--- | :--- |
| 决策 1，运行形态 | 1A | 本地守护进程提供 HTTP API 与提醒心跳，搭配键盘优先 Web UI 与轻量 CLI |
| 决策 2，技术栈 | 2A | 全栈严格模式 TypeScript，后端基于 Node.js 22+ `node:sqlite`，前端基于 React 与 Vite |
| 决策 3，强推送通道 | 3B | 一期仅实现本机桌面通知适配器并预留 `AlertChannel` 端口，手机强推留待二期 |
| 决策 4，领域边界修正 | 4A | 采纳全部领域边界修正与跨厂商对抗评审发现的并发、时区、状态机修补 |
| 决策 5，推进节奏 | 5A | 先完成架构与分期计划审阅定稿，获得明确开工指令后再启动 `PR-01` |

当前 Windows 主机已安装 `git`、`python` 与 `winget`，尚未安装 Node.js。`PR-01` 将安装 Node.js 22+ LTS 并校验 `node:sqlite` 运行时。

---

## 2. 备选方案与否决理由

下表记录本架构阶段明确否决的备选方案与取舍依据。

| 决策点 | 选定设计 | 被否决备选 | 否决理由 |
| :--- | :--- | :--- | :--- |
| 状态真源 | SQLite WAL 单事务状态表 + 同事务 `domain_events` | 纯 JSONL 事件流或 Markdown 文件库 | DAG 环检测、单活重复实例约束与提醒去重需要跨实体原子性，纯文本启动重放与外部改写修复成本过高 |
| 桌面入口 | 本地守护进程 + 浏览器 Web UI + CLI | Tauri 桌面客户端或纯 CLI/TUI | Web UI 无需重型桌面打包链且后续可经局域网访问，纯 CLI 难以承载项目缓冲条与批量逾期分诊密度 |
| 实现语言 | 全栈 TypeScript | Rust 后端 + TypeScript 前端 | 本系统复杂度在状态机与时区语义而非 CPU 密集计算，单一语言消除双份类型与跨语言胶水成本 |
| 守护进程通信 | `daemon.lock` 锁文件 + 端口发现文件 | 仅靠短超时 HTTP 探测失败即直连 SQLite | 同步 SQLite 写锁期间守护进程短暂阻塞会触发 HTTP 探测误判，进而引发 CLI 与守护进程双写分叉 |
| 提醒发送模型 | 状态机计算 + 异步非阻塞发送队列 | Tick 线程内同步等待系统弹窗子进程 | 启动 PowerShell WinRT 进程耗时约 500 至 1500 ms，同步阻塞会击穿心跳延迟与内存预算 |

---

## 3. 工作区结构与模块边界

工作区分为 2 个共享内层包与 4 个外层应用，依赖严格单向指向内层。

```mermaid
flowchart LR
	CLI["apps/cli"] --> Api["apps/daemon HTTP API"]
	CLI --> App["packages/app"]
	Web["apps/web"] --> Api
	Api --> App
	App --> Domain["packages/domain"]
	App --> Storage["packages/storage"]
	Api --> AlertPort["AlertChannel Port"]
	AlertPort --> OsToast["OsDesktopAlertChannel"]
```

- `packages/domain` 是零 I/O 的纯函数核，禁止调用系统时钟、文件系统或网络，所有计算显式接收 `DomainSnapshot` 与 `ClockContext`。
- `packages/storage` 管理 `node:sqlite` 连接、版本化 Schema 迁移、`BEGIN IMMEDIATE` 事务执行、只追加 `domain_events`、墓碑字段 `deleted_at` 与原子 JSONL 导入导出。
- `packages/app` 在 `BEGIN IMMEDIATE` 写锁内读取快照、获取当前 `ClockContext`、调用领域核并持久化变更，对上层暴露 `Inbox`、`Today`、`Lookahead`、`Review`、`Project` 与冲突合并用例。
- `apps/daemon` 监听 `127.0.0.1`，维护 `daemon.lock` 与端口发现文件，运行定时提醒心跳与异步 `OsDesktopAlertChannel` 发送队列。
- `apps/cli` 先检查 `daemon.lock`。若守护进程在线，即使当前请求忙碌也只走 HTTP 重试而绝不直连数据库；仅在确认无 `daemon.lock` 时经由 `packages/app` 离线直写 SQLite。提醒发送权独占归属 `apps/daemon`。
- `apps/web` 是键盘优先的 Vite React 前端，所有数据操作只走守护进程 HTTP 接口，仅从 `packages/domain` 导入只读类型与展示格式化函数。

---

## 4. 核心契约草图与领域不变量

外部参数、HTTP 载荷与数据库行必须在边界解析校验，领域核内部只传递不可变品牌类型（`TaskId`、`ProjectId`、`AreaId`、`RecurrenceRuleId`、`PlainDate`、`IsoUtc`、`IanaTimeZone`）。实体常规元数据（如 `title`、`notes`、`tags`、`priority`、`estimatedMinutes`、`version`、`deletedAt`、`createdAt`、`updatedAt`）与标准 CRUD 参数交由实现阶段在 `packages/domain` 补全，此处只冻结决定边界与状态安全的核心契约。

```ts
export type AnchoredDeadline =
	| { readonly kind: "date"; readonly date: PlainDate; readonly tz: IanaTimeZone }
	| { readonly kind: "instant"; readonly utc: IsoUtc; readonly originTz: IanaTimeZone };
export type TaskLifecycle =
	| { readonly status: "Inbox" }
	| { readonly status: "Active" }
	| { readonly status: "InProgress"; readonly stateEnteredAt: IsoUtc; readonly timeboxBaselineAt: IsoUtc }
	| { readonly status: "Waiting"; readonly waitingOn: string; readonly waitingSince: IsoUtc; readonly followUpAt: IsoUtc | null }
	| { readonly status: "Someday"; readonly parkedAt: IsoUtc; readonly lastReviewedAt: IsoUtc | null }
	| { readonly status: "Done"; readonly completedAt: IsoUtc }
	| { readonly status: "Skipped"; readonly skippedAt: IsoUtc }
	| { readonly status: "Dropped"; readonly droppedAt: IsoUtc; readonly dropReason: "cancelled" | "handed_off" | "superseded" };
export type DerivedAvailability = "ProjectOnHold" | "DependencyBroken" | "Blocked" | "Deferred" | "Ready";
export type AlertTriggerKind = "HardDeadline" | "WarningLead" | "WaitingFollowUp" | "ScheduledDue" | "TimeboxExceeded";
export function applyTaskCommand(snapshot: DomainSnapshot, cmd: TaskCommand, clock: ClockContext): Result<MutationBundle, DomainError>;
export function computeAvailability(task: Task, project: Project | null, upstreams: readonly Task[], todayLocal: PlainDate): DerivedAvailability | null;
export function computeNextOccurrence(rule: RecurrenceRule, resolved: Task, resolution: "Done" | "Skipped", todayLocal: PlainDate): NextOccurrenceSpec;
export function evaluateAlertTick(snapshot: DomainSnapshot, alertStates: readonly AlertState[], clock: ClockContext): readonly AlertDispatch[];
```

### 领域核心不变量

| 编号 | 规则名称 | 强制约束与修复逻辑 |
| :--- | :--- | :--- |
| INV-01 | 领域归属单真源 | 当 `projectId` 非空时 `areaId` 必须为 `null`，所属领域由父项目实时派生；软删除 `Area` 时同步清空 `user_settings.active_area_id` 与独立任务绑定 |
| INV-02 | 等待对象非空 | `Waiting` 态的 `waitingOn` 去空白后长度必须大于 0 |
| INV-03 | 跳过仅限重复实例 | 仅当 `recurrenceRuleId` 非空时允许迁移至 `Skipped` |
| INV-04 | 放弃必带原因 | `Dropped` 态必须携带 `cancelled`、`handed_off` 或 `superseded` |
| INV-05 | 依赖图严格无环 | `TaskDependency` 构成有向无环图，在 `BEGIN IMMEDIATE` 锁内校验全图可达性 |
| INV-06 | 执行态与上游同步守卫 | 任何迁入 `InProgress` 的边都必须通过 `Ready` 门控；重开已完成上游任务时，在同事务内将已处于 `InProgress` 的下游任务自动退回 `Active` |
| INV-07 | 单活重复与单调索引 | 每条激活的 `RecurrenceRule` 最多存在 1 个未闭合、未删除、非冲突实例；`occurrenceIndex` 由规则表 `lastOccurrenceIndex` 单调递增分配且永不复用 |
| INV-08 | 项目目标不晚于锚定截止 | 项目 `internalTargetDate` 与 `hardDeadline` 统一在 `hardDeadline` 自身锚定时区（`tz` 或 `originTz`）下校验先后顺序，不随差旅本地时区漂移 |
| INV-09 | AI 修改确认隔离 | AI 仅能生成未提交的 `CommandProposal`，禁止绕过用户显式确认直接触发 `applyTaskCommand` |
| INV-10 | 冲突副本全链路隔离 | `conflictOf` 非空的记录不参与普通窗口展示、不进入 `evaluateAlertTick`、不触发重复生成与下游解锁，仅在回顾窗冲突队列展示并等待合并 |

---

## 5. 状态机、派生态与迁移守卫

存储状态机保留 5 个非终态与 3 个终态。派生可用态仅针对未删除且非冲突的 `Active` 存储态任务在运行时求值，绝不落盘。

```mermaid
stateDiagram-v2
	[*] --> Inbox : "快速捕获（零必填字段）"
	Inbox --> Active : "分诊澄清"
	Inbox --> Waiting : "委派等待"
	Inbox --> Someday : "暂不承诺"
	Inbox --> Dropped : "放弃或彻底转交"
	Active --> InProgress : "开始执行 [仅 Ready]"
	Active --> Waiting : "外部阻塞或委派"
	Active --> Someday : "降级孵化"
	Active --> Done : "完成交付"
	Active --> Skipped : "跳过本次 [仅重复任务]"
	Active --> Dropped : "放弃或彻底转交"
	InProgress --> Active : "暂停或时间盒截断"
	InProgress --> Waiting : "转入外部等待"
	InProgress --> Done : "完成交付"
	InProgress --> Skipped : "跳过本次 [仅重复任务]"
	InProgress --> Dropped : "中止或彻底转交"
	Waiting --> Active : "阻塞解除"
	Waiting --> InProgress : "接续执行 [仅 Ready]"
	Waiting --> Done : "确认闭环"
	Waiting --> Skipped : "跳过本次 [仅重复任务]"
	Waiting --> Dropped : "取消或彻底转交"
	Someday --> Active : "回顾激活"
	Someday --> Dropped : "回顾清理"
	Done --> Active : "显式重开"
	Skipped --> Active : "显式重开"
	Dropped --> Active : "显式重开"
```

### 派生态优先级与门控规则

`computeAvailability` 按以下固定顺序自上而下求值，命中即返回。

1. `ProjectOnHold` 居首位。当 `projectId` 指向 `OnHold`、`Completed` 或 `Dropped` 项目时返回此态。
2. `DependencyBroken` 居第二位。当任一前置依赖的存储态为 `Dropped`、`Skipped` 或已写入 `deletedAt` 时返回此态，避免下游永久假死。
3. `Blocked` 居第三位。当任一前置依赖处于 `Inbox`、`Active`、`InProgress`、`Waiting` 或 `Someday` 时返回此态。
4. `Deferred` 居第四位。当 `deferUntil !== null` 且 `deferUntil > todayLocal` 时返回此态。
5. `Ready` 居末位。以上门控均未触发时返回此态。

### 跨状态关键守卫

- **项目状态流转与子任务处置**。项目允许在 `Active` 与 `OnHold` 间双向切换，并允许 `Active` 或 `OnHold` 迁入 `Completed` 或 `Dropped`（终态可显式重开回 `Active`）。项目进入 `OnHold` 时，在同事务中将名下所有 `InProgress` 子任务退回 `Active`（保留 `firstStartedAt`），并将名下 `Waiting` 子任务标记为项目暂停门控而不纳入超龄告警。项目迁入 `Completed` 或 `Dropped` 时，若仍有未闭合子任务或活跃重复规则，必须显式附带处置策略（`complete_remaining`、`drop_remaining` 或 `detach`，且对活跃重复规则同步执行 `end_series` 或 `detach`），禁止静默完成或残留未闭合子任务。禁止将已关闭或重开的任务归入 `Completed` 或 `Dropped` 项目。
- **双维度老化计时与时间盒**。首次进入 `InProgress` 写入不可变的 `firstStartedAt` 用于衡量真实 `Work Item Age`；每次切入 `InProgress` 同步刷新 `stateEnteredAt` 与 `timeboxBaselineAt`。用户在时间盒到期后选择延长投入时，只刷新 `timeboxBaselineAt` 而不破坏 `firstStartedAt` 与 `stateEnteredAt`。
- **重复任务的删除与重开守卫**。放弃或软删除当前活跃重复实例时，命令必须显式指定 `seriesAction`（`advance_next` 生成下一实例，或 `end_series` 停用规则）。重开已闭合的历史重复实例时，若规则下已存在未闭合的后继实例，命令必须显式声明 `supersedeOpenSuccessor: true` 将现有后继置为 `Dropped(superseded)` 后再激活旧实例，保证任意时刻最多存在 1 个开放实例。

---

## 6. 时间语义、重复规则与注意力窗口

### 跨时区日期与 DST 规则

- **浮动日期（`PlainDate`）**。`deferUntil`、`scheduled`、`committedForDate` 与 `internalTargetDate` 不绑定时区，始终按当前 `clock.localDate` 评估。
- **锚定截止（`AnchoredDeadline`）**。`kind: "instant"` 直接按绝对 `utc` 时刻评估；`kind: "date"` 规范定义违约截止时刻为该日锚定时区 `tz` 下的 `23:59:59`，提前预警起始时刻为计算日起在 `tz` 下的 `09:00:00`。涉及日历加减时，必须在锚定时区（`tz` 或 `originTz`）内按日历天数加减，不得直接加减 `86_400_000` 毫秒。遇夏令时跳空（Gap）时取跳空后第一个有效时刻，遇夏令时重叠（Fold）时取较早偏移量对应的时刻。
- **项目缓冲（`Project Buffer`）**。计划总缓冲天数在 `hardDeadline` 的锚定时区内以日历日差计算；剩余缓冲天数在 `clock.nowUtc` 与 `breachUtc` 之间计算并同时展示锚定时区参考日期，彻底消除西飞越过国际日期变更线或跨日界导致的负缓冲误报。

### 三类重复语义与锚点规则

`RecurrenceRule` 显式持有 `anchorField`（`scheduled`、`hardDeadline` 或 `deferUntil`）、不可变的规则锚点日期 `anchorDate`（如每月 `31` 日）及相对偏移量。

- `StrictCalendar (+)` 严格从实例自身锚点日期递增周期；遇月底天数不足时按当月最后一天截断生成实例，但下一期计算仍回到规则的 `anchorDate.day`（`1 月 31 日` 到 `2 月 28 日` 再到 `3 月 31 日`）。
- `CatchUpCalendar (++)` 锚点日期严格推进到大于 `max(currentInstanceAnchorDate, todayLocal)` 的最近一个合法周期锚点，防止提前完成重复生成同一期。
- `FromCompletion (.+)` 当本次结果为 `Done` 时以完成当天本地日期起算下一期，当本次结果为 `Skipped` 时以 `todayLocal` 起算下一期。

### 三类注意力窗口

- **今日执行窗（Today）**。展示 `committedForDate >= todayLocal` 的所有未闭合任务（其中 `committedForDate > todayLocal` 标示为跨时区旅行提前承诺项，防止向西飞行任务凭空消失）、处于 `InProgress` 的活跃任务以及今日到期 `scheduled` 待确认项。当总量超出 `todayWipCap` 时展示软警示。`committedForDate < todayLocal` 的未闭合任务统一落入低羞耻批量逾期分诊流。
- **未来预览窗（Lookahead）**。按锚定 UTC 时刻与提前天数聚合 `warningLeadDays` 预警项、未来 `lookaheadHorizonDays` 内的 `scheduled` 与 `hardDeadline`、到期 `Waiting.followUpAt` 以及项目 `Project Buffer` 消耗状态。
- **周期回顾窗（Review）**。按确定性规则输出 7 类检出列表，即 `Stalled` 项目（活跃且无 `InProgress`、`Ready` 与 `Waiting` 任务）、`WaitingOnly` 项目（仅存等待项并展示最近催办日）、`DependencyBroken` 任务、`BlockedBySomeday` 异常阻塞任务、超龄 `InProgress` 与超龄 `Waiting` 任务、到期未复盘的 `Someday` 任务、未处理冲突副本队列以及 `Inbox` 待分诊计数。

---

## 7. 确定性提醒、并发与故障恢复边界

### 提醒状态机与休眠唤醒收敛

- **状态与投递分离**。可变的用户交互态保存在 `alert_states`（按 `taskId + triggerKind + alertEpoch + anchorKey` 唯一，记录 `ackedAt`、`snoozedUntil`、`snoozeCount`）；只追加投递历史保存在 `alert_deliveries`（记录 `deliveryStatus: "pending" | "sent" | "failed"`、`attemptCount`、`lastError`）。任何重开任务或修改时间锚点操作均单调递增 `task.alertEpoch`，彻底避免重开或改期后被历史 `Ack` 永久静音。
- **退避阶梯与唤醒聚合（Wake Coalescing）**。`Critical` 提醒在首次触发后按 `[0, 5, 15, 30, 60]` 分钟及此后每 `60` 分钟阶梯升级，穿透 `activeAreaId` 与 `vacationMode` 直至用户 `Ack`、Snooze 或关闭任务；`Nudge` 仅触发一次且不再受本地时段静默窗口限制（仅受 `vacationMode`、`activeAreaId`、`Someday` 与 `ProjectOnHold` 抑制）。设备长时间休眠唤醒后，将所有已错过且尚未发送的逾期阶梯合并为当前最高阶梯的单次补发，再以 `nowUtc` 为起点安排下一阶梯，杜绝唤醒弹窗风暴。
- **投递容错与生命周期过滤**。`evaluateAlertTick` 过滤所有已删除、冲突副本与终态任务，并对 `Someday` 与 `ProjectOnHold` 任务抑制 `Nudge`（仅活跃 `Critical` 硬截止继续穿透告警）。发送前先落盘 `pending`，通道失败记为 `failed` 并记录 `system_alert` 审计事件供有限次退避重试。
- **Windows 通知传输与 3B 边界**。`OsDesktopAlertChannel` 通过后台非阻塞队列调用原生通知脚本（Base64 UTF-16LE `-EncodedCommand` 传入 XML 转义载荷，为 `Critical` 附加 `scenario="alarm"`，并记录系统 Focus Assist 可能拦截的边界约束）。一期依决策 3B 不提供离桌手机推送，二期通过实现同一 `AlertChannel` 接口扩展。

### SQLite WAL 并发、冲突与恢复

- **连接初始化顺序**。所有数据库连接必须先执行 `PRAGMA busy_timeout = 5000`，再开启 `PRAGMA journal_mode = WAL` 与 `PRAGMA foreign_keys = ON`，最后校验 `PRAGMA user_version` 并按序运行增量迁移脚本。
- **写偏斜防护与锁秩序**。所有命令必须先开启 `BEGIN IMMEDIATE` 获取写锁，再于事务内部读取 `DomainSnapshot` 与当前 `ClockContext`，随后执行纯函数计算并落盘业务表与 `domain_events`，杜绝两阶段写偏斜与事件序号时间倒挂。
- **冲突副本生成与合并**。命令携带的 `expectedVersion` 与库内当前版本不符时，`packages/app` 在锁内保留原记录不动，复制当前提交内容与 `task_tags` 快照写入带 `conflictOf` 指针的冲突副本，记录 `ConflictRecorded` 事件，并抑制下游依赖变更与重复实例生成。用户通过 `ResolveConflict` 命令选择保留原版、覆盖原版或合并字段，随后软删除冲突副本。
- **存储表布局概要**。全库共 10 张 `STRICT` 表，各自职责与关键约束见下表，完整 SQL 迁移脚本以 `PR-03` 源码为唯一真源。

| 表名 | 主键与核心外键 | 关键约束与局部索引 |
| :--- | :--- | :--- |
| `areas` | `id`；自引用 `conflict_of` | 软删除时同步解除 `user_settings` 与独立任务绑定 |
| `projects` | `id`；`area_id`、`conflict_of` | `status` 枚举校验，`Completed` 与 `Dropped` 受子任务处置守卫 |
| `recurrence_rules` | `id`；`conflict_of` | 持有单调递增 `last_occurrence_index` 与规则锚点 JSON |
| `tasks` | `id`；`project_id`、`area_id`、`recurrence_rule_id`、`conflict_of` | 校验 `project_id IS NULL OR area_id IS NULL` 与 `(recurrence_rule_id IS NULL) = (occurrence_index IS NULL)`；局部唯一索引 `(recurrence_rule_id, occurrence_index) WHERE recurrence_rule_id IS NOT NULL AND conflict_of IS NULL` 与单活局部唯一索引 `idx_tasks_recurrence_single_open` |
| `task_tags` | `(task_id, tag_slug)`；外键 `tasks(id)` | 仅随主记录或冲突副本快照写入 |
| `task_dependencies` | `(upstream_task_id, downstream_task_id)` | `CHECK (upstream_task_id <> downstream_task_id)`，全图环检测由事务锁内领域核执行 |
| `domain_events` | `seq AUTOINCREMENT`；唯一 `id` | 只追加不可变，`entity_type` 与 `payload_json` 记录全量审计轨迹 |
| `alert_states` | `(task_id, trigger_kind, alert_epoch, anchor_key)` | 记录可变 `acked_at`、`snoozed_until`、`snooze_count` |
| `alert_deliveries` | `(task_id, trigger_kind, alert_epoch, anchor_key, snooze_count, escalation_step)` | 记录 `delivery_status`、`attempt_count` 与 `last_error` |
| `user_settings` | `singleton_id = 1`；`active_area_id` | 承载焦点区域、度假模式与默认阈值配置 |

- **原子无损导出与安全恢复**。导出在只读事务中写入唯一临时文件 `<target>.<pid>.<uuid>.tmp`，首行输出版本头 `{"kind":"header","formatVersion":1,"schemaVersion":1,"exportedAt":"..."}`，随后导出全部 9 张业务与日志表（含 `domain_events.seq`），经 `fsync` 与关闭句柄后原子重命名并在 `finally` 清理残留。导入端先校验头部版本并在 `BEGIN IMMEDIATE` 中开启 `PRAGMA defer_foreign_keys = ON` 与提交前 `PRAGMA foreign_key_check`；面对非空现有库时拒绝直接覆写，要求显式指定重置参数并先自动导出当前状态安全快照，再通过临时库替换完成恢复。

---

## 8. 默认阈值基线与本期明确不做

下表固定 `PR-02` 至 `PR-06` 的默认确定性阈值，所有数值均持久化于 `user_settings` 并支持用户修改。

| 配置项 | 默认值 | 含义 |
| :--- | :--- | :--- |
| `todayWipCap` | `5` | 今日在办加承诺任务的软性上限 |
| `lookaheadHorizonDays` | `14` | 未来预览窗默认前瞻天数 |
| `inProgressAgingDays` | `7` | `InProgress` 超龄干预天数阈值 |
| `waitingAgingDays` | `7` | `Waiting` 超龄回顾天数阈值 |
| `somedayReviewDays` | `30` | `Someday` 任务定期复盘天数阈值 |
| `nudgeWindowStart` / `End` | `09:00` / `21:00` | 已移除免打扰时段，仅保留兼容性字段 |
| `defaultAlertLevel` | `Silent` | 快速捕获时的默认提醒级别 |
| `alertTickIntervalMs` | `15000` | 守护进程提醒心跳周期（测试可配置覆盖为 `1000`） |

本期明确不做如下事项。不做算法或 AI 全自动日历时间槽排程、甘特图与多资源关键路径调度；不做 Personal CRM，不维护独立联系人档案或聚会日历；禁止 AI 未经用户显式确认修改任务状态、硬截止日或删除数据；依决策 3B 一期不接外部手机强推送；一期暂不开发多端网络实时增量同步传输层。

#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import {
	addCalendarDays,
	createClockContext,
	DEFAULT_USER_SETTINGS,
	msToIsoUtc,
	parseIanaTimeZone,
	resolveLocalDateTimeInTz,
} from "@gtd/domain";
import { GtdAppService } from "../../../packages/app/dist/index.js";
import { openDatabase, withImmediateTransaction } from "../../../packages/storage/dist/index.js";

const SHANGHAI_TZ = unwrap(parseIanaTimeZone("Asia/Shanghai"), "tz:Asia/Shanghai");

const FIXED_AREAS = [
	{ id: "area-life", name: "生活", description: "日常生活、家庭与健康事务" },
	{ id: "area-work", name: "工作", description: "研发推进、团队协作与业务交付" },
	{ id: "area-study", name: "学习", description: "阅读沉淀、技术进阶与课程学习" },
	{ id: "area-other", name: "其他", description: "杂项待办与未分类事项" },
];

const CLEAR_TABLE_ORDER = [
	"alert_deliveries",
	"alert_states",
	"domain_events",
	"task_dependencies",
	"task_tags",
	"tasks",
	"recurrence_rules",
	"projects",
	"areas",
];

function resolveDefaultDbPath() {
	if (process.platform === "win32") {
		const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
		return path.join(localAppData, "gtd", "gtd.db");
	}
	const baseDir = process.env.XDG_DATA_HOME
		? path.join(process.env.XDG_DATA_HOME, "gtd")
		: path.join(os.homedir(), ".gtd");
	return path.join(baseDir, "gtd.db");
}

function parseCliArgs(argv) {
	let dbPath = null;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--db") {
			const next = argv[i + 1];
			if (!next || next.startsWith("--")) {
				throw new Error("Missing value for --db <path>");
			}
			dbPath = path.resolve(next);
			i += 1;
		} else if (arg.startsWith("--db=")) {
			const value = arg.slice("--db=".length).trim();
			if (value.length === 0) {
				throw new Error("Empty value for --db=<path>");
			}
			dbPath = path.resolve(value);
		} else if (arg === "--help" || arg === "-h") {
			console.log("Usage: node apps/web/scripts/seed-demo-data.mjs [--db <path>]");
			process.exit(0);
		} else {
			throw new Error(`Unknown CLI argument: ${arg}`);
		}
	}
	return { dbPath: dbPath ?? resolveDefaultDbPath() };
}

function unwrap(result, label) {
	if (!result || result.ok !== true) {
		const detail =
			result && "error" in result
				? `${result.error.code ?? "ERR"}: ${result.error.message ?? JSON.stringify(result.error)}`
				: JSON.stringify(result);
		throw new Error(`Demo seed failed at [${label}]: ${detail}`);
	}
	return result.value;
}

const SELF_REF_CONFLICT_TABLES = new Set(["tasks", "recurrence_rules", "projects", "areas"]);

function resetDatabase(db) {
	withImmediateTransaction(db, () => {
		db.prepare(
			`UPDATE user_settings
			 SET active_area_id = NULL,
			     vacation_mode = 0,
			     today_wip_cap = 5,
			     lookahead_horizon_days = 14,
			     in_progress_aging_days = 7,
			     waiting_aging_days = 7,
			     someday_review_days = 14,
			     nudge_window_start = ?,
			     nudge_window_end = ?,
			     default_alert_level = 'Silent',
			     alert_tick_interval_ms = ?
			 WHERE singleton_id = 1`,
		).run(
			DEFAULT_USER_SETTINGS.nudgeWindowStart,
			DEFAULT_USER_SETTINGS.nudgeWindowEnd,
			DEFAULT_USER_SETTINGS.alertTickIntervalMs,
		);
		for (const table of CLEAR_TABLE_ORDER) {
			if (SELF_REF_CONFLICT_TABLES.has(table)) {
				db.prepare(`DELETE FROM ${table} WHERE conflict_of IS NOT NULL`).run();
			}
			db.prepare(`DELETE FROM ${table}`).run();
		}
	});
}

function main() {
	const { dbPath } = parseCliArgs(process.argv.slice(2));
	const dbDir = path.dirname(dbPath);
	const lockPath = path.join(dbDir, "daemon.lock");
	if (fs.existsSync(lockPath)) {
		throw new Error(
			`Daemon lock detected at ${lockPath}. Stop the running GTD daemon before seeding.`,
		);
	}
	fs.mkdirSync(dbDir, { recursive: true });

	const db = openDatabase(dbPath);
	try {
		resetDatabase(db);

		const realNowMs = Date.now();
		const realClock = createClockContext(msToIsoUtc(realNowMs), SHANGHAI_TZ);
		const todayLocal = realClock.localDate;
		const dayOffset = (days) => addCalendarDays(todayLocal, days);

		let activeClock = realClock;
		const setClockDaysAgo = (days, timeHMS = "10:00:00") => {
			if (days <= 0) {
				activeClock = createClockContext(msToIsoUtc(Date.now()), SHANGHAI_TZ);
				return activeClock;
			}
			const targetDate = addCalendarDays(todayLocal, -days);
			const utc = resolveLocalDateTimeInTz(targetDate, timeHMS, SHANGHAI_TZ);
			activeClock = createClockContext(utc, SHANGHAI_TZ);
			return activeClock;
		};

		let idSeq = 1;
		const app = new GtdAppService({
			db,
			clockProvider: () => activeClock,
			idGenerator: () => `demo-${String(idSeq++).padStart(4, "0")}`,
		});

		const createActiveTask = ({
			daysAgo = 0,
			title,
			notes,
			areaId,
			projectId = null,
			priority = "P2",
			tags,
			estimatedMinutes,
			scheduled,
			committedForDate,
			hardDeadline,
			warningLeadDays,
			alertLevel = "Silent",
		}) => {
			setClockDaysAgo(daysAgo, "09:30:00");
			const { task } = unwrap(
				app.captureInboxTask({
					title,
					notes,
					areaId,
					projectId,
					priority,
					tags,
					estimatedMinutes,
					scheduled,
					committedForDate,
					hardDeadline,
					warningLeadDays,
					alertLevel,
				}),
				`capture:${title}`,
			);
			setClockDaysAgo(daysAgo, "10:15:00");
			const outcome = unwrap(
				app.triageTask({
					taskId: task.id,
					expectedVersion: task.version,
					targetStatus: "Active",
				}),
				`activate:${title}`,
			);
			return outcome.task;
		};

		const createWaitingTask = ({
			daysAgo = 0,
			title,
			notes,
			areaId,
			projectId = null,
			priority = "P2",
			waitingOn,
			followUpAt = null,
			alertLevel = "Silent",
		}) => {
			setClockDaysAgo(daysAgo, "09:40:00");
			const { task } = unwrap(
				app.captureInboxTask({
					title,
					notes,
					areaId,
					projectId,
					priority,
					alertLevel,
				}),
				`capture-wait:${title}`,
			);
			setClockDaysAgo(daysAgo, "10:20:00");
			const outcome = unwrap(
				app.triageTask({
					taskId: task.id,
					expectedVersion: task.version,
					targetStatus: "Waiting",
					waitingOn,
					followUpAt,
					alertLevel,
				}),
				`wait:${title}`,
			);
			return outcome.task;
		};

		// 1. Seed 4 fixed Areas
		setClockDaysAgo(20, "09:00:00");
		for (const area of FIXED_AREAS) {
			unwrap(app.createArea(area), `area:${area.id}`);
		}

		// 2. Active & Inactive Projects (created at natural historical timestamps)
		// 2a. Stalled Active project (0 open children, 1 Done milestone child)
		setClockDaysAgo(14, "09:00:00");
		const stalledProj = unwrap(
			app.createProject({
				title: "年度家庭相册整理",
				notes: "整理过去一年的手机与相机原片，挑选精修照片制作年度实体相册。",
				status: "Active",
				areaId: "area-life",
				alertLevel: "Silent",
			}),
			"project:stalled",
		).project;
		const stalledDoneChild = createActiveTask({
			daysAgo: 14,
			title: "完成全年家庭照片去重与云端备份",
			areaId: "area-life",
			projectId: stalledProj.id,
			priority: "P2",
			alertLevel: "Silent",
		});
		setClockDaysAgo(13, "16:00:00");
		unwrap(
			app.transitionTask({
				taskId: stalledDoneChild.id,
				expectedVersion: stalledDoneChild.version,
				targetStatus: "Done",
			}),
			"done:stalled-child",
		);

		// 2b. WaitingOnly project (waiting 11 days with child waiting tasks)
		setClockDaysAgo(11, "09:10:00");
		const waitingProj = unwrap(
			app.createProject({
				title: "海外商标注册申报",
				notes: "跟进欧盟与日本地区品牌商标检索、公证材料递交及官方回执审查。",
				status: "Active",
				areaId: "area-work",
				alertLevel: "Silent",
			}),
			"project:waiting-only",
		).project;
		createWaitingTask({
			daysAgo: 11,
			title: "等待海外律所反馈商标近似检索报告",
			areaId: "area-work",
			projectId: waitingProj.id,
			priority: "P1",
			waitingOn: "境外知产律所 · 陈顾问",
			alertLevel: "Silent",
		});
		createWaitingTask({
			daysAgo: 11,
			title: "等待商标局受理回执及官方缴费凭证",
			areaId: "area-work",
			projectId: waitingProj.id,
			priority: "P2",
			waitingOn: "知识产权代理团队",
			alertLevel: "Silent",
		});

		// 2c. Active Pool project aged 10 days ("智能家居自动化改造")
		setClockDaysAgo(10, "09:00:00");
		const smartHomeProj = unwrap(
			app.createProject({
				title: "智能家居自动化改造",
				notes: "完善客厅存在感应与玄关灯光延时规则，提升夜间起夜照明体验。",
				status: "Active",
				areaId: "area-life",
				alertLevel: "Silent",
			}),
			"project:smart-home",
		).project;
		createActiveTask({
			daysAgo: 10,
			title: "安装客厅人体存在传感器并校准灵敏度",
			areaId: "area-life",
			projectId: smartHomeProj.id,
			priority: "P2",
			estimatedMinutes: 40,
			alertLevel: "Silent",
		});
		createActiveTask({
			daysAgo: 10,
			title: "配置 HomeAssistant 夜间低亮度渐变联动",
			areaId: "area-life",
			projectId: smartHomeProj.id,
			priority: "P2",
			estimatedMinutes: 30,
			alertLevel: "Silent",
		});

		// 2d. Active Pool dated project with popup alert ("Q4 产品发布准备")
		setClockDaysAgo(2, "10:00:00");
		const q4LaunchProj = unwrap(
			app.createProject({
				title: "Q4 产品发布准备",
				notes: "统筹核心特性压测、线上灰度策略及客户发布公告物料审核。",
				status: "Active",
				areaId: "area-work",
				hardDeadline: { kind: "date", date: dayOffset(10), tz: "Asia/Shanghai" },
				warningLeadDays: 3,
				alertLevel: "Critical",
			}),
			"project:q4-launch",
		).project;
		createActiveTask({
			daysAgo: 2,
			title: "整理 Q4 上线检查清单与灰度回滚预案",
			areaId: "area-work",
			projectId: q4LaunchProj.id,
			priority: "P1",
			estimatedMinutes: 50,
			alertLevel: "Critical",
		});

		// 2e. OnHold project ("个人技术博客重构") with 2 child tasks
		setClockDaysAgo(6, "11:00:00");
		const blogProj = unwrap(
			app.createProject({
				title: "个人技术博客重构",
				notes: "迁移历史文章至新排版框架并优化代码高亮与全文检索速度。",
				status: "OnHold",
				areaId: "area-study",
				alertLevel: "Silent",
			}),
			"project:blog",
		).project;
		createActiveTask({
			daysAgo: 6,
			title: "对比 Astro 与 Hugo 静态站点构建性能",
			areaId: "area-study",
			projectId: blogProj.id,
			priority: "P2",
			alertLevel: "Silent",
		});
		createActiveTask({
			daysAgo: 6,
			title: "整理并迁移 2023-2025 技术归档文章图床",
			areaId: "area-study",
			projectId: blogProj.id,
			priority: "P3",
			alertLevel: "Silent",
		});

		// 2f. Completed project (for Browse Closed)
		setClockDaysAgo(15, "09:00:00");
		const springCleanupProj = unwrap(
			app.createProject({
				title: "春季全屋断舍离",
				notes: "清理衣柜、书房线缆及厨房过期调味品。",
				status: "Active",
				areaId: "area-life",
				alertLevel: "Silent",
			}),
			"project:completed",
		).project;
		const cleanupChild = createActiveTask({
			daysAgo: 15,
			title: "整理捐赠衣物并分类打包寄出",
			areaId: "area-life",
			projectId: springCleanupProj.id,
			priority: "P2",
			alertLevel: "Silent",
		});
		setClockDaysAgo(14, "18:00:00");
		unwrap(
			app.transitionProject({
				projectId: springCleanupProj.id,
				expectedVersion: springCleanupProj.version,
				targetStatus: "Completed",
				childDisposition: "complete_remaining",
			}),
			"complete:springCleanup",
		);
		void cleanupChild;

		// 3. Today View: 3 Committed + 3 Due Today + 3 Overdue
		// 3 Committed tasks (WIP 3/5)
		createActiveTask({
			daysAgo: 1,
			title: "整理周会架构评审纪要",
			notes: "梳理核心微服务拆分决策、边界接口约定及待跟进风险。",
			areaId: "area-work",
			priority: "P1",
			estimatedMinutes: 30,
			committedForDate: todayLocal,
			alertLevel: "Silent",
		});
		createActiveTask({
			daysAgo: 1,
			title: "更换厨房净水器滤芯与水压检查",
			areaId: "area-life",
			priority: "P2",
			estimatedMinutes: 25,
			committedForDate: todayLocal,
			alertLevel: "Silent",
		});
		createActiveTask({
			daysAgo: 2,
			title: "精读《数据密集型应用系统设计》第 7 章笔记",
			areaId: "area-study",
			priority: "P2",
			estimatedMinutes: 45,
			committedForDate: todayLocal,
			alertLevel: "Silent",
		});

		// 3 Due Today (Start Date, Hard Deadline, Waiting Follow-Up; mix view & popup alerts)
		const endOfTodayIso = resolveLocalDateTimeInTz(todayLocal, "23:59:58", SHANGHAI_TZ);
		const endOfTodayMs = Date.parse(endOfTodayIso);
		const dueTodayCandidateMs = Date.parse(
			resolveLocalDateTimeInTz(todayLocal, "23:30:00", SHANGHAI_TZ),
		);
		const dueTodayFollowUpMs =
			realNowMs < endOfTodayMs - 60_000
				? Math.min(endOfTodayMs, Math.max(realNowMs + 10 * 60_000, dueTodayCandidateMs))
				: endOfTodayMs;
		const dueTodayFollowUpUtc = msToIsoUtc(dueTodayFollowUpMs);

		createActiveTask({
			daysAgo: 3,
			title: "核对本月差旅报销发票并提交审批",
			areaId: "area-work",
			priority: "P1",
			tags: ["finance", "expense"],
			scheduled: todayLocal,
			alertLevel: "Nudge",
		});
		createActiveTask({
			daysAgo: 2,
			title: "确认下季度家庭商业保险续保方案",
			areaId: "area-life",
			priority: "P1",
			tags: ["insurance"],
			hardDeadline: { kind: "date", date: todayLocal, tz: "Asia/Shanghai" },
			warningLeadDays: 1,
			alertLevel: "Critical",
		});
		createWaitingTask({
			daysAgo: 3,
			title: "确认云厂商上月账单电子发票寄送状态",
			areaId: "area-other",
			priority: "P2",
			waitingOn: "财务对接人 · 林经理",
			followUpAt: dueTodayFollowUpUtc,
			alertLevel: "Critical",
		});

		// 3 Overdue items (Start Date, Hard Deadline, Waiting Follow-Up; mix view & popup alerts)
		createActiveTask({
			daysAgo: 5,
			title: "汇总上月云资源成本优化分析报告",
			areaId: "area-work",
			priority: "P2",
			scheduled: dayOffset(-2),
			alertLevel: "Nudge",
		});
		createActiveTask({
			daysAgo: 4,
			title: "提交年度个人所得税专项附加扣除复核",
			areaId: "area-life",
			priority: "P1",
			hardDeadline: { kind: "date", date: dayOffset(-1), tz: "Asia/Shanghai" },
			warningLeadDays: 2,
			alertLevel: "Critical",
		});
		createWaitingTask({
			daysAgo: 4,
			title: "催办客户采购合同用印回传",
			areaId: "area-work",
			priority: "P1",
			waitingOn: "法务部 · 陈律师",
			followUpAt: resolveLocalDateTimeInTz(dayOffset(-1), "14:00:00", SHANGHAI_TZ),
			alertLevel: "Nudge",
		});

		// 4. Recurrence Rules (2 active + 1 inactive + 1 soft-deleted in Trash)
		// Active rule 1: scheduled in 2 days (contributes 1 of 4 Lookahead tasks)
		setClockDaysAgo(3, "09:00:00");
		unwrap(
			app.createRecurrenceSeries({
				title: "每周团队技术分享周报梳理",
				notes: "整理本周各小组产出亮点与下周技术预研主题。",
				mode: "StrictCalendar",
				anchorField: "scheduled",
				anchorDate: dayOffset(2),
				every: 1,
				unit: "week",
				areaId: "area-work",
				priority: "P2",
				alertLevel: "Nudge",
			}),
			"recurrence:active-1",
		);

		// Active rule 2: bound to Q4 产品发布准备, scheduled +20d (outside 14d Lookahead horizon)
		setClockDaysAgo(2, "10:30:00");
		unwrap(
			app.createRecurrenceSeries({
				title: "Q4 预发布环境健康巡检清单",
				notes: "核对关键接口 P99 延迟、错误率与数据库连接池水位。",
				mode: "StrictCalendar",
				anchorField: "scheduled",
				anchorDate: dayOffset(20),
				every: 2,
				unit: "week",
				projectId: q4LaunchProj.id,
				areaId: "area-work",
				priority: "P1",
				alertLevel: "Critical",
			}),
			"recurrence:active-2",
		);

		// Inactive rule 1: drop its firstTask as the 1 Abandoned task in Browse Closed
		setClockDaysAgo(12, "09:00:00");
		const inactiveRuleRes = unwrap(
			app.createRecurrenceSeries({
				title: "旧版每周五桌面文件归档脚本检查",
				notes: "已由自动同步服务替代，暂停周期触发。",
				mode: "StrictCalendar",
				anchorField: "scheduled",
				anchorDate: dayOffset(12),
				every: 1,
				unit: "week",
				areaId: "area-other",
				priority: "P3",
				alertLevel: "Nudge",
			}),
			"recurrence:inactive",
		);
		unwrap(
			app.updateRecurrenceRule({
				ruleId: inactiveRuleRes.rule.id,
				expectedVersion: inactiveRuleRes.rule.version,
				active: false,
			}),
			"recurrence:deactivate",
		);
		unwrap(
			app.transitionTask({
				taskId: inactiveRuleRes.firstTask.id,
				expectedVersion: inactiveRuleRes.firstTask.version,
				targetStatus: "Dropped",
				dropReason: "superseded",
				seriesAction: "end_series",
			}),
			"recurrence:drop-first",
		);

		// Soft-deleted rule in Trash: soft-delete both rule and its firstTask (counts as 1 of 2 Trash tasks)
		setClockDaysAgo(8, "09:00:00");
		const trashRuleRes = unwrap(
			app.createRecurrenceSeries({
				title: "每周二晚垃圾分类提醒",
				notes: "确认小区可回收物清运时间并提前打包。",
				mode: "StrictCalendar",
				anchorField: "scheduled",
				anchorDate: dayOffset(8),
				every: 1,
				unit: "week",
				areaId: "area-life",
				priority: "P3",
				alertLevel: "Nudge",
			}),
			"recurrence:trash",
		);
		setClockDaysAgo(4, "12:00:00");
		unwrap(
			app.softDeleteRecurrenceRule({
				ruleId: trashRuleRes.rule.id,
				expectedVersion: trashRuleRes.rule.version,
			}),
			"recurrence:soft-delete",
		);
		unwrap(
			app.softDeleteTask({
				taskId: trashRuleRes.firstTask.id,
				expectedVersion: trashRuleRes.firstTask.version,
			}),
			"recurrence:soft-delete-first-task",
		);

		// 5. Remaining 3 Lookahead tasks (total 4 Lookahead tasks + Q4 产品发布准备 buffer)
		createActiveTask({
			daysAgo: 2,
			title: "制定下季度研发预算与人力需求草案",
			areaId: "area-work",
			priority: "P1",
			scheduled: dayOffset(4),
			alertLevel: "Nudge",
		});
		createActiveTask({
			daysAgo: 2,
			title: "完成架构师年度继续教育学时申报",
			areaId: "area-study",
			priority: "P1",
			hardDeadline: { kind: "date", date: dayOffset(6), tz: "Asia/Shanghai" },
			warningLeadDays: 3,
			alertLevel: "Critical",
		});
		createWaitingTask({
			daysAgo: 1,
			title: "跟进技术专利交底书检索反馈结果",
			areaId: "area-work",
			priority: "P2",
			waitingOn: "知产代理 · 王顾问",
			followUpAt: resolveLocalDateTimeInTz(dayOffset(5), "10:30:00", SHANGHAI_TZ),
			alertLevel: "Nudge",
		});

		// 6. Review Active Pool (7 standalone active tasks: 5 aged 9-16 days + 2 fresh)
		const activePoolSpecs = [
			{ daysAgo: 16, title: "整理老旧机械键盘轴体润滑配件", areaId: "area-life", priority: "P2" },
			{ daysAgo: 14, title: "梳理前端构建产物体积优化清单", areaId: "area-work", priority: "P1" },
			{ daysAgo: 12, title: "阅读 SQLite WAL 并发性能调优白皮书", areaId: "area-study", priority: "P2" },
			{ daysAgo: 10, title: "清洗卧室空调过滤网与出风口百叶", areaId: "area-life", priority: "P3" },
			{ daysAgo: 9, title: "补充团队新人本地开发环境一键脚本说明", areaId: "area-work", priority: "P2" },
			{ daysAgo: 2, title: "对比家用 NAS 硬盘冷备扩容方案", areaId: "area-life", priority: "P2" },
			{ daysAgo: 1, title: "归纳本季度技术债专项清理条目", areaId: "area-work", priority: "P1" },
		];
		for (const item of activePoolSpecs) {
			createActiveTask({
				...item,
				alertLevel: "Silent",
			});
		}

		// 7. Review Waiting Pool (6 standalone waiting tasks: 4 waiting 8-18 days + 2 fresh)
		const waitingPoolSpecs = [
			{
				daysAgo: 18,
				title: "等待物业修复地下车库照明感应开关",
				areaId: "area-life",
				waitingOn: "小区物业工程部",
				priority: "P3",
			},
			{
				daysAgo: 15,
				title: "等待供应商寄送新款人体工学椅试坐样品",
				areaId: "area-work",
				waitingOn: "行政采购 · 赵同事",
				priority: "P2",
			},
			{
				daysAgo: 11,
				title: "等待合作方确认开放平台联调沙箱账号",
				areaId: "area-work",
				waitingOn: "外部联调接口人",
				priority: "P1",
			},
			{
				daysAgo: 8,
				title: "等待图书馆预借技术专著到馆通知",
				areaId: "area-study",
				waitingOn: "市图书馆预约系统",
				priority: "P3",
			},
			{
				daysAgo: 3,
				title: "等待售后寄回备用笔记本电源适配器",
				areaId: "area-other",
				waitingOn: "官方售后中心",
				priority: "P2",
			},
			{
				daysAgo: 1,
				title: "等待设计团队更新新版宣传页切图素材",
				areaId: "area-work",
				waitingOn: "UI 设计组 · 孙设计师",
				priority: "P2",
			},
		];
		for (const item of waitingPoolSpecs) {
			createWaitingTask({
				...item,
				followUpAt: null,
				alertLevel: "Silent",
			});
		}

		// 8. Review Inactive Pool (3 Someday tasks)
		const somedaySpecs = [
			{ daysAgo: 16, title: "研究本地离线语音转写模型部署方案", areaId: "area-study", priority: "P3" },
			{ daysAgo: 10, title: "规划秋季川西自驾环线沿途住宿清单", areaId: "area-life", priority: "P3" },
			{ daysAgo: 4, title: "尝试自制低温慢煮鸡胸肉与减脂酱料", areaId: "area-life", priority: "P3" },
		];
		for (const item of somedaySpecs) {
			setClockDaysAgo(item.daysAgo, "14:00:00");
			const { task } = unwrap(
				app.captureInboxTask({
					title: item.title,
					areaId: item.areaId,
					priority: item.priority,
					alertLevel: "Silent",
				}),
				`capture-someday:${item.title}`,
			);
			unwrap(
				app.triageTask({
					taskId: task.id,
					expectedVersion: task.version,
					targetStatus: "Someday",
				}),
				`someday:${item.title}`,
			);
		}

		// 9. Create / Inbox (3 unprocessed Inbox tasks)
		setClockDaysAgo(0);
		const inboxSpecs = [
			{
				title: "评估下周客户演示环境的离线备份脚本",
				areaId: "area-work",
				priority: "P1",
				notes: "确认脚本支持增量校验及失败通知。",
			},
			{
				title: "预约本周末牙科年度洁牙与常规检查",
				areaId: "area-life",
				priority: "P2",
			},
			{
				title: "收集 Rust 异步运行时源码精读参考资料",
				areaId: "area-study",
				priority: "P2",
			},
		];
		for (const item of inboxSpecs) {
			unwrap(
				app.captureInboxTask({
					...item,
					alertLevel: "Silent",
				}),
				`inbox:${item.title}`,
			);
		}

		// 10. Trash: 1 more soft-deleted task + 1 soft-deleted project
		setClockDaysAgo(5, "11:00:00");
		const trashTask = unwrap(
			app.captureInboxTask({
				title: "废弃测试账号密码清理记录",
				areaId: "area-other",
				priority: "P3",
				alertLevel: "Silent",
			}),
			"trash:task-capture",
		).task;
		setClockDaysAgo(4, "11:00:00");
		unwrap(
			app.softDeleteTask({
				taskId: trashTask.id,
				expectedVersion: trashTask.version,
			}),
			"trash:task-delete",
		);

		setClockDaysAgo(7, "10:00:00");
		const trashProj = unwrap(
			app.createProject({
				title: "暑期露营装备采购清单",
				notes: "暂缓执行的户外露营计划，必要时可从回收站一键恢复。",
				status: "Active",
				areaId: "area-life",
				alertLevel: "Silent",
			}),
			"trash:proj-create",
		).project;
		setClockDaysAgo(3, "15:00:00");
		unwrap(
			app.softDeleteProject({
				projectId: trashProj.id,
				expectedVersion: trashProj.version,
				childDisposition: "detach",
				recurrenceDisposition: "detach",
			}),
			"trash:proj-delete",
		);

		// Switch clock back to real current time for summary readout
		setClockDaysAgo(0);
		const snapshot = app.getSnapshot();
		const todayWin = app.getTodayWindow();
		const lookaheadWin = app.getLookaheadWindow();
		const reviewWin = app.getReviewWindow();

		const counts = {
			areas: snapshot.areas.filter((a) => a.deletedAt === null).length,
			inbox: snapshot.tasks.filter(
				(t) => t.deletedAt === null && t.conflictOf === null && t.lifecycle.status === "Inbox",
			).length,
			todayCommitted: todayWin.items.length,
			todayDue: todayWin.scheduledDueItems.length,
			todayOverdue: todayWin.overdueTriageItems.length,
			lookaheadTasks:
				lookaheadWin.scheduledItems.length +
				lookaheadWin.hardDeadlineItems.length +
				lookaheadWin.waitingFollowUpItems.length,
			lookaheadProjectBuffers: lookaheadWin.projectBuffers.length,
			reviewStalledProjects: reviewWin.stalledProjects.length,
			reviewActivePoolTasks: reviewWin.activePoolTasks.length,
			reviewActivePoolProjects: reviewWin.activePoolProjects.length,
			reviewWaitingPoolTasks: reviewWin.waitingPoolTasks.length,
			reviewWaitingOnlyProjects: reviewWin.waitingOnlyProjects.length,
			reviewInactivePoolTasks: reviewWin.inactivePoolTasks.length,
			reviewInactivePoolProjects: reviewWin.inactivePoolProjects.length,
			closedDoneTasks: snapshot.tasks.filter(
				(t) => t.deletedAt === null && t.conflictOf === null && t.lifecycle.status === "Done",
			).length,
			closedAbandonedTasks: snapshot.tasks.filter(
				(t) =>
					t.deletedAt === null &&
					t.conflictOf === null &&
					(t.lifecycle.status === "Dropped" || t.lifecycle.status === "Skipped"),
			).length,
			closedCompletedProjects: snapshot.projects.filter(
				(p) => p.deletedAt === null && p.conflictOf === null && p.status === "Completed",
			).length,
			activeRecurrences: snapshot.recurrenceRules.filter(
				(r) => r.deletedAt === null && r.conflictOf === null && r.active,
			).length,
			inactiveRecurrences: snapshot.recurrenceRules.filter(
				(r) => r.deletedAt === null && r.conflictOf === null && !r.active,
			).length,
			trashTasks: snapshot.tasks.filter((t) => t.deletedAt !== null).length,
			trashProjects: snapshot.projects.filter((p) => p.deletedAt !== null).length,
			trashRecurrences: snapshot.recurrenceRules.filter((r) => r.deletedAt !== null).length,
		};

		console.log(JSON.stringify({ status: "SEEDED", dbPath, counts }));
	} finally {
		db.close();
	}
}

main();

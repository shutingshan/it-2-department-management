import dayjs from "dayjs";
import { v4 as uuid } from "uuid";
import { resolveStage } from "../mapping";
import { store } from "../store";
import { resolveGroupForModule } from "../moduleGroup";
import { Attachment, Ticket, TicketStatus, TICKET_STATUSES } from "../types";
import { ScrapedRow } from "./dangquyunScraper";

function emptyToNull(v: string | undefined): string | null {
  const t = (v ?? "").trim();
  return t === "" || t === "-" ? null : t;
}

// 认不出来的状态值一律落成"待处理"。新状态值要生效，必须先加进 TICKET_STATUSES，
// 否则会被静默吞掉——当曲云新增"新制"时就是这么丢的
function parseStatus(v: string | undefined): TicketStatus {
  const t = (v ?? "").trim() as TicketStatus;
  return (TICKET_STATUSES as readonly string[]).includes(t) ? t : "待处理";
}

function parseAttachments(v: string | undefined): Attachment[] {
  const t = emptyToNull(v);
  if (!t) return [];
  return t.split(/[、,，]/).map((name) => ({ name: name.trim(), url: "#" }));
}

// 多人字段的分隔符：当曲云里顿号/逗号/分号都出现过（比如受理人筛选项里就是用分号拼接的），
// 都当成分隔符处理；人名本身不含这些符号，多认几种不会误伤（如"王婷婷(IT)"这种带括号的也不受影响）
function parseNameList(v: string | undefined): string[] {
  const t = emptyToNull(v);
  if (!t) return [];
  return Array.from(new Set(t.split(/[、,，;；]/).map((s) => s.trim()).filter(Boolean)));
}

// 当曲云列表里关注人这一列的表头文字：实际页面上确认是"关注人"，
// "关注人员"作为不同视图/版本可能的另一种叫法一并兼容
const WATCHER_HEADERS = ["关注人", "关注人员"];

function parseWatcher(row: ScrapedRow, existing?: Ticket): string[] {
  const header = WATCHER_HEADERS.find((h) => h in row);
  // 抓到的这一行里压根没有这一列（当曲云列表视图没展示该列，或表头文字跟上面几种都对不上）：
  // 保持工单原有关注人不动。不能当成"当曲云上没有关注人"直接清空——那是把"没抓到"
  // 误当成"确实为空"，会把已有数据洗掉
  if (!header) return existing?.watcher ?? [];
  return parseNameList(row[header]);
}

/**
 * 把当曲云抓取到的一行（中文字段的自由文本）转换成系统内部的 Ticket。
 *
 * 几处当曲云字段跟系统字段不是严格一一对应，先按下面的假设处理，
 * 后续需要业务确认后再调整：
 * - 优先级：单独存成 priority 字段，不影响"紧急"（urgent 留给需求方等角色手动维护）
 * - 工时：预估/实际工时不从当曲云取，统一走 TAPD 同步口径，这里保留已有值（新建工单则为 0）
 * - 所属部门：当曲云给的是部门名称文本，不是系统内部预设的部门树 id，
 *   这里直接把部门名称原样存进 requesterDept，部门统计的下钻树形结构暂时对不上
 */
export function mapScrapedRowToTicket(row: ScrapedRow, existing?: Ticket): Ticket {
  const status = parseStatus(row["状态"]);
  const devStatus = existing?.devStatus ?? null; // 当曲云本身不带 TAPD 需求开发状态，沿用已有值，等 TAPD 同步再更新
  const iterations = existing?.iterations ?? [];
  const stage = resolveStage(status, devStatus, iterations);

  const tapdUrl = emptyToNull(row["关联TAPD"]);
  // 当曲云没有「开发人员」字段，开发人员只按 TAPD 同步逻辑赋值：
  // 抓取时保留已有值（新建工单留空），不能用当曲云数据覆盖 TAPD 的结果。
  // 当前处理人暂按「保留已有值、新建时兜底为受理人」处理，后续按新规则再调整
  const developer = existing?.developer ?? [];
  const handler = emptyToNull(row["受理人"]) ?? "";
  const currentHandler = existing?.currentHandler || handler;
  const expectedCompleteTime = emptyToNull(row["预计完成"]) ?? emptyToNull(row["期望完成"]);
  const actualCompleteTime = emptyToNull(row["实际完成"]);
  const submittedAt = emptyToNull(row["提交时间"]) ?? dayjs().format("YYYY-MM-DD");
  const module = row["需求模块"]?.trim() || row["功能模块"]?.trim() || "-";
  // 归属小组按「模块 → 小组」映射自动赋值；映射由管理员在「取数与显示范围」页维护
  const group = resolveGroupForModule(module, store.moduleGroupRules);

  return {
    id: existing?.id ?? uuid(),
    code: row["编号"]?.trim() ?? "",
    tapdUrl,
    category: row["分类"]?.trim() || "-",
    owningApp: row["归属应用"]?.trim() || "-",
    module,
    group,
    title: row["标题"]?.trim() || "",
    content: row["内容"]?.trim() || "",
    attachments: parseAttachments(row["附件"]),
    requester: row["发起人"]?.trim() || "",
    requesterPinyin: existing?.requesterPinyin ?? "",
    requesterDept: row["所属部门"]?.trim() || "",
    watcher: parseWatcher(row, existing),
    currentHandler,
    itHandler: handler,
    developer,
    stage,
    status,
    devStatus,
    devStatusHistory: existing?.devStatusHistory ?? [],
    urgent: existing?.urgent ?? "",
    remark: existing?.remark ?? "",
    priority: emptyToNull(row["优先级"]),
    isReturned: existing?.isReturned ?? false,
    monthlyPlan: existing?.monthlyPlan ?? [],
    // 发布计划同理：当曲云没有这一列，TAPD 同步过来的值在重新抓取当曲云时必须原样保留
    releasePlan: existing?.releasePlan ?? [],
    // 需方期望月度是系统内自行维护的字段，当曲云没有对应列，同步时必须保留原值
    expectedMonth: existing?.expectedMonth ?? null,
    iterations,
    expectedTriageTime: emptyToNull(row["预计梳理完成"]),
    // "实际梳理完成"跟"预计梳理完成"一样是列表里的列（而不需要打开详情页的考核信息 tab才能看到），
    // 直接从抓取行里取；如果实际列表里这一列的表头文字不是这个，就会一直取不到值，
    // 需要对照真实页面表头文字核实调整
    actualTriageTime: emptyToNull(row["实际梳理完成"]) ?? existing?.actualTriageTime ?? null,
    expectedCompleteTime,
    actualCompleteTime,
    estimatedHours: existing?.estimatedHours ?? 0,
    actualHours: existing?.actualHours ?? 0,
    submittedAt,
    closedAt: status === "关闭" ? actualCompleteTime : null,
    subTickets: existing?.subTickets ?? [],
    processingNotes: existing?.processingNotes ?? [
      {
        time: dayjs().format("YYYY-MM-DD HH:mm:ss"),
        actor: "系统同步",
        content: "从当曲云同步创建",
      },
    ],
    changeHistory: existing?.changeHistory ?? [],
    slaFlag: emptyToNull(row["SLA"]),
    tapdErrorNote: existing?.tapdErrorNote ?? null,
    dangquyunErrorNote: existing?.dangquyunErrorNote ?? null,
    // 缺陷跟进字段纯人工维护，同步时原样保留，新工单默认空
    hasTestCase: existing?.hasTestCase ?? null,
    testCaseSupplemented: existing?.testCaseSupplemented ?? null,
    hasAutomatedTest: existing?.hasAutomatedTest ?? null,
    automationPlanCompleteTime: existing?.automationPlanCompleteTime ?? null,
    completionStatus: existing?.completionStatus ?? "",
    spentHours: existing?.spentHours ?? null,
    // 人工维护字段，当曲云没有对应列，同步时必须保留原值
    triageHours: existing?.triageHours ?? null,
    devHours: existing?.devHours ?? null,
    testHours: existing?.testHours ?? null,
  };
}

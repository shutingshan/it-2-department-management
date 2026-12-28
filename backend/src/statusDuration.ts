import dayjs from "dayjs";
import type { StatusTransition, Ticket } from "./types";

// 测试之后关注的四段状态节点。顺序即流转方向
export const TEST_FLOW_MILESTONES = ["转测试", "待验收", "已验收", "已完成"] as const;

// 各段停留时长，单位小时（保留 1 位小数）；缺少任一节点记录时为 null
export interface StatusDurations {
  toPendingAcceptanceHours: number | null; // 转测试 → 待验收
  toAcceptedHours: number | null; // 待验收 → 已验收
  toCompletedHours: number | null; // 已验收 → 已完成
}

function hoursBetween(from: string, to: string): number | null {
  const a = dayjs(from);
  const b = dayjs(to);
  if (!a.isValid() || !b.isValid()) return null;
  const minutes = b.diff(a, "minute");
  if (minutes < 0) return null;
  return Number((minutes / 60).toFixed(1));
}

/**
 * 记录一次 TAPD状态（devStatus）变更。
 * 首次观察（history 为空）即使状态没变化也记一条作为起算点：
 * 否则当前正处于「转测试」的工单，之后流转到「待验收」时没有起点，时长永远算不出来。
 * 重复的同一状态不重复记；状态被清空（null）不记录
 */
export function recordDevStatusTransition(
  ticket: Pick<Ticket, "devStatusHistory">,
  status: string | null,
  time: string
): void {
  if (!status) return;
  const history = ticket.devStatusHistory ?? (ticket.devStatusHistory = []);
  const last = history[history.length - 1];
  if (last?.status === status) return;
  history.push({ status, time });
}

/**
 * 按流转记录计算三段停留时长：转测试→待验收、待验收→已验收、已验收→已完成。
 * 取每个节点第一次出现的时间；未记录到的节点返回 null
 */
export function computeStatusDurations(history: StatusTransition[] | undefined): StatusDurations {
  const list = history ?? [];
  const firstTime = (status: string): string | null =>
    list.find((h) => h.status === status)?.time ?? null;
  const tTest = firstTime("转测试");
  const tPending = firstTime("待验收");
  const tAccepted = firstTime("已验收");
  const tCompleted = firstTime("已完成");
  return {
    toPendingAcceptanceHours: tTest && tPending ? hoursBetween(tTest, tPending) : null,
    toAcceptedHours: tPending && tAccepted ? hoursBetween(tPending, tAccepted) : null,
    toCompletedHours: tAccepted && tCompleted ? hoursBetween(tAccepted, tCompleted) : null,
  };
}

// 向前端返回时附带的派生字段：工单本身 + 按流转记录算出的时长
export function withStatusDurations<T extends Pick<Ticket, "devStatusHistory">>(
  ticket: T
): T & { statusDurations: StatusDurations } {
  return { ...ticket, statusDurations: computeStatusDurations(ticket.devStatusHistory) };
}

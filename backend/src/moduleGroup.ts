import { ModuleGroupRule, Ticket } from "./types";

/**
 * 「归属小组」赋值规则：按工单的「需求模块」匹配管理员配置的模块→小组关系。
 *
 * 当曲云的模块值常见两种写法：
 *   - 纯模块名，如「印务管理」
 *   - 带归属应用前缀的路径，如「ERP-业务 / 出口明细单管理」
 * 配置里的模块名既可以写完整路径（按完整模块精确匹配），也可以只写末级模块名
 * （对路径取最后一段后匹配）。比较时忽略大小写、空白以及全角/半角斜杠差异。
 */

export const EMPTY_MODULE = "-";

/** 压缩成可比较的键：去空白、统一斜杠、转小写（也用于校验规则是否重复） */
export function moduleRuleKey(v: string): string {
  return v
    .trim()
    .replace(/[／]/g, "/")
    .replace(/[\s\u3000]/g, "")
    .toLowerCase();
}

/** 取模块路径的末级名称（「ERP-业务 / 出口明细单管理」→「出口明细单管理」） */
export function moduleTail(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  const idx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("／"));
  return (idx < 0 ? s : s.slice(idx + 1)).trim();
}

/** 工单模块是否有效（空值、占位符「-」视为未填模块，不参与归属小组匹配） */
export function hasModule(raw: string | null | undefined): boolean {
  const t = (raw ?? "").trim();
  return !!t && t !== EMPTY_MODULE;
}

/** 按配置规则解析模块对应的归属小组；未命中返回空字符串 */
export function resolveGroupForModule(
  module: string | null | undefined,
  rules: ModuleGroupRule[]
): string {
  if (!module || !hasModule(module) || rules.length === 0) return "";
  const full = moduleRuleKey(module);
  const tail = moduleRuleKey(moduleTail(module));

  // 完整路径规则优先于末级模块名规则：
  // 同一末级模块在不同应用下允许分别归属不同小组（如「A / 公共模块」与「B / 公共模块」）
  for (const rule of rules) {
    const key = moduleRuleKey(rule.module);
    if (key.includes("/") && key === full) return rule.group;
  }
  for (const rule of rules) {
    const key = moduleRuleKey(rule.module);
    if (!key || key.includes("/")) continue;
    if (key === full || key === tail) return rule.group;
  }
  return "";
}

/** 按当前规则重算全部工单的归属小组，返回发生变化的条数 */
export function applyModuleGroupsToTickets(
  tickets: Ticket[],
  rules: ModuleGroupRule[]
): number {
  let changed = 0;
  for (const t of tickets) {
    const next = resolveGroupForModule(t.module, rules);
    if ((t.group ?? "") !== next) {
      t.group = next;
      changed += 1;
    }
  }
  return changed;
}

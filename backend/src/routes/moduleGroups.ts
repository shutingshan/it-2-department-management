import { Router } from "express";
import { v4 as uuid } from "uuid";
import { store } from "../store";
import { ModuleGroupRule } from "../types";
import {
  applyModuleGroupsToTickets,
  hasModule,
  moduleRuleKey,
  moduleTail,
} from "../moduleGroup";

const router = Router();

function parsePayload(body: unknown): { module: string; group: string } {
  const { module, group } = (body ?? {}) as { module?: unknown; group?: unknown };
  return {
    module: String(module ?? "").trim(),
    group: String(group ?? "").trim(),
  };
}

router.get("/", (_req, res) => {
  res.json({ data: store.moduleGroupRules });
});

// 配置时下拉/自动补全的候选：
// - modules：已有工单里出现过的需求模块（原值 + 末级模块名），方便直接选择
// - groups：已经配置过的归属小组，方便复用同一批小组名称
router.get("/options", (_req, res) => {
  const modules = new Set<string>();
  for (const t of store.tickets) {
    const raw = (t.module ?? "").trim();
    if (!hasModule(raw)) continue;
    modules.add(raw);
    const tail = moduleTail(raw);
    if (hasModule(tail)) modules.add(tail);
  }
  const groups = new Set(store.moduleGroupRules.map((r) => r.group).filter(Boolean));
  res.json({
    data: {
      modules: Array.from(modules).sort((a, b) => a.localeCompare(b, "zh")),
      groups: Array.from(groups).sort((a, b) => a.localeCompare(b, "zh")),
    },
  });
});

router.post("/", (req, res) => {
  const { module, group } = parsePayload(req.body);
  if (!module) return res.status(400).json({ message: "请输入需求模块" });
  if (!group) return res.status(400).json({ message: "请输入归属小组" });
  if (store.moduleGroupRules.some((r) => moduleRuleKey(r.module) === moduleRuleKey(module))) {
    return res.status(400).json({ message: `模块「${module}」已配置归属小组，无需重复添加` });
  }
  const item: ModuleGroupRule = { id: uuid(), module, group };
  store.moduleGroupRules.push(item);
  const appliedCount = applyModuleGroupsToTickets(store.tickets, store.moduleGroupRules);
  store.save();
  res.json({ data: item, appliedCount });
});

router.patch("/:id", (req, res) => {
  const item = store.moduleGroupRules.find((r) => r.id === req.params.id);
  if (!item) return res.status(404).json({ message: "该配置项不存在，可能已被删除" });
  const { module, group } = parsePayload(req.body);
  if (!module) return res.status(400).json({ message: "请输入需求模块" });
  if (!group) return res.status(400).json({ message: "请输入归属小组" });
  if (
    store.moduleGroupRules.some(
      (r) => r.id !== item.id && moduleRuleKey(r.module) === moduleRuleKey(module)
    )
  ) {
    return res.status(400).json({ message: `模块「${module}」已配置归属小组` });
  }
  item.module = module;
  item.group = group;
  const appliedCount = applyModuleGroupsToTickets(store.tickets, store.moduleGroupRules);
  store.save();
  res.json({ data: item, appliedCount });
});

router.delete("/:id", (req, res) => {
  const idx = store.moduleGroupRules.findIndex((r) => r.id === req.params.id);
  if (idx === -1) return res.status(404).json({ message: "该配置项不存在，可能已被删除" });
  const [removed] = store.moduleGroupRules.splice(idx, 1);
  // 删掉规则后，原本命中该规则的工单归属小组会按剩余规则重算（不再命中则清空）
  const appliedCount = applyModuleGroupsToTickets(store.tickets, store.moduleGroupRules);
  store.save();
  res.json({ data: removed, appliedCount });
});

// 按当前映射重新给全部工单赋值。新增/编辑/删除规则时已自动执行，
// 这里保留一个显式入口，便于排查或手工触发
router.post("/reapply", (_req, res) => {
  const appliedCount = applyModuleGroupsToTickets(store.tickets, store.moduleGroupRules);
  store.save();
  res.json({ appliedCount });
});

export default router;

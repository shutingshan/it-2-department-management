import { useCallback, useEffect, useState } from "react";
import { Alert, AutoComplete, Button, Form, Modal, Popconfirm, Space, Table, Typography, message } from "antd";
import { PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import { api } from "../../api/client";
import type { ModuleGroupRule } from "../../api/types";

/**
 * 需求模块 → 归属小组 的映射配置。
 *
 * 工单的「归属小组」不是人工填的，而是获取/更新工单时按这里配置的映射自动赋值的：
 * 新增、修改、删除规则后，后端会立即按最新规则重算全部已有工单的归属小组。
 */
export default function ModuleGroupSection() {
  const [rules, setRules] = useState<ModuleGroupRule[]>([]);
  const [moduleOptions, setModuleOptions] = useState<string[]>([]);
  const [groupOptions, setGroupOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<ModuleGroupRule | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reapplying, setReapplying] = useState(false);
  const [form] = Form.useForm<{ module: string; group: string }>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [listRes, optionsRes] = await Promise.all([
        api.get("/module-groups"),
        api.get("/module-groups/options"),
      ]);
      setRules(listRes.data.data);
      setModuleOptions(optionsRes.data.data.modules ?? []);
      setGroupOptions(optionsRes.data.data.groups ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function openAdd() {
    setEditing(null);
    form.resetFields();
    setModalOpen(true);
  }

  function openEdit(rule: ModuleGroupRule) {
    setEditing(rule);
    form.setFieldsValue({ module: rule.module, group: rule.group });
    setModalOpen(true);
  }

  async function handleSubmit() {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const payload = { module: values.module.trim(), group: values.group.trim() };
      const res = editing
        ? await api.patch(`/module-groups/${editing.id}`, payload)
        : await api.post("/module-groups", payload);
      const applied = res.data.appliedCount ?? 0;
      message.success(`${editing ? "已更新" : "已新增"}，已重新套用 ${applied} 条工单`);
      setModalOpen(false);
      load();
    } catch (e: any) {
      message.error(e?.response?.data?.message ?? "提交失败，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(rule: ModuleGroupRule) {
    try {
      const res = await api.delete(`/module-groups/${rule.id}`);
      message.success(`已删除，已重新套用 ${res.data.appliedCount ?? 0} 条工单`);
      load();
    } catch (e: any) {
      message.error(e?.response?.data?.message ?? "删除失败，请稍后重试");
    }
  }

  async function handleReapply() {
    setReapplying(true);
    try {
      const res = await api.post("/module-groups/reapply");
      message.success(`已按当前规则重新套用，更新 ${res.data.appliedCount ?? 0} 条工单`);
      load();
    } catch (e: any) {
      message.error(e?.response?.data?.message ?? "重新套用失败，请稍后重试");
    } finally {
      setReapplying(false);
    }
  }

  return (
    <div className="scope-config-section">
      <div className="scope-config-section-header">
        <Typography.Text strong>模块归属小组</Typography.Text>
        <Space size={8}>
          <Button size="small" icon={<ReloadOutlined />} loading={reapplying} onClick={handleReapply}>
            重新套用
          </Button>
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openAdd}>
            新增映射
          </Button>
        </Space>
      </div>
      <Alert
        className="scope-config-hint"
        type={rules.length ? "info" : "warning"}
        showIcon
        message={
          rules.length
            ? "获取新工单 / 更新工单时，按工单的「需求模块」匹配下表，自动写入工单的「归属小组」字段。新增、修改、删除规则后会立即重新套用到全部已有工单。模块可写完整路径（如「ERP-业务 / 出口明细单管理」），也可只写末级模块名（如「出口明细单管理」）。"
            : "当前未配置，工单的「归属小组」为空。配置「需求模块 → 归属小组」的对应关系后，获取/更新工单时会自动按模块赋值。"
        }
      />
      <Table
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rules}
        pagination={false}
        locale={{ emptyText: "未配置" }}
        columns={[
          { title: "需求模块", dataIndex: "module" },
          {
            title: "归属小组",
            dataIndex: "group",
            width: 200,
            render: (group: string) => <Typography.Text strong>{group}</Typography.Text>,
          },
          {
            title: "操作",
            width: 140,
            render: (_: unknown, rule: ModuleGroupRule) => (
              <Space size={8}>
                <a onClick={() => openEdit(rule)}>编辑</a>
                <Popconfirm
                  title={`确认删除「${rule.module} → ${rule.group}」？`}
                  description="删除后，原本命中该规则的工单归属小组会被清空或按其他规则重算"
                  okText="确认删除"
                  okButtonProps={{ danger: true }}
                  cancelText="取消"
                  onConfirm={() => handleDelete(rule)}
                >
                  <a style={{ color: "#ff4d4f" }}>删除</a>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title={`${editing ? "编辑" : "新增"}模块归属小组映射`}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={handleSubmit}
        confirmLoading={submitting}
        okText="确定"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="module"
            label="需求模块"
            rules={[{ required: true, message: "请输入需求模块" }]}
            extra="可从已有工单的模块中选择，也可直接输入完整模块路径或末级模块名"
          >
            <AutoComplete
              allowClear
              placeholder="如：出口明细单管理 或 ERP-业务 / 出口明细单管理"
              filterOption={(input, option) => String(option?.value ?? "").includes(input)}
              options={moduleOptions.map((v) => ({ value: v }))}
            />
          </Form.Item>
          <Form.Item
            name="group"
            label="归属小组"
            rules={[{ required: true, message: "请输入归属小组" }]}
            extra="可从已配置的小组中选择，也可直接输入新的小组名称"
          >
            <AutoComplete
              allowClear
              placeholder="如：供应链小组"
              filterOption={(input, option) => String(option?.value ?? "").includes(input)}
              options={groupOptions.map((v) => ({ value: v }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

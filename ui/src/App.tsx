import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Card,
  Checkbox,
  Col,
  Drawer,
  Form,
  Input,
  Layout,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import { api } from "./api";

const { Header, Content } = Layout;
const { Title, Text } = Typography;

type Server = {
  id: string;
  name: string;
  ip: string;
  agent_url: string;
  status: string;
  created_at: string;
};

type Report = {
  id: string;
  server_id: string;
  created_at: string;
  payload: any;
};

type ReportAction = {
  id: string;
  report_id: string;
  type: string;
  target: string;
  risk: string;
  reason: string;
  raw: any;
};

type PromptTemplate = {
  id: string;
  name: string;
  scope: string;
  content: string;
  created_at: string;
  updated_at: string;
};

type ErrorLogItem = {
  ts: string;
  title: string;
  detail: string;
};

const BLOCK_OPTIONS = [
  { label: "System", value: "system" },
  { label: "Buffers/Bgwriter", value: "buffers_bgwriter" },
  { label: "WAL/Replication", value: "wal_replication" },
  { label: "Temp files", value: "temp_files" },
  { label: "Checkpoints", value: "checkpoints_bgwriter" },
  { label: "Sizes", value: "sizes" },
  { label: "Activity", value: "connections_activity" },
  { label: "Indexes/Tables/Statements", value: "indexes_tables_statements" },
];

function statusTag(status: string) {
  const s = (status || "unknown").toLowerCase();
  if (s === "ok") return <Tag color="green">ok</Tag>;
  if (s === "down") return <Tag color="red">down</Tag>;
  return <Tag>unknown</Tag>;
}

function riskTag(risk: string) {
  const r = (risk || "").toLowerCase();
  if (r === "high") return <Tag color="red">high</Tag>;
  if (r === "medium") return <Tag color="orange">medium</Tag>;
  return <Tag color="green">low</Tag>;
}

export default function App() {
  const [servers, setServers] = useState<Server[]>([]);
  const [loading, setLoading] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [addSaving, setAddSaving] = useState(false);
  const [addForm] = Form.useForm();

  const [addResult, setAddResult] = useState<
    | { state: "idle" }
    | { state: "working" }
    | { state: "success"; message: string }
    | { state: "error"; message: string; detail: string }
  >({ state: "idle" });

  // DB list per server
  const [dbOptions, setDbOptions] = useState<Record<string, string[]>>({});
  const [dbLoading, setDbLoading] = useState<Record<string, boolean>>({});

  // selections per server
  const [selectedDbs, setSelectedDbs] = useState<Record<string, string[]>>({});
  const [selectedBlocks, setSelectedBlocks] = useState<Record<string, string[]>>({});

  // collect loading per server
  const [collectLoading, setCollectLoading] = useState<Record<string, boolean>>({});

  // report drawer
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeReport, setActiveReport] = useState<Report | null>(null);
  const [actions, setActions] = useState<ReportAction[]>([]);
  const [actionsLoading, setActionsLoading] = useState(false);

  // prompts
  const [promptsOpen, setPromptsOpen] = useState(false);
  const [prompts, setPrompts] = useState<PromptTemplate[]>([]);
  const [promptEditOpen, setPromptEditOpen] = useState(false);
  const [promptEditSaving, setPromptEditSaving] = useState(false);
  const [promptForm] = Form.useForm();
  const [editingPrompt, setEditingPrompt] = useState<PromptTemplate | null>(null);

  const [selectedPromptId, setSelectedPromptId] = useState<Record<string, string | undefined>>({});
  const [customPromptText, setCustomPromptText] = useState<Record<string, string | undefined>>({});

  // error console
  const [errorOpen, setErrorOpen] = useState(false);
  const [errors, setErrors] = useState<ErrorLogItem[]>([]);

  function pushError(title: string, e: any) {
    const ts = new Date().toISOString();
    const status = e?.response?.status;
    const detail =
      e?.response?.data?.detail ||
      e?.response?.data?.message ||
      e?.message ||
      String(e);
    const full = status ? `HTTP ${status}: ${detail}` : detail;
    setErrors((prev) => [{ ts, title, detail: full }, ...prev]);
    setErrorOpen(true);
  }

  const defaultBlocks = useMemo(
    () => ["system", "connections_activity", "wal_replication"],
    []
  );

  async function loadServers() {
    setLoading(true);
    try {
      const res = await api.get<Server[]>("/api/servers");
      setServers(res.data);
    } catch (e: any) {
      pushError("Failed to load servers", e);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadServers();
  }, []);

  async function ensureDatabases(server: Server) {
    // if already loaded, skip
    if (dbOptions[server.id]?.length) return;

    setDbLoading((m) => ({ ...m, [server.id]: true }));
    try {
      const res = await api.get<{ databases: string[] }>(
        `/api/servers/${server.id}/databases`
      );
      const dbs = res.data.databases || [];
      setDbOptions((m) => ({ ...m, [server.id]: dbs }));

      // default selections
      setSelectedDbs((m) => ({ ...m, [server.id]: m[server.id] || ["all"] }));
      setSelectedBlocks((m) => ({
        ...m,
        [server.id]: m[server.id] || defaultBlocks,
      }));

      // success is quiet (avoid spamming banners)
    } catch (e: any) {
      pushError(`Failed to load DBs for ${server.name}`, e);
    } finally {
      setDbLoading((m) => ({ ...m, [server.id]: false }));
    }
  }

  async function loadActions(reportId: string) {
    setActionsLoading(true);
    try {
      const res = await api.get<ReportAction[]>(`/api/reports/${reportId}/actions`);
      setActions(res.data || []);
    } catch (e: any) {
      pushError("Load actions failed", e);
    } finally {
      setActionsLoading(false);
    }
  }

  async function collect(server: Server) {
    setCollectLoading((m) => ({ ...m, [server.id]: true }));
    try {
      const databases = selectedDbs[server.id] || ["all"];
      const blocks = selectedBlocks[server.id] || defaultBlocks;

      const prompt_id = selectedPromptId[server.id];
      const prompt_text = customPromptText[server.id];

      const res = await api.post<Report>(`/api/servers/${server.id}/collect`, {
        databases,
        blocks,
        prompt_id: prompt_id || undefined,
        prompt_text: prompt_text || undefined,
      });
      setActiveReport(res.data);
      setDrawerOpen(true);

      await loadActions(res.data.id);
    } catch (e: any) {
      pushError(`Collect failed for ${server.name}`, e);
    } finally {
      setCollectLoading((m) => ({ ...m, [server.id]: false }));
    }
  }

  function downloadReport(reportId: string) {
    window.open(`/api/reports/${reportId}/download`, "_blank");
  }

  async function createServerAndMaybeInstall(values: any) {
    setAddSaving(true);
    setAddResult({ state: "working" });
    try {
      // 1) create server record + persisted config
      const created = await api.post("/api/servers", {
        name: values.name,
        ip: values.ip,
        agent_url: values.agent_url || `http://${values.ip}:8010`,
        config: {
          pg_host: values.pg_host || "127.0.0.1",
          pg_port: Number(values.pg_port || 5432),
          pg_user: values.pg_user,
          pg_password: values.pg_password,
          pg_database: values.pg_database || "postgres",

          agent_port: Number(values.agent_port || 8010),
          max_statements: Number(values.max_statements || 50),

          llm_base_url: values.llm_base_url || "https://api.openai.com/v1",
          llm_model: values.llm_model || "gpt-4o-mini",
          llm_api_key: values.llm_api_key,
        },
      });

      const serverId = created.data.id as string;

      // 2) optional SSH install
      if (values.install_via_ssh) {
        const ssh_auth =
          values.ssh_auth_type === "password"
            ? { type: "password", password: values.ssh_password }
            : { type: "private_key", private_key: values.ssh_private_key };

        await api.post(`/api/servers/${serverId}/install-agent`, {
          ssh_user: values.ssh_user,
          ssh_port: Number(values.ssh_port || 22),
          ssh_auth,
        });

        setAddResult({ state: "success", message: "Agent installed" });
      } else {
        setAddResult({ state: "success", message: "Server added" });
      }
      await loadServers();
    } catch (e: any) {
      const detail = e?.response?.data?.detail || e?.message || String(e);
      setAddResult({ state: "error", message: "Create/install failed", detail });
      pushError("Create/install failed", e);
    } finally {
      setAddSaving(false);
    }
  }

  async function deleteServer(server: Server) {
    try {
      await api.delete(`/api/servers/${server.id}`);
      await loadServers();
    } catch (e: any) {
      pushError(`Delete failed for ${server.name}`, e);
    }
  }

  async function loadPrompts() {
    try {
      const res = await api.get<PromptTemplate[]>("/api/prompts");
      setPrompts(res.data || []);
    } catch (e: any) {
      pushError("Failed to load prompts", e);
    }
  }

  function openCreatePrompt() {
    setEditingPrompt(null);
    promptForm.resetFields();
    promptForm.setFieldsValue({ scope: "*" });
    setPromptEditOpen(true);
  }

  function openEditPrompt(p: PromptTemplate) {
    setEditingPrompt(p);
    promptForm.setFieldsValue({ name: p.name, scope: p.scope, content: p.content });
    setPromptEditOpen(true);
  }

  async function savePrompt(values: any) {
    setPromptEditSaving(true);
    try {
      if (editingPrompt) {
        await api.put(`/api/prompts/${editingPrompt.id}`, values);
      } else {
        await api.post(`/api/prompts`, values);
      }
      setPromptEditOpen(false);
      setEditingPrompt(null);
      await loadPrompts();
    } catch (e: any) {
      pushError("Failed to save prompt", e);
    } finally {
      setPromptEditSaving(false);
    }
  }

  async function deletePrompt(p: PromptTemplate) {
    try {
      await api.delete(`/api/prompts/${p.id}`);
      await loadPrompts();
    } catch (e: any) {
      pushError("Failed to delete prompt", e);
    }
  }

  const columns = [
    {
      title: "Server",
      key: "server",
      width: 280,
      render: (_: any, s: Server) => (
        <Space direction="vertical" size={0}>
          <Text strong>{s.name}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {s.ip} • {s.agent_url}
          </Text>
          <div>{statusTag(s.status)}</div>
        </Space>
      ),
    },
    {
      title: "Databases",
      key: "dbs",
      width: 280,
      render: (_: any, s: Server) => {
        const opts = dbOptions[s.id] || [];
        const value = selectedDbs[s.id] || ["all"];

        return (
          <Select
            mode="multiple"
            style={{ width: "100%" }}
            placeholder="Select databases"
            loading={!!dbLoading[s.id]}
            onDropdownVisibleChange={(open) => open && ensureDatabases(s)}
            value={value}
            onChange={(vals) => {
              const v = vals as string[];

              // "all" is exclusive
              if (v.includes("all") && v.length > 1) {
                setSelectedDbs((m) => ({ ...m, [s.id]: ["all"] }));
              } else if (v.length === 0) {
                setSelectedDbs((m) => ({ ...m, [s.id]: ["all"] }));
              } else {
                setSelectedDbs((m) => ({ ...m, [s.id]: v }));
              }
            }}
            options={[
              { label: "All databases", value: "all" },
              ...opts.map((d) => ({ label: d, value: d })),
            ]}
          />
        );
      },
    },
    {
      title: "Metrics blocks",
      key: "blocks",
      width: 420,
      render: (_: any, s: Server) => (
        <Checkbox.Group
          options={BLOCK_OPTIONS}
          value={selectedBlocks[s.id] || defaultBlocks}
          onChange={(vals) =>
            setSelectedBlocks((m) => ({ ...m, [s.id]: vals as string[] }))
          }
        />
      ),
    },
    {
      title: "Prompt",
      key: "prompt",
      width: 320,
      render: (_: any, s: Server) => (
        <Space direction="vertical" style={{ width: "100%" }}>
          <Select
            style={{ width: "100%" }}
            placeholder="Default prompt"
            value={selectedPromptId[s.id]}
            onDropdownVisibleChange={async (open) => {
              if (open && prompts.length === 0) await loadPrompts();
            }}
            onChange={(v) => {
              setSelectedPromptId((m) => ({ ...m, [s.id]: v }));
            }}
            allowClear
            options={prompts.map((p) => ({ label: `${p.name} (${p.scope})`, value: p.id }))}
          />
          <Input.TextArea
            rows={2}
            placeholder="One-off custom prompt (optional). If set, overrides template for this server run."
            value={customPromptText[s.id] || ""}
            onChange={(e) =>
              setCustomPromptText((m) => ({ ...m, [s.id]: e.target.value }))
            }
          />
        </Space>
      ),
    },
    {
      title: "Actions",
      key: "actions",
      width: 180,
      render: (_: any, s: Server) => (
        <Space direction="vertical">
          <Button
            type="primary"
            loading={!!collectLoading[s.id]}
            onClick={async () => {
              await ensureDatabases(s);
              await collect(s);
            }}
          >
            Collect
          </Button>
          <Button
            onClick={async () => {
              await ensureDatabases(s);
            }}
          >
            Test agent
          </Button>

          <Popconfirm
            title={`Delete ${s.name}?`}
            description="This will remove the server, config and all saved reports."
            okText="Delete"
            okButtonProps={{ danger: true }}
            cancelText="Cancel"
            onConfirm={() => deleteServer(s)}
          >
            <Button danger>Delete</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Header
        style={{
          background: "#001529",
          display: "flex",
          justifyContent: "space-between",
        }}
      >
        <Title style={{ color: "white", margin: 0 }} level={3}>
          pgAI
        </Title>

        <Space>
          <Button onClick={loadServers}>Refresh</Button>
          <Button
            onClick={async () => {
              await loadPrompts();
              setPromptsOpen(true);
            }}
          >
            Prompts
          </Button>
          <Button type="primary" onClick={() => setAddOpen(true)}>
            Add server
          </Button>
        </Space>
      </Header>

      <Content style={{ padding: 16 }}>
        <Row gutter={[16, 16]}>
          <Col span={24}>
            <Card title="Servers" bodyStyle={{ padding: 0 }}>
              <Table
                rowKey="id"
                loading={loading}
                dataSource={servers}
                columns={columns as any}
                pagination={{ pageSize: 10 }}
              />
            </Card>
          </Col>
        </Row>

        {/* Add server modal */}
        <Modal
          title="Add server"
          open={addOpen}
          closable
          maskClosable={false}
          onCancel={() => setAddOpen(false)}
          footer={
            addResult.state === "success" ? (
              <Space>
                <Button onClick={() => setAddOpen(false)}>Close</Button>
              </Space>
            ) : addResult.state === "error" ? (
              <Space>
                <Button
                  type="primary"
                  onClick={() => {
                    setAddResult({ state: "idle" });
                  }}
                >
                  Try again
                </Button>
                <Button onClick={() => setAddOpen(false)}>Close</Button>
              </Space>
            ) : (
              <Space>
                <Button onClick={() => setAddOpen(false)} disabled={addSaving}>
                  Cancel
                </Button>
                <Button type="primary" loading={addSaving} onClick={() => addForm.submit()}>
                  {addSaving ? "Working..." : "Save"}
                </Button>
              </Space>
            )
          }
        >
          {addResult.state === "success" ? (
            <Card size="small" style={{ marginBottom: 12 }}>
              <Text strong>{addResult.message}</Text>
            </Card>
          ) : addResult.state === "error" ? (
            <Card size="small" style={{ marginBottom: 12 }}>
              <Space direction="vertical" style={{ width: "100%" }}>
                <Text strong>{addResult.message}</Text>
                <Text type="secondary">{addResult.detail}</Text>
              </Space>
            </Card>
          ) : null}
          <Form
            form={addForm}
            layout="vertical"
            onFinish={createServerAndMaybeInstall}
            initialValues={{
              agent_url: "http://192.168.2.102:8010",
              install_via_ssh: false,
              ssh_port: 22,
              ssh_auth_type: "private_key",
              pg_host: "127.0.0.1",
              pg_port: 5432,
              pg_database: "postgres",
              agent_port: 8010,
              llm_base_url: "https://api.openai.com/v1",
              llm_model: "gpt-4o-mini",
              max_statements: 50,
            }}
          >
            <Form.Item name="name" label="Server name" rules={[{ required: true }]}>
              <Input placeholder="pg-01" />
            </Form.Item>

            <Form.Item name="ip" label="Server IP/Host" rules={[{ required: true }]}>
              <Input placeholder="192.168.2.102" />
            </Form.Item>

            <Form.Item name="agent_url" label="Agent URL">
              <Input placeholder="http://192.168.2.102:8010" />
            </Form.Item>

            <Form.Item name="install_via_ssh" valuePropName="checked">
              <Checkbox>Install agent via SSH</Checkbox>
            </Form.Item>

            {/* Conditional sections */}
            <Form.Item shouldUpdate noStyle>
              {({ getFieldValue }) => {
                const on = !!getFieldValue("install_via_ssh");
                if (!on) {
                  return (
                    <Text type="secondary">
                      MVP: если SSH install выключен — агент должен быть уже запущен на сервере.
                    </Text>
                  );
                }

                return (
                  <>
                    <Card size="small" title="SSH settings" style={{ marginTop: 12 }}>
                      <Form.Item name="ssh_user" label="SSH user" rules={[{ required: true }]}>
                        <Input placeholder="ubuntu" />
                      </Form.Item>

                      <Form.Item name="ssh_port" label="SSH port">
                        <Input />
                      </Form.Item>

                      <Form.Item
                        name="ssh_auth_type"
                        label="Auth type"
                        rules={[{ required: true }]}
                      >
                        <Select
                          options={[
                            { label: "Private key", value: "private_key" },
                            { label: "Password", value: "password" },
                          ]}
                        />
                      </Form.Item>

                      <Form.Item shouldUpdate noStyle>
                        {({ getFieldValue }) => {
                          const t = getFieldValue("ssh_auth_type");
                          if (t === "password") {
                            return (
                              <Form.Item
                                name="ssh_password"
                                label="SSH password"
                                rules={[{ required: true }]}
                              >
                                <Input.Password />
                              </Form.Item>
                            );
                          }
                          return (
                            <Form.Item
                              name="ssh_private_key"
                              label="SSH private key (PEM)"
                              rules={[{ required: true }]}
                            >
                              <Input.TextArea rows={6} placeholder="-----BEGIN ...-----" />
                            </Form.Item>
                          );
                        }}
                      </Form.Item>
                    </Card>

                    <Card size="small" title="Postgres settings" style={{ marginTop: 12 }}>
                      <Form.Item name="pg_host" label="PG host">
                        <Input />
                      </Form.Item>
                      <Form.Item name="pg_port" label="PG port">
                        <Input />
                      </Form.Item>
                      <Form.Item name="pg_database" label="PG database">
                        <Input />
                      </Form.Item>
                      <Form.Item name="pg_user" label="PG user" rules={[{ required: true }]}>
                        <Input />
                      </Form.Item>
                      <Form.Item
                        name="pg_password"
                        label="PG password"
                        rules={[{ required: true }]}
                      >
                        <Input.Password />
                      </Form.Item>
                    </Card>

                    <Card size="small" title="Agent & LLM settings" style={{ marginTop: 12 }}>
                      <Form.Item name="agent_port" label="Agent port">
                        <Input />
                      </Form.Item>
                      <Form.Item name="max_statements" label="MAX_STATEMENTS">
                        <Input />
                      </Form.Item>

                      <Form.Item name="llm_base_url" label="LLM base URL (OpenAI-compatible)">
                        <Input />
                      </Form.Item>
                      <Form.Item
                        name="llm_model"
                        label="LLM model"
                      >
                        <Input />
                      </Form.Item>
                      <Form.Item
                        name="llm_api_key"
                        label="LLM API key (stored encrypted; deployed to agent)"
                        rules={[{ required: true }]}
                      >
                        <Input.Password />
                      </Form.Item>
                    </Card>
                  </>
                );
              }}
            </Form.Item>
          </Form>
        </Modal>

        {/* Prompts drawer */}
        <Drawer
          title="Prompt templates"
          open={promptsOpen}
          onClose={() => setPromptsOpen(false)}
          width={900}
          extra={
            <Space>
              <Button onClick={loadPrompts}>Refresh</Button>
              <Button type="primary" onClick={openCreatePrompt}>
                New prompt
              </Button>
            </Space>
          }
        >
          <Table
            rowKey="id"
            dataSource={prompts}
            pagination={{ pageSize: 10 }}
            columns={[
              { title: "Name", dataIndex: "name", width: 220 },
              { title: "Scope", dataIndex: "scope", width: 140 },
              {
                title: "Content",
                dataIndex: "content",
                render: (v: string) => (
                  <pre style={{ margin: 0, whiteSpace: "pre-wrap", maxHeight: 180, overflow: "auto" }}>
                    {v}
                  </pre>
                ),
              },
              {
                title: "",
                width: 180,
                render: (_: any, p: PromptTemplate) => (
                  <Space>
                    <Button onClick={() => openEditPrompt(p)}>Edit</Button>
                    <Popconfirm
                      title="Delete prompt?"
                      okText="Delete"
                      okButtonProps={{ danger: true }}
                      cancelText="Cancel"
                      onConfirm={() => deletePrompt(p)}
                    >
                      <Button danger>Delete</Button>
                    </Popconfirm>
                  </Space>
                ),
              },
            ]}
          />
        </Drawer>

        {/* Prompt create/edit modal */}
        <Modal
          title={editingPrompt ? "Edit prompt" : "New prompt"}
          open={promptEditOpen}
          onCancel={() => setPromptEditOpen(false)}
          okText={promptEditSaving ? "Saving..." : "Save"}
          confirmLoading={promptEditSaving}
          onOk={() => promptForm.submit()}
          maskClosable={false}
        >
          <Form form={promptForm} layout="vertical" onFinish={savePrompt}>
            <Form.Item name="name" label="Name" rules={[{ required: true }]}>
              <Input />
            </Form.Item>
            <Form.Item name="scope" label="Scope ( * or block name )" rules={[{ required: true }]}>
              <Input />
            </Form.Item>
            <Form.Item name="content" label="Prompt template" rules={[{ required: true }]}>
              <Input.TextArea rows={10} placeholder="May include {block_name}" />
            </Form.Item>
          </Form>
        </Modal>

        {/* Error console */}
        <Drawer
          title={`Errors (${errors.length})`}
          placement="bottom"
          height={260}
          open={errorOpen}
          onClose={() => setErrorOpen(false)}
          extra={
            <Space>
              <Button onClick={() => setErrors([])} disabled={errors.length === 0}>
                Clear
              </Button>
            </Space>
          }
        >
          {errors.length === 0 ? (
            <Text type="secondary">No errors.</Text>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {errors.slice(0, 20).map((x, idx) => (
                <Card key={idx} size="small">
                  <Space direction="vertical" style={{ width: "100%" }}>
                    <Text strong>
                      {x.title} <Text type="secondary">• {x.ts}</Text>
                    </Text>
                    <pre style={{ margin: 0, whiteSpace: "pre-wrap" }}>{x.detail}</pre>
                  </Space>
                </Card>
              ))}
            </div>
          )}
        </Drawer>

        {/* Report drawer */}
        <Drawer
          title="Report"
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          width={920}
          extra={
            activeReport ? (
              <Space>
                <Button onClick={() => loadActions(activeReport.id)} loading={actionsLoading}>
                  Refresh actions
                </Button>
                <Button type="primary" onClick={() => downloadReport(activeReport.id)}>
                  Download JSON
                </Button>
              </Space>
            ) : null
          }
        >
          {!activeReport ? (
            <Text type="secondary">No report selected.</Text>
          ) : (
            <>
              <Card size="small" style={{ marginBottom: 12 }}>
                <Space direction="vertical" style={{ width: "100%" }}>
                  <Text>
                    <Text strong>Report ID:</Text> {activeReport.id}
                  </Text>
                  <Text>
                    <Text strong>Created:</Text> {activeReport.created_at}
                  </Text>
                  <Text>
                    <Text strong>Selected:</Text>{" "}
                    {JSON.stringify(activeReport.payload?.selected || {}, null, 0)}
                  </Text>
                </Space>
              </Card>

              <Card
                title={
                  <Space>
                    <span>Recommendations</span>
                    <Tag>{actions.length}</Tag>
                  </Space>
                }
                bodyStyle={{ padding: 0 }}
              >
                <Table
                  rowKey="id"
                  loading={actionsLoading}
                  dataSource={actions}
                  pagination={{ pageSize: 20 }}
                  columns={[
                    { title: "Type", dataIndex: "type", width: 180 },
                    { title: "Target", dataIndex: "target", width: 260 },
                    {
                      title: "Risk",
                      dataIndex: "risk",
                      width: 100,
                      render: (v: string) => riskTag(v),
                    },
                    { title: "Reason", dataIndex: "reason" },
                  ]}
                  expandable={{
                    expandedRowRender: (r) => (
                      <pre style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                        {JSON.stringify(r.raw, null, 2)}
                      </pre>
                    ),
                  }}
                />
              </Card>

              <Card title="Notes" style={{ marginTop: 12 }}>
                <pre style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                  {(activeReport.payload?.notes || []).join("\n")}
                </pre>
              </Card>
            </>
          )}
        </Drawer>
      </Content>
    </Layout>
  );
}

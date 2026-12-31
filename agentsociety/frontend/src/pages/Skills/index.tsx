import { useEffect, useState } from "react";
import {
    Button, Grid, message, Modal, Space, Switch, Tag, Popconfirm,
    Form, Input, Upload, Typography, Select, Flex, Table, Checkbox, type TableColumnsType,
} from "antd";
import { useTranslation } from "react-i18next";
import { fetchCustom } from "../../components/fetch";
import LanguageToggle from "../../components/LanguageToggle";
import {
    PlusOutlined, UploadOutlined, ReloadOutlined,
    DeleteOutlined, EyeOutlined, ScanOutlined, SearchOutlined, SettingOutlined, UpOutlined, DownOutlined,
} from "@ant-design/icons";

const { TextArea } = Input;
const { Text } = Typography;

interface SkillItem {
    name: string;
    description: string;
    source: string;
    enabled: boolean;
    path: string;
    has_skill_md: boolean;
    script: string;
    requires: string[];
    effects: string[];
    args_schema: Record<string, unknown>;
    trigger_examples: string[];
    shared: boolean;
    validation_status: string;
}

const SkillsPage = () => {
    const { t } = useTranslation();
    const screens = Grid.useBreakpoint();
    const compact = screens.xs;
    const mode = compact ? "phone" : screens.xl === false ? "tablet" : "wide";
    const [skills, setSkills] = useState<SkillItem[]>([]);
    const [loading, setLoading] = useState(false);
    const [createOpen, setCreateOpen] = useState(false);
    const [viewOpen, setViewOpen] = useState(false);
    const [columnsOpen, setColumnsOpen] = useState(false);
    const [viewContent, setViewContent] = useState("");
    const [viewSkillName, setViewSkillName] = useState("");
    const [createForm] = Form.useForm();

    const fetchSkills = async () => {
        setLoading(true);
        try {
            const res = await fetchCustom("/api/v1/agent-skills/list");
            const data = await res.json();
            if (data.success) {
                setSkills(data.skills);
            }
        } catch {
            message.error(t("skill.messages.operationFailed"));
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { fetchSkills(); }, []);

    const handleToggle = async (name: string, currentEnabled: boolean) => {
        const endpoint = currentEnabled ? "disable" : "enable";
        try {
            const res = await fetchCustom(`/api/v1/agent-skills/${endpoint}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name }),
            });
            const data = await res.json();
            if (data.success) {
                message.success(currentEnabled ? t("skill.messages.disableSuccess") : t("skill.messages.enableSuccess"));
                fetchSkills();
            } else {
                message.error(data.message || t("skill.messages.operationFailed"));
            }
        } catch {
            message.error(t("skill.messages.operationFailed"));
        }
    };

    const handleReload = async (name: string) => {
        try {
            const res = await fetchCustom("/api/v1/agent-skills/reload", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name }),
            });
            const data = await res.json();
            if (data.success) {
                message.success(t("skill.messages.reloadSuccess"));
                fetchSkills();
            } else {
                message.error(data.message || t("skill.messages.operationFailed"));
            }
        } catch {
            message.error(t("skill.messages.operationFailed"));
        }
    };

    const handleRemove = async (name: string) => {
        try {
            const res = await fetchCustom("/api/v1/agent-skills/remove", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name }),
            });
            const data = await res.json();
            if (data.success) {
                message.success(t("skill.messages.removeSuccess"));
                fetchSkills();
            } else {
                message.error(data.message || t("skill.messages.operationFailed"));
            }
        } catch {
            message.error(t("skill.messages.operationFailed"));
        }
    };

    const handleView = async (name: string) => {
        try {
            const res = await fetchCustom(`/api/v1/agent-skills/${encodeURIComponent(name)}/info`);
            const data = await res.json();
            if (data.success) {
                setViewSkillName(data.name);
                setViewContent(data.skill_md || "(empty)");
                setViewOpen(true);
            } else {
                message.error(t("skill.messages.operationFailed"));
            }
        } catch {
            message.error(t("skill.messages.operationFailed"));
        }
    };

    const handleScan = async () => {
        try {
            const res = await fetchCustom("/api/v1/agent-skills/scan", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({}),
            });
            const data = await res.json();
            if (data.success) {
                message.success(`${t("skill.messages.scanSuccess")} — ${data.message}`);
                fetchSkills();
            } else {
                message.error(data.message || t("skill.messages.operationFailed"));
            }
        } catch {
            message.error(t("skill.messages.operationFailed"));
        }
    };

    const handleCreate = async () => {
        try {
            const values = await createForm.validateFields();
            const payload = {
                name: values.name,
                description: values.description || "",
                requires: values.requires ? values.requires.split(",").map((s: string) => s.trim()).filter(Boolean) : [],
                script: values.script || "",
                effects: Array.isArray(values.effects) ? values.effects : [],
                shared: Boolean(values.shared),
                body: values.body || "",
                script_content: values.script_content || "",
            };
            const res = await fetchCustom("/api/v1/agent-skills/create", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            const data = await res.json();
            if (data.success) {
                message.success(t("skill.messages.createSuccess"));
                setCreateOpen(false);
                createForm.resetFields();
                fetchSkills();
            } else {
                message.error(data.message || t("skill.messages.operationFailed"));
            }
        } catch {
            message.error(t("skill.messages.operationFailed"));
        }
    };

    const handleUpload = async (file: File) => {
        const formData = new FormData();
        formData.append("file", file);
        try {
            const res = await fetchCustom("/api/v1/agent-skills/upload", {
                method: "POST",
                body: formData,
            });
            const data = await res.json();
            if (data.success) {
                message.success(`${t("skill.messages.uploadSuccess")} — ${data.name}`);
                fetchSkills();
            } else if (res.status === 409) {
                message.warning(t("skill.messages.duplicateFolder"));
            } else if (res.status === 400) {
                message.error(t("skill.messages.invalidArchive"));
            } else {
                message.error(data.message || t("skill.messages.operationFailed"));
            }
        } catch {
            message.error(t("skill.messages.operationFailed"));
        }
        return false;
    };

    const sourceLabel = (source: string) => {
        if (source === "builtin") return t("skill.source.builtin");
        if (source === "custom") return t("skill.source.custom");
        if (source.startsWith("env:")) return `${t("skill.source.env")}`;
        return source;
    };

    const sourceColor = (source: string) => {
        if (source === "builtin") return "blue";
        if (source === "custom") return "green";
        return "orange";
    };

    const validationColor = (status: string) => {
        if (status === "ready") return "green";
        if (status === "disabled") return "default";
        return "red";
    };

    const validationLabel = (status: string) => {
        if (status === "ready") return t("skill.validation.ready");
        if (status === "disabled") return t("skill.validation.disabled");
        if (!status) return t("skill.validation.unknown");
        return status;
    };

    const effectLabel = (effect: string) => {
        const translated = t(`skill.effects.${effect}`, { defaultValue: "" });
        return translated || effect;
    };

    const columns: TableColumnsType<SkillItem> = [
        {
            title: t("skill.columns.name"),
            dataIndex: "name",
            width: compact ? 106 : 164,
            ellipsis: !compact,
            render: (_, record) => (
                <Button type="link" size="small" style={{ paddingInline: 0, maxWidth: "100%", height: "auto" }}
                    onClick={() => handleView(record.name)}>
                    <Text strong ellipsis={!compact} title={record.name}
                        style={compact ? { whiteSpace: "normal", overflowWrap: "anywhere", textAlign: "start" } : undefined}>
                        {record.name}
                    </Text>
                </Button>
            ),
        },
        {
            key: "description",
            title: t("skill.columns.description"),
            dataIndex: "description",
            ellipsis: true,
        },
        {
            title: t("skill.columns.source"),
            dataIndex: "source",
            width: 100,
            render: (_, record) => (
                <Tag color={sourceColor(record.source)}>{sourceLabel(record.source)}</Tag>
            ),
            filters: [
                { text: t("skill.source.builtin"), value: "builtin" },
                { text: t("skill.source.custom"), value: "custom" },
                { text: t("skill.source.env"), value: "env:" },
            ],
            onFilter: (value, record) => record.source === value || record.source.startsWith(value as string),
        },
        {
            title: t("skill.columns.effects"),
            dataIndex: "effects",
            width: 152,
            render: (_, record) => (
                <Space size={[0, 4]} wrap>
                    {(record.effects || []).map((effect) => <Tag key={effect}>{effectLabel(effect)}</Tag>)}
                </Space>
            ),
        },
        {
            title: t("skill.columns.shared"),
            dataIndex: "shared",
            width: 116,
            render: (_, record) => (
                <Tag color={record.shared ? "cyan" : "default"}>
                    {record.shared ? t("skill.shared.common") : t("skill.shared.personal")}
                </Tag>
            ),
            filters: [
                { text: t("skill.shared.common"), value: true },
                { text: t("skill.shared.personal"), value: false },
            ],
            onFilter: (value, record) => record.shared === value,
        },
        {
            title: t("skill.columns.validation"),
            dataIndex: "validation_status",
            width: 90,
            render: (_, record) => (
                <Tag color={validationColor(record.validation_status)}>
                    {validationLabel(record.validation_status)}
                </Tag>
            ),
        },
        {
            title: t("skill.columns.script"),
            dataIndex: "script",
            width: 150,
            render: (_, record) => (
                record.script
                    ? <Tag color="purple" title={record.script}
                        style={{ maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", verticalAlign: "middle" }}>
                        {record.script}
                    </Tag>
                    : <Text type="secondary">{t("skill.type.promptOnly")}</Text>
            ),
        },
        {
            key: "enabled",
            title: t("skill.columns.enabled"),
            dataIndex: "enabled",
            width: screens.md ? 72 : 60,
            render: (_, record) => (
                <Switch
                    aria-label={`${record.name} ${t("skill.columns.enabled")}`}
                    checked={record.enabled}
                    size="small"
                    onChange={() => handleToggle(record.name, record.enabled)}
                />
            ),
        },
        {
            key: "actions",
            title: t("skill.columns.actions"),
            width: screens.md ? 198 : 116,
            render: (_, record) => (
                <Space size={4} wrap>
                    <Button type="link" size="small" icon={<EyeOutlined />}
                        title={t("skill.actions.view")}
                        aria-label={`${t("skill.actions.view")} ${record.name}`} onClick={() => handleView(record.name)}>
                        {screens.md && t("skill.actions.view")}
                    </Button>
                    <Button type="link" size="small" icon={<ReloadOutlined />}
                        title={t("skill.actions.reload")}
                        aria-label={`${t("skill.actions.reload")} ${record.name}`} onClick={() => handleReload(record.name)}>
                        {screens.md && t("skill.actions.reload")}
                    </Button>
                    {record.source === "custom" && (
                        <Popconfirm
                            title={t("skill.messages.removeConfirm", { name: record.name })}
                            onConfirm={() => handleRemove(record.name)}
                        >
                            <Button type="text" size="small" danger icon={<DeleteOutlined />}
                                aria-label={`${t("skill.actions.remove")} ${record.name}`} title={t("skill.actions.remove")} />
                        </Popconfirm>
                    )}
                </Space>
            ),
        },
    ];

    type Layout = { index: number; hidden?: boolean; fixed?: "left" | "right" };
    // Keep a separate column selection for each layout when the viewport changes.
    const defaults = (view: typeof mode): Layout[] => columns.map(({ key }, index) => {
        if (index === 0) return { index, fixed: "left" };
        const control = key === "enabled" || key === "actions";
        if (view === "wide") return { index, fixed: control ? "right" : undefined };
        return { index, hidden: !control && !(view === "tablet" && key === "description") };
    });
    const layouts = {
        phone: useState(() => defaults("phone")),
        tablet: useState(() => defaults("tablet")),
        wide: useState(() => defaults("wide")),
    };
    const [layout, setLayout] = layouts[mode];
    const [size, setSize] = useState<"small" | "middle" | "large">("middle");
    const [query, setQuery] = useState("");
    const term = query.trim().toLowerCase();
    const matches = term ? skills.filter(skill =>
        [skill.name, skill.description, skill.script, ...(skill.effects || []), ...(skill.effects || []).map(effectLabel)]
            .some(value => value?.toLowerCase().includes(term))
    ) : skills;
    const changeColumn = (index: number, patch: Partial<Layout>) => setLayout(current =>
        current.map(item => item.index === index ? { ...item, ...patch } : item)
    );
    const moveColumn = (from: number, to: number) => setLayout(current => {
        if (!Number.isInteger(from) || from === to || from < 0 || to < 0 || from >= current.length || to >= current.length) return current;
        const next = current.slice();
        next.splice(to, 0, ...next.splice(from, 1));
        return next;
    });
    const rank = (item: Layout) => item.fixed === "left" ? -1 : item.fixed === "right" ? 1 : 0;
    const visible = layout.filter(item => !item.hidden).sort((a, b) => rank(a) - rank(b));
    const tableWidth = visible.reduce((width, { index }) => width + Number(columns[index].width ?? 120), 0);
    const settings = (
        <Flex vertical gap={6}>
            {layout.map(({ index, hidden, fixed }, position) => {
                const title = String(columns[index].title);
                return (
                    <Flex key={index} align="center" gap={4} draggable
                        onDragStart={e => e.dataTransfer.setData("application/x-god-column", String(position))}
                        onDragOver={e => e.preventDefault()}
                        onDrop={e => {
                            e.preventDefault();
                            const from = e.dataTransfer.getData("application/x-god-column");
                            if (from) moveColumn(Number(from), position);
                        }}>
                        <Checkbox checked={!hidden} disabled={!hidden && visible.length === 1}
                            onChange={e => changeColumn(index, { hidden: !e.target.checked })}
                            style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{title}</Checkbox>
                        <Select<"left" | "none" | "right"> size="small" value={fixed || "none"} style={{ width: 116, flexShrink: 0 }}
                            aria-label={t("skill.table.pin", { title })}
                            options={(["left", "none", "right"] as const).map(value => ({ value, label: t(`skill.table.${value}`) }))}
                            onChange={value => changeColumn(index, { fixed: value === "none" ? undefined : value })} />
                        <Button type="text" size="small" icon={<UpOutlined />} disabled={!position}
                            aria-label={t("skill.table.up", { title })} onClick={() => moveColumn(position, position - 1)} />
                        <Button type="text" size="small" icon={<DownOutlined />} disabled={position === layout.length - 1}
                            aria-label={t("skill.table.down", { title })} onClick={() => moveColumn(position, position + 1)} />
                    </Flex>
                );
            })}
            <Button size="small" onClick={() => setLayout(defaults(mode))}>{t("skill.table.reset")}</Button>
        </Flex>
    );

    const toolbar = (rows: readonly SkillItem[]) => (
        <Flex justify="space-between" align="center" wrap gap={12}>
            <Space>
                <Typography.Title level={3} style={{ margin: 0 }}>{t("skill.title")}</Typography.Title>
                <Tag aria-live="polite">{rows.length} / {skills.length}</Tag>
            </Space>
            <Space wrap>
                <Input allowClear prefix={<SearchOutlined />} value={query} onChange={e => setQuery(e.target.value)}
                    placeholder={t("skill.table.search")} aria-label={t("skill.table.search")} />
                <LanguageToggle showLabel={!compact} />
                <Button icon={<ScanOutlined />} onClick={handleScan}>
                    {t("skill.actions.scan")}
                </Button>
                <Upload
                    accept=".zip"
                    showUploadList={false}
                    beforeUpload={(file) => { handleUpload(file); return false; }}
                >
                    <Button icon={<UploadOutlined />}>{t("skill.actions.upload")}</Button>
                </Upload>
                <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
                    {t("skill.actions.create")}
                </Button>
                <Button aria-label={t("skill.table.refresh")} title={t("skill.table.refresh")}
                    loading={loading} icon={<ReloadOutlined />} onClick={fetchSkills} />
                <Select aria-label={t("skill.table.density")} value={size} onChange={setSize} style={{ width: 114 }}
                    options={["large", "middle", "small"].map(value => ({ value, label: t(`skill.table.${value}`) }))} />
                <Button aria-label={t("skill.table.columns")} title={t("skill.table.columns")} icon={<SettingOutlined />}
                    aria-haspopup="dialog" onClick={() => setColumnsOpen(true)} />
            </Space>
        </Flex>
    );

    return (
        <div style={{ padding: 16 }}>
            <Table<SkillItem>
                title={toolbar}
                rowKey="name"
                size={size}
                columns={visible.map(({ index, fixed }) => ({ ...columns[index], key: columns[index].key ?? index, fixed }))}
                dataSource={matches}
                loading={loading}
                pagination={false}
                scroll={{ x: tableWidth }}
            />

            <Modal
                title={t("skill.table.columns")}
                open={columnsOpen}
                onCancel={() => setColumnsOpen(false)}
                footer={null}
                centered
                width="min(420px, 94vw)"
                styles={{ content: { padding: 14 }, body: { maxHeight: "calc(100dvh - 110px)", overflow: "auto" } }}
            >
                {settings}
            </Modal>

            {/* Create Modal */}
            <Modal
                title={t("skill.create.title")}
                open={createOpen}
                onCancel={() => setCreateOpen(false)}
                onOk={handleCreate}
                width={720}
                destroyOnHidden
            >
                <Form form={createForm} layout="vertical" preserve={false}>
                    <Form.Item
                        name="name"
                        label={t("skill.create.name")}
                        rules={[{ required: true, message: t("skill.create.nameRequired") }]}
                    >
                        <Input placeholder={t("skill.create.namePlaceholder")} />
                    </Form.Item>
                    <Form.Item name="description" label={t("skill.create.description")}>
                        <Input placeholder={t("skill.create.descriptionPlaceholder")} />
                    </Form.Item>
                    <Form.Item name="requires" label={t("skill.create.requires")}>
                        <Input placeholder={t("skill.create.requiresPlaceholder")} />
                    </Form.Item>
                    <Form.Item name="effects" label={t("skill.create.effects")} initialValue={["set_state", "remember"]}>
                        <Select
                            mode="tags"
                            placeholder={t("skill.create.effectsPlaceholder")}
                            options={[
                                { value: "move", label: effectLabel("move") },
                                { value: "interact", label: effectLabel("interact") },
                                { value: "set_state", label: effectLabel("set_state") },
                                { value: "direct_message", label: effectLabel("direct_message") },
                                { value: "group_message", label: effectLabel("group_message") },
                                { value: "remember", label: effectLabel("remember") },
                            ]}
                        />
                    </Form.Item>
                    <Form.Item name="shared" label={t("skill.create.shared")} valuePropName="checked" initialValue={false}>
                        <Switch />
                    </Form.Item>
                    <Form.Item name="script" label={t("skill.create.script")}>
                        <Input placeholder={t("skill.create.scriptPlaceholder")} />
                    </Form.Item>
                    <Form.Item name="body" label={t("skill.create.body")}>
                        <TextArea rows={8} placeholder={t("skill.create.bodyPlaceholder")} />
                    </Form.Item>
                    <Form.Item
                        noStyle
                        shouldUpdate={(prev, cur) => prev.script !== cur.script}
                    >
                        {({ getFieldValue }) =>
                            getFieldValue("script") ? (
                                <Form.Item name="script_content" label={t("skill.create.scriptContent")}>
                                    <TextArea rows={10} placeholder={t("skill.create.scriptContentPlaceholder")} style={{ fontFamily: "monospace" }} />
                                </Form.Item>
                            ) : null
                        }
                    </Form.Item>
                </Form>
            </Modal>

            {/* View Modal */}
            <Modal
                title={`${t("skill.view.title")} — ${viewSkillName}`}
                open={viewOpen}
                onCancel={() => setViewOpen(false)}
                footer={null}
                width={720}
            >
                <pre style={{
                    background: "#f5f5f5",
                    padding: 16,
                    borderRadius: 8,
                    maxHeight: 500,
                    overflow: "auto",
                    fontSize: 13,
                    lineHeight: 1.6,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                }}>
                    {viewContent}
                </pre>
            </Modal>
        </div>
    );
};

export default SkillsPage;

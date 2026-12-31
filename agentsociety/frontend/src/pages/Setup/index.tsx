import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Alert,
    Button,
    Card,
    Checkbox,
    Col,
    Form,
    Grid,
    Input,
    InputNumber,
    Modal,
    Popconfirm,
    Row,
    Select,
    Space,
    Spin,
    Steps,
    Table,
    Tabs,
    Tag,
    Tooltip,
    Typography,
    message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
    ApiOutlined,
    ExportOutlined,
    CompassOutlined,
    DeleteOutlined,
    EditOutlined,
    ExperimentOutlined,
    ImportOutlined,
    PlayCircleOutlined,
    QuestionCircleOutlined,
    LockOutlined,
    ReloadOutlined,
    RightOutlined,
    SaveOutlined,
    ThunderboltOutlined,
    UserAddOutlined,
} from '@ant-design/icons';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { fetchCustom } from '../../components/fetch';
import LanguageToggle from '../../components/LanguageToggle';
import PackageImportModal from '../../components/PackageImportModal';
import type { PackageInstallResult } from '../../components/packageImport';
import {
    localizeMapDisplayName,
    localizeMapLocationName,
    type LocalizedFields,
} from '../../utils/runtimeLocalization';
import type { AgentEditorSaveMeta } from '../AgentBuilder/AgentEditorModal';
import {
    jsonStringify,
    parseJsonObject,
    type AgentFormValues,
    type AgentRecord,
} from '../AgentBuilder/agentEditor';
import LaunchNotice from './LaunchNotice';
import { pendingLaunch, type LaunchResult, type PendingLaunch } from './launchProgress';
import './style.css';

const AgentEditorModal = React.lazy(() => import('../AgentBuilder/AgentEditorModal')
    .then(module => ({ default: module.AgentEditorModal })));

const { Text, Title, Paragraph } = Typography;

const DEFAULT_COMMON_SKILL_IDS = [
    'routine.daily',
    'social.reply',
    'memory.record',
    'map.navigate',
    'safety.respond',
];

const DEFAULT_PERSONAL_SKILL_IDS = [
    'community.coordinate',
    'conflict.mediate',
    'first_aid.basic',
    'notice.write',
    'messaging.group',
];

type RedactedValue = {
    configured: boolean;
    value: string;
};

type MapLocation = {
    id: string;
    name: string;
    aliases?: string[];
    localized?: LocalizedFields;
    interaction_ids?: string[];
};

type MapValidationStatus = {
    ok: boolean;
    errors: string[];
    warnings: string[];
};

type MapPackageSummary = {
    map_id: string;
    display_name: string;
    localized?: LocalizedFields;
    manifest_config_path: string;
    location_count: number;
    interaction_count: number;
    character_count: number;
    locations: MapLocation[];
    validation_status: MapValidationStatus;
};

type SetupStatus = {
    workspace_path: string;
    env_file: string;
    model_config: Record<string, RedactedValue>;
    codex_status?: CodexStatus | null;
    current_experiment?: {
        label?: string;
        hypothesis_id?: string;
        experiment_id?: string;
        workspace_path?: string;
    } | null;
    can_resume_current?: boolean;
    setup_mode?: boolean;
    launcher_platform?: 'windows' | 'posix';
    default_experiment?: {
        key?: string;
        label?: string;
        description?: string;
        map_id?: string;
        hypothesis_id?: string;
        experiment_id?: string;
        workspace_path?: string;
        config_exists?: boolean;
    };
    default_experiments?: Array<{
        key: string;
        label: string;
        description?: string;
        localized?: Record<string, { label?: string; description?: string }>;
        map_id: string;
        hypothesis_id: string;
        experiment_id: string;
        workspace_path: string;
        config_exists: boolean;
        agent_count?: number | null;
        replay_db_exists?: boolean;
        public_slug?: string;
        image?: string;
        tags?: string[];
        agent_pack?: string;
        replay_slug?: string;
    }>;
    needs_setup: boolean;
    selected_map_id: string;
    maps: MapPackageSummary[];
    map_locations: MapLocation[];
};

type DraftPayload = {
    experiment_context: Record<string, any>;
    init_config: {
        env_modules: Array<{ module_type: string; kwargs: Record<string, any> }>;
        agents: AgentRecord[];
        codegen_router?: Record<string, any>;
    };
    steps: Record<string, any>;
    readme: string;
    warnings: string[];
};

type CompleteRoleVisualsResponse = {
    draft: DraftPayload;
    results: Array<{ agent_id: number; name: string; status: string; filename?: string; error?: string }>;
    completed_count: number;
    failed_count: number;
};

type BuiltInExperiment = NonNullable<SetupStatus['default_experiments']>[number];

type LatestDraftPayload = {
    generated_at?: string;
    basics?: Partial<BasicsForm>;
    draft?: DraftPayload | null;
};

type CodexStatus = 'ready' | 'logged_out' | 'missing' | 'unavailable';
type ConnectionResult = { model: string; codex: string | null };

type ModelForm = {
    GOD_LLM_API_KEY?: string;
    GOD_LLM_API_BASE?: string;
    GOD_LLM_MODEL?: string;
    GOD_EMBEDDING_API_KEY?: string;
    GOD_EMBEDDING_API_BASE?: string;
    GOD_EMBEDDING_MODEL?: string;
    GOD_BACKEND_HOST?: string;
    GOD_BACKEND_PORT?: string;
    GOD_FRONTEND_PORT?: string;
    GOD_AGENT_BACKEND?: string;
};

type BasicsForm = {
    title: string;
    background: string;
    agent_count: number;
    map_id: string;
    language: string;
    start_t: string;
    num_steps: number;
    tick: number;
    movement_tiles_per_second: number;
    movement_min_steps_per_trip: number;
};

const fetchJson = async <T,>(url: string, options?: RequestInit): Promise<T> => {
    const response = await fetchCustom(url, options);
    if (!response.ok) {
        throw new Error(await response.text());
    }
    return response.json();
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const agentName = (agent: AgentRecord) => (
    String(agent.kwargs?.name || agent.kwargs?.profile?.name || `Agent ${agent.agent_id}`)
);

const agentCharacterSprite = (agent: AgentRecord) => (
    String(agent.kwargs?.profile?.appearance?.character_sprite || '')
);

const roleImageCount = (agents: AgentRecord[]) => (
    agents.filter((agent) => agentCharacterSprite(agent)).length
);

const help = (text: string) => (
    <Tooltip title={text} trigger={['hover', 'focus', 'click']}>
        <QuestionCircleOutlined tabIndex={0} aria-label={text} className="setup-help-icon" />
    </Tooltip>
);

const hasHan = (value: string) => /[\u4e00-\u9fff]/.test(value);

const formLabel = (label: string, tooltip: string) => (
    <Space size={6}>
        <span>{label}</span>
        {help(tooltip)}
    </Space>
);

const getEnvModule = (draft: DraftPayload) => draft.init_config.env_modules[0];

const cloneDraft = (draft: DraftPayload): DraftPayload => JSON.parse(JSON.stringify(draft));

// A restored draft can contain JSON that parses but isn't an object.
const readDraftField = (text: string, field: 'experiment_context' | 'steps') => {
    try {
        return { value: parseJsonObject(text, field), error: null };
    } catch (error) {
        return { value: null, error: errorText(error) };
    }
};

const withDraftContext = (draft: DraftPayload, context: DraftPayload['experiment_context']) => {
    const next = cloneDraft(draft);
    next.experiment_context = context;
    for (const agent of next.init_config.agents) {
        agent.kwargs = {
            ...agent.kwargs,
            experiment_context: context,
            profile: { ...agent.kwargs?.profile, scenario: String(context.background || '') },
        };
    }
    return next;
};

// Bundle only the project's own preview images. A frontend-only checkout can omit the site.
const siteArt = import.meta.glob<string>([
    '../../../../../docs/site/assets/logo_no_bg.png',
    '../../../../../docs/site/assets/screenshots/map-{the-ville,pku}.png',
], { eager: true, import: 'default', query: '?url' });

const artwork = (path?: string) => path ? siteArt[`../../../../../docs/site/${path}`] : undefined;
const logo = artwork('assets/logo_no_bg.png');
const townPreview = artwork('assets/screenshots/map-the-ville.png');

const BASICS_STORAGE_KEY = 'god.setup.basics';

const defaultBasicsZh: BasicsForm = {
    title: '小镇的早晨',
    background: '镇上临时调整了集市时间。居民、店主和学生会先通知谁？观察消息怎样传开，谁会帮忙。',
    agent_count: 10,
    map_id: 'the_ville',
    language: 'zh',
    start_t: '2026-05-11T08:20:00+08:00',
    num_steps: 4,
    tick: 1800,
    movement_tiles_per_second: 8,
    movement_min_steps_per_trip: 3,
};

const defaultBasicsEn: BasicsForm = {
    ...defaultBasicsZh,
    title: 'Morning in The Ville',
    background: 'The market opening time has changed. Who do residents, shopkeepers and students tell first? Follow how the news spreads and who lends a hand.',
    language: 'en',
};

const defaultBasicsForLanguage = (language?: string, mapId?: string): BasicsForm => {
    const base = language?.startsWith('en') ? defaultBasicsEn : defaultBasicsZh;
    if (mapId !== 'pku') return base;
    return {
        ...base,
        map_id: mapId,
        title: base.language === 'en' ? 'A campus visit' : '校园来访',
        background: base.language === 'en'
            ? 'Visitors are arriving on campus this morning. How do students and staff coordinate the welcome, share route changes and keep classes on schedule?'
            : '上午有访客到校。师生如何安排接待、通知路线变化，同时让其他同学按时上课？',
    };
};

const normalizeBasicsValues = (
    values: Partial<BasicsForm> = {},
    defaults: BasicsForm = defaultBasicsZh
): BasicsForm => ({
    title: String(values.title || defaults.title).trim() || defaults.title,
    background: String(values.background || defaults.background).trim() || defaults.background,
    agent_count: Number(values.agent_count || defaults.agent_count),
    map_id: String(values.map_id || defaults.map_id || 'the_ville').trim() || 'the_ville',
    language: values.language || defaults.language,
    start_t: String(values.start_t || defaults.start_t).trim() || defaults.start_t,
    num_steps: Number(values.num_steps || defaults.num_steps),
    tick: Number(values.tick || defaults.tick),
    movement_tiles_per_second: Number(
        values.movement_tiles_per_second || defaults.movement_tiles_per_second
    ),
    movement_min_steps_per_trip: Number(
        values.movement_min_steps_per_trip || defaults.movement_min_steps_per_trip
    ),
});

// Only replace an untouched example. The user may be writing in a different language from the UI.
const adaptExample = (values: BasicsForm, mapId: string, language = values.language): BasicsForm => {
    const previous = defaultBasicsForLanguage(values.language, values.map_id);
    const next = defaultBasicsForLanguage(language, mapId);
    const untouched = values.title === previous.title && values.background === previous.background;
    return untouched
        ? { ...values, map_id: mapId, language, title: next.title, background: next.background }
        : { ...values, map_id: mapId };
};

const loadStoredBasics = (defaults: BasicsForm) => {
    const empty = { values: defaults, languageSelected: false };
    try {
        const raw = window.localStorage.getItem(BASICS_STORAGE_KEY);
        if (!raw) return empty;
        const stored = JSON.parse(raw);
        const values = normalizeBasicsValues(stored, defaults);
        const languageSelected = stored.languageSelected === true;
        return {
            values: languageSelected ? values : adaptExample(values, values.map_id, defaults.language),
            languageSelected,
        };
    } catch {
        return empty;
    }
};

const saveStoredBasics = (values: BasicsForm, languageSelected: boolean) => {
    try {
        window.localStorage.setItem(BASICS_STORAGE_KEY, JSON.stringify({ ...values, languageSelected }));
    } catch {
        // The active form still works if this browser blocks local storage.
    }
};

const PENDING_LAUNCH_STORAGE_KEY = 'god.setup.pendingLaunch';

const readPendingLaunch = (): PendingLaunch | null => {
    if (typeof window === 'undefined') {
        return null;
    }
    try {
        const raw = window.sessionStorage.getItem(PENDING_LAUNCH_STORAGE_KEY);
        if (!raw) {
            return null;
        }
        const parsed = JSON.parse(raw) as PendingLaunch;
        if (!parsed.hypothesis_id || !parsed.experiment_id || !parsed.workspace_path) {
            return null;
        }
        return pendingLaunch(parsed);
    } catch {
        return null;
    }
};

const writePendingLaunch = (result: PendingLaunch | null) => {
    if (typeof window === 'undefined') {
        return;
    }
    try {
        if (result) window.sessionStorage.setItem(PENDING_LAUNCH_STORAGE_KEY, JSON.stringify(result));
        else window.sessionStorage.removeItem(PENDING_LAUNCH_STORAGE_KEY);
    } catch {
        // Continue the active handoff in memory when browser storage is disabled.
    }
};

const replayPathForLaunch = (result: LaunchResult) => (
    `/pixel-replay/${encodeURIComponent(result.hypothesis_id)}/${encodeURIComponent(result.experiment_id)}?workspace_path=${encodeURIComponent(result.workspace_path)}`
);

export default function SetupPage() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const { t, i18n } = useTranslation();
    const copy = (key: string, values?: Record<string, unknown>) => (
        t(`setup.${key}`, values) as string
    );
    const localizedDefaultBasics = useMemo(
        () => defaultBasicsForLanguage(i18n.language),
        [i18n.language]
    );
    const screens = Grid.useBreakpoint();
    const desktop = !!screens.lg;
    const [messageApi, messageContextHolder] = message.useMessage();
    const [status, setStatus] = useState<SetupStatus | null>(null);
    const [restoredPendingLaunch] = useState(readPendingLaunch);
    const [currentStep, setCurrentStep] = useState(restoredPendingLaunch ? 1 : 0);
    const [draft, setDraft] = useState<DraftPayload | null>(null);
    const [loadingStatus, setLoadingStatus] = useState(true);
    const latestStatusRequest = useRef(0);
    const [savingModel, setSavingModel] = useState(false);
    const [codexStatus, setCodexStatus] = useState<CodexStatus | null>(null);
    const [checkingCodex, setCheckingCodex] = useState(false);
    const [testingConnection, setTestingConnection] = useState(false);
    const [connectionResult, setConnectionResult] = useState<ConnectionResult | null>(null);
    const [acceptFailedTest, setAcceptFailedTest] = useState(false);
    const [modelEdited, setModelEdited] = useState(false);
    const [generating, setGenerating] = useState(false);
    const [publishing, setPublishing] = useState(false);
    const [builtinModalOpen, setBuiltinModalOpen] = useState(false);
    const [startingBuiltin, setStartingBuiltin] = useState<string | null>(null);
    useEffect(() => {
        if (desktop) setBuiltinModalOpen(false);
    }, [desktop]);
    const [latestDraftAvailable, setLatestDraftAvailable] = useState(false);
    const [launchPending, setLaunchPending] = useState<PendingLaunch | null>(restoredPendingLaunch);
    const [packageImportOpen, setPackageImportOpen] = useState<false | 'map' | 'experiment'>(false);
    const [agentModalOpen, setAgentModalOpen] = useState(false);
    const [editingAgentId, setEditingAgentId] = useState<number | null>(null);
    const [completingRoleImages, setCompletingRoleImages] = useState(false);
    // A deleted resident's ID can be reused, including after loading another draft.
    const roleImageTargets = useRef(new Set<number>());
    const [contextInput, setContextInput] = useState<string | null>(null);
    const [stepsInput, setStepsInput] = useState<string | null>(null);
    const contextJsonText = contextInput ?? jsonStringify(draft?.experiment_context);
    const stepsJsonText = stepsInput ?? jsonStringify(draft?.steps);
    const [editSource, setEditSource] = useState(false);
    const { value: context, error: contextJsonError } = useMemo(
        () => readDraftField(contextJsonText, 'experiment_context'), [contextJsonText],
    );
    const { value: steps, error: stepsJsonError } = useMemo(
        () => readDraftField(stepsJsonText, 'steps'), [stepsJsonText],
    );
    const [initialBasics] = useState(() => loadStoredBasics(localizedDefaultBasics));
    const languageSelected = useRef(initialBasics.languageSelected);
    const [basicsValues, setBasicsValues] = useState(initialBasics.values);
    const basicsRef = useRef<BasicsForm>(basicsValues);
    const requestedMapId = String(searchParams.get('map_id') || '').trim();
    const [agentInitialValues, setAgentInitialValues] = useState<AgentFormValues | null>(null);
    const [modelForm] = Form.useForm<ModelForm>();
    const modelBusy = loadingStatus || testingConnection || savingModel;
    const testFailed = !!connectionResult && (connectionResult.model !== 'connected'
        || (!!connectionResult.codex && connectionResult.codex !== 'connected'));
    const saveDisabled = !!launchPending || modelBusy || !status || (testFailed && !acceptFailedTest);
    const canUseSavedModel = !modelEdited && !testFailed && status?.model_config.GOD_LLM_API_KEY?.configured
        && status.model_config.GOD_LLM_MODEL?.configured;
    const windows = status?.launcher_platform === 'windows';
    const selectedRuntime = Form.useWatch('GOD_AGENT_BACKEND', modelForm);
    const hideConfiguredServiceSettings = selectedRuntime === 'codex'
        && status?.model_config.GOD_LLM_API_KEY?.configured
        && status.model_config.GOD_LLM_MODEL?.configured;
    const [basicsForm] = Form.useForm<BasicsForm>();
    const selectedMapId = String(
        (currentStep >= 4 && draft?.init_config?.env_modules?.[0]?.kwargs?.map_id)
        || basicsValues.map_id
        || status?.selected_map_id
        || 'the_ville'
    );
    const selectedMap = useMemo(() => (
        (status?.maps || []).find((item) => item.map_id === selectedMapId)
        || (status?.maps || []).find((item) => item.map_id === status?.selected_map_id)
        || (status?.maps || [])[0]
    ), [selectedMapId, status?.maps, status?.selected_map_id]);
    const mapLocations = selectedMap?.locations?.length ? selectedMap.locations : (status?.map_locations || []);
    const mapDisplayName = (item: MapPackageSummary | undefined, fallback = basicsValues.map_id) => (
        localizeMapDisplayName(item || { map_id: fallback, display_name: fallback }, i18n.language)
    );
    const locationDisplayName = (location: MapLocation) => (
        localizeMapLocationName(selectedMap?.map_id || selectedMapId, location, i18n.language)
    );
    const defaultExperimentLocale = (item: NonNullable<SetupStatus['default_experiments']>[number]) => (
        item.localized?.[i18n.language?.startsWith('zh') ? 'zh' : 'en'] || {}
    );
    const defaultExperimentLabel = (item: NonNullable<SetupStatus['default_experiments']>[number]) => (
        t(`setup.defaultExperiments.${item.key}.label`, {
            defaultValue: defaultExperimentLocale(item).label || item.label,
        }) as string
    );
    const builtinFor = (experiment?: SetupStatus['current_experiment']) => (
        experiment?.hypothesis_id ? status?.default_experiments?.find(item =>
            item.hypothesis_id === experiment.hypothesis_id && item.experiment_id === experiment.experiment_id
            && (!item.workspace_path || !experiment.workspace_path || item.workspace_path === experiment.workspace_path)
        ) : undefined
    );
    const current = status?.current_experiment;
    const currentBuiltin = builtinFor(current);
    const currentName = currentBuiltin ? defaultExperimentLabel(currentBuiltin) : current?.label || current?.hypothesis_id;
    const launching = builtinFor(launchPending);
    const canResume = status?.setup_mode && status.can_resume_current;
    const defaultExperimentDescription = (item: NonNullable<SetupStatus['default_experiments']>[number]) => (
        t(`setup.defaultExperiments.${item.key}.description`, {
            defaultValue: defaultExperimentLocale(item).description
                || item.description
                || [item.hypothesis_id, item.experiment_id].filter(Boolean).join(' / '),
        }) as string
    );
    const mapOptions = useMemo(() => (
        (status?.maps || []).map((item) => ({
            value: item.map_id,
            label: mapDisplayName(item),
            disabled: !item.validation_status?.ok,
        }))
    ), [i18n.language, status?.maps]);
    const locationOptions = useMemo(() => (
        mapLocations.map((location) => ({
            value: location.id,
            label: i18n.language?.startsWith('en') && hasHan(location.id)
                ? locationDisplayName(location)
                : `${locationDisplayName(location)} (${location.id})`,
        }))
    ), [i18n.language, mapLocations, selectedMap?.map_id, selectedMapId]);
    const mapManifestDescription = (map: MapPackageSummary) => {
        const path = map.manifest_config_path || '';
        if (i18n.language?.startsWith('en') && hasHan(path)) {
            return copy('basics.mapManifestHidden');
        }
        return path;
    };
    const draftJsonError = contextJsonError || stepsJsonError;
    const invalidField = contextJsonError ? copy('edit.contextJsonInvalid') : copy('edit.stepsJsonInvalid');
    const draftErrorNotice = draftJsonError && (
        <Alert
            id="setup-draft-error"
            type="error"
            showIcon
            message={<Space>{invalidField}{help(draftJsonError)}</Space>}
            style={{ marginTop: 12 }}
        />
    );

    const loadStatus = async (): Promise<SetupStatus | null> => {
        // Reloading and returning from a failed launch can request status at the same time.
        const request = ++latestStatusRequest.current;
        setLoadingStatus(true);
        try {
            const payload = await fetchJson<SetupStatus>('/api/v1/god/setup/status');
            if (request !== latestStatusRequest.current) return null;
            setStatus(payload);
            setCodexStatus(payload.codex_status || null);
            setConnectionResult(null);
            setAcceptFailedTest(false);
            setModelEdited(false);
            const storedBasics = basicsRef.current;
            const defaultMapId = localizedDefaultBasics.map_id || 'the_ville';
            const selectedMapId = payload.selected_map_id || defaultMapId;
            const requestedMapExists = requestedMapId
                ? (payload.maps || []).some((item) => item.map_id === requestedMapId)
                : false;
            const selectedMapExists = (payload.maps || []).some((item) => item.map_id === selectedMapId);
            if (requestedMapExists) {
                basicsForm.setFieldsValue(syncBasicsValues(adaptExample(storedBasics, requestedMapId)));
                setCurrentStep(2);
            } else if (selectedMapExists && storedBasics.map_id === defaultMapId && selectedMapId !== defaultMapId) {
                basicsForm.setFieldsValue(syncBasicsValues(adaptExample(storedBasics, selectedMapId)));
            }
            modelForm.setFieldsValue({
                GOD_LLM_API_KEY: '',
                GOD_EMBEDDING_API_KEY: '',
                GOD_LLM_API_BASE: payload.model_config.GOD_LLM_API_BASE?.value || 'https://api.openai.com/v1',
                GOD_LLM_MODEL: payload.model_config.GOD_LLM_MODEL?.value || '',
                GOD_EMBEDDING_API_BASE: payload.model_config.GOD_EMBEDDING_API_BASE?.value || '',
                GOD_EMBEDDING_MODEL: payload.model_config.GOD_EMBEDDING_MODEL?.value || 'text-embedding-3-large',
                GOD_BACKEND_HOST: payload.model_config.GOD_BACKEND_HOST?.value || '127.0.0.1',
                GOD_BACKEND_PORT: payload.model_config.GOD_BACKEND_PORT?.value || '8001',
                GOD_FRONTEND_PORT: payload.model_config.GOD_FRONTEND_PORT?.value || '5174',
                GOD_AGENT_BACKEND: payload.model_config.GOD_AGENT_BACKEND?.value || 'jiuwenclaw',
            });
            void loadLatestDraft(false, requestedMapExists);
            return payload;
        } catch (error) {
            if (request === latestStatusRequest.current) {
                messageApi.error(copy('messages.loadStatusFailed', { error: errorText(error) }));
            }
            return null;
        } finally {
            if (request === latestStatusRequest.current) setLoadingStatus(false);
        }
    };

    useEffect(() => {
        loadStatus();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Keep unfinished JSON when changing a different tab in the same draft.
    const resetDraftInputs = () => {
        setContextInput(null);
        setStepsInput(null);
        setEditSource(false);
    };

    useEffect(() => {
        const previous = document.title;
        document.title = t('setup.header.title');
        return () => { document.title = previous; };
    }, [t]);

    useEffect(() => {
        window.scrollTo(0, 0);
        if (currentStep === 2) {
            basicsForm.setFieldsValue(basicsValues);
        }
        // Only sync when entering the step; while typing, Form owns the live cursor state.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentStep]);

    const checkCodex = async () => {
        setCheckingCodex(true);
        try {
            const result = await fetchJson<{ status: CodexStatus }>('/api/v1/god/setup/codex-status');
            setCodexStatus(result.status);
        } catch {
            setCodexStatus('unavailable');
        } finally {
            setCheckingCodex(false);
        }
    };

    const validateModel = async () => modelForm.validateFields().catch(({ errorFields }) => {
        const first = errorFields?.[0]?.name;
        if (first) modelForm.scrollToField(first, { block: 'center', focus: true });
        return null;
    });

    const testConnection = async () => {
        const values = await validateModel();
        if (!values) return;
        setAcceptFailedTest(false);
        setConnectionResult(null);
        setTestingConnection(true);
        try {
            const result = await fetchJson<ConnectionResult>('/api/v1/god/setup/test-connection', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(cleanModelValues(values)),
            });
            setConnectionResult(result);
        } catch {
            setConnectionResult({ model: 'request_failed', codex: null });
        } finally {
            setTestingConnection(false);
        }
    };

    const saveModelConfig = async (resumeCurrent = false) => {
        if (saveDisabled) return;
        try {
            if (!resumeCurrent || !canUseSavedModel) {
                const values = await validateModel();
                if (!values) return;
                setSavingModel(true);
                const payload = await persistModelConfig(values);
                setStatus(payload);
                setCodexStatus(payload.codex_status || null);
                modelForm.setFieldsValue({ GOD_LLM_API_KEY: '', GOD_EMBEDDING_API_KEY: '' });
                setModelEdited(false);
                setAcceptFailedTest(false);
                setConnectionResult(null);
                if (!resumeCurrent) {
                    messageApi.success(copy('messages.modelSaved'));
                    setCurrentStep(1);
                    return;
                }
                if (!payload.model_config.GOD_LLM_API_KEY?.configured) {
                    messageApi.warning(copy('messages.apiKeyRequired'));
                    return;
                }
            }
            setSavingModel(true);
            const result = await fetchJson<LaunchResult>('/api/v1/god/setup/start-request', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
            });
            completeLaunch(result, true, 0);
        } catch (error) {
            messageApi.error(copy(
                resumeCurrent ? 'messages.resumeCurrentFailed' : 'messages.saveModelFailed',
                { error: errorText(error) },
            ));
        } finally {
            setSavingModel(false);
        }
    };

    const cleanModelValues = (values: ModelForm) => Object.fromEntries(
        Object.entries(values).filter(([, value]) => value !== undefined && String(value).trim() !== '')
    );

    const persistModelConfig = async (values: ModelForm) => fetchJson<SetupStatus>('/api/v1/god/setup/model-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cleanModelValues(values)),
    });

    const completeLaunch = (result: LaunchResult, setupMode: boolean, delayMs: number) => {
        if (setupMode) {
            const pending = pendingLaunch(result);
            writePendingLaunch(pending);
            setLaunchPending(pending);
            return;
        }
        writePendingLaunch(null);
        window.setTimeout(() => {
            navigate(replayPathForLaunch(result));
        }, delayMs);
    };

    const openLiveSession = useCallback((result: PendingLaunch) => {
        writePendingLaunch(null);
        setLaunchPending(null);
        navigate(replayPathForLaunch(result));
    }, [navigate]);

    const abandonPendingLaunch = () => {
        writePendingLaunch(null);
        setLaunchPending(null);
    };

    const syncBasicsValues = (values: Partial<BasicsForm>) => {
        const normalized = normalizeBasicsValues(values, localizedDefaultBasics);
        basicsRef.current = normalized;
        setBasicsValues(normalized);
        saveStoredBasics(normalized, languageSelected.current);
        return normalized;
    };

    const handlePackageInstalled = async (result: PackageInstallResult) => {
        setPackageImportOpen(false);
        const nextStatus = await loadStatus();
        if (result.package_type === 'map' && result.resource_id) {
            const normalized = syncBasicsValues(adaptExample(basicsRef.current, result.resource_id));
            basicsForm.setFieldsValue(normalized);
            setCurrentStep(2);
        }
        if (result.package_type === 'experiment') {
            messageApi.success(copy('messages.experimentImported', { id: result.resource_id || '' }));
            if (nextStatus) {
                setStatus(nextStatus);
            }
            const hypothesisId = result.hypothesis_id || result.resource_id || result.current_experiment?.hypothesis_id;
            if (hypothesisId) {
                completeLaunch(
                    {
                        hypothesis_id: hypothesisId,
                        experiment_id: result.experiment_id || result.current_experiment?.experiment_id || '1',
                        workspace_path: result.workspace_path
                            || result.current_experiment?.workspace_path
                            || nextStatus?.workspace_path
                            || status?.workspace_path
                            || '',
                    },
                    Boolean(nextStatus?.setup_mode || status?.setup_mode),
                    700,
                );
            }
        }
    };

    const loadLatestDraft = async (navigateToDraft = false, preserveMapSelection = false) => {
        try {
            const response = await fetchCustom('/api/v1/god/setup/latest-draft');
            if (response.status === 404) {
                setLatestDraftAvailable(false);
                return false;
            }
            if (!response.ok) {
                throw new Error(await response.text());
            }
            const payload = await response.json() as LatestDraftPayload;
            const nextDraft = payload.draft;
            if (!nextDraft) {
                setLatestDraftAvailable(false);
                return false;
            }
            setLatestDraftAvailable(true);
            // A Map Studio link takes priority. The previous draft is still available via Resume.
            if (preserveMapSelection) return true;
            if (navigateToDraft) {
                roleImageTargets.current.clear();
                resetDraftInputs();
            }
            setDraft((current) => (!current || navigateToDraft ? nextDraft : current));
            if (navigateToDraft && payload.basics) {
                if (payload.basics.language) languageSelected.current = true;
                basicsForm.setFieldsValue(syncBasicsValues({ ...basicsRef.current, ...payload.basics }));
            }
            if (navigateToDraft) {
                setCurrentStep(4);
            }
            return true;
        } catch (error) {
            messageApi.warning(copy('messages.loadLatestDraftFailed', { error: errorText(error) }));
            return false;
        }
    };

    useEffect(() => {
        const current = basicsRef.current;
        if (languageSelected.current || current.language === localizedDefaultBasics.language) return;
        const next = adaptExample(current, current.map_id, localizedDefaultBasics.language);
        if (next.language === current.language) return;
        basicsRef.current = next;
        setBasicsValues(next);
        saveStoredBasics(next, false);
        basicsForm.setFieldsValue(next);
    }, [basicsForm, localizedDefaultBasics]);

    const persistBasicsFromForm = async () => {
        const values = await basicsForm.validateFields();
        const normalized = syncBasicsValues(values);
        basicsForm.setFieldsValue(normalized);
        return normalized;
    };

    const goToStep = async (targetStep: number) => {
        if (currentStep === 0 && targetStep > 0) {
            if (modelBusy) return;
            if (!canUseSavedModel) {
                messageApi.warning(copy('model.saveFirst'));
                return;
            }
        }
        if (startingBuiltin || generating || publishing || launchPending) return;
        if (currentStep === 2 && targetStep > 2) {
            try {
                await persistBasicsFromForm();
            } catch {
                return;
            }
        }
        setCurrentStep(targetStep);
    };

    const generateDraft = async () => {
        const modelValues = await modelForm.validateFields();
        const basicsPayload = currentStep === 2
            ? await persistBasicsFromForm()
            : basicsRef.current;
        setGenerating(true);
        try {
            const payload = await fetchJson<DraftPayload>('/api/v1/god/setup/generate-draft', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model_config: modelValues,
                    basics: basicsPayload,
                }),
            });
            roleImageTargets.current.clear();
            resetDraftInputs();
            setDraft(payload);
            setLatestDraftAvailable(true);
            setCurrentStep(4);
            messageApi.success(copy('messages.draftGenerated'));
        } catch (error) {
            messageApi.error(copy('messages.generateDraftFailed', { error: errorText(error) }));
        } finally {
            setGenerating(false);
        }
    };

    const startBuiltinExperiment = async (item: BuiltInExperiment) => {
        if (!status?.model_config.GOD_LLM_API_KEY?.configured || !status.model_config.GOD_LLM_MODEL?.configured) {
            setBuiltinModalOpen(false);
            setCurrentStep(0);
            messageApi.warning(copy('messages.saveModelBeforeLaunch'));
            return;
        }
        setStartingBuiltin(item.key);
        try {
            const response = await fetchCustom('/api/v1/god/setup/start-default', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ experiment_key: item.key, expected_agent_count: item.agent_count }),
            });
            if (response.status === 409) {
                messageApi.warning(copy('choice.rosterChanged'));
                await loadStatus();
                return;
            }
            if (!response.ok) throw new Error(await response.text());
            const result = await response.json() as LaunchResult;
            setBuiltinModalOpen(false);
            completeLaunch(result, true, 0);
        } catch (error) {
            messageApi.error(copy('messages.defaultStartFailed', { error: errorText(error) }));
        } finally {
            setStartingBuiltin(null);
        }
    };

    const openBuiltinFromScratch = (item: BuiltInExperiment) => {
        abandonPendingLaunch();
        const normalized = syncBasicsValues(adaptExample(basicsRef.current, item.map_id));
        basicsForm.setFieldsValue(normalized);
        setBuiltinModalOpen(false);
        setCurrentStep(2);
    };

    const commitDraftJsonEdits = () => {
        if (!draft || !context || !steps) return null;
        const next = withDraftContext(draft, context);
        next.steps = steps;
        resetDraftInputs();
        setDraft(next);
        return next;
    };

    const saveContext = () => {
        if (contextInput === null || !context) return;
        setDraft(current => current && withDraftContext(current, context));
        setContextInput(null);
    };

    const saveSteps = () => {
        if (stepsInput === null || !steps) return;
        setDraft(current => current && { ...current, steps });
        setStepsInput(null);
    };

    const updateEnvField = (key: string, value: any) => {
        if (!draft) return;
        if (value === null || value === undefined) return;
        const next = cloneDraft(draft);
        const env = getEnvModule(next);
        env.kwargs[key] = value;
        setDraft(next);
    };

    const updateInitialLocation = (agentId: number, locationId: string) => {
        if (!draft) return;
        const next = cloneDraft(draft);
        const env = getEnvModule(next);
        env.kwargs.initial_locations = {
            ...(env.kwargs.initial_locations || {}),
            [String(agentId)]: locationId,
        };
        setDraft(next);
    };

    const openAgentModal = (agent?: AgentRecord) => {
        if (!draft) return;
        if (agent) {
            const { id: _id, name, profile, ...rest } = agent.kwargs || {};
            setEditingAgentId(agent.agent_id);
            setAgentInitialValues({
                agent_id: agent.agent_id,
                agent_type: agent.agent_type,
                name: String(name || profile?.name || `Agent ${agent.agent_id}`),
                profile_json: jsonStringify(profile || {}),
                kwargs_json: jsonStringify(rest),
            });
        } else {
            const nextId = draft.init_config.agents.length
                ? Math.max(...draft.init_config.agents.map((item) => item.agent_id)) + 1
                : 1;
            setEditingAgentId(null);
            setAgentInitialValues({
                agent_id: nextId,
                agent_type: 'JiuwenClawAgent',
                name: `Jiuwen Agent ${nextId}`,
                profile_json: jsonStringify({
                    name: `Jiuwen Agent ${nextId}`,
                    role: 'participant',
                    persona: copy('edit.defaultPersona'),
                    scenario: draft.experiment_context.background || '',
                    scenario_role: 'participant',
                }),
                kwargs_json: jsonStringify({
                    jiuwenclaw_ws_url: 'ws://127.0.0.1:19092',
                    session_id: `generated_agent_${nextId}`,
                    mode: 'agent.plan',
                    trusted_dirs: [],
                    enable_memory: true,
                    enable_skill_runtime: true,
                    common_skill_ids: DEFAULT_COMMON_SKILL_IDS,
                    skill_ids: DEFAULT_PERSONAL_SKILL_IDS,
                    request_timeout: 900,
                    channel_id: 'agentsociety',
                    experiment_context: draft.experiment_context,
                }),
            });
        }
        setAgentModalOpen(true);
    };

    const saveAgent = async (baseAgent: AgentRecord, meta?: AgentEditorSaveMeta) => {
        if (!draft) return;
        const profile = baseAgent.kwargs?.profile && typeof baseAgent.kwargs.profile === 'object'
            ? baseAgent.kwargs.profile
            : {};
        const profileWithoutSkills = { ...profile };
        delete profileWithoutSkills.skills;
        const cleanKwargs = { ...(baseAgent.kwargs || {}) };
        delete cleanKwargs.enable_daily_life;
        delete cleanKwargs.daily_life_skill_path;
        delete cleanKwargs.skill_runtime_skill_names;
        const agent: AgentRecord = {
            ...baseAgent,
            kwargs: {
                ...cleanKwargs,
                experiment_context: draft.experiment_context,
                enable_skill_runtime: true,
                common_skill_ids: Array.isArray(cleanKwargs.common_skill_ids) ? cleanKwargs.common_skill_ids : DEFAULT_COMMON_SKILL_IDS,
                skill_ids: Array.isArray(cleanKwargs.skill_ids) ? cleanKwargs.skill_ids : DEFAULT_PERSONAL_SKILL_IDS,
                profile: {
                    ...profileWithoutSkills,
                    scenario: profile.scenario || String(draft.experiment_context.background || ''),
                    scenario_role: profile.scenario_role || profile.role || 'participant',
                },
            },
        };
        const next = cloneDraft(draft);
        next.init_config.agents = editingAgentId === null || meta?.duplicate
            ? [...next.init_config.agents, agent]
            : next.init_config.agents.map((item) => item.agent_id === editingAgentId ? agent : item);
        const env = getEnvModule(next);
        env.kwargs.agent_id_name_pairs = next.init_config.agents.map((item) => [item.agent_id, agentName(item)]);
        const nextInitialLocation = meta?.initial_location
            || env.kwargs.initial_locations?.[String(agent.agent_id)]
            || locationOptions[0]?.value
            || '';
        env.kwargs.initial_locations = {
            ...(env.kwargs.initial_locations || {}),
        };
        if (nextInitialLocation) {
            env.kwargs.initial_locations[String(agent.agent_id)] = nextInitialLocation;
        } else {
            delete env.kwargs.initial_locations[String(agent.agent_id)];
        }
        setDraft(next);
        setAgentModalOpen(false);
    };

    const completeRoleImages = async () => {
        if (!draft || completingRoleImages) return;
        const targets = new Set(draft.init_config.agents.map(agent => agent.agent_id));
        roleImageTargets.current = targets;
        setCompletingRoleImages(true);
        try {
            const result = await fetchJson<CompleteRoleVisualsResponse>('/api/v1/god/setup/agent-studio/complete-role-visuals', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ draft }),
            });
            if (!targets.size) return;
            // The response contains a full copy of the old draft. Apply only finished images.
            const ready = new Set(result.results.filter(row => row.status === 'completed').map(row => row.agent_id));
            const images = new Map(result.draft.init_config.agents
                .filter(agent => ready.has(agent.agent_id) && targets.has(agent.agent_id))
                .map(agent => [agent.agent_id, agent.kwargs?.profile]));
            if (images.size) {
                setDraft(current => {
                    if (!current) return current;
                    const next = cloneDraft(current);
                    for (const agent of next.init_config.agents) {
                        const image = images.get(agent.agent_id);
                        if (!image) continue;
                        agent.kwargs ??= {};
                        agent.kwargs.profile = {
                            ...agent.kwargs.profile,
                            appearance: image.appearance,
                            agent_studio: image.agent_studio ?? agent.kwargs.profile?.agent_studio,
                        };
                    }
                    return next;
                });
            }
            if (result.failed_count > 0) {
                messageApi.warning(copy('messages.roleImagesPartial', {
                    completed: images.size,
                    failed: result.failed_count,
                }));
            } else {
                messageApi.success(copy('messages.roleImagesCompleted', {
                    completed: images.size,
                }));
            }
        } catch (error) {
            messageApi.error(copy('messages.roleImagesFailed', { error: errorText(error) }));
        } finally {
            setCompletingRoleImages(false);
        }
    };

    const deleteAgent = (agentId: number) => {
        if (!draft) return;
        roleImageTargets.current.delete(agentId);
        const next = cloneDraft(draft);
        next.init_config.agents = next.init_config.agents.filter((agent) => agent.agent_id !== agentId);
        const env = getEnvModule(next);
        env.kwargs.agent_id_name_pairs = next.init_config.agents.map((agent) => [agent.agent_id, agentName(agent)]);
        if (env.kwargs.initial_locations) {
            delete env.kwargs.initial_locations[String(agentId)];
        }
        setDraft(next);
    };

    const publishAndStart = async () => {
        if (!draft) return;
        if (draftJsonError) return;
        const publishDraft = commitDraftJsonEdits();
        if (!publishDraft) return;
        const modelValues = await modelForm.validateFields();
        setPublishing(true);
        try {
            const result = await fetchJson<LaunchResult & { warnings?: string[] }>('/api/v1/god/setup/publish', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    draft: publishDraft,
                    model_config: modelValues,
                    start_immediately: true,
                }),
            });
            const setupMode = Boolean(status?.setup_mode);
            if (!setupMode) messageApi.success(copy('messages.published'));
            setCurrentStep(5);
            completeLaunch(result, setupMode, 1000);
        } catch (error) {
            messageApi.error(copy('messages.publishFailed', { error: errorText(error) }));
        } finally {
            setPublishing(false);
        }
    };

    const initialLocation = (record: AgentRecord) => (
        <Select
            aria-label={`${copy('edit.table.initialLocation')} #${record.agent_id}`}
            value={getEnvModule(draft!).kwargs.initial_locations?.[String(record.agent_id)]}
            options={locationOptions}
            style={{ width: '100%' }}
            onChange={(value) => updateInitialLocation(record.agent_id, value)}
        />
    );

    const agentColumns: ColumnsType<AgentRecord> = [
        { title: copy('edit.table.id'), dataIndex: 'agent_id', width: 70, responsive: ['md'] },
        {
            title: copy('edit.table.name'),
            render: (_, record) => {
                const role = record.kwargs?.profile?.role || record.kwargs?.profile?.scenario_role;
                return (
                    <div className="setup-agent-name">
                        <Text strong>{agentName(record)}</Text>
                        {screens.md === false && <Text type="secondary"> #{record.agent_id}</Text>}
                        {typeof role === 'string' && role && <div>{role}</div>}
                    </div>
                );
            },
        },
        {
            title: copy('edit.table.initialLocation'),
            width: 220,
            responsive: ['md'],
            render: (_, record) => initialLocation(record),
        },
        {
            responsive: ['md'],
            title: copy('edit.table.roleImage'),
            width: 150,
            render: (_, record) => (
                agentCharacterSprite(record)
                    ? <Tag color="green">{copy('edit.roleImageReady')}</Tag>
                    : <Tag>{copy('edit.roleImageMissing')}</Tag>
            ),
        },
        {
            title: copy('edit.table.actions'),
            width: screens.md === false ? 88 : 104,
            render: (_, record) => (
                <Space size={6}>
                    <Tooltip title={copy('edit.table.editAgent')}>
                        <Button
                            size="small"
                            icon={<EditOutlined />}
                            aria-label={copy('edit.table.editAgent')}
                            title={copy('edit.table.editAgent')}
                            disabled={completingRoleImages}
                            onClick={() => openAgentModal(record)}
                        />
                    </Tooltip>
                    <Popconfirm
                        title={copy('edit.deleteConfirm', { name: agentName(record), id: record.agent_id })}
                        onConfirm={() => deleteAgent(record.agent_id)}
                    >
                        <Button
                            size="small"
                            danger
                            icon={<DeleteOutlined />}
                            aria-label={copy('edit.table.deleteAgent')}
                            title={copy('edit.table.deleteAgent')}
                        />
                    </Popconfirm>
                </Space>
            ),
        },
    ];

    const examples = (
        <aside className="setup-examples" aria-label={copy('model.examples')}>
            <strong>{copy('model.examples')}</strong>
            {(['god-town', 'kev'] as const).map(slug => (
                <a
                    key={slug}
                    href={`https://xiaoluolyg.github.io/GOD/replays/${slug}/?lang=${i18n.language?.startsWith('zh') ? 'zh' : 'en'}`}
                    target="_blank"
                    rel="noopener noreferrer"
                >
                    {desktop && slug === 'god-town' && townPreview && <img src={townPreview} alt="" />}
                    <span>{copy(slug === 'kev' ? 'model.kev' : 'model.replay')} <ExportOutlined /></span>
                </a>
            ))}
            <details className="setup-offline">
                <summary>{copy('model.offline')}</summary>
                <div>{copy('model.offlineHint')}</div>
                <Text code copyable>{windows ? 'py scripts/preview.py' : 'python3 scripts/preview.py'}</Text>
            </details>
        </aside>
    );

    const renderModelStep = () => (
        <Card className="setup-card setup-model" title={
            <div className="setup-model-title">
                {copy('model.title')}
                {canResume && canUseSavedModel && (
                    <Button
                        type="primary"
                        title={currentName}
                        icon={<PlayCircleOutlined aria-hidden />}
                        loading={savingModel}
                        disabled={saveDisabled}
                        onClick={() => void saveModelConfig(true)}
                    >
                        {currentName ? copy('model.continueNamed', { name: currentName }) : copy('model.continueCurrent')}
                    </Button>
                )}
            </div>
        }>
            {!desktop && examples}
            <Form
                form={modelForm}
                layout="vertical"
                disabled={modelBusy}
                onValuesChange={changed => {
                    setModelEdited(true);
                    if (Object.keys(changed).some(key => key.startsWith('GOD_LLM_') || key === 'GOD_AGENT_BACKEND')) {
                        setAcceptFailedTest(false);
                        setConnectionResult(testFailed ? { model: 'edited', codex: null } : null);
                    }
                }}
            >
                <Form.Item
                    name="GOD_AGENT_BACKEND"
                    label={selectedRuntime === 'openai_compat'
                        ? formLabel(copy('model.residentRuntime'), copy('model.apiRuntimeHelp'))
                        : !selectedRuntime || selectedRuntime === 'jiuwenclaw'
                            ? formLabel(copy('model.residentRuntime'), copy('model.jiuwenRuntimeHelp'))
                            : copy('model.residentRuntime')}
                    initialValue="jiuwenclaw"
                >
                    <Select
                        onChange={(runtime) => { if (runtime === 'codex' && !codexStatus) void checkCodex(); }}
                        options={[
                            { value: 'jiuwenclaw', label: copy('model.jiuwenRuntime') },
                            { value: 'codex', label: 'Codex' },
                            { value: 'openai_compat', label: copy('model.apiRuntime') },
                            ...(selectedRuntime && !['jiuwenclaw', 'codex', 'openai_compat'].includes(selectedRuntime)
                                ? [{ value: selectedRuntime, label: copy('model.advancedRuntime', { name: selectedRuntime }) }]
                                : []),
                        ]}
                    />
                </Form.Item>
                {selectedRuntime === 'codex' && (
                    <Alert
                        showIcon
                        type={codexStatus === 'ready' ? 'success' : codexStatus ? 'warning' : 'info'}
                        message={copy(checkingCodex ? 'model.codexChecking' : `model.codexStatus.${codexStatus || 'unchecked'}`)}
                        description={(
                            <Space direction="vertical" size={4}>
                                <Text>{copy('model.codexSessionDescription')}</Text>
                                {codexStatus && codexStatus !== 'ready' && (
                                    <>
                                        <Text>{copy('model.codexFallback')}</Text>
                                        <Typography.Link href="https://learn.chatgpt.com/docs/codex/cli" target="_blank" rel="noreferrer">
                                            {copy('model.installCodex')}
                                        </Typography.Link>
                                    </>
                                )}
                            </Space>
                        )}
                        action={<Button onClick={() => void checkCodex()} loading={checkingCodex}>{copy('model.checkCodex')}</Button>}
                        style={{ marginBottom: 18 }}
                    />
                )}
                <details
                    className="setup-connection"
                    key={hideConfiguredServiceSettings ? 'configured-codex' : 'model-settings'}
                    open={!hideConfiguredServiceSettings}
                    style={{ marginBottom: 16 }}
                >
                    <summary style={{ cursor: 'pointer' }}>{copy('model.godServiceSettings')}</summary>
                    <Row gutter={16} style={{ marginTop: 12 }}>
                        <Col span={24}>
                            <Form.Item
                                name="GOD_LLM_API_KEY"
                                label={formLabel(copy('model.apiKey'), copy('model.apiKeyTooltip'))}
                                rules={status?.model_config.GOD_LLM_API_KEY?.configured ? [] : [
                                    { required: true, whitespace: true, message: copy('messages.apiKeyRequired') },
                                ]}
                            >
                                <Input.Password placeholder={status?.model_config.GOD_LLM_API_KEY?.configured ? copy('model.apiKeyConfiguredPlaceholder') : copy('model.apiKeyPlaceholder')} />
                            </Form.Item>
                        </Col>
                        <Col xs={24} md={12}>
                            <Form.Item
                                name="GOD_LLM_API_BASE"
                                label={formLabel(copy('model.apiBase'), copy('model.apiBaseTooltip'))}
                                rules={[{ required: true, whitespace: true, message: copy('model.connectionModel.invalid_base') }]}
                            >
                                <Input />
                            </Form.Item>
                        </Col>
                        <Col xs={24} md={12}>
                            <Form.Item
                                name="GOD_LLM_MODEL"
                                label={formLabel(copy('model.modelName'), copy('model.modelTooltip'))}
                                rules={[{ required: true, whitespace: true, message: copy('model.modelRequired') }]}
                            >
                                <Input placeholder={copy('model.modelPlaceholder')} />
                            </Form.Item>
                        </Col>
                    </Row>
                    <details>
                        <summary style={{ cursor: 'pointer' }}>{copy('model.advancedSettings')}</summary>
                        <Row gutter={16} style={{ marginTop: 12 }}>
                            <Col xs={24} lg={8}>
                                <Form.Item
                                    name="GOD_EMBEDDING_API_KEY"
                                    label={formLabel(copy('model.embeddingKey'), copy('model.embeddingKeyTooltip'))}
                                >
                                    <Input.Password placeholder={status?.model_config.GOD_EMBEDDING_API_KEY?.configured ? copy('model.embeddingConfiguredPlaceholder') : copy('model.embeddingPlaceholder')} />
                                </Form.Item>
                            </Col>
                            <Col xs={24} lg={8}>
                                <Form.Item
                                    name="GOD_EMBEDDING_API_BASE"
                                    label={formLabel(copy('model.embeddingBase'), copy('model.embeddingBaseTooltip'))}
                                >
                                    <Input />
                                </Form.Item>
                            </Col>
                            <Col xs={24} lg={8}>
                                <Form.Item
                                    name="GOD_EMBEDDING_MODEL"
                                    label={formLabel(copy('model.embeddingModel'), copy('model.embeddingModelTooltip'))}
                                >
                                    <Input />
                                </Form.Item>
                            </Col>
                            <Col xs={24} lg={8}>
                                <Form.Item name="GOD_BACKEND_HOST" label={formLabel(copy('model.backendHost'), copy('model.backendHostTooltip'))}>
                                    <Input />
                                </Form.Item>
                            </Col>
                            <Col xs={12} lg={8}>
                                <Form.Item name="GOD_BACKEND_PORT" label={formLabel(copy('model.backendPort'), copy('model.backendPortTooltip'))}>
                                    <Input />
                                </Form.Item>
                            </Col>
                            <Col xs={12} lg={8}>
                                <Form.Item name="GOD_FRONTEND_PORT" label={formLabel(copy('model.frontendPort'), copy('model.frontendPortTooltip'))}>
                                    <Input />
                                </Form.Item>
                            </Col>
                        </Row>
                    </details>
                </details>
            </Form>
            {connectionResult && (
                <Alert
                    showIcon
                    type={testFailed ? 'warning' : 'success'}
                    message={copy('model.connectionModel.' + connectionResult.model)}
                    description={(
                        <Space direction="vertical" size={4}>
                            {connectionResult.codex && copy('model.connectionCodex.' + connectionResult.codex)}
                            {testFailed && (
                                <Checkbox checked={acceptFailedTest} onChange={e => setAcceptFailedTest(e.target.checked)}>
                                    {copy('model.acceptFailedTest')}
                                </Checkbox>
                            )}
                        </Space>
                    )}
                    style={{ marginBottom: 16 }}
                />
            )}
            <div className="setup-cost">
                <details>
                    <summary><LockOutlined /> {copy('model.keyLocation')}</summary>
                    {status && (
                        <div>
                            {copy(status.model_config.GOD_LLM_API_KEY?.configured ? 'model.apiKeyConfigured' : 'model.apiKeyMissing')}
                            {status.env_file && <Text code copyable>{status.env_file}</Text>}
                        </div>
                    )}
                </details>
                <span id="setup-test-cost">{copy('model.notice')}</span>
            </div>
            <Space wrap className="setup-model-actions setup-actions">
                <Button aria-describedby="setup-test-cost" icon={<ApiOutlined />} loading={testingConnection} disabled={modelBusy || !status} onClick={() => void testConnection()}>
                    {copy('model.testConnection')}
                </Button>
                {canResume && !canUseSavedModel && (
                    <Button type="primary" loading={savingModel} disabled={saveDisabled} onClick={() => void saveModelConfig(true)}>
                        {copy('model.resumeCurrent')}
                    </Button>
                )}
                {canUseSavedModel ? (
                    <Button
                        type={canResume ? 'default' : 'primary'}
                        disabled={saveDisabled}
                        onClick={() => void goToStep(1)}
                    >
                        {copy('model.useSaved')}
                    </Button>
                ) : (
                    <Button
                        type={canResume ? 'default' : 'primary'}
                        icon={<SaveOutlined />}
                        loading={savingModel}
                        disabled={saveDisabled}
                        onClick={() => void saveModelConfig()}
                    >
                        {copy('model.save')}
                    </Button>
                )}
            </Space>
        </Card>
    );

    const switchHelp = status && !status.setup_mode && (
        <Alert
            type="info"
            showIcon
            message={copy('choice.quickStartTerminal')}
            description={<Text code copyable>{windows ? '.\\scripts\\god.cmd configure' : './scripts/god.sh configure'}</Text>}
            style={{ marginBottom: 12 }}
        />
    );

    const renderBuiltIns = () => (
        <>
            {status?.setup_mode && !!status.default_experiments?.length && (
                <Paragraph className="setup-roster-hint">{copy('choice.rosterHint')}</Paragraph>
            )}
            <div className="setup-built-in-list">
                {(status?.default_experiments || []).map((item) => (
                    <div className="setup-built-in-item" key={item.key}>
                        {desktop && artwork(item.image) && <img src={artwork(item.image)} alt="" />}
                        <Space direction="vertical" size={10} style={{ width: '100%' }}>
                            <Space wrap>
                                <Title level={4} style={{ margin: 0 }}>{defaultExperimentLabel(item)}</Title>
                                <Tag>{mapDisplayName((status?.maps || []).find((map) => map.map_id === item.map_id), item.map_id)}</Tag>
                            </Space>
                            <Text type="secondary">{defaultExperimentDescription(item)}</Text>
                            <Space wrap>
                                {!item.config_exists || (item.agent_count !== undefined && !item.agent_count) ? (
                                    <Text type="warning">{copy('choice.rosterUnavailable')}</Text>
                                ) : status?.setup_mode ? (
                                    <Button
                                        type="primary"
                                        icon={<PlayCircleOutlined />}
                                        disabled={!!launchPending || (!!startingBuiltin && startingBuiltin !== item.key)}
                                        loading={startingBuiltin === item.key}
                                        onClick={() => void startBuiltinExperiment(item)}
                                    >
                                        {copy('choice.quickStart')}
                                        {item.agent_count !== undefined && ' · ' + copy('choice.residents', { count: item.agent_count })}
                                    </Button>
                                ) : item.agent_count !== undefined && (
                                    <Tag>{copy('choice.residents', { count: item.agent_count })}</Tag>
                                )}
                                <Button
                                    icon={<EditOutlined />}
                                    disabled={!!launchPending || !!startingBuiltin}
                                    onClick={() => openBuiltinFromScratch(item)}
                                >
                                    {copy('choice.openDefault')}
                                </Button>
                            </Space>
                        </Space>
                    </div>
                ))}
            </div>
        </>
    );

    const renderBuiltInExperimentModal = () => (
        <Modal
            title={copy('choice.builtinModalTitle')}
            open={builtinModalOpen}
            onCancel={() => { if (!startingBuiltin) setBuiltinModalOpen(false); }}
            footer={null}
            width="min(860px, 92vw)"
        >
            {switchHelp}
            {renderBuiltIns()}
        </Modal>
    );

    const openDraft = async () => {
        if (draft) {
            setCurrentStep(4);
        } else if (!await loadLatestDraft(true)) {
            messageApi.info(copy('generate.noDraft'));
        }
    };

    const renderExperimentChoiceStep = () => (
        <Card className="setup-card setup-picker" title={copy('choice.title')}>
            {switchHelp || (status?.current_experiment?.hypothesis_id && (
                <Alert type="warning" showIcon message={copy('choice.notice')} style={{ marginBottom: 16 }} />
            ))}
            {desktop && renderBuiltIns()}
            <div className="setup-choice-grid">
                {!desktop && (
                    <Button
                        className="setup-choice"
                        icon={<ExperimentOutlined />}
                        disabled={!!launchPending}
                        onClick={() => setBuiltinModalOpen(true)}
                    >
                        {copy('choice.chooseBuiltin')}
                        <RightOutlined aria-hidden />
                    </Button>
                )}
                <Button
                    className="setup-choice"
                    icon={<ImportOutlined />}
                    disabled={!!launchPending || !!startingBuiltin}
                    onClick={() => setPackageImportOpen('experiment')}
                >
                    {copy('choice.importExperiment')}
                    <span className="setup-choice-note">{copy('choice.startOnInstall')}</span>
                    <RightOutlined aria-hidden />
                </Button>
                <Button
                    className="setup-choice"
                    icon={<EditOutlined />}
                    disabled={!!launchPending || !!startingBuiltin}
                    onClick={() => {
                        abandonPendingLaunch();
                        setCurrentStep(2);
                    }}
                >
                    {copy('choice.createCustom')}
                    <RightOutlined aria-hidden />
                </Button>
                {desktop && (draft || latestDraftAvailable) && (
                    <Button
                        className="setup-choice"
                        icon={<EditOutlined />}
                        disabled={!!launchPending || !!startingBuiltin}
                        onClick={() => void openDraft()}
                    >
                        {copy('generate.viewDraft')}
                        <RightOutlined aria-hidden />
                    </Button>
                )}
            </div>
        </Card>
    );

    const renderBasicsStep = () => (
        <Card className="setup-card" title={<Space>{copy('basics.title')}{help(copy('basics.notice'))}</Space>}>
            <Form
                form={basicsForm}
                layout="vertical"
                initialValues={basicsValues}
                onValuesChange={(changed, allValues) => {
                    const current = basicsRef.current;
                    if (changed.language) languageSelected.current = true;
                    if (changed.map_id || changed.language) {
                        const next = adaptExample(current, changed.map_id || current.map_id, changed.language);
                        basicsForm.setFieldsValue({ title: next.title, background: next.background });
                        syncBasicsValues({ ...current, ...allValues, title: next.title, background: next.background });
                    } else {
                        syncBasicsValues({ ...current, ...allValues });
                    }
                }}
            >
                <Row gutter={16}>
                    <Col xs={24} lg={8}>
                        <Form.Item
                            name="title"
                            label={formLabel(copy('basics.experimentTitle'), copy('basics.experimentTitleTooltip'))}
                        >
                            <Input placeholder={copy('basics.experimentTitlePlaceholder')} />
                        </Form.Item>
                    </Col>
                    <Col xs={24} lg={8}>
                        <Form.Item
                            label={formLabel(copy('basics.mapPackage'), copy('basics.mapPackageTooltip'))}
                        >
                            <div className="setup-map-picker">
                                <Form.Item name="map_id" noStyle>
                                    <Select
                                        options={mapOptions}
                                        placeholder="the_ville"
                                        optionFilterProp="label"
                                        showSearch
                                        style={{ width: '100%' }}
                                    />
                                </Form.Item>
                                <Tooltip title={copy('basics.importMap')}>
                                    <Button
                                        aria-label={copy('basics.importMap')}
                                        className="setup-map-import-button"
                                        icon={<ImportOutlined />}
                                        onClick={() => setPackageImportOpen('map')}
                                    />
                                </Tooltip>
                            </div>
                        </Form.Item>
                    </Col>
                    <Col xs={12} lg={4}>
                        <Form.Item
                            name="agent_count"
                            label={formLabel(copy('basics.agentCount'), copy('basics.agentCountTooltip'))}
                        >
                            <InputNumber min={1} max={50} placeholder="10" style={{ width: '100%' }} />
                        </Form.Item>
                    </Col>
                    <Col xs={12} lg={4}>
                        <Form.Item
                            name="language"
                            label={formLabel(copy('basics.outputLanguage'), copy('basics.outputLanguageTooltip'))}
                        >
                            <Select options={[{ value: 'zh', label: copy('basics.chinese') }, { value: 'en', label: copy('basics.english') }]} />
                        </Form.Item>
                    </Col>
                    <Col span={24}>
                        <Form.Item
                            name="background"
                            label={formLabel(copy('basics.background'), copy('basics.backgroundTooltip'))}
                        >
                            <Input.TextArea
                                rows={4}
                                placeholder={copy('basics.backgroundPlaceholder')}
                            />
                        </Form.Item>
                    </Col>
                </Row>
                <details className="setup-timing">
                    <summary>{copy('basics.timing')}</summary>
                    <Row gutter={16}>
                        <Col xs={12} lg={4}>
                            <Form.Item
                                name="num_steps"
                                label={formLabel(copy('basics.initialSteps'), copy('basics.initialStepsTooltip'))}
                            >
                                <InputNumber min={1} max={100} placeholder="4" style={{ width: '100%' }} />
                            </Form.Item>
                        </Col>
                        <Col xs={12} lg={4}>
                            <Form.Item
                                name="tick"
                                label={formLabel(copy('basics.tick'), copy('basics.tickTooltip'))}
                            >
                                <InputNumber min={1} placeholder="1800" style={{ width: '100%' }} />
                            </Form.Item>
                        </Col>
                        <Col xs={24} lg={8}>
                            <Form.Item
                                name="start_t"
                                label={formLabel(copy('basics.startTime'), copy('basics.startTimeTooltip'))}
                            >
                                <Input placeholder="2026-05-11T08:20:00+08:00" />
                            </Form.Item>
                        </Col>
                        <Col xs={12} lg={4}>
                            <Form.Item
                                name="movement_tiles_per_second"
                                label={formLabel(copy('basics.movementSpeed'), copy('basics.movementSpeedTooltip'))}
                            >
                                <InputNumber min={0.1} step={0.5} placeholder="8" style={{ width: '100%' }} />
                            </Form.Item>
                        </Col>
                        <Col xs={12} lg={4}>
                            <Form.Item
                                name="movement_min_steps_per_trip"
                                label={formLabel(copy('basics.minSteps'), copy('basics.minStepsTooltip'))}
                            >
                                <InputNumber min={1} placeholder="3" style={{ width: '100%' }} />
                            </Form.Item>
                        </Col>
                    </Row>
                </details>
            </Form>
            {selectedMap && (selectedMap.validation_status?.ok ? (
                <details className="setup-map-info">
                    <summary>{copy('basics.mapSummary', {
                        map: mapDisplayName(selectedMap),
                        locations: selectedMap.location_count,
                        interactions: selectedMap.interaction_count,
                        characters: selectedMap.character_count,
                    })}</summary>
                    <Text code>{mapManifestDescription(selectedMap)}</Text>
                </details>
            ) : (
                <Alert
                    type="warning"
                    showIcon
                    message={mapDisplayName(selectedMap)}
                    description={selectedMap.validation_status?.errors?.join(' ')}
                    style={{ marginBottom: 16 }}
                />
            ))}
            {selectedMap && selectedMap.character_count === 0 && (
                <Alert
                    type="info"
                    showIcon
                    message={copy('basics.noRoleImagesTitle')}
                    description={copy('basics.noRoleImagesDescription')}
                    style={{ marginBottom: 16 }}
                />
            )}
            <Space wrap className="setup-actions">
                <Button onClick={() => setCurrentStep(1)}>{copy('basics.back')}</Button>
                <Button
                    type="primary"
                    onClick={async () => {
                        try {
                            await persistBasicsFromForm();
                            setCurrentStep(3);
                        } catch {
                            // Ant Design has already marked the invalid fields.
                        }
                    }}
                >
                    {copy('basics.continue')}
                </Button>
            </Space>
        </Card>
    );

    const renderGenerateStep = () => (
        <Card className="setup-card" title={<Space>{copy('generate.title')}{help(copy('generate.description'))}</Space>}>
            <h2 className="setup-preview-title">{basicsValues.title}</h2>
            <dl className="setup-preview">
                <div><dt>{copy('basics.mapPackage')}</dt><dd>{mapDisplayName(selectedMap)}</dd></div>
                <div><dt>{copy('basics.agentCount')}</dt><dd>{basicsValues.agent_count}</dd></div>
                <div><dt>{copy('basics.outputLanguage')}</dt><dd>{copy(basicsValues.language === 'zh' ? 'basics.chinese' : 'basics.english')}</dd></div>
                <div><dt>{copy('basics.initialSteps')}</dt><dd>{basicsValues.num_steps}</dd></div>
                <div><dt>{copy('basics.tick')}</dt><dd>{basicsValues.tick}</dd></div>
                <div><dt>{copy('basics.startTime')}</dt><dd>{basicsValues.start_t}</dd></div>
                <div><dt>{copy('basics.movementSpeed')}</dt><dd>{basicsValues.movement_tiles_per_second}</dd></div>
                <div><dt>{copy('basics.minSteps')}</dt><dd>{basicsValues.movement_min_steps_per_trip}</dd></div>
            </dl>
            {basicsValues.background && <Paragraph className="setup-preview-background">{basicsValues.background}</Paragraph>}
            <Space wrap className="setup-actions">
                <Button onClick={() => setCurrentStep(2)} disabled={generating}>{copy('generate.back')}</Button>
                <Button
                    disabled={generating || (!draft && !latestDraftAvailable)}
                    onClick={() => void openDraft()}
                >
                    {copy('generate.viewDraft')}
                </Button>
                <Button type="primary" icon={<ThunderboltOutlined />} loading={generating} onClick={generateDraft}>
                    {copy('generate.generate')}
                </Button>
            </Space>
        </Card>
    );

    const renderEditStep = () => {
        if (!draft) {
            return (
                <Card className="setup-card">
                    <Alert type="info" showIcon message={copy('generate.noDraft')} />
                </Card>
            );
        }
        const env = getEnvModule(draft);
        const canUseFields = context && ['title', 'background'].every(
            key => context[key] === undefined || typeof context[key] === 'string',
        );
        const updateField = (key: 'title' | 'background', value: string) => {
            setContextInput(jsonStringify({ ...context, [key]: value }));
        };
        return (
            <Card className="setup-card" title={copy('edit.title')}>
                {draft.warnings?.length > 0 && (
                    <Alert
                        type="warning"
                        showIcon
                        message={copy('edit.mapWarning')}
                        description={draft.warnings.join(' ')}
                        style={{ marginBottom: 16 }}
                    />
                )}
                <Tabs
                    className="setup-edit-tabs"
                    tabBarGutter={screens.md === false ? 14 : undefined}
                    items={[
                        {
                            key: 'context',
                            label: copy(screens.md === false ? 'edit.shortContext' : 'edit.contextTab'),
                            children: (
                                <Space direction="vertical" size={14} style={{ width: '100%' }}>
                                    {canUseFields && !editSource ? (
                                        <>
                                            <label className="setup-context-field">
                                                {copy('basics.experimentTitle')}
                                                <Input
                                                    value={context.title ?? ''}
                                                    onChange={event => updateField('title', event.target.value)}
                                                    onBlur={saveContext}
                                                />
                                            </label>
                                            <label className="setup-context-field">
                                                {copy('edit.contextTab')}
                                                <Input.TextArea
                                                    autoSize={{ minRows: 4, maxRows: 12 }}
                                                    value={context.background ?? ''}
                                                    onChange={event => updateField('background', event.target.value)}
                                                    onBlur={saveContext}
                                                />
                                            </label>
                                        </>
                                    ) : (
                                        <Input.TextArea
                                            aria-label="experiment_context.json"
                                            rows={16}
                                            value={contextJsonText}
                                            status={contextJsonError ? 'error' : undefined}
                                            aria-invalid={Boolean(contextJsonError)}
                                            aria-describedby={contextJsonError ? 'setup-draft-error' : undefined}
                                            spellCheck={false}
                                            onChange={(event) => {
                                                setEditSource(true);
                                                setContextInput(event.target.value);
                                            }}
                                            onBlur={saveContext}
                                        />
                                    )}
                                    <Space>
                                        {canUseFields && (
                                            <Button type="link" className="setup-source-toggle" onClick={() => setEditSource(!editSource)}>
                                                {copy(editSource ? 'edit.showFields' : 'edit.showJson')}
                                            </Button>
                                        )}
                                        {help(copy('edit.contextNotice'))}
                                    </Space>
                                </Space>
                            ),
                        },
                        {
                            key: 'agents',
                            label: screens.md === false
                                ? copy('edit.shortAgents')
                                : copy('edit.agentsTab', { count: draft.init_config.agents.length }),
                            children: (
                                <>
                                    <Space wrap style={{ marginBottom: 12 }}>
                                        <Button type="primary" icon={<UserAddOutlined />} onClick={() => openAgentModal()}>
                                            {copy('edit.addAgent')}
                                        </Button>
                                        <Popconfirm title={copy('edit.roleImageConfirm')} disabled={completingRoleImages} onConfirm={() => void completeRoleImages()}>
                                            <Button loading={completingRoleImages}>{copy('edit.completeRoleImages')}</Button>
                                        </Popconfirm>
                                        <Space size={4}>
                                            <Text type="secondary">{copy('edit.roleImageCount', {
                                                completed: roleImageCount(draft.init_config.agents),
                                                total: draft.init_config.agents.length,
                                            })}</Text>
                                            {help(copy('edit.roleImageNotice'))}
                                        </Space>
                                    </Space>
                                    <Table
                                        rowKey="agent_id"
                                        columns={agentColumns}
                                        className="setup-agent-table"
                                        tableLayout="fixed"
                                        expandable={{
                                            columnWidth: 42,
                                            expandedRowRender: record => (
                                                <div className="setup-agent-details">
                                                    {screens.md === false && (
                                                        <>
                                                            <strong>{copy('edit.table.initialLocation')}</strong>
                                                            {initialLocation(record)}
                                                            <div>{copy(agentCharacterSprite(record) ? 'edit.roleImageReady' : 'edit.roleImageMissing')}</div>
                                                        </>
                                                    )}
                                                    <strong>{copy('edit.table.profile')}</strong>
                                                    <pre
                                                        className="setup-json-preview"
                                                        role="region"
                                                        aria-label={`${agentName(record)} · ${copy('edit.table.profile')}`}
                                                        tabIndex={0}
                                                    >{jsonStringify(record.kwargs?.profile)}</pre>
                                                </div>
                                            ),
                                        }}
                                        dataSource={draft.init_config.agents}
                                        pagination={{ pageSize: 8, hideOnSinglePage: true }}
                                    />
                                </>
                            ),
                        },
                        {
                            key: 'env',
                            label: copy(screens.md === false ? 'edit.shortEnvironment' : 'edit.envTab'),
                            children: (
                                <Row gutter={16}>
                                    <Col xs={24} lg={8}>
                                        <Text strong>{copy('edit.groupName')}</Text>
                                        <Input
                                            value={env.kwargs.default_group_name}
                                            onChange={(event) => updateEnvField('default_group_name', event.target.value)}
                                            style={{ marginTop: 8 }}
                                        />
                                    </Col>
                                    <Col xs={12} lg={8}>
                                        <Text strong>{copy('edit.movementSpeed')}</Text>
                                        <InputNumber
                                            value={env.kwargs.movement_tiles_per_second}
                                            min={0.1}
                                            step={0.5}
                                            onChange={(value) => updateEnvField('movement_tiles_per_second', value)}
                                            style={{ width: '100%', marginTop: 8 }}
                                        />
                                    </Col>
                                    <Col xs={12} lg={8}>
                                        <Text strong>{copy('edit.minSteps')}</Text>
                                        <InputNumber
                                            value={env.kwargs.movement_min_steps_per_trip}
                                            min={1}
                                            onChange={(value) => updateEnvField('movement_min_steps_per_trip', value)}
                                            style={{ width: '100%', marginTop: 8 }}
                                        />
                                    </Col>
                                </Row>
                            ),
                        },
                        {
                            key: 'steps',
                            label: copy('edit.stepsTab'),
                            children: (
                                <>
                                    <Input.TextArea
                                        rows={16}
                                        value={stepsJsonText}
                                        status={stepsJsonError ? 'error' : undefined}
                                        aria-invalid={Boolean(stepsJsonError)}
                                        aria-describedby={stepsJsonError ? 'setup-draft-error' : undefined}
                                        spellCheck={false}
                                        onChange={event => setStepsInput(event.target.value)}
                                        onBlur={saveSteps}
                                    />
                                </>
                            ),
                        },
                    ]}
                />
                <Space wrap className="setup-actions">
                    <Button onClick={() => setCurrentStep(3)}>{copy('edit.backToGenerate')}</Button>
                    <Button
                        type="primary"
                        disabled={!!draftJsonError}
                        onClick={() => {
                            const next = commitDraftJsonEdits();
                            if (next) {
                                setCurrentStep(5);
                            }
                        }}
                    >
                        {copy('edit.confirmLaunch')}
                    </Button>
                </Space>
                {draftErrorNotice}
            </Card>
        );
    };

    const renderConfirmStep = () => (
        <Card className="setup-card" title={copy('confirm.title')}>
            {draft ? (
                <>
                    <div className="setup-confirm-grid">
                        <div>
                            <Text type="secondary">{copy('confirm.experimentTitle')}</Text>
                            <Title level={4}>{String(draft.experiment_context.title || copy('confirm.customExperiment'))}</Title>
                        </div>
                        <div>
                            <Text type="secondary">{copy('confirm.agentCount')}</Text>
                            <Title level={4}>{draft.init_config.agents.length}</Title>
                        </div>
                        <div>
                            <Text type="secondary">{copy('confirm.workspace')}</Text>
                            <Paragraph copyable>{status?.workspace_path}</Paragraph>
                        </div>
                    </div>
                    <details className="setup-file-info">
                        <summary>{copy('confirm.safeCopyTitle')}</summary>
                        {copy('confirm.safeCopyDescription')}
                    </details>
                    <Space wrap className="setup-actions">
                        <Button disabled={publishing || !!launchPending} onClick={() => setCurrentStep(4)}>{copy('confirm.keepEditing')}</Button>
                        <Button
                            type="primary"
                            icon={<PlayCircleOutlined />}
                            loading={publishing}
                            disabled={!!draftJsonError || !!launchPending}
                            onClick={publishAndStart}
                        >
                            {copy('confirm.saveAndLaunch')}
                        </Button>
                    </Space>
                    {draftErrorNotice}
                </>
            ) : (
                <Alert type="info" showIcon message={copy('confirm.noPublishableDraft')} />
            )}
        </Card>
    );

    const stepItems = ['model', 'choose', 'params', 'generate', 'edit', 'launch'].map((step, index) => ({
        title: copy('steps.' + step),
        disabled: !!launchPending || !!startingBuiltin || generating || publishing || (index >= 4 && !draft),
    }));
    const shortPath = desktop && currentStep < 2;

    const content = [
        renderModelStep,
        renderExperimentChoiceStep,
        renderBasicsStep,
        renderGenerateStep,
        renderEditStep,
        renderConfirmStep,
    ][currentStep]();

    return (
        <div className="setup-page">
            {messageContextHolder}
            {currentStep !== 2 && <Form form={basicsForm} component={false} />}
            <header className="setup-header">
                <div className="setup-header-inner">
                    <Title level={1} aria-label={copy('header.title')}>
                        {logo && <img src={logo} width="32" height="36" alt="" />}
                        {screens.md === false ? 'GOD' : copy('header.title')}
                    </Title>
                    <Space wrap size={6}>
                        <LanguageToggle showLabel={screens.md !== false} />
                        <Button icon={<CompassOutlined />} onClick={() => navigate('/map-studio')}>
                            {copy('header.mapStudio')}
                        </Button>
                        {!status?.setup_mode && status?.current_experiment?.hypothesis_id && (
                            <Button onClick={() => navigate(`/pixel-replay/${status.current_experiment?.hypothesis_id}/${status.current_experiment?.experiment_id || '1'}?workspace_path=${encodeURIComponent(status.current_experiment?.workspace_path || status.workspace_path)}`)}>
                                {copy('header.openCurrent')}
                            </Button>
                        )}
                        <Button
                            icon={<ReloadOutlined />}
                            aria-label={copy('header.refreshStatus')}
                            title={copy('header.refreshStatus')}
                            onClick={loadStatus}
                            loading={loadingStatus}
                            disabled={modelBusy}
                        />
                    </Space>
                </div>
            </header>
            <main className="setup-shell">
                <nav hidden={!!launchPending} className={shortPath ? 'setup-steps setup-steps-short' : 'setup-steps'} aria-label={copy('steps.nav')}>
                    {screens.md === false ? (
                        <Select
                            aria-label={copy('steps.nav')}
                            value={currentStep}
                            style={{ width: '100%' }}
                            onChange={next => void goToStep(next)}
                            options={stepItems.map(({ title, disabled }, value) => ({
                                value, disabled, label: [value + 1, '/', stepItems.length, title].join(' '),
                            }))}
                        />
                    ) : (
                        <Steps
                            size="small"
                            current={currentStep}
                            items={shortPath ? stepItems.slice(0, 2) : stepItems}
                            onChange={next => void goToStep(next)}
                        />
                    )}
                </nav>
                {launchPending && (
                    <LaunchNotice
                        key={launchPending.startedAt}
                        pending={launchPending}
                        restored={launchPending === restoredPendingLaunch}
                        name={launching ? defaultExperimentLabel(launching)
                            : current?.hypothesis_id === launchPending.hypothesis_id ? currentName : undefined}
                        preview={desktop && launching ? artwork(launching.image) : undefined}
                        onReady={openLiveSession}
                        onDismiss={(returnToModel) => {
                            abandonPendingLaunch();
                            if (returnToModel) {
                                setCurrentStep(0);
                                void loadStatus();
                            }
                        }}
                    />
                )}
                <div hidden={!!launchPending} className={desktop && currentStep === 0 ? 'setup-entry' : undefined}>
                    {content}
                    {desktop && currentStep === 0 && examples}
                </div>
            </main>
            {draft && agentInitialValues && (
                <React.Suspense fallback={<Spin fullscreen />}>
                    <AgentEditorModal
                        open={agentModalOpen}
                        editingAgentId={editingAgentId}
                        initialValues={agentInitialValues}
                        width={980}
                        minAgentId={1}
                        experimentContext={draft.experiment_context}
                        mapId={selectedMapId}
                        mapLocations={mapLocations}
                        existingAgents={draft.init_config.agents}
                        initialLocation={editingAgentId === null ? undefined : getEnvModule(draft).kwargs.initial_locations?.[String(editingAgentId)]}
                        defaultInitialLocation={locationOptions[0]?.value}
                        onSave={saveAgent}
                        onCancel={() => setAgentModalOpen(false)}
                    />
                </React.Suspense>
            )}
            {!desktop && renderBuiltInExperimentModal()}
            <PackageImportModal
                open={Boolean(packageImportOpen)}
                expectedType={packageImportOpen || undefined}
                startExperimentOnInstall={packageImportOpen === 'experiment'}
                onCancel={() => setPackageImportOpen(false)}
                onInstalled={handlePackageInstalled}
            />
        </div>
    );
}

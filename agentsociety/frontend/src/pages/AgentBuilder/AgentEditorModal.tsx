import React, { useEffect, useMemo, useState } from 'react';
import {
    Alert,
    Button,
    Collapse,
    Form,
    Input,
    InputNumber,
    Modal,
    Popconfirm,
    Select,
    Space,
    Steps,
    Tag,
    Tooltip,
    Typography,
    Upload,
    message,
} from 'antd';
import {
    BgColorsOutlined,
    CheckCircleOutlined,
    CheckOutlined,
    DownloadOutlined,
    EditOutlined,
    ExperimentOutlined,
    ImportOutlined,
    PictureOutlined,
    ReloadOutlined,
    RobotOutlined,
    SaveOutlined,
    UploadOutlined,
    UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { fetchCustom, resolveAppUrl } from '../../components/fetch';
import PackageImportModal from '../../components/PackageImportModal';
import ImageModelField from '../../components/ImageModelField';
import { emptyImageConfig, updateImageConfig } from '../../utils/imageConfig';
import { localizeMapDisplayName, localizeMapLocationName } from '../../utils/runtimeLocalization';
import {
    copyResident,
    jsonStringify,
    nameTaken,
    parseJsonObject,
    type AgentClassInfo,
    type AgentFormValues,
    type AgentRecord,
} from './agentEditor';
import './agentStudio.css';

const { Text, Paragraph } = Typography;

export type AgentStudioLocation = {
    id: string;
    name: string;
    aliases?: string[];
    localized?: Record<string, Record<string, unknown>>;
    interaction_ids?: string[];
};

export type AgentEditorSaveMeta = {
    initial_location?: string;
    duplicate?: boolean;
};

type AgentEditorModalProps = {
    open: boolean;
    editingAgentId: number | null;
    initialValues: AgentFormValues | null;
    agentClasses?: AgentClassInfo[];
    width?: number;
    minAgentId?: number;
    experimentContext?: Record<string, any>;
    mapId?: string;
    mapLocations?: AgentStudioLocation[];
    existingAgents?: AgentRecord[];
    initialLocation?: string;
    defaultInitialLocation?: string;
    onCancel: () => void;
    onSave: (agent: AgentRecord, meta?: AgentEditorSaveMeta) => void | Promise<void>;
};

type StudioOption = {
    id: string;
    label: string;
    description?: string;
};

type StudioGroup = {
    id: string;
    title: string;
    step: 'identity' | 'appearance' | 'personality' | 'daily';
    allow_custom: boolean;
    options: StudioOption[];
};

type StudioGenerateResponse = {
    groups: StudioGroup[];
    selected_choices: Record<string, string>;
    profile_patch: Record<string, any>;
    initial_location: string;
    warnings?: string[];
    character_asset?: CharacterAsset | null;
};

type CharacterAsset = {
    sprite_name: string;
    filename: string;
    image_url: string;
    frame_width: number;
    frame_height: number;
    source_photo_name?: string | null;
    generated_from_photo?: boolean;
    preview_data_url?: string | null;
    source?: Record<string, unknown>;
};

type AgentPackSprite = {
    path: string;
    image_url?: string;
    name?: string;
    frame_width?: number;
    frame_height?: number;
};

type AgentPackAgent = {
    id: string;
    name: string;
    profile?: Record<string, any>;
    runtime?: {
        agent_type?: string;
        kwargs?: Record<string, any>;
    };
    sprite?: AgentPackSprite;
};

type AgentPackSummary = {
    pack_id: string;
    display_name: string;
    scope: 'global' | 'map';
    map_id?: string | null;
    agents: AgentPackAgent[];
};

const agentPackAgentSelectionKey = (pack: AgentPackSummary, agent: AgentPackAgent) => JSON.stringify({
    scope: pack.scope,
    map_id: pack.map_id || null,
    pack_id: pack.pack_id,
    agent_id: agent.id,
});

const parseAgentPackAgentSelectionKey = (value?: string) => {
    if (!value) return null;
    try {
        const parsed = JSON.parse(value);
        if (!parsed || typeof parsed !== 'object') return null;
        return {
            scope: String(parsed.scope || ''),
            map_id: parsed.map_id ? String(parsed.map_id) : null,
            pack_id: String(parsed.pack_id || ''),
            agent_id: String(parsed.agent_id || ''),
        };
    } catch {
        return null;
    }
};

const allStepKeys = ['seed', 'identity', 'appearance', 'personality', 'daily', 'review'] as const;
type StepKey = typeof allStepKeys[number];
type ChoiceStepKey = Exclude<StepKey, 'seed' | 'review'>;

const stepIcons: Record<StepKey, React.ReactNode> = {
    seed: <RobotOutlined />,
    identity: <UserOutlined />,
    appearance: <BgColorsOutlined />,
    personality: <ExperimentOutlined />,
    daily: <ReloadOutlined />,
    review: <CheckCircleOutlined />,
};

const safeParseObject = (value: string, fallback: Record<string, any>) => {
    try {
        return parseJsonObject(value, 'json');
    } catch {
        return fallback;
    }
};

const asRecord = (value: unknown): Record<string, any> => (
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {}
);

const compactRecord = (value: Record<string, any>) => (
    Object.fromEntries(
        Object.entries(value).filter(([, item]) => item !== undefined && item !== null && item !== '')
    )
);

const storableCharacterAsset = (asset?: CharacterAsset | null): CharacterAsset | null => {
    if (!asset) return null;
    const cleaned = compactRecord({
        sprite_name: asset.sprite_name,
        filename: asset.filename,
        image_url: asset.image_url,
        frame_width: asset.frame_width,
        frame_height: asset.frame_height,
        source_photo_name: asset.source_photo_name,
        generated_from_photo: asset.generated_from_photo,
        source: asset.source,
    }) as CharacterAsset;
    return cleaned.sprite_name && cleaned.filename ? cleaned : null;
};

const valueForOption = (group: StudioGroup, option: StudioOption) => (
    group.id === 'initial_location' ? option.id : option.label
);

const withPersistentChoice = (group: StudioGroup, value: string) => {
    const choice = value.trim();
    if (!choice) return group;
    const exists = group.options.some((option) => valueForOption(group, option) === choice);
    if (exists) return group;
    return {
        ...group,
        options: [{ id: `selected_${group.id}`, label: choice }, ...group.options],
    };
};

const labelForChoice = (group: StudioGroup | undefined, value: string) => {
    if (!group) return value;
    return group.options.find((option) => valueForOption(group, option) === value)?.label || value;
};

const firstLocationId = (locations: AgentStudioLocation[], fallback?: string) => (
    fallback || locations[0]?.id || ''
);

const shortText = (value: unknown, max = 180) => {
    const text = String(value || '').trim();
    return text.length > max ? `${text.slice(0, max)}...` : text;
};

const studioGroupMeta = (language: string): Record<string, { title: string; step: ChoiceStepKey; allow_custom: boolean }> => {
    const zh = !language.startsWith('en');
    return {
        identity_role: { title: zh ? '身份角色' : 'Role', step: 'identity', allow_custom: true },
        identity_function: { title: zh ? '剧情功能' : 'Scenario function', step: 'identity', allow_custom: true },
        appearance_form: { title: zh ? '形体' : 'Body', step: 'appearance', allow_custom: true },
        appearance_eyes: { title: zh ? '眼神' : 'Eyes', step: 'appearance', allow_custom: true },
        appearance_hair: { title: zh ? '发型' : 'Hair', step: 'appearance', allow_custom: true },
        appearance_style: { title: zh ? '服装风格' : 'Style', step: 'appearance', allow_custom: true },
        personality_core: { title: zh ? '核心性格' : 'Core personality', step: 'personality', allow_custom: true },
        personality_social: { title: zh ? '社交方式' : 'Social style', step: 'personality', allow_custom: true },
        personality_decision: { title: zh ? '决策倾向' : 'Decision style', step: 'personality', allow_custom: true },
        personality_mood: { title: zh ? '情绪底色' : 'Mood', step: 'personality', allow_custom: true },
        routine_goal: { title: zh ? '日常目标' : 'Daily goal', step: 'daily', allow_custom: true },
        routine_habit: { title: zh ? '日常习惯' : 'Daily habit', step: 'daily', allow_custom: true },
        relationship_style: { title: zh ? '关系习惯' : 'Relationship habit', step: 'daily', allow_custom: true },
        initial_location: { title: zh ? '初始位置' : 'Initial location', step: 'daily', allow_custom: false },
    };
};

const semanticGroupsForChoice = (groupId: string) => {
    if (groupId.startsWith('identity_')) return ['identity'];
    if (groupId.startsWith('personality_')) return ['personality'];
    if (groupId === 'routine_goal' || groupId === 'routine_habit' || groupId === 'initial_location') return ['routine'];
    if (groupId === 'relationship_style') return ['relationships'];
    return [];
};

const knownContextText: Record<string, Record<'en' | 'zh', string>> = {
    '上帝模式小镇 · 维尔普通工作日': {
        en: 'GOD Town · The Ville Ordinary Workday',
        zh: '上帝模式小镇 · 维尔普通工作日',
    },
    '晚春的一个工作日清晨 8:20。维尔小镇是一个 200 多人的小镇，10 位常住居民彼此熟识但不黏腻。天气晴朗微风，温度 18 摄氏度。镇上没有突发事件，是一段反映自然节奏的日常切片。': {
        en: 'A late-spring weekday morning at 8:20. The Ville is a town of just over 200 people, where 10 standing residents know one another well without being clingy. The weather is sunny with a light breeze at 18°C. Nothing unusual is happening in town; this is a natural slice of everyday life.',
        zh: '晚春的一个工作日清晨 8:20。维尔小镇是一个 200 多人的小镇，10 位常住居民彼此熟识但不黏腻。天气晴朗微风，温度 18 摄氏度。镇上没有突发事件，是一段反映自然节奏的日常切片。',
    },
    '北大校园日常观察': {
        en: 'PKU Campus Daily Observation',
        zh: '北大校园日常观察',
    },
    '2026-05-15，北京大学燕园。现在是一个普通周五上午，校园居民只知道自己的课程、科研、食堂、社团、宿舍和日常安排。后续公共事件只有在校内通知出现后才进入角色认知。': {
        en: 'May 15, 2026, Peking University Yanyuan. It is an ordinary Friday morning. Campus residents only know about their classes, research, canteens, clubs, dorms, and daily routines. Later public events enter character awareness only after an official campus notice appears.',
        zh: '2026-05-15，北京大学燕园。现在是一个普通周五上午，校园居民只知道自己的课程、科研、食堂、社团、宿舍和日常安排。后续公共事件只有在校内通知出现后才进入角色认知。',
    },
};

const localeKey = (language: string): 'en' | 'zh' => (language.startsWith('en') ? 'en' : 'zh');

const localizedContextValue = (
    context: Record<string, any>,
    field: 'title' | 'background' | 'world_setting',
    language: string,
) => {
    const locale = localeKey(language);
    const localized = context.localized?.[locale]?.[field];
    const raw = String(localized || context[field] || '').trim();
    return knownContextText[raw]?.[locale] || raw;
};

const absoluteAssetUrl = (url?: string) => {
    if (!url) return '';
    if (/^https?:\/\//i.test(url)) return url;
    const base = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
    const path = url.startsWith('/') ? url : `/${url}`;
    return base ? `${base}${path}` : resolveAppUrl(path);
};

const basename = (path: string) => path.split('/').filter(Boolean).pop() || path;
const stem = (filename: string) => filename.replace(/\.[^.]+$/, '');
const slugify = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '') || 'agent-pack';

export const AgentEditorModal: React.FC<AgentEditorModalProps> = ({
    open,
    editingAgentId,
    initialValues,
    agentClasses = [],
    width = 980,
    minAgentId = 0,
    experimentContext = {},
    mapId = 'the_ville',
    mapLocations = [],
    existingAgents = [],
    initialLocation,
    defaultInitialLocation,
    onCancel,
    onSave,
}) => {
    const { t, i18n } = useTranslation();
    const fieldPrefix = React.useId();
    const copy = (key: string, values?: Record<string, unknown>) => t(`agentBuilder.studio.${key}`, values) as string;
    const [stepIndex, setCurrentStep] = useState(0);
    const [duplicating, setDuplicating] = useState(false);
    const [saving, setSaving] = useState(false);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const [original, setOriginal] = useState<AgentFormValues & { prompt: string; mbti: string; location: string }>();
    const [agentId, setAgentId] = useState(1);
    const [agentType, setAgentType] = useState('JiuwenClawAgent');
    const [name, setName] = useState('');
    const [sourcePrompt, setSourcePrompt] = useState('');
    const [mbti, setMbti] = useState('');
    const [photoName, setPhotoName] = useState('');
    const [photoFile, setPhotoFile] = useState<File | null>(null);
    const [photoPreviewUrl, setPhotoPreviewUrl] = useState('');
    const [photoApplied, setPhotoApplied] = useState(false);
    const pendingPhoto = Boolean(photoFile && !photoApplied);
    const photoLabel = photoFile?.name || photoName;
    const [characterAsset, setCharacterAsset] = useState<CharacterAsset | null>(null);
    const [imageConfig, setImageConfig] = useState(emptyImageConfig);
    const [defaultImageModel, setDefaultImageModel] = useState('');
    const [groups, setGroups] = useState<StudioGroup[]>([]);
    const [selectedChoices, setSelectedChoices] = useState<Record<string, string>>({});
    const [customChoices, setCustomChoices] = useState<Record<string, string>>({});
    const [initialLocationValue, setInitialLocationValue] = useState(firstLocationId(mapLocations, defaultInitialLocation));
    const [profileJsonText, setProfileJsonText] = useState('{}');
    const [kwargsJsonText, setKwargsJsonText] = useState('{}');
    const [customEditingGroup, setCustomEditingGroup] = useState<string | null>(null);
    const [customText, setCustomText] = useState('');
    const generationScope = React.useRef<AbortController | null>(null);
    const [generating, setGenerating] = useState(false);
    const [characterGenerating, setCharacterGenerating] = useState(false);
    const [generationRound, setGenerationRound] = useState(0);
    const [warnings, setWarnings] = useState<string[]>([]);
    const [autoGeneratePending, setAutoGeneratePending] = useState(false);
    const [touchedSemanticGroups, setTouchedSemanticGroups] = useState<Set<string>>(() => new Set());
    const [agentPacks, setAgentPacks] = useState<AgentPackSummary[]>([]);
    const [agentPacksLoading, setAgentPacksLoading] = useState(false);
    const [selectedPackAgent, setSelectedPackAgent] = useState<string>();
    const [agentPackZipImportOpen, setAgentPackZipImportOpen] = useState(false);

    const dirty = open && original && Boolean(
        duplicating || agentId !== original.agent_id || name !== original.name || agentType !== original.agent_type ||
        sourcePrompt !== original.prompt || mbti !== original.mbti || initialLocationValue !== original.location ||
        profileJsonText !== original.profile_json || kwargsJsonText !== original.kwargs_json || photoFile ||
        (customEditingGroup && customText.trim())
    );
    useEffect(() => {
        if (!dirty) return;
        const warnOnExit = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = true;
        };
        window.addEventListener('beforeunload', warnOnExit);
        return () => window.removeEventListener('beforeunload', warnOnExit);
    }, [dirty]);
    const requestClose = () => {
        if (saving) return;
        if (dirty) setConfirmDiscard(true);
        else onCancel();
    };

    const profileForView = useMemo(() => safeParseObject(profileJsonText, {}), [profileJsonText]);
    const appearanceForView = asRecord(profileForView.appearance);
    const hasExistingSprite = Boolean(appearanceForView.character_sprite);
    // A local selection is provisional. Only a generated image replaces the saved appearance.
    const hasVisualReference = Boolean(photoName || characterAsset || hasExistingSprite);
    const stepKeys = useMemo<StepKey[]>(() => (
        hasVisualReference ? allStepKeys.filter((key) => key !== 'appearance') : [...allStepKeys]
    ), [hasVisualReference]);
    // A late image result can remove the appearance step while the review is open.
    const currentStep = Math.min(stepIndex, stepKeys.length - 1);
    const currentStepKey = stepKeys[currentStep];

    const stepHeading = React.useRef<HTMLDivElement>(null);
    const photoAction = React.useRef<React.ComponentRef<typeof Button>>(null);
    const previousView = React.useRef({ open, currentStep, pendingPhoto });
    React.useLayoutEffect(() => {
        const previous = previousView.current;
        previousView.current = { open, currentStep, pendingPhoto };
        if (!open || !previous.open) return;
        // Next and Remove disappear on activation. Keep keyboard focus inside the dialog.
        if (previous.currentStep !== currentStep) stepHeading.current?.focus();
        else if (previous.pendingPhoto && !photoFile) photoAction.current?.focus();
    }, [open, currentStep, pendingPhoto, photoFile]);

    const visibleGroups = useMemo(() => (
        groups.filter((group) => group.step === currentStepKey)
    ), [currentStepKey, groups]);

    const groupById = useMemo(() => {
        const map = new Map<string, StudioGroup>();
        groups.forEach((group) => map.set(group.id, group));
        return map;
    }, [groups]);

    const contextTitle = localizedContextValue(experimentContext, 'title', i18n.language) || copy('currentExperiment');
    const contextBackground = localizedContextValue(experimentContext, 'background', i18n.language)
        || localizedContextValue(experimentContext, 'world_setting', i18n.language);
    const selectedLocationLabel = labelForChoice(groupById.get('initial_location'), initialLocationValue);
    const agentPackOptions = useMemo(() => agentPacks.flatMap((pack) => (
        (pack.agents || []).map((agent) => {
            const scopedMap = pack.scope === 'map'
                ? localizeMapDisplayName({ map_id: pack.map_id || mapId, display_name: pack.map_id || mapId }, i18n.language)
                : '';
            return {
                value: agentPackAgentSelectionKey(pack, agent),
                label: `${agent.name || agent.id} · ${pack.display_name}${scopedMap ? ` (${scopedMap})` : ''}`,
            };
        })
    )), [agentPacks, i18n.language, mapId]);

    const selectedPackAgentRecord = useMemo(() => {
        const selected = parseAgentPackAgentSelectionKey(selectedPackAgent);
        if (!selected) return null;
        const pack = agentPacks.find((item) => (
            item.pack_id === selected.pack_id
            && item.scope === selected.scope
            && (item.map_id || null) === selected.map_id
        ));
        const agent = pack?.agents.find((item) => String(item.id) === selected.agent_id);
        return pack && agent ? { pack, agent } : null;
    }, [agentPacks, selectedPackAgent]);

    const reloadAgentPacks = async () => {
        setAgentPacksLoading(true);
        try {
            const response = await fetchCustom(`/api/v1/god/agent-packs?map_id=${encodeURIComponent(mapId)}`);
            if (!response.ok) throw new Error(await response.text());
            const payload = await response.json();
            setAgentPacks(Array.isArray(payload.agent_packs) ? payload.agent_packs : []);
        } catch (error) {
            setAgentPacks([]);
            message.warning(copy('agentHubLoadFailed', { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            setAgentPacksLoading(false);
        }
    };

    const packAssetUrl = (pack: AgentPackSummary, sprite?: AgentPackSprite) => {
        if (!sprite?.path) return '';
        const query = pack.scope === 'map' && pack.map_id ? `?map_id=${encodeURIComponent(pack.map_id)}` : '';
        return resolveAppUrl(`/api/v1/god/agent-packs/${encodeURIComponent(pack.pack_id)}/assets/${sprite.path}${query}`);
    };

    const buildLocalGroups = (
        nextSelected: Record<string, string>,
        nextCustom: Record<string, string>,
    ): StudioGroup[] => {
        const meta = studioGroupMeta(i18n.language);
        const locale = localeKey(i18n.language);
        return Object.entries(meta).map(([id, item]) => {
            if (id === 'initial_location') {
                return {
                    id,
                    title: item.title,
                    step: item.step,
                    allow_custom: false,
                    options: mapLocations.map((location) => ({
                        id: location.id,
                        label: localizeMapLocationName(mapId, location, i18n.language),
                    })),
                };
            }
            const values = [nextCustom[id], nextSelected[id]].filter((value): value is string => Boolean(value));
            const options = Array.from(new Set(values)).map((value, index) => ({
                id: `stored_${id}_${index}`,
                label: value,
            }));
            return {
                id,
                title: item.title,
                step: item.step,
                allow_custom: item.allow_custom,
                options,
            };
        });
    };

    const withStoredChoices = (
        sourceGroups: StudioGroup[],
        nextSelected: Record<string, string>,
        nextCustom: Record<string, string>,
    ) => {
        const baseGroups = sourceGroups.length ? sourceGroups : buildLocalGroups(nextSelected, nextCustom);
        return baseGroups.map((group) => {
            if (group.id === 'initial_location') {
                return group.options.length ? group : buildLocalGroups(nextSelected, nextCustom).find((item) => item.id === group.id) || group;
            }
            return [nextCustom[group.id], nextSelected[group.id]]
                .filter((value): value is string => Boolean(value))
                .reduce((current, value) => withPersistentChoice(current, value), group);
        });
    };

    const assetFromProfile = (profile: Record<string, any>): CharacterAsset | null => {
        const studio = asRecord(profile.agent_studio);
        const source = asRecord(studio.source);
        const existingAsset = studio.character_asset || source.character_asset || asRecord(profile.appearance).character_asset;
        if (existingAsset && typeof existingAsset === 'object' && typeof existingAsset.sprite_name === 'string') {
            return existingAsset as CharacterAsset;
        }
        const appearance = asRecord(profile.appearance);
        const spriteName = String(appearance.character_sprite || '').trim();
        if (!spriteName) return null;
        const filename = String(appearance.character_sprite_filename || `${spriteName}.png`);
        return {
            sprite_name: spriteName,
            filename,
            image_url: `/api/v1/god/setup/agent-studio/characters/${encodeURIComponent(mapId)}/${encodeURIComponent(filename)}`,
            frame_width: 32,
            frame_height: 32,
            source: asRecord(appearance.character_sprite_source),
        };
    };

    const buildStudioDraft = (
        profile: Record<string, any>,
        studio: Record<string, any>,
        nextInitialLocation?: string,
    ) => {
        const appearance = asRecord(profile.appearance);
        const personality = asRecord(profile.personality);
        const routine = asRecord(profile.routine);
        const selected = { ...asRecord(studio.selected_choices) } as Record<string, string>;
        const custom = { ...asRecord(studio.custom_choices) } as Record<string, string>;
        const legacyChoices: Record<string, unknown> = {
            identity_role: profile.role,
            identity_function: profile.scenario_role || profile.role,
            appearance_form: appearance.form,
            appearance_eyes: appearance.eyes,
            appearance_hair: appearance.hair,
            appearance_style: appearance.style,
            personality_core: personality.core || profile.persona,
            personality_social: personality.social,
            personality_decision: personality.decision,
            personality_mood: personality.mood,
            routine_goal: routine.goal || profile.goal,
            routine_habit: routine.habit || profile.daily_routine,
            relationship_style: routine.relationship_style || profile.relationships,
        };
        Object.entries(legacyChoices).forEach(([id, raw]) => {
            const value = String(raw || '').trim();
            if (!value) return;
            if (!selected[id]) selected[id] = value;
            if (!custom[id] && !asRecord(studio.selected_choices)[id]) custom[id] = value;
        });
        selected.initial_location = String(
            nextInitialLocation
            || selected.initial_location
            || routine.initial_location
            || firstLocationId(mapLocations, defaultInitialLocation)
        );
        const storedGroups = Array.isArray(studio.groups) ? studio.groups as StudioGroup[] : [];
        return {
            selected,
            custom,
            groups: withStoredChoices(storedGroups, selected, custom),
        };
    };

    const mergeProfilePatch = (
        currentProfile: Record<string, any>,
        patch: Record<string, any>,
        nextSelected: Record<string, string>,
        nextCustom: Record<string, string>,
        nextCharacterAsset: CharacterAsset | null = characterAsset,
        nextPhotoName = photoName,
        nextName = name,
    ) => {
        const patchAppearance = asRecord(patch.appearance);
        const storedCharacterAsset = storableCharacterAsset(nextCharacterAsset);
        const nextAppearance: Record<string, any> = {
            ...asRecord(currentProfile.appearance),
            ...patchAppearance,
        };
        if (storedCharacterAsset) {
            nextAppearance.character_asset = storedCharacterAsset;
            nextAppearance.character_sprite = storedCharacterAsset.sprite_name;
            nextAppearance.character_sprite_filename = storedCharacterAsset.filename;
            nextAppearance.character_sprite_source = storedCharacterAsset.source || {};
        }
        const currentStudio = asRecord(currentProfile.agent_studio);
        const patchStudio = asRecord(patch.agent_studio);
        const { groups: _currentGroups, ...currentStudioRest } = currentStudio;
        const { groups: _patchGroups, ...patchStudioRest } = patchStudio;
        const { appearance: _patchAppearance, agent_studio: _patchAgentStudio, ...patchRest } = patch;
        return {
            ...currentProfile,
            ...patchRest,
            appearance: nextAppearance,
            name: nextName || patch.name || currentProfile.name,
            scenario: patch.scenario || currentProfile.scenario || contextBackground,
            agent_studio: {
                version: 1,
                ...currentStudioRest,
                ...patchStudioRest,
                source: {
                    ...asRecord(currentStudio.source),
                    ...asRecord(patchStudio.source),
                    prompt: sourcePrompt,
                    mbti: mbti || undefined,
                    photo_name: nextPhotoName || undefined,
                    character_asset: storedCharacterAsset || undefined,
                },
                selected_choices: nextSelected,
                custom_choices: nextCustom,
                map_id: mapId,
                character_asset: storedCharacterAsset || undefined,
            },
        };
    };

    const applyProfilePatch = (
        patch: Record<string, any>,
        nextSelected: Record<string, string>,
        nextCustom: Record<string, string>,
        nextCharacterAsset: CharacterAsset | null = characterAsset,
        nextPhotoName = photoName,
        nextName = name,
    ) => {
        const currentProfile = safeParseObject(profileJsonText, {});
        setProfileJsonText(jsonStringify(mergeProfilePatch(
            currentProfile,
            patch,
            nextSelected,
            nextCustom,
            nextCharacterAsset,
            nextPhotoName,
            nextName,
        )));
    };

    const patchFromSelections = (
        nextSelected: Record<string, string>,
        nextCustom: Record<string, string>,
        nextGroups = groups,
        nextCharacterAsset: CharacterAsset | null = characterAsset,
        nextPhotoName = photoName,
        semanticScope?: 'all' | Set<string>,
    ) => {
        const label = (id: string) => labelForChoice(nextGroups.find((group) => group.id === id), nextSelected[id] || '');
        const role = label('identity_role') || 'participant';
        const functionLabel = label('identity_function') || role;
        const core = label('personality_core');
        const social = label('personality_social');
        const decision = label('personality_decision');
        const mood = label('personality_mood');
        const goal = label('routine_goal');
        const habit = label('routine_habit');
        const relation = label('relationship_style');
        const location = labelForChoice(nextGroups.find((group) => group.id === 'initial_location'), nextSelected.initial_location || initialLocationValue);
        const zh = !i18n.language.startsWith('en');
        const includeSemantic = (key: string) => semanticScope === 'all' || Boolean(semanticScope?.has(key));
        const storedCharacterAsset = storableCharacterAsset(nextCharacterAsset);
        const appearancePatch = compactRecord({
            ...(hasVisualReference ? {} : {
                form: label('appearance_form'),
                eyes: label('appearance_eyes'),
                hair: label('appearance_hair'),
                style: label('appearance_style'),
            }),
            photo_reference: nextPhotoName || undefined,
            character_asset: storedCharacterAsset || undefined,
            character_sprite: nextCharacterAsset?.sprite_name,
            character_sprite_filename: nextCharacterAsset?.filename,
            character_sprite_source: nextCharacterAsset?.source,
        });
        const patch: Record<string, any> = {
            name,
            mbti: mbti || undefined,
            appearance: appearancePatch,
            personality: compactRecord({ core, social, decision, mood }),
            routine: compactRecord({
                goal,
                habit,
                relationship_style: relation,
                initial_location: nextSelected.initial_location || initialLocationValue,
                initial_location_label: location,
            }),
            agent_studio: {
                version: 1,
                source: { prompt: sourcePrompt, mbti, photo_name: nextPhotoName, character_asset: storedCharacterAsset },
                selected_choices: nextSelected,
                custom_choices: nextCustom,
                map_id: mapId,
                character_asset: storedCharacterAsset,
            },
        };
        if (includeSemantic('identity')) {
            patch.role = role;
            patch.scenario_role = functionLabel;
        }
        if (includeSemantic('personality')) {
            const personaParts = zh
                ? [
                    core,
                    social,
                    decision ? `倾向于${decision}` : '',
                    mood ? `情绪底色是${mood}` : '',
                    sourcePrompt ? `设定种子：${sourcePrompt}` : '',
                ]
                : [
                    core,
                    social,
                    decision ? `tends toward ${decision}` : '',
                    mood ? `emotional tone: ${mood}` : '',
                    sourcePrompt ? `Seed: ${sourcePrompt}` : '',
                ];
            patch.persona = `${personaParts.filter(Boolean).join(zh ? '，' : '; ')}${zh ? '。' : '.'}`;
        }
        if (includeSemantic('routine')) {
            patch.goal = goal;
            const routineParts = zh
                ? [
                    habit,
                    location ? `常在${location}附近活动` : '',
                    goal ? `围绕“${goal}”安排日常` : '',
                ]
                : [
                    habit,
                    location ? `usually acts around ${location}` : '',
                    goal ? `organizes the day around "${goal}"` : '',
                ];
            patch.daily_routine = `${routineParts.filter(Boolean).join(zh ? '，' : '; ')}${zh ? '。' : '.'}`;
        }
        if (includeSemantic('relationships')) {
            patch.relationships = zh
                ? `关系习惯是${relation}，会根据当前实验背景和其他居民反应调整互动。`
                : `Relationship habit: ${relation}; adapts to the current scenario and other residents' reactions.`;
        }
        if (semanticScope === 'all') {
            patch.constraints = zh
                ? '只能使用当前地图已有地点行动；地图外概念会转译为当前地图内的行为。'
                : 'Use only locations available on the current map; off-map concepts are translated into behavior on this map.';
            patch.scenario = contextBackground;
        }
        return patch;
    };

    const requestGeneration = async (
        nextRound = generationRound,
        lockedChoices = selectedChoices,
        nextCustom = customChoices,
        rerollGroupId?: string,
    ) => {
        const signal = generationScope.current?.signal;
        if (!signal || signal.aborted) return;
        setGenerating(true);
        try {
            const response = await fetchCustom('/api/v1/god/setup/agent-studio/generate', {
                signal,
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    experiment_context: experimentContext,
                    map_id: mapId,
                    map_locations: mapLocations,
                    existing_agents: existingAgents,
                    language: i18n.language,
                    source: {
                        prompt: sourcePrompt,
                        mbti,
                        photo_name: photoName,
                        character_asset: storableCharacterAsset(characterAsset),
                        round: nextRound,
                        reroll_group: rerollGroupId,
                    },
                    locked_choices: lockedChoices,
                    custom_choices: nextCustom,
                }),
            });
            if (!response.ok) {
                throw new Error(await response.text());
            }
            const payload = await response.json() as StudioGenerateResponse;
            if (signal.aborted) return;
            const generatedGroups = payload.groups || [];
            const rerolledGroup = rerollGroupId ? generatedGroups.find((group) => group.id === rerollGroupId) : undefined;
            const rerolledDefault = rerolledGroup?.options?.[0]
                ? valueForOption(rerolledGroup, rerolledGroup.options[0])
                : '';
            const rerolledSelection = rerollGroupId
                ? selectedChoices[rerollGroupId] || payload.selected_choices?.[rerollGroupId] || rerolledDefault
                : '';
            const nextRerolledGroup = rerolledGroup && rerolledSelection
                ? withPersistentChoice(rerolledGroup, rerolledSelection)
                : rerolledGroup;
            const nextGroups = rerollGroupId
                ? groups.map((group) => (group.id === rerollGroupId ? nextRerolledGroup || group : group))
                : generatedGroups;
            const nextSelected = rerollGroupId
                ? {
                    ...selectedChoices,
                    [rerollGroupId]: rerolledSelection,
                }
                : {
                    ...payload.selected_choices,
                    ...Object.fromEntries(
                        Object.entries(lockedChoices).filter(([key, value]) => value && key !== 'initial_location')
                    ),
                };
            const nextInitialLocation = payload.initial_location || nextSelected.initial_location || firstLocationId(mapLocations, defaultInitialLocation);
            nextSelected.initial_location = nextInitialLocation;
            setGroups(nextGroups);
            setSelectedChoices(nextSelected);
            setInitialLocationValue(nextInitialLocation);
            setWarnings(payload.warnings || []);
            if (payload.character_asset) {
                setCharacterAsset(payload.character_asset);
            }
            const generatedName = String(payload.profile_patch?.name || '').trim();
            const shouldAdoptName = !name || /^Agent[_\s]\d+$|^Jiuwen Agent \d+$/i.test(name);
            const nextName = shouldAdoptName && generatedName ? generatedName : name;
            if (nextName !== name) {
                setName(current => current === name ? nextName : current);
            }
            const semanticScope = rerollGroupId ? new Set(semanticGroupsForChoice(rerollGroupId)) : 'all';
            const nextPatch = rerollGroupId
                ? patchFromSelections(
                    nextSelected,
                    nextCustom,
                    nextGroups,
                    payload.character_asset || characterAsset,
                    photoName,
                    semanticScope,
                )
                : (payload.profile_patch || {});
            applyProfilePatch(
                nextPatch,
                nextSelected,
                nextCustom,
                payload.character_asset || characterAsset,
                photoName,
                nextName,
            );
            message.success(copy('generated'));
        } catch (error) {
            if (!signal.aborted) message.error(copy('generateFailed', { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            if (!signal.aborted) setGenerating(false);
        }
    };

    useEffect(() => {
        if (!open || !initialValues) return;
        // Responses from a closed editor must never update a different resident.
        const scope = new AbortController();
        generationScope.current = scope;
        setGenerating(false);
        setCharacterGenerating(false);
        setGenerationRound(0);
        const values = initialValues;
        const profile = safeParseObject(values.profile_json || '{}', {});
        const kwargs = safeParseObject(values.kwargs_json || '{}', {});
        const studio = asRecord(profile.agent_studio);
        const isNewAgent = editingAgentId === null;
        const draft = isNewAgent
            ? {
                selected: { initial_location: initialLocation || firstLocationId(mapLocations, defaultInitialLocation) },
                custom: {},
                groups: [] as StudioGroup[],
            }
            : buildStudioDraft(profile, studio, initialLocation);
        const nextCharacterAsset = assetFromProfile(profile);
        const nextName = String(values.name || profile.name || `Agent ${values.agent_id ?? 1}`);
        const initial = {
            agent_id: Number(values.agent_id ?? minAgentId ?? 1),
            agent_type: String(values.agent_type || 'JiuwenClawAgent'),
            name: nextName,
            prompt: String(asRecord(studio.source).prompt || ''),
            mbti: String(profile.mbti || asRecord(studio.source).mbti || ''),
            location: draft.selected.initial_location,
            profile_json: jsonStringify(profile),
            kwargs_json: jsonStringify(kwargs),
        };
        setOriginal(initial);
        setDuplicating(false);
        setConfirmDiscard(false);
        setCustomEditingGroup(null);
        setCustomText('');
        setCurrentStep(0);
        setAgentId(initial.agent_id);
        setAgentType(initial.agent_type);
        setName(initial.name);
        setSourcePrompt(initial.prompt);
        setMbti(initial.mbti);
        setPhotoName(String(asRecord(studio.source).photo_name || asRecord(profile.appearance).photo_reference || ''));
        setPhotoFile(null);
        setPhotoPreviewUrl('');
        setCharacterAsset(nextCharacterAsset);
        setImageConfig(emptyImageConfig);
        setDefaultImageModel('');
        setSelectedChoices(draft.selected);
        setCustomChoices(draft.custom);
        setGroups(draft.groups);
        setInitialLocationValue(draft.selected.initial_location);
        setProfileJsonText(initial.profile_json);
        setKwargsJsonText(initial.kwargs_json);
        setWarnings([]);
        setTouchedSemanticGroups(new Set());
        setAutoGeneratePending(isNewAgent && !draft.groups.length);
        return () => scope.abort();
        // Values are intentionally loaded when the modal opens.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, editingAgentId, initialValues]);

    useEffect(() => {
        if (!open) return;
        void reloadAgentPacks();
        // Agent Hub is reloaded when the modal opens or the selected map changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, mapId]);

    useEffect(() => {
        setCurrentStep((value) => Math.min(value, stepKeys.length - 1));
    }, [stepKeys.length]);

    useEffect(() => {
        if (!photoPreviewUrl) return undefined;
        return () => URL.revokeObjectURL(photoPreviewUrl);
    }, [photoPreviewUrl]);

    useEffect(() => {
        if (!open || !autoGeneratePending) return;
        setAutoGeneratePending(false);
        void requestGeneration(0, selectedChoices, customChoices);
        // Wait for the modal-open initialization state to settle before auto-generating.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, autoGeneratePending]);

    const selectCharacterPhoto = async (file: File) => {
        setPhotoFile(file);
        setPhotoPreviewUrl(URL.createObjectURL(file));
        setPhotoApplied(false);

        const signal = generationScope.current?.signal;
        if (photoFile || !signal || signal.aborted) return;
        try {
            const response = await fetchCustom('/api/v1/god/setup/status', { signal });
            if (!response.ok) throw new Error(response.statusText);
            const { image_model_config: config, image_model_default } = await response.json();
            if (signal.aborted || !config) return;
            setDefaultImageModel(image_model_default || '');
            setImageConfig((current) => updateImageConfig(config, imageConfig, current));
        } catch (error) {
            if (!signal.aborted) message.warning(error instanceof Error ? error.message : String(error));
        }
    };

    const removePendingPhoto = () => {
        setPhotoFile(null);
        setPhotoPreviewUrl('');
        setImageConfig(emptyImageConfig);
    };

    const removePhotoButton = pendingPhoto && (
        <Button key="remove-photo" onClick={removePendingPhoto} disabled={characterGenerating || generating}>
            {copy('removePhoto')}
        </Button>
    );

    const requestCharacterGeneration = async () => {
        if (!photoFile) {
            message.warning(copy('spritePhotoRequired'));
            return;
        }
        const signal = generationScope.current?.signal;
        if (!signal || signal.aborted) return;
        setCharacterGenerating(true);
        try {
            const data = new FormData();
            data.append('file', photoFile);
            data.append('map_id', mapId);
            data.append('agent_id', String(agentId));
            data.append('agent_name', name || `Agent ${agentId}`);
            data.append('prompt', sourcePrompt);
            data.append('mbti', mbti);
            data.append('appearance_json', JSON.stringify({}));
            data.append('image_api_key', imageConfig.image_api_key);
            data.append('image_api_base', imageConfig.image_api_base);
            data.append('image_model', imageConfig.image_model);
            data.append('image_provider', imageConfig.image_provider);
            const response = await fetchCustom('/api/v1/god/setup/agent-studio/character', {
                signal,
                method: 'POST',
                body: data,
            });
            if (!response.ok) {
                throw new Error(await response.text());
            }
            const nextAsset = await response.json() as CharacterAsset;
            if (signal.aborted) return;
            setPhotoName(photoFile.name);
            setPhotoApplied(true);
            setCharacterAsset(nextAsset);
            const nextPatch = patchFromSelections(selectedChoices, customChoices, groups, nextAsset, photoFile.name);
            applyProfilePatch(nextPatch, selectedChoices, customChoices, nextAsset, photoFile.name);
            setImageConfig((current) => updateImageConfig({}, imageConfig, current));
            message.success(copy('characterGenerated'));
        } catch (error) {
            if (!signal.aborted) message.error(copy('characterFailed', { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            if (!signal.aborted) setCharacterGenerating(false);
        }
    };

    const importSelectedPackAgent = () => {
        if (!selectedPackAgentRecord) return;
        const { pack, agent } = selectedPackAgentRecord;
        const importedProfile = { ...(agent.profile || {}) };
        const knownLocations = new Set(mapLocations.map((location) => location.id));
        const routine = asRecord(importedProfile.routine);
        const rawInitialLocation = String(routine.initial_location || '');
        const nextInitialLocation = knownLocations.has(rawInitialLocation)
            ? rawInitialLocation
            : firstLocationId(mapLocations, defaultInitialLocation);
        if (rawInitialLocation && rawInitialLocation !== nextInitialLocation && nextInitialLocation) {
            message.warning(copy('locationRemapped', { from: rawInitialLocation, to: nextInitialLocation }));
        } else if (rawInitialLocation && !nextInitialLocation) {
            message.warning(copy('locationUnavailable'));
        }
        importedProfile.routine = {
            ...routine,
            initial_location: nextInitialLocation,
        };
        importedProfile.name = importedProfile.name || agent.name;

        let nextCharacterAsset: CharacterAsset | null = null;
        if (agent.sprite?.path) {
            const filename = basename(agent.sprite.path);
            const spriteName = agent.sprite.name || stem(filename);
            const imageUrl = packAssetUrl(pack, agent.sprite);
            nextCharacterAsset = {
                sprite_name: spriteName,
                filename,
                image_url: imageUrl,
                frame_width: Number(agent.sprite.frame_width || 32),
                frame_height: Number(agent.sprite.frame_height || 32),
                source: {
                    agent_pack: pack.pack_id,
                    scope: pack.scope,
                    map_id: pack.map_id || undefined,
                },
            };
            const appearance = asRecord(importedProfile.appearance);
            importedProfile.appearance = {
                ...appearance,
                character_asset: {
                    sprite_name: spriteName,
                    filename,
                    image_url: imageUrl,
                    frame_width: nextCharacterAsset.frame_width,
                    frame_height: nextCharacterAsset.frame_height,
                    source: nextCharacterAsset.source,
                },
                character_sprite: spriteName,
                character_sprite_filename: filename,
                character_sprite_source: nextCharacterAsset.source,
            };
        } else {
            nextCharacterAsset = assetFromProfile(importedProfile);
        }

        const runtime = asRecord(agent.runtime);
        const runtimeKwargs = asRecord(runtime.kwargs);
        const restRuntimeKwargs = { ...runtimeKwargs };
        delete restRuntimeKwargs.id;
        delete restRuntimeKwargs.name;
        delete restRuntimeKwargs.profile;
        const importedName = String(importedProfile.name || agent.name || name || `Agent ${agentId}`);
        const studio = asRecord(importedProfile.agent_studio);
        const draft = buildStudioDraft(importedProfile, studio, nextInitialLocation);
        setName(importedName);
        setAgentType(String(runtime.agent_type || agentType || 'JiuwenClawAgent'));
        setPhotoFile(null);
        setPhotoName('');
        setPhotoPreviewUrl('');
        setCharacterAsset(nextCharacterAsset);
        setProfileJsonText(jsonStringify(importedProfile));
        setKwargsJsonText(jsonStringify(restRuntimeKwargs));
        setSelectedChoices(draft.selected);
        setCustomChoices(draft.custom);
        setGroups(draft.groups);
        setInitialLocationValue(nextInitialLocation);
        setWarnings([]);
        setTouchedSemanticGroups(new Set());
        message.success(copy('importedFromHub', { name: importedName }));
    };

    const selectChoice = (group: StudioGroup, value: string) => {
        const nextSelected = { ...selectedChoices, [group.id]: value };
        const nextInitial = group.id === 'initial_location' ? value : initialLocationValue;
        const semanticScope = new Set(semanticGroupsForChoice(group.id));
        setTouchedSemanticGroups((current) => new Set([...current, ...semanticScope]));
        setSelectedChoices(nextSelected);
        if (group.id === 'initial_location') {
            setInitialLocationValue(value);
        }
        applyProfilePatch(
            patchFromSelections({ ...nextSelected, initial_location: nextInitial }, customChoices, groups, characterAsset, photoName, semanticScope),
            { ...nextSelected, initial_location: nextInitial },
            customChoices,
        );
    };

    const saveCustomChoice = (group: StudioGroup) => {
        const value = customText.trim();
        if (!value) return;
        const nextCustom = { ...customChoices, [group.id]: value };
        const nextSelected = { ...selectedChoices, [group.id]: value };
        const semanticScope = new Set(semanticGroupsForChoice(group.id));
        setTouchedSemanticGroups((current) => new Set([...current, ...semanticScope]));
        const nextGroups = groups.map((item) => {
            if (item.id !== group.id) return item;
            const exists = item.options.some((option) => option.label === value);
            return exists ? item : {
                ...item,
                options: [{ id: `custom_${group.id}`, label: value }, ...item.options],
            };
        });
        setCustomChoices(nextCustom);
        setSelectedChoices(nextSelected);
        setGroups(nextGroups);
        setCustomEditingGroup(null);
        setCustomText('');
        applyProfilePatch(
            patchFromSelections(nextSelected, nextCustom, nextGroups, characterAsset, photoName, semanticScope),
            nextSelected,
            nextCustom,
        );
    };

    const rerollOptions = async (groupId?: string) => {
        const nextRound = generationRound + 1;
        setGenerationRound(nextRound);
        const lockedChoices = groupId
            ? Object.fromEntries(Object.entries(selectedChoices).filter(([key]) => key !== groupId))
            : selectedChoices;
        await requestGeneration(nextRound, lockedChoices, customChoices, groupId);
    };

    const buildCurrentAgent = () => {
        if (pendingPhoto) {
            message.warning(copy('spriteRequiredBeforeSave'));
            return null;
        }
        if (!initialLocationValue) {
            message.warning(copy('locationRequired'));
            return null;
        }
        const baseProfile = parseJsonObject(profileJsonText, 'profile_json');
        const nextSelected = { ...selectedChoices, initial_location: initialLocationValue };
        const profile = mergeProfilePatch(
            baseProfile,
            patchFromSelections(nextSelected, customChoices, groups, characterAsset, photoName, touchedSemanticGroups),
            nextSelected,
            customChoices,
            characterAsset,
            photoName,
            name.trim(),
        );
        const extraKwargs = parseJsonObject(kwargsJsonText, 'kwargs_json');
        return {
            agent_id: Number(agentId),
            agent_type: agentType,
            kwargs: {
                ...extraKwargs,
                id: Number(agentId),
                name: name.trim(),
                profile,
            },
        } as AgentRecord;
    };

    const saveCurrentAgentToHub = async () => {
        try {
            const agent = buildCurrentAgent();
            if (!agent) return;
            const response = await fetchCustom('/api/v1/god/setup/agent-studio/save-agent-pack', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pack_id: slugify(name || `agent-${agentId}`),
                    display_name: name || `Agent ${agentId}`,
                    agent,
                    initial_location: initialLocationValue,
                }),
            });
            if (!response.ok) throw new Error(await response.text());
            const payload = await response.json() as AgentPackSummary;
            setAgentPacks((current) => {
                const withoutCurrent = current.filter((pack) => pack.pack_id !== payload.pack_id);
                return [payload, ...withoutCurrent];
            });
            message.success(copy('savedToHub', { name: payload.display_name || name }));
        } catch (error) {
            message.error(copy('saveToHubFailed', { error: error instanceof Error ? error.message : String(error) }));
        }
    };

    const exportCurrentAgentPackZip = async () => {
        try {
            const agent = buildCurrentAgent();
            if (!agent) return;
            const packId = slugify(name || `agent-${agentId}`);
            const response = await fetchCustom('/api/v1/god/agent-packs/export', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pack_id: packId,
                    display_name: name || `Agent ${agentId}`,
                    agents: [agent],
                    initial_locations: { [String(agent.agent_id)]: initialLocationValue },
                }),
            });
            if (!response.ok) throw new Error(await response.text());
            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `${packId}-agent-pack.zip`;
            link.click();
            URL.revokeObjectURL(url);
            message.success(copy('exportedAgentPackZip', { name: name || packId }));
        } catch (error) {
            message.error(copy('exportAgentPackZipFailed', { error: error instanceof Error ? error.message : String(error) }));
        }
    };

    const duplicate = () => {
        try {
            const agent = buildCurrentAgent();
            if (!agent) return;
            const next = copyResident(agent, existingAgents, copy('copyName', { name: name.trim() }));
            const { name: nextName, profile, id, ...extra } = next.kwargs;
            setDuplicating(true);
            setAgentId(id);
            setName(nextName);
            setProfileJsonText(jsonStringify(profile));
            setKwargsJsonText(jsonStringify(extra));
            setCurrentStep(0);
        } catch {
            message.error(t('agentBuilder.editor.invalidForm'));
        }
    };

    const except = duplicating ? undefined : editingAgentId ?? undefined;
    const validateName = editingAgentId === null || duplicating || name !== original?.name;
    const invalidName = !name.trim() || (validateName && nameTaken(existingAgents, name, except));
    const invalidId = !Number.isSafeInteger(agentId) || agentId < minAgentId ||
        existingAgents.some(agent => agent.agent_id === agentId && agent.agent_id !== except);

    const submitAgent = async () => {
        if (saving || invalidName || invalidId) return;
        try {
            const agent = buildCurrentAgent();
            if (!agent) return;
            setSaving(true);
            await onSave(agent, { initial_location: initialLocationValue, duplicate: duplicating });
        } catch (error) {
            message.error(error instanceof Error ? error.message : t('agentBuilder.editor.invalidForm'));
        } finally {
            setSaving(false);
        }
    };

    const renderCharacterPreview = (compact = false) => {
        const role = labelForChoice(groupById.get('identity_role'), selectedChoices.identity_role || '');
        const core = labelForChoice(groupById.get('personality_core'), selectedChoices.personality_core || '');
        const form = labelForChoice(groupById.get('appearance_form'), selectedChoices.appearance_form || '');
        const persona = shortText(profileForView.persona);
        const visibleCharacterAsset = characterAsset || assetFromProfile(profileForView);
        return (
            <div className={`agent-studio-preview-card ${compact ? 'compact' : ''}`}>
                <div className="agent-studio-preview-header">
                    <Space size={6}>
                        <PictureOutlined />
                        <Text strong>{copy('previewTitle')}</Text>
                    </Space>
                    {characterGenerating && <Tag color="blue">{copy('generatingCharacter')}</Tag>}
                </div>
                <div className="agent-studio-preview-body">
                    {visibleCharacterAsset ? (
                        <img
                            className="agent-studio-sprite-preview"
                            src={visibleCharacterAsset.preview_data_url || absoluteAssetUrl(visibleCharacterAsset.image_url)}
                            alt={copy('characterAlt')}
                        />
                    ) : (
                        <div className="agent-studio-preview-placeholder" role="img" aria-label={copy('characterAlt')}>
                            <span className="agent-studio-preview-head" />
                            <span className="agent-studio-preview-body-shape" />
                            <span className="agent-studio-preview-leg left" />
                            <span className="agent-studio-preview-leg right" />
                        </div>
                    )}
                    <div className="agent-studio-preview-copy">
                        <Text strong>{name || copy('unnamed')}</Text>
                        <Space wrap size={[6, 6]}>
                            {role && <Tag color="blue">{role}</Tag>}
                            {form && <Tag>{form}</Tag>}
                            {selectedLocationLabel && <Tag color="green">{selectedLocationLabel}</Tag>}
                        </Space>
                        {core && <Text>{core}</Text>}
                        {!compact && persona && persona !== shortText(core) && <Text>{persona}</Text>}
                        {visibleCharacterAsset && <Text type="secondary">{copy('spriteReady', { file: visibleCharacterAsset.filename })}</Text>}
                    </div>
                </div>
            </div>
        );
    };

    const renderSeedStep = () => (
        <div className="agent-studio-grid">
            <div className="agent-studio-main">
                <div className="agent-studio-field-row">
                    <Form.Item label={t('agentBuilder.fields.agentId')} htmlFor={`${fieldPrefix}-id`} required
                        validateStatus={invalidId ? 'error' : undefined}
                        help={invalidId ? copy('chooseId', { min: minAgentId }) : undefined}>
                        <InputNumber
                            id={`${fieldPrefix}-id`}
                            disabled={characterGenerating}
                            min={minAgentId}
                            value={agentId}
                            onChange={(value) => {
                                setAgentId(Number(value ?? minAgentId ?? 1));
                                if (photoFile) setPhotoApplied(false);
                            }}
                            style={{ width: '100%' }}
                        />
                    </Form.Item>
                    <Form.Item label={t('agentBuilder.fields.agentType')} htmlFor={`${fieldPrefix}-type`} required>
                        {agentClasses.length ? (
                            <Select
                                id={`${fieldPrefix}-type`}
                                value={agentType}
                                onChange={setAgentType}
                                showSearch
                                options={agentClasses.map((item) => ({
                                    value: item.type,
                                    label: `${item.type}${item.is_custom ? ` (${t('agentBuilder.editor.customClassSuffix')})` : ''}`,
                                }))}
                            />
                        ) : (
                            <Input id={`${fieldPrefix}-type`} value={agentType} onChange={(event) => setAgentType(event.target.value)} />
                        )}
                    </Form.Item>
                    <Form.Item label={t('agentBuilder.fields.name')} htmlFor={`${fieldPrefix}-name`} required
                        validateStatus={invalidName ? 'error' : undefined}
                        help={invalidName ? copy('chooseName') : undefined}>
                        <Input
                            id={`${fieldPrefix}-name`}
                            value={name}
                            disabled={characterGenerating}
                            onChange={(event) => {
                                setName(event.target.value);
                                if (photoFile) setPhotoApplied(false);
                            }}
                            placeholder={copy('namePlaceholder')}
                        />
                    </Form.Item>
                </div>
                <Form.Item label={copy('seedPrompt')} htmlFor={`${fieldPrefix}-seed`}>
                    <Input.TextArea
                        id={`${fieldPrefix}-seed`}
                        rows={4}
                        value={sourcePrompt}
                        onChange={(event) => setSourcePrompt(event.target.value)}
                        placeholder={copy('seedPlaceholder')}
                    />
                </Form.Item>
                <div className="agent-studio-agent-hub">
                    {(agentPacksLoading || agentPackOptions.length > 0) && (
                        <Space.Compact style={{ width: '100%' }}>
                            <Select
                                aria-label={copy('agentHub')}
                                loading={agentPacksLoading}
                                value={selectedPackAgent}
                                onChange={setSelectedPackAgent}
                                options={agentPackOptions}
                                placeholder={copy('agentHubPlaceholder')}
                                showSearch
                                optionFilterProp="label"
                                style={{ minWidth: 0, flex: 1 }}
                            />
                            <Button icon={<ImportOutlined />} disabled={!selectedPackAgentRecord} onClick={importSelectedPackAgent}>
                                {copy('importFromHub')}
                            </Button>
                        </Space.Compact>
                    )}
                    <Button icon={<ImportOutlined />} onClick={() => setAgentPackZipImportOpen(true)}>
                        {copy('importAgentPackZip')}
                    </Button>
                </div>
                <div className="agent-studio-field-row compact">
                    <Form.Item label="MBTI" htmlFor={`${fieldPrefix}-mbti`}>
                        <Input id={`${fieldPrefix}-mbti`} value={mbti} onChange={(event) => setMbti(event.target.value.toUpperCase())} placeholder="INTP / ENFJ" maxLength={4} />
                    </Form.Item>
                    <Form.Item label={copy('photoReference')}>
                        <Upload
                            beforeUpload={(file) => {
                                void selectCharacterPhoto(file);
                                return false;
                            }}
                            showUploadList={false}
                            maxCount={1}
                            disabled={characterGenerating || generating}
                            accept="image/*"
                        >
                            <Tooltip title={photoLabel || undefined}>
                                <Button ref={photoAction} className="agent-studio-photo-button" icon={<UploadOutlined />} disabled={characterGenerating || generating}>
                                    <span className="agent-studio-photo-name">{photoLabel || copy('choosePhoto')}</span>
                                </Button>
                            </Tooltip>
                        </Upload>
                    </Form.Item>
                    <Form.Item label=" " colon={false}>
                        <Button type="primary" icon={<RobotOutlined />} loading={generating} onClick={() => requestGeneration()}>
                            {copy('generate')}
                        </Button>
                    </Form.Item>
                </div>
                {photoFile && (
                    <div className="agent-studio-sprite-panel">
                        <div className="agent-studio-preview-row">
                            {photoPreviewUrl && (
                                <div className="agent-studio-preview-box">
                                    <Text type="secondary">{copy('referencePreview')}</Text>
                                    <img src={photoPreviewUrl} alt={photoLabel} />
                                </div>
                            )}
                            <div className="agent-studio-preview-box sprite">
                                <Text type="secondary">{copy('spritePreview')}</Text>
                                {!pendingPhoto && characterAsset ? (
                                    <img
                                        src={characterAsset.preview_data_url || absoluteAssetUrl(characterAsset.image_url)}
                                        alt={characterAsset.sprite_name}
                                    />
                                ) : (
                                    <div className="agent-studio-preview-empty">{copy('spritePending')}</div>
                                )}
                            </div>
                        </div>
                        <div className="agent-studio-field-row image-config">
                            <Form.Item label={<span title="IMAGE_GEN_PROVIDER">{t('mapStudio.imageConfig.provider')}</span>} htmlFor={`${fieldPrefix}-provider`}>
                                <Select
                                    id={`${fieldPrefix}-provider`}
                                    value={imageConfig.image_provider}
                                    onChange={(value) => setImageConfig((current) => ({ ...current, image_provider: value }))}
                                    options={[{ value: 'openai', label: 'openai' }]}
                                />
                            </Form.Item>
                            <Form.Item label={<span title="IMAGE_GEN_API_BASE">{t('mapStudio.imageConfig.base')}</span>} htmlFor={`${fieldPrefix}-api-base`}>
                                <Input
                                    id={`${fieldPrefix}-api-base`}
                                    value={imageConfig.image_api_base}
                                    onChange={(event) => setImageConfig((current) => ({ ...current, image_api_base: event.target.value }))}
                                />
                            </Form.Item>
                            <ImageModelField
                                config={imageConfig}
                                defaultModel={defaultImageModel}
                                onChange={(image_model) => setImageConfig((current) => ({ ...current, image_model }))}
                            />
                            <Form.Item label={<span title="IMAGE_GEN_API_KEY">{t('mapStudio.imageConfig.key')}</span>} htmlFor={`${fieldPrefix}-api-key`} extra={copy('imageKeyHint')}>
                                <Input.Password
                                    id={`${fieldPrefix}-api-key`}
                                    value={imageConfig.image_api_key}
                                    onChange={(event) => setImageConfig((current) => ({ ...current, image_api_key: event.target.value }))}
                                    autoComplete="off"
                                />
                            </Form.Item>
                        </div>
                        <Space wrap>
                            <Popconfirm title={copy('confirmPhoto')} onConfirm={() => void requestCharacterGeneration()}>
                                <Button type="primary" icon={<RobotOutlined aria-hidden />} loading={characterGenerating} disabled={generating}>
                                    {copy('generateSprite')}
                                </Button>
                            </Popconfirm>
                            {removePhotoButton}
                            {!pendingPhoto && characterAsset && <Tag color="green">{characterAsset.sprite_name}</Tag>}
                        </Space>
                    </div>
                )}
            </div>
            <div className="agent-studio-side">
                <Text strong>{copy('worldContext')}</Text>
                <Paragraph className="agent-studio-context-title">{contextTitle}</Paragraph>
                <Paragraph type="secondary">{shortText(contextBackground || copy('noContext'))}</Paragraph>
                <Space wrap>
                    <Tag color="blue">{mapId}</Tag>
                    <Tag>{copy('locationCount', { count: mapLocations.length })}</Tag>
                </Space>
                {renderCharacterPreview(true)}
                {warnings.map((warning) => (
                    <Alert key={warning} type="info" showIcon message={warning} style={{ marginTop: 10 }} />
                ))}
            </div>
        </div>
    );

    const renderChoiceGroup = (group: StudioGroup) => {
        const selected = selectedChoices[group.id] || '';
        const customLabel = `${copy('customChoice')} · ${group.title}`;
        return (
            <section key={group.id} className="agent-studio-choice-group">
                <div className="agent-studio-choice-header">
                    <Text strong>{group.title}</Text>
                    <Tooltip title={copy('rerollTooltip')}>
                        <Button size="small" aria-label={`${copy('reroll')} · ${group.title}`} icon={<ReloadOutlined />} onClick={() => rerollOptions(group.id)} loading={generating} />
                    </Tooltip>
                </div>
                <div className="agent-studio-choice-list">
                    {!group.options.length && group.id === 'initial_location' && (
                        <Alert type="warning" showIcon message={copy('locationUnavailable')} />
                    )}
                    {group.options.map((option) => {
                        const value = valueForOption(group, option);
                        return (
                            <button
                                key={`${group.id}-${option.id}-${option.label}`}
                                type="button"
                                className={`agent-studio-choice ${selected === value ? 'selected' : ''}`}
                                aria-pressed={selected === value}
                                onClick={() => selectChoice(group, value)}
                                title={option.label}
                            >
                                <span>{selected === value && <CheckOutlined aria-hidden />} {shortText(option.label, 80)}</span>
                                {option.description && <small>{option.description}</small>}
                            </button>
                        );
                    })}
                    {group.allow_custom && (
                        customEditingGroup === group.id ? (
                            <div className="agent-studio-custom">
                                <Input.TextArea
                                    size="small"
                                    autoFocus
                                    aria-label={customLabel}
                                    value={customText}
                                    onChange={(event) => setCustomText(event.target.value)}
                                    onPressEnter={(event) => {
                                        if (event.nativeEvent.isComposing || event.shiftKey) return;
                                        event.preventDefault();
                                        saveCustomChoice(group);
                                    }}
                                    placeholder={copy('customPlaceholder')}
                                    maxLength={1200}
                                    autoSize={{ minRows: 1, maxRows: 5 }}
                                />
                                <Button size="small" type="primary" onClick={() => saveCustomChoice(group)}>{copy('useCustom')}</Button>
                            </div>
                        ) : (
                            <button
                                type="button"
                                className="agent-studio-choice custom"
                                aria-label={customLabel}
                                onClick={() => {
                                    setCustomEditingGroup(group.id);
                                    setCustomText(customChoices[group.id] || '');
                                }}
                            >
                                <EditOutlined aria-hidden /> {copy('customChoice')}
                            </button>
                        )
                    )}
                </div>
            </section>
        );
    };

    const renderChoiceStep = () => (
        <>
            <div className="agent-studio-stepbar">
                <Button icon={<ReloadOutlined />} onClick={() => rerollOptions()} loading={generating}>{copy('reroll')}</Button>
            </div>
            <div className="agent-studio-choice-grid">
                {visibleGroups.map(renderChoiceGroup)}
            </div>
        </>
    );

    const renderChanges = () => {
        if (!original || editingAgentId === null || !dirty) return null;
        const before = safeParseObject(original.profile_json, {});
        const skills = (text: string) => safeParseObject(text, {}).skill_ids;
        const sprite = (profile: Record<string, any>) => profile.appearance?.character_sprite;
        const display = (value: unknown) => shortText(typeof value === 'object' ? JSON.stringify(value) : value, 100) || '—';
        const rows = [
            ['changedIdentity', `#${original.agent_id} ${original.name}`, `#${agentId} ${name}`],
            ['changedRole', before.role, profileForView.role],
            ['changedLocation', labelForChoice(groupById.get('initial_location'), original.location), selectedLocationLabel],
            ['changedSprite', sprite(before), characterAsset?.sprite_name || sprite(profileForView)],
            ['changedSkills', skills(original.kwargs_json), skills(kwargsJsonText)],
            ['changedPersona', before.persona, profileForView.persona],
            ['changedRoutine', before.daily_routine, profileForView.daily_routine],
        ].filter(([, from, to]) => JSON.stringify(from) !== JSON.stringify(to));
        if (!rows.length) return null;
        return (
            <Alert type="info" message={copy('changes')} description={rows.map(([key, from, to]) => (
                <div key={key} style={{ overflowWrap: 'anywhere' }}>
                    <Text strong>{copy(key)}</Text> {display(from)} → {display(to)}
                </div>
            ))} />
        );
    };

    const renderReviewStep = () => (
        <div className="agent-studio-review">
            {pendingPhoto && (
                <Button icon={<PictureOutlined />} onClick={() => setCurrentStep(0)}>{copy('reviewPhoto')}</Button>
            )}
            {renderChanges()}
            {renderCharacterPreview()}
            <Space wrap>
                <Button icon={<SaveOutlined />} onClick={saveCurrentAgentToHub}>
                    {copy('saveToHub')}
                </Button>
                <Button icon={<DownloadOutlined />} onClick={exportCurrentAgentPackZip}>
                    {copy('exportAgentPackZip')}
                </Button>
            </Space>
            <Collapse
                ghost
                items={[
                    {
                        key: 'json',
                        label: copy('advancedJson'),
                        children: (
                            <Space direction="vertical" style={{ width: '100%' }}>
                                <Form.Item label={t('agentBuilder.fields.profileJson')} htmlFor={`${fieldPrefix}-profile`}>
                                    <Input.TextArea id={`${fieldPrefix}-profile`} rows={9} value={profileJsonText} onChange={(event) => setProfileJsonText(event.target.value)} spellCheck={false} />
                                </Form.Item>
                                <Form.Item label={t('agentBuilder.fields.extraKwargsJson')} htmlFor={`${fieldPrefix}-extra`}>
                                    <Input.TextArea id={`${fieldPrefix}-extra`} rows={6} value={kwargsJsonText} onChange={(event) => setKwargsJsonText(event.target.value)} spellCheck={false} />
                                </Form.Item>
                            </Space>
                        ),
                    },
                ]}
            />
        </div>
    );

    const stepItems = stepKeys.map((key) => ({
        title: copy(`steps.${key}`),
        icon: stepIcons[key],
    }));

    const stepLabel = `${currentStep + 1} / ${stepItems.length} · ${stepItems[currentStep].title}`;
    const content = currentStep === 0
        ? renderSeedStep()
        : currentStep === stepKeys.length - 1
            ? renderReviewStep()
            : renderChoiceStep();
    const saveDisabled = pendingPhoto || characterGenerating || generating;

    return (
        <>
        <Modal
            title={editingAgentId === null || duplicating ? t('agentBuilder.editor.addTitle') : t('agentBuilder.editor.editTitle')}
            open={open}
            onCancel={requestClose}
            className="agent-studio-dialog"
            keyboard={!confirmDiscard}
            width={width}
            destroyOnHidden
            forceRender
            footer={[
                <Button key="cancel" disabled={saving} onClick={requestClose}>{t('agentBuilder.actions.cancel')}</Button>,
                pendingPhoto && currentStepKey === 'review' ? removePhotoButton :
                editingAgentId !== null && agentType === 'JiuwenClawAgent' && !duplicating && (
                    <Button key="duplicate" disabled={saveDisabled || saving} onClick={duplicate}>{copy('duplicate')}</Button>
                ),
                <Button key="back" disabled={saving || currentStep === 0} onClick={() => setCurrentStep((value) => Math.max(0, value - 1))}>{copy('back')}</Button>,
                currentStep < stepKeys.length - 1 ? (
                    <Button key="next" type="primary" disabled={invalidName || invalidId} onClick={() => setCurrentStep((value) => Math.min(stepKeys.length - 1, value + 1))}>{copy('next')}</Button>
                ) : (
                    <Button key="save" ref={photoAction} type="primary" loading={saving} disabled={saveDisabled || invalidName || invalidId} onClick={submitAgent}>{copy('saveAgent')}</Button>
                ),
            ]}
        >
            <div className="agent-studio">
                {duplicating && <Alert type="info" showIcon message={copy('copyHint', { name: original?.name, id: agentId })} />}
                <div ref={stepHeading} tabIndex={-1} role="group" aria-label={stepLabel}>
                    <Steps className="agent-studio-steps" current={currentStep} items={stepItems} size="small" />
                    <div className="agent-studio-current-step">{stepLabel}</div>
                </div>
                {content}
            </div>
        </Modal>
        <Modal
            open={open && confirmDiscard}
            title={copy('discardTitle')}
            okText={copy('discard')}
            okButtonProps={{ danger: true }}
            cancelText={copy('keepEditing')}
            onCancel={() => setConfirmDiscard(false)}
            onOk={() => { setConfirmDiscard(false); onCancel(); }}
        >
            {copy('discardBody')}
        </Modal>
        <PackageImportModal
            open={agentPackZipImportOpen}
            expectedType="agent"
            onCancel={() => setAgentPackZipImportOpen(false)}
            onInstalled={() => {
                setAgentPackZipImportOpen(false);
                void reloadAgentPacks();
            }}
        />
        </>
    );
};

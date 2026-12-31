import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Phaser from 'phaser';
import {
    Alert,
    Button,
    Card,
    Drawer,
    Empty,
    message,
    Mentions,
    Modal,
    Select,
    Space,
    Spin,
    Tabs,
    Tag,
    Tooltip,
    Typography,
} from 'antd';
import {
    AimOutlined,
    CaretRightOutlined,
    CloseOutlined,
    DownloadOutlined,
    PauseOutlined,
    QuestionCircleOutlined,
    SendOutlined,
    SettingOutlined,
    StepBackwardOutlined,
    StepForwardOutlined,
    SyncOutlined,
    ThunderboltOutlined,
    UserAddOutlined,
    ZoomInOutlined,
    ZoomOutOutlined,
} from '@ant-design/icons';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { fetchCustom, resolveAppUrl } from '../../components/fetch';
import LanguageToggle from '../../components/LanguageToggle';
import {
    isMovingRuntimeStatus,
    localizeEmotionLabel,
    localizeGroupName,
    localizeLocationReference,
    localizeMapDisplayName,
    localizeMapInteraction,
    localizeMapLocationAliases,
    localizeMapLocationName,
    localizeRuntimeAction,
    localizeStatusLabel,
    localizeSystemEvent,
    type LocalizedFields,
} from '../../utils/runtimeLocalization';
import {
    AGENT_NAME_LABEL_HEIGHT,
    AGENT_NAME_LABEL_WIDTH,
    displayStoredReplayText,
    residentReply,
    getMapZoomBounds,
    placeAgentLabels,
    shouldShowInitialReplayLoader,
    retryReplayRead,
    snapAxisToDevicePixels,
    snapZoomToTileGrid,
    translateKnownStoredReplayText,
} from './replayPure';
import { responseDetail, syncResidents, type SyncReceipt } from './residentSync';
import './style.css';

const siteImages = import.meta.glob<string>('../../../../../docs/site/assets/logo_no_bg.png', {
    eager: true, import: 'default', query: '?url',
});
const logo = Object.values(siteImages)[0];

const AgentBuilderPanel = React.lazy(() => import('../AgentBuilder')
    .then(module => ({ default: module.AgentBuilderPanel })));

const { Text, Title } = Typography;

const TILE_SIZE = 32;
const CHARACTER_ROOT = resolveAppUrl('/pixel-town/characters');
const DEFAULT_HYPOTHESIS_ID = import.meta.env.VITE_DEFAULT_REPLAY_HYPOTHESIS_ID ?? 'god_town';
const DEFAULT_EXPERIMENT_ID = import.meta.env.VITE_DEFAULT_REPLAY_EXPERIMENT_ID ?? '1';
const DEFAULT_WORKSPACE_PATH = import.meta.env.VITE_REPLAY_WORKSPACE_PATH ?? '';
const INITIAL_REPLAY_READY_TIMEOUT_MS = 60_000;
const INITIAL_REPLAY_RETRY_INTERVAL_MS = 1500;
const LEGACY_PATH_SEGMENT_TILE_COUNT = 8;
const PHASER_TEXT_FONT_FAMILY = 'Arial, "PingFang SC", "Microsoft YaHei", sans-serif';
const SPEECH_BUBBLE_LABEL_GAP = 6;
const AGENT_OVERLAP_SINGLE_RING_LIMIT = 8;
const AGENT_OVERLAP_FIRST_RING_CAPACITY = 6;
const AGENT_OVERLAP_RING_CAPACITY_STEP = 6;
const AGENT_OVERLAP_TARGET_SPACING_TILES = 2.05;
const AGENT_OVERLAP_MIN_RADIUS_TILES = 1.4;
const AGENT_OVERLAP_RING_SPACING_TILES = 2.85;
const AGENT_SPRITE_BASE_SCALE = 1.22;
const AGENT_SPRITE_SELECTED_SCALE = 1.42;
const HIDDEN_TILE_LAYER_NAMES = new Set([
    'AgentSociety Scene Footprints',
    'Collisions',
    'Object Interaction Blocks',
    'Arena Blocks',
    'Sector Blocks',
    'World Blocks',
    'Spawning Blocks',
    'Special Blocks Registry',
]);

const CHARACTER_NAMES = [
    'Isabella_Rodriguez',
    'Maria_Lopez',
    'Klaus_Mueller',
    'Sam_Moore',
    'Yuriko_Yamamoto',
    'Ryan_Park',
    'Abigail_Chen',
    'Eddy_Lin',
    'Mei_Lin',
    'Rajiv_Patel',
    'Ayesha_Khan',
    'Giorgio_Rossi',
    'Tamara_Taylor',
    'Wolfgang_Schulz',
    'John_Lin',
    'Jennifer_Moore',
    'Carlos_Gomez',
    'Francisco_Lopez',
    'Adam_Smith',
    'Carmen_Ortiz',
    'Jane_Moreno',
    'Tom_Moreno',
    'Latoya_Williams',
    'Arthur_Burton',
    'Hailey_Johnson',
];

type AgentProfile = {
    id: number;
    name?: string;
    profile?: Record<string, unknown>;
};

type TokenUsage = {
    call_count: number;
    input_tokens: number;
    output_tokens: number;
};

type AgentRuntimeState = {
    agent_id: number;
    work_dir?: string | null;
    agent_config?: Record<string, unknown>;
    session_state?: Record<string, unknown>;
    agent_state_snapshot?: Record<string, unknown>;
    token_usage?: Record<string, TokenUsage>;
    state_files?: Record<string, unknown>;
    recent_messages?: Record<string, unknown>[];
    recent_tool_calls?: Record<string, unknown>[];
    recent_step_replays?: Record<string, unknown>[];
    compact_state?: Record<string, unknown>;
    agent_markdown?: string | null;
};

type TimelinePoint = {
    step: number;
    t: string;
};

type ReplayInfo = {
    hypothesis_id: string;
    experiment_id: string;
    total_steps: number;
    agent_count: number;
};

type ReplayMapTileset = {
    name: string;
    image_url: string;
};

type ReplayMapCharacter = {
    name: string;
    image_url: string;
    frame_width?: number;
    frame_height?: number;
};

type ReplayMapLocation = {
    id: string;
    name: string;
    aliases: string[];
    localized?: LocalizedFields;
    anchor_tile: Tile;
    scene_type?: string;
    bounds?: { x: number; y: number; w: number; h: number };
    interaction_ids: string[];
    visual_asset_url?: string;
    visual_note?: string;
};

type ReplayMapInteraction = {
    id: string;
    name: string;
    description?: string;
    localized?: LocalizedFields;
    allowed_location_ids: string[];
};

type ReplayMapInfo = {
    map_id: string;
    display_name: string;
    localized?: LocalizedFields;
    tile_size: number;
    width: number;
    height: number;
    tiled_map_url: string;
    preview_url?: string | null;
    tilesets: ReplayMapTileset[];
    character_root_url?: string | null;
    character_sprites?: ReplayMapCharacter[];
    locations: ReplayMapLocation[];
    interactions: ReplayMapInteraction[];
};

type ReplayStepBundle = {
    step: number;
    t?: string | null;
    agent_state_rows?: Record<string, {
        rows_by_agent_id?: Record<string, Record<string, unknown>>;
    }>;
    env_state_rows?: Record<string, {
        row?: Record<string, unknown> | null;
    }>;
};

type LiveStatusValue = 'initializing'
    | 'waiting'
    | 'running_step'
    | 'asking'
    | 'intervening'
    | 'auto'
    | 'stopped'
    | 'failed';

type LiveStatus = {
    hypothesis_id: string;
    experiment_id: string;
    workspace_path: string;
    status: LiveStatusValue;
    step_count: number;
    simulation_time?: string | null;
    auto_running: boolean;
    default_tick: number;
    current_command?: string | null;
    error?: string | null;
};

type LiveEvent = {
    type: string;
    command?: {
        type: 'ask' | 'intervene';
        result?: string;
        artifact_name?: string;
        target?: AskTarget;
    };
    status?: LiveStatus;
    message?: string;
    result?: string;
    artifact_name?: string;
};

type AskTargetType = 'society' | 'agent' | 'agents' | 'all_agents';

type AskTarget = {
    type: AskTargetType;
    agent_id?: number;
    agent_ids?: number[];
};

type LiveTargetMention = {
    value: string;
    label: string;
    target: AskTarget;
};

type LiveCommandMode = 'ask' | 'intervene';

type LiveInteraction = {
    id: string;
    type: LiveCommandMode;
    prompt: string;
    command?: string;
    agentId?: number;
    result?: string;
    artifactName?: string;
    targetLabel?: string;
};

type LiveCommandParseResult = {
    ok: true;
    mode: LiveCommandMode;
    prompt: string;
    target: AskTarget;
} | {
    ok: false;
    errorKey: string;
    errorValues?: Record<string, unknown>;
};

type Tile = {
    x: number;
    y: number;
};

type VisualOffset = {
    x: number;
    y: number;
};

type WalkableMap = {
    mapId: string;
    displayName: string;
    tileSize: number;
    tiledMapUrl: string;
    tiledData: object;
    previewUrl?: string | null;
    tilesets: ReplayMapTileset[];
    characterSprites: ReplayMapCharacter[];
    locations: ReplayMapLocation[];
    interactions: ReplayMapInteraction[];
    width: number;
    height: number;
    walkable: Tile[];
    walkableKeys: Set<string>;
};

type PixelAgent = {
    id: number;
    name: string;
    spriteKey: string;
    tile: Tile;
    movementSegment: Tile[];
    visualOffset: VisualOffset;
    action: string;
    status?: string;
    location: string;
    locationId?: string;
    movementStatus?: string;
    targetLocationId?: string;
    hasReplayTile: boolean;
    emotion?: string;
    lastMessage?: string;
    messageCount: number;
    currentPhase?: string;
    latestEvent?: string;
    stepCommunications: Communication[];
    availableInteractions: ReplayMapInteraction[];
};

type PixelFrame = {
    step: number;
    t?: string | null;
    map: WalkableMap;
    agents: PixelAgent[];
};

type AgentHoverState = {
    agentId: number;
    x: number;
    y: number;
};

type AgentScreenPosition = {
    x: number;
    y: number;
    spriteSize: number;
    labelX: number;
    labelY: number;
    speechX: number;
    speechY: number;
};

type CanvasSize = {
    width: number;
    height: number;
};

type PhaserSpeechBubble = {
    bubble: Phaser.GameObjects.Graphics;
    text: Phaser.GameObjects.Text;
    hitZone: Phaser.GameObjects.Zone;
};

type PhaserBridge = {
    scene?: Phaser.Scene;
    mapWidthPixels?: number;
    mapHeightPixels?: number;
    tileSize?: number;
    sprites: Map<number, Phaser.GameObjects.Sprite>;
    labels: Map<number, Phaser.GameObjects.Text>;
    hitZones: Map<number, Phaser.GameObjects.Zone>;
    speechBubbles: Map<number, PhaserSpeechBubble>;
    routeDrivers: Map<number, { x: number; y: number }>;
    routeKeys: Map<number, string>;
    hoveredSpeechAgentId?: number;
    locationMarkers?: Phaser.GameObjects.GameObject[];
    selectedId?: number;
};

type Communication = {
    type?: string;
    sender_id?: number;
    sender_name?: string;
    receiver_id?: number;
    receiver_name?: string;
    group_id?: number;
    group_name?: string;
    recipient_count?: number;
    content?: string;
};

function formatPhase(value: unknown, t: TFunction): string {
    if (typeof value !== 'string' || value.trim() === '') {
        return t('replay.pixel.phase.empty');
    }
    return t(`replay.pixel.phase.${value}`, { defaultValue: value });
}

function stableHash(input: string): number {
    let hash = 2166136261;
    for (let i = 0; i < input.length; i += 1) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

function tileKey(tile: Tile): string {
    return `${tile.x},${tile.y}`;
}

function ringCapacityForIndex(ringIndex: number): number {
    return AGENT_OVERLAP_FIRST_RING_CAPACITY + ringIndex * AGENT_OVERLAP_RING_CAPACITY_STEP;
}

function overlapRadiusForRing(countInRing: number, ringIndex: number): number {
    const spacingRadius = countInRing > 1
        ? AGENT_OVERLAP_TARGET_SPACING_TILES / (2 * Math.sin(Math.PI / countInRing))
        : 0;
    return Math.max(
        AGENT_OVERLAP_MIN_RADIUS_TILES + ringIndex * AGENT_OVERLAP_RING_SPACING_TILES,
        spacingRadius,
    );
}

function overlapRingSlot(index: number, count: number): {
    countInRing: number;
    indexInRing: number;
    ringIndex: number;
} {
    if (count <= AGENT_OVERLAP_SINGLE_RING_LIMIT) {
        return {
            countInRing: count,
            indexInRing: index,
            ringIndex: 0,
        };
    }

    let ringIndex = 0;
    let consumed = 0;
    while (consumed < count) {
        const countInRing = Math.min(ringCapacityForIndex(ringIndex), count - consumed);
        if (index < consumed + countInRing) {
            return {
                countInRing,
                indexInRing: index - consumed,
                ringIndex,
            };
        }
        consumed += countInRing;
        ringIndex += 1;
    }

    return {
        countInRing: 1,
        indexInRing: 0,
        ringIndex,
    };
}

function visualOffsetForOverlap(index: number, count: number): VisualOffset {
    if (count <= 1) {
        return { x: 0, y: 0 };
    }
    const { countInRing, indexInRing, ringIndex } = overlapRingSlot(index, count);
    const ringAngleOffset = ringIndex > 0 ? Math.PI / countInRing : 0;
    const angle = (countInRing === 2 ? 0 : -Math.PI / 2)
        + ringAngleOffset
        + (Math.PI * 2 * indexInRing) / countInRing;
    const radius = overlapRadiusForRing(countInRing, ringIndex);
    return {
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
    };
}

function applyAgentVisualOffsets(agents: PixelAgent[]): PixelAgent[] {
    const groups = new Map<string, PixelAgent[]>();
    for (const agent of agents) {
        const key = tileKey(agent.tile);
        groups.set(key, [...(groups.get(key) ?? []), agent]);
    }

    const offsets = new Map<number, VisualOffset>();
    for (const group of groups.values()) {
        const sorted = [...group].sort((a, b) => a.id - b.id);
        sorted.forEach((agent, index) => {
            offsets.set(agent.id, visualOffsetForOverlap(index, sorted.length));
        });
    }

    return agents.map((agent) => ({
        ...agent,
        visualOffset: offsets.get(agent.id) ?? { x: 0, y: 0 },
    }));
}

function getAgentName(profile: AgentProfile): string {
    if (profile.name && profile.name.trim() !== '') {
        return profile.name;
    }
    const profileName = profile.profile?.name;
    return typeof profileName === 'string' && profileName.trim() !== ''
        ? profileName
        : `Agent_${profile.id}`;
}

function getAgentOptionLabel(profile: AgentProfile): string {
    return `${getAgentName(profile)} · #${profile.id}`;
}

function localeListSeparator(language: string): string {
    return language.startsWith('en') ? '; ' : '，';
}

function localeInlineSeparator(language: string): string {
    return language.startsWith('en') ? ', ' : '，';
}

function describeTargetSubject(target: AskTarget, profiles: AgentProfile[], t: TFunction, language: string): string {
    const byId = new Map(profiles.map((profile) => [profile.id, profile]));
    if (target.type === 'society') {
        return t('replay.pixel.target.system');
    }
    if (target.type === 'all_agents') {
        return t('replay.pixel.target.allResidents', { count: profiles.length });
    }
    const ids = target.type === 'agent'
        ? (target.agent_id === undefined ? [] : [target.agent_id])
        : target.agent_ids ?? [];
    if (ids.length === 0) {
        return t('replay.pixel.target.none');
    }
    return ids
        .map((id) => {
            const profile = byId.get(id);
            return profile ? getAgentOptionLabel(profile) : t('replay.pixel.target.agentFallback', { id });
        })
        .join(localeListSeparator(language));
}

function describeInteractionTarget(
    target: AskTarget,
    profiles: AgentProfile[],
    mode: 'ask' | 'intervene',
    t: TFunction,
    language: string,
): string {
    const targetLabel = describeTargetSubject(target, profiles, t, language);
    return t(`replay.pixel.target.${mode}`, { target: targetLabel });
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const mentionBoundary = '(?=\\s|$|[，。,.!?；;:：])';

function mentionPattern(value: string, flags = ''): RegExp {
    return new RegExp(`@${escapeRegExp(value)}${mentionBoundary}`, flags);
}

function systemMentionPattern(flags = ''): RegExp {
    return new RegExp(`@(?:系统|system)${mentionBoundary}`, flags.includes('i') ? flags : `${flags}i`);
}

function allAgentsMentionPattern(flags = ''): RegExp {
    return new RegExp(`@(?:所有居民|all_residents|all)${mentionBoundary}`, flags.includes('i') ? flags : `${flags}i`);
}

function agentIdMentionPattern(flags = ''): RegExp {
    return new RegExp(`@[^@\\n，。,.!?；;:：]*?#\\s*(\\d+)${mentionBoundary}`, flags);
}

function plainAgentMentionPattern(flags = ''): RegExp {
    return new RegExp('@([^@\\s#，。,.!?；;:：/]+)', flags);
}

function normalizeMentionName(value: string): string {
    return value
        .trim()
        .toLocaleLowerCase()
        .replace(/[\s_\-·.#]+/g, '');
}

function findPlainMentionProfiles(value: string, profiles: AgentProfile[]): AgentProfile[] {
    const normalizedValue = normalizeMentionName(value);
    if (!normalizedValue) {
        return [];
    }
    return profiles.filter((profile) => {
        const name = getAgentName(profile);
        const normalizedName = normalizeMentionName(name);
        const nameParts = name
            .split(/[\s_\-·.]+/)
            .map(normalizeMentionName)
            .filter(Boolean);
        return normalizedName === normalizedValue
            || nameParts.includes(normalizedValue)
            || normalizedName.endsWith(normalizedValue);
    });
}

function stripTargetMentions(text: string, mentions: LiveTargetMention[]): string {
    const withoutKnownMentions = mentions.reduce((current, mention) => (
        current.replace(mentionPattern(mention.value, 'g'), '')
    ), text);
    return withoutKnownMentions
        .replace(systemMentionPattern('gi'), '')
        .replace(allAgentsMentionPattern('gi'), '')
        .replace(agentIdMentionPattern('g'), '')
        .replace(plainAgentMentionPattern('g'), '')
        .replace(/\s+/g, ' ')
        .trim();
}

function resolveExplicitTargetFromPrompt(
    text: string,
    mentions: LiveTargetMention[],
    profiles: AgentProfile[],
): { target?: AskTarget; errorKey?: string; errorValues?: Record<string, unknown> } {
    const selected = mentions.filter((mention) => (
        mentionPattern(mention.value).test(text)
    ));
    const systemTarget = selected.find((mention) => mention.target.type === 'society');
    if (systemTarget || systemMentionPattern('i').test(text)) {
        return { target: { type: 'society' } };
    }
    const allTarget = selected.find((mention) => mention.target.type === 'all_agents');
    if (allTarget || allAgentsMentionPattern('i').test(text)) {
        return { target: { type: 'all_agents' } };
    }
    const selectedAgentIds = selected
        .map((mention) => mention.target.agent_id)
        .filter((agentId): agentId is number => typeof agentId === 'number');
    const genericAgentIds = Array.from(text.matchAll(agentIdMentionPattern('g')))
        .map((match) => Number(match[1]))
        .filter((agentId) => Number.isInteger(agentId));
    const agentIds = [...selectedAgentIds, ...genericAgentIds];
    const uniqueAgentIds = Array.from(new Set(agentIds));
    if (uniqueAgentIds.length === 1) {
        return { target: { type: 'agent', agent_id: uniqueAgentIds[0] } };
    }
    if (uniqueAgentIds.length > 1) {
        return { target: { type: 'agents', agent_ids: uniqueAgentIds } };
    }
    const plainMentionMatches = Array.from(text.matchAll(plainAgentMentionPattern('g')))
        .map((match) => String(match[1] ?? '').trim())
        .filter(Boolean)
        .filter((value) => {
            const normalized = normalizeMentionName(value);
            return normalized !== normalizeMentionName('system')
                && normalized !== normalizeMentionName('系统')
                && normalized !== normalizeMentionName('all')
                && normalized !== normalizeMentionName('all_residents')
                && normalized !== normalizeMentionName('所有居民');
        });
    if (plainMentionMatches.length === 0) {
        return {};
    }
    const plainAgentIds: number[] = [];
    for (const mention of plainMentionMatches) {
        const matches = findPlainMentionProfiles(mention, profiles);
        if (matches.length === 0) {
            return {
                errorKey: 'unknownTarget',
                errorValues: { target: mention },
            };
        }
        if (matches.length > 1) {
            return {
                errorKey: 'ambiguousTarget',
                errorValues: { target: mention },
            };
        }
        plainAgentIds.push(matches[0].id);
    }
    const uniquePlainAgentIds = Array.from(new Set(plainAgentIds));
    if (uniquePlainAgentIds.length === 1) {
        return { target: { type: 'agent', agent_id: uniquePlainAgentIds[0] } };
    }
    return { target: { type: 'agents', agent_ids: uniquePlainAgentIds } };
}

function parseLiveCommandInput(
    text: string,
    mentions: LiveTargetMention[],
    profiles: AgentProfile[],
    fallbackTarget: AskTarget,
): LiveCommandParseResult {
    const rawCommand = text.trim();
    const commandMatch = rawCommand.match(/^\/(ask|intervene)(?:\s+|$)/i);
    if (!commandMatch) {
        return { ok: false, errorKey: 'commandRequired' };
    }
    const mode = commandMatch[1].toLocaleLowerCase() as LiveCommandMode;
    const body = rawCommand.slice(commandMatch[0].length).trim();
    if (!body) {
        return { ok: false, errorKey: 'bodyRequired' };
    }
    const explicitTarget = resolveExplicitTargetFromPrompt(body, mentions, profiles);
    if (explicitTarget.errorKey) {
        return {
            ok: false,
            errorKey: explicitTarget.errorKey,
            errorValues: explicitTarget.errorValues,
        };
    }
    const prompt = stripTargetMentions(body, mentions);
    if (!prompt) {
        return { ok: false, errorKey: 'bodyRequired' };
    }
    return {
        ok: true,
        mode,
        prompt,
        target: explicitTarget.target ?? fallbackTarget,
    };
}

function formatLiveCommandError(result: LiveCommandParseResult, t: TFunction): string | undefined {
    if (result.ok === true) {
        return undefined;
    }
    return t(`replay.pixel.command.errors.${result.errorKey}`, result.errorValues);
}

function completeLivePromptAtCursor(
    text: string,
    cursor: number,
    mentions: LiveTargetMention[],
): { value: string; cursor: number } | undefined {
    const beforeCursor = text.slice(0, cursor);
    const afterCursor = text.slice(cursor);
    const slashMatch = beforeCursor.match(/(^|\s)(\/[a-z]*)$/i);
    if (slashMatch) {
        const token = slashMatch[2];
        const query = token.slice(1).toLocaleLowerCase();
        const match = ['ask', 'intervene'].find((option) => option.startsWith(query));
        if (!match) {
            return undefined;
        }
        const start = cursor - token.length;
        const replacement = `/${match}`;
        const separator = afterCursor === '' || !/^\s/.test(afterCursor) ? ' ' : '';
        return {
            value: `${text.slice(0, start)}${replacement}${separator}${afterCursor}`,
            cursor: start + replacement.length + separator.length,
        };
    }

    const mentionStart = beforeCursor.lastIndexOf('@');
    if (mentionStart < 0) {
        return undefined;
    }
    const query = beforeCursor.slice(mentionStart + 1);
    if (/[\n，。,.!?；;:：/]/.test(query)) {
        return undefined;
    }
    const normalizedQuery = normalizeMentionName(query);
    const match = mentions.find((mention) => (
        normalizeMentionName(mention.value).startsWith(normalizedQuery)
    ));
    if (!match) {
        return undefined;
    }
    const replacement = `@${match.value}`;
    const separator = afterCursor === '' || !/^\s/.test(afterCursor) ? ' ' : '';
    return {
        value: `${text.slice(0, mentionStart)}${replacement}${separator}${afterCursor}`,
        cursor: mentionStart + replacement.length + separator.length,
    };
}

function pickDisplayValue(row: Record<string, unknown>, keys: string[]): string | undefined {
    for (const key of keys) {
        const value = row[key];
        if (typeof value === 'string' && value.trim() !== '') {
            return value;
        }
        if (typeof value === 'number' || typeof value === 'boolean') {
            return String(value);
        }
        if (value && typeof value === 'object') {
            return JSON.stringify(value);
        }
    }
    return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        return value as Record<string, unknown>;
    }
    return undefined;
}

function formatValue(value: unknown, emptyText = '-'): string {
    if (value === undefined || value === null || value === '') {
        return emptyText;
    }
    return typeof value === 'string'
        ? value
        : typeof value === 'number' || typeof value === 'boolean'
            ? String(value)
            : JSON.stringify(value, null, 2);
}

function formatInlineFields(data: Record<string, unknown> | undefined, emptyText = '-', emptyValue = '-'): string {
    if (!data || Object.keys(data).length === 0) {
        return emptyText;
    }
    const entries = Object.entries(data).filter(([, value]) => value !== undefined && value !== null && value !== '');
    if (entries.length === 0) {
        return emptyText;
    }
    return entries
        .map(([key, value]) => `${key}: ${formatValue(value, emptyValue)}`)
        .join('\n');
}

function formatFieldLabel(key: string, t: TFunction): string {
    return t(`replay.pixel.fields.${key}`, {
        defaultValue: key.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase()),
    });
}

function formatRuntimeFieldValue(value: unknown, key: string, frame: PixelFrame, t: TFunction, language: string, emptyValue = '-'): string {
    if (value === undefined || value === null || value === '') {
        return emptyValue;
    }
    if (key === 'status' || key === 'movement_status') {
        return localizeStatusLabel(value, language);
    }
    if (key === 'location' || key === 'target_location_id') {
        return localizeLocationReference(value, language, frame.map, frame.map.locations);
    }
    if (key === 'emotion') {
        return localizeEmotionLabel(value, language) ?? emptyValue;
    }
    if (key === 'current_phase') {
        return formatPhase(value, t);
    }
    if (key === 'latest_event') {
        return displayStoredText(
            localizeSystemEvent(value, language, frame.map, frame.map.locations),
            language,
        ) || emptyValue;
    }
    return formatValue(value, emptyValue);
}

function formatRuntimeInlineFields(
    data: Record<string, unknown> | undefined,
    frame: PixelFrame,
    t: TFunction,
    language: string,
    emptyText = '-',
    emptyValue = '-',
): string {
    if (!data || Object.keys(data).length === 0) {
        return emptyText;
    }
    const entries = Object.entries(data).filter(([, value]) => value !== undefined && value !== null && value !== '');
    if (entries.length === 0) {
        return emptyText;
    }
    return entries
        .map(([key, value]) => `${formatFieldLabel(key, t)}: ${formatRuntimeFieldValue(value, key, frame, t, language, emptyValue)}`)
        .join('\n');
}

function formatTokenUsage(tokenUsage: Record<string, TokenUsage> | undefined, t: TFunction, language: string): string {
    if (!tokenUsage || Object.keys(tokenUsage).length === 0) {
        return t('replay.pixel.drawer.tokenEmpty');
    }
    const fieldSeparator = localeInlineSeparator(language);
    return Object.entries(tokenUsage)
        .map(([model, usage]) => (
            `${model}: ${t('replay.pixel.drawer.tokenCall')} ${usage.call_count}${fieldSeparator}${t('replay.pixel.drawer.tokenInput')} ${usage.input_tokens}${fieldSeparator}${t('replay.pixel.drawer.tokenOutput')} ${usage.output_tokens}${fieldSeparator}${t('replay.pixel.drawer.tokenTotal')} ${usage.input_tokens + usage.output_tokens}`
        ))
        .join(localeListSeparator(language));
}

function joinDetailBlocks(blocks: Array<[string, string]>): string {
    return blocks
        .map(([label, value]) => `${label}:\n${value}`)
        .join('\n\n');
}

function renderPlainDetail(label: string, value: string) {
    return (
        <div className="pixel-agent-detail-line">
            <Text strong className="pixel-agent-detail-label">{label}</Text>
            <Text className="pixel-agent-detail-text">{value}</Text>
        </div>
    );
}

function formatStatusLabel(value: string | undefined, language: string, fallback = 'idle') {
    return localizeStatusLabel(value, language, fallback);
}

function buildAgentSummary(agent: PixelAgent | undefined): Record<string, unknown> | undefined {
    if (!agent) {
        return undefined;
    }
    return {
        action: agent.action,
        status: agent.status,
        location: agent.location,
        location_id: agent.locationId,
        movement_status: agent.movementStatus,
        target_location_id: agent.targetLocationId,
        tile: `(${agent.tile.x}, ${agent.tile.y})`,
        emotion: agent.emotion,
        last_message: agent.lastMessage,
        message_count: agent.messageCount,
        current_phase: agent.currentPhase,
        latest_event: agent.latestEvent,
    };
}

function pickNumberValue(row: Record<string, unknown> | undefined, key: string): number {
    const value = row?.[key];
    if (typeof value === 'number') {
        return value;
    }
    if (typeof value === 'string') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
}

function pickOptionalNumberValue(row: Record<string, unknown> | undefined, key: string): number | undefined {
    const value = row?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === 'string') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
}

function parseInteractionList(value: unknown): ReplayMapInteraction[] {
    if (Array.isArray(value)) {
        return value.filter((item): item is ReplayMapInteraction => (
            Boolean(item)
            && typeof item === 'object'
            && typeof (item as ReplayMapInteraction).id === 'string'
        ));
    }
    if (typeof value !== 'string' || value.trim() === '') {
        return [];
    }
    try {
        const parsed = JSON.parse(value);
        return parseInteractionList(parsed);
    } catch {
        return [];
    }
}

function localizeAvailableInteractions(
    value: unknown,
    walkableMap: WalkableMap,
    language: string,
): ReplayMapInteraction[] {
    const byId = new Map(walkableMap.interactions.map((interaction) => [interaction.id, interaction]));
    return parseInteractionList(value).map((interaction) => (
        localizeMapInteraction(
            walkableMap.mapId,
            interaction,
            language,
            byId.get(interaction.id),
        ) as ReplayMapInteraction
    ));
}

function parseTileList(value: unknown): Tile[] {
    if (Array.isArray(value)) {
        return value
            .map((item) => {
                if (item && typeof item === 'object' && !Array.isArray(item)) {
                    const x = pickOptionalNumberValue(item as Record<string, unknown>, 'x');
                    const y = pickOptionalNumberValue(item as Record<string, unknown>, 'y');
                    return x === undefined || y === undefined ? undefined : { x, y };
                }
                if (Array.isArray(item) && item.length >= 2) {
                    const x = Number(item[0]);
                    const y = Number(item[1]);
                    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
                }
                return undefined;
            })
            .filter((tile): tile is Tile => Boolean(tile));
    }
    if (typeof value !== 'string' || value.trim() === '') {
        return [];
    }
    try {
        return parseTileList(JSON.parse(value));
    } catch {
        return [];
    }
}

function movementSegmentForRow(row: Record<string, unknown> | undefined, tile: Tile): Tile[] {
    if (!row) {
        return [tile];
    }
    const movementSegment = parseTileList(row.movement_segment_json);
    if (movementSegment.length > 0) {
        return movementSegment;
    }
    const legacyPath = parseTileList(row.path_json);
    const currentIndex = legacyPath.findIndex((item) => item.x === tile.x && item.y === tile.y);
    if (currentIndex >= 0) {
        return legacyPath.slice(
            Math.max(0, currentIndex - LEGACY_PATH_SEGMENT_TILE_COUNT),
            currentIndex + 1,
        );
    }
    return [tile];
}

function normalizeAgentId(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === 'string') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
}

function firstEnvRow(bundle: ReplayStepBundle | undefined): Record<string, unknown> | undefined {
    const datasets = bundle?.env_state_rows ?? {};
    for (const dataset of Object.values(datasets)) {
        if (dataset.row) {
            return dataset.row;
        }
    }
    return undefined;
}

function parseCommunications(row: Record<string, unknown> | undefined): Communication[] {
    const raw = row?.latest_communications;
    if (typeof raw !== 'string' || raw.trim() === '') {
        return [];
    }
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed
            .slice(0, 8)
            .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
            .map((item) => ({
                type: pickDisplayValue(item, ['type', 'message_type']),
                sender_id: normalizeAgentId(item.sender_id),
                sender_name: pickDisplayValue(item, ['sender_name']),
                receiver_id: normalizeAgentId(item.receiver_id),
                receiver_name: pickDisplayValue(item, ['receiver_name']),
                group_id: normalizeAgentId(item.group_id),
                group_name: pickDisplayValue(item, ['group_name']),
                recipient_count: normalizeAgentId(item.recipient_count),
                content: pickDisplayValue(item, ['content', 'message', 'text']),
            }));
    } catch {
        return [];
    }
}

function filterAgentStepCommunications(agentId: number, communications: Communication[]): Communication[] {
    return communications.filter((item) => item.sender_id === agentId).slice(0, 3);
}

function findAgentRow(bundle: ReplayStepBundle | undefined, agentId: number): Record<string, unknown> | undefined {
    const datasets = bundle?.agent_state_rows ?? {};
    for (const dataset of Object.values(datasets)) {
        const row = dataset.rows_by_agent_id?.[String(agentId)];
        if (row) {
            return row;
        }
    }
    return undefined;
}

function nextWalkableTile(current: Tile, agentId: number, step: number, walkableKeys: Set<string>): Tile {
    const moves = [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: -1, y: 0 },
        { x: 0, y: 1 },
        { x: 0, y: -1 },
    ];
    const offset = stableHash(`${agentId}:${step}`) % moves.length;
    for (let i = 0; i < moves.length; i += 1) {
        const move = moves[(offset + i) % moves.length];
        const candidate = { x: current.x + move.x, y: current.y + move.y };
        if (walkableKeys.has(tileKey(candidate))) {
            return candidate;
        }
    }
    return current;
}

function getAutoTile(agentId: number, step: number, walkableMap: WalkableMap): Tile {
    if (walkableMap.walkable.length === 0) {
        return { x: 1, y: 1 };
    }
    let tile = walkableMap.walkable[stableHash(String(agentId)) % walkableMap.walkable.length];
    for (let i = 1; i <= step; i += 1) {
        tile = nextWalkableTile(tile, agentId, i, walkableMap.walkableKeys);
    }
    return tile;
}

function spriteForAgent(index: number, walkableMap: WalkableMap, profile?: AgentProfile): string {
    const appearance = profile?.profile?.appearance as Record<string, unknown> | undefined;
    const requestedSprite = typeof appearance?.character_sprite === 'string'
        ? appearance.character_sprite
        : undefined;
    if (requestedSprite && walkableMap.characterSprites.some((sprite) => sprite.name === requestedSprite)) {
        return requestedSprite;
    }
    if (walkableMap.characterSprites.length > 0) {
        return walkableMap.characterSprites[index % walkableMap.characterSprites.length].name;
    }
    return CHARACTER_NAMES[index % CHARACTER_NAMES.length];
}

function characterSpritesFromProfiles(profiles: AgentProfile[]): ReplayMapCharacter[] {
    const result: ReplayMapCharacter[] = [];
    const seen = new Set<string>();
    profiles.forEach((profile) => {
        const appearance = asRecord(profile.profile?.appearance);
        const asset = asRecord(appearance?.character_asset);
        const name = String(asset?.sprite_name || appearance?.character_sprite || '').trim();
        const imageUrl = resolveAppUrl(String(asset?.image_url || '').trim());
        if (!name || !imageUrl || seen.has(name)) {
            return;
        }
        seen.add(name);
        result.push({
            name,
            image_url: imageUrl,
            frame_width: Number(asset?.frame_width || 32),
            frame_height: Number(asset?.frame_height || 32),
        });
    });
    return result;
}

function mergeCharacterSprites(profileSprites: ReplayMapCharacter[], mapSprites: ReplayMapCharacter[]): ReplayMapCharacter[] {
    const seen = new Set(profileSprites.map((sprite) => sprite.name));
    return [
        ...profileSprites,
        ...mapSprites.filter((sprite) => {
            if (seen.has(sprite.name)) {
                return false;
            }
            seen.add(sprite.name);
            return true;
        }),
    ];
}

function buildPixelFrame(
    profiles: AgentProfile[],
    bundle: ReplayStepBundle | undefined,
    step: number,
    walkableMap: WalkableMap,
    labels: { idleAction: string; defaultLocation: string; language: string },
): PixelFrame {
    const envRow = firstEnvRow(bundle);
    const stepCommunications = translateStoredCommunications(parseCommunications(envRow), labels.language);
    const agents = profiles.map((profile, index) => {
        const row = findAgentRow(bundle, profile.id);
        const rawDescription = row ? pickDisplayValue(row, ['description', 'action', 'activity', 'state', 'status']) : undefined;
        const status = row ? pickDisplayValue(row, ['status']) : undefined;
        const location = row ? pickDisplayValue(row, ['location', 'target_address', 'place', 'address']) : undefined;
        const locationId = row ? pickDisplayValue(row, ['location_id']) : undefined;
        const lastMessage = row ? pickDisplayValue(row, ['last_message']) : undefined;
        const emotion = row ? pickDisplayValue(row, ['emotion']) : undefined;
        const currentPhase = row ? pickDisplayValue(row, ['current_phase']) : undefined;
        const latestEvent = row ? pickDisplayValue(row, ['latest_event']) : undefined;
        const targetLocationId = row ? pickDisplayValue(row, ['target_location_id']) : undefined;
        const movementStatus = row ? pickDisplayValue(row, ['movement_status']) : undefined;
        const localizedAction = localizeRuntimeAction(
            rawDescription,
            labels.language,
            walkableMap,
            walkableMap.locations,
            walkableMap.interactions,
            labels.idleAction,
        );
        const rawLatestEvent = latestEvent ?? pickDisplayValue(envRow ?? {}, ['latest_event']);
        const localizedLatestEvent = localizeSystemEvent(rawLatestEvent, labels.language, walkableMap, walkableMap.locations);
        const tileX = pickOptionalNumberValue(row, 'tile_x');
        const tileY = pickOptionalNumberValue(row, 'tile_y');
        const hasReplayTile = tileX !== undefined && tileY !== undefined;
        const fallbackTile = getAutoTile(profile.id, step, walkableMap);
        const tile = hasReplayTile ? { x: tileX, y: tileY } : fallbackTile;
        const movementSegment = movementSegmentForRow(row, tile);
        const availableInteractions = row
            ? localizeAvailableInteractions(row.available_interactions_json, walkableMap, labels.language)
            : [];
        return {
            id: profile.id,
            name: getAgentName(profile),
            spriteKey: spriteForAgent(index, walkableMap, profile),
            tile,
            movementSegment,
            visualOffset: { x: 0, y: 0 },
            action: translateKnownStoredReplayText(rawDescription, labels.language)
                ?? displayStoredText(localizedAction, labels.language),
            status: status ? localizeStatusLabel(status, labels.language) : undefined,
            location: localizeLocationReference(location ?? locationId ?? labels.defaultLocation, labels.language, walkableMap, walkableMap.locations),
            locationId,
            movementStatus: movementStatus ? localizeStatusLabel(movementStatus, labels.language) : undefined,
            targetLocationId: targetLocationId ? localizeLocationReference(targetLocationId, labels.language, walkableMap, walkableMap.locations) : undefined,
            hasReplayTile,
            emotion: localizeEmotionLabel(emotion, labels.language),
            lastMessage: translateStoredReplayText(lastMessage, labels.language),
            messageCount: pickNumberValue(row, 'message_count'),
            currentPhase: currentPhase ?? pickDisplayValue(envRow ?? {}, ['current_phase']),
            latestEvent: translateKnownStoredReplayText(rawLatestEvent, labels.language)
                ?? translateStoredReplayText(localizedLatestEvent, labels.language),
            stepCommunications: filterAgentStepCommunications(profile.id, stepCommunications),
            availableInteractions,
        };
    });
    return {
        step,
        t: bundle?.t,
        map: walkableMap,
        agents: applyAgentVisualOffsets(agents),
    };
}

async function fetchJson<T>(url: string): Promise<T> {
    const response = await fetchCustom(url);
    if (!response.ok) {
        throw new Error(`${response.status} ${response.statusText}: ${await response.text()}`);
    }
    return response.json();
}

async function postJson<T>(url: string, body: Record<string, unknown> = {}): Promise<T> {
    const response = await fetchCustom(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        throw new Error(`${response.status} ${response.statusText}: ${await response.text()}`);
    }
    return response.json();
}

const sleep = (ms: number) => new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
});

const toErrorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

const translateStoredReplayText = (value: unknown, language: string): string | undefined => {
    const text = displayStoredReplayText(value, language);
    return text || undefined;
};

const translateStoredCommunications = (communications: Communication[], language: string): Communication[] => (
    communications.map((item) => ({
        ...item,
        content: translateStoredReplayText(item.content, language),
    }))
);

const displayStoredText = (value: unknown, language: string) => displayStoredReplayText(value, language);

const isReplayDatabaseNotReadyError = (error: unknown) => (
    toErrorMessage(error).includes('Database not found')
);

async function ensureInitialLiveReplayFrame(
    liveBaseUrl: string | undefined,
    withLiveWorkspace: (path?: string) => string,
    onFirstStep: () => void,
): Promise<LiveStatus | undefined> {
    if (!liveBaseUrl) {
        return undefined;
    }
    const status = await postJson<LiveStatus>(withLiveWorkspace('/sessions'));
    if (status.status === 'failed') {
        throw new Error(status.error || 'Live session failed before replay data was ready');
    }
    if (status.status === 'waiting' && status.step_count === 0) {
        onFirstStep();
        return postJson<LiveStatus>(withLiveWorkspace('/run-step'), {
            tick: status.default_tick,
            initial_only: true,
        });
    }
    return status;
}

async function waitForReplayRead<T>(
    operation: () => Promise<T>,
    onRetry: (error: unknown, attempt: number) => void,
    shouldCancel: () => boolean,
): Promise<T> {
    const deadline = Date.now() + INITIAL_REPLAY_READY_TIMEOUT_MS;
    let attempt = 0;
    let lastError: unknown;
    while (!shouldCancel()) {
        try {
            return await operation();
        } catch (error) {
            lastError = error;
            if (shouldCancel() || !retryReplayRead(error) || Date.now() >= deadline) {
                break;
            }
            attempt += 1;
            onRetry(error, attempt);
            await sleep(INITIAL_REPLAY_RETRY_INTERVAL_MS);
        }
    }
    throw lastError ?? new Error('Replay loading was cancelled');
}

async function loadWalkableMap(mapInfo: ReplayMapInfo, t: TFunction, language: string): Promise<WalkableMap> {
    const map = await fetchJson<{
        width: number;
        height: number;
        layers?: Array<{
            name?: string;
            data?: number[];
        }>;
    }>(mapInfo.tiled_map_url);
    const collisions = map.layers?.find((layer) => layer.name === 'Collisions');
    if (!collisions?.data) {
        throw new Error(t('replay.pixel.error.missingCollisions'));
    }
    const width = Number(map.width);
    const height = Number(map.height);
    const walkable: Tile[] = [];
    collisions.data.forEach((gid: number, index: number) => {
        if (gid === 0) {
            walkable.push({ x: index % width, y: Math.floor(index / width) });
        }
    });
    return {
        mapId: mapInfo.map_id,
        displayName: localizeMapDisplayName(mapInfo, language),
        tileSize: mapInfo.tile_size || TILE_SIZE,
        tiledMapUrl: resolveAppUrl(mapInfo.tiled_map_url),
        tiledData: map,
        previewUrl: resolveAppUrl(mapInfo.preview_url || ''),
        tilesets: (mapInfo.tilesets || []).map((tileset) => ({
            ...tileset,
            image_url: resolveAppUrl(tileset.image_url),
        })),
        characterSprites: (mapInfo.character_sprites || []).map((sprite) => ({
            ...sprite,
            image_url: resolveAppUrl(sprite.image_url),
        })),
        locations: mapInfo.locations.map((location) => ({
            ...location,
            name: localizeMapLocationName(mapInfo.map_id, location, language),
            aliases: localizeMapLocationAliases(mapInfo.map_id, location, language),
            visual_asset_url: resolveAppUrl(location.visual_asset_url || ''),
        })),
        interactions: mapInfo.interactions.map((interaction) => (
            localizeMapInteraction(mapInfo.map_id, interaction, language) as ReplayMapInteraction
        )),
        width,
        height,
        walkable,
        walkableKeys: new Set(walkable.map(tileKey)),
    };
}

function formatTime(value?: string | null): string {
    if (!value) {
        return '-';
    }
    return value.replace('T', ' ').replace(/\.\d+$/, '');
}

type TilemapCanvasRenderer = {
    currentContext: CanvasRenderingContext2D | null;
};

type TilemapRenderCanvas = (
    this: Phaser.Tilemaps.TilemapLayer,
    renderer: TilemapCanvasRenderer,
    src: Phaser.Tilemaps.TilemapLayer,
    camera: Phaser.Cameras.Scene2D.Camera,
    parentMatrix?: Phaser.GameObjects.Components.TransformMatrix,
) => void;

// Fractional camera scale plus nearest-neighbor canvas tiles leaves 1px gaps of the
// clear color. Grow each tile by one device pixel so neighbors overlap. Zoom stays put.
function preventCanvasTileSeams() {
    const proto = Phaser.Tilemaps.TilemapLayer.prototype as Phaser.Tilemaps.TilemapLayer & {
        renderCanvas?: TilemapRenderCanvas;
        tileSeamOverlap?: boolean;
    };
    if (proto.tileSeamOverlap || !proto.renderCanvas) {
        return;
    }
    const original = proto.renderCanvas;
    proto.renderCanvas = function (renderer, src, camera, parentMatrix) {
        const ctx = renderer.currentContext;
        if (!ctx) {
            original.call(this, renderer, src, camera, parentMatrix);
            return;
        }
        const drawImage = ctx.drawImage;
        const zoom = Math.max(camera.zoomX || camera.zoom || 1, 0.0001);
        const pixelRatio = typeof window === 'undefined' ? 1 : (window.devicePixelRatio || 1);
        const pad = Math.max(1, pixelRatio) / zoom;
        const patchedDraw = (
            ...args: Parameters<CanvasRenderingContext2D['drawImage']>
        ) => {
            if (args.length !== 9) {
                return drawImage.apply(ctx, args);
            }
            const [image, sx, sy, sw, sh, dx, dy, dw, dh] = args;
            return drawImage.call(
                ctx,
                image,
                sx,
                sy,
                sw,
                sh,
                dx - pad / 2,
                dy - pad / 2,
                dw + pad,
                dh + pad,
            );
        };
        ctx.drawImage = patchedDraw as typeof ctx.drawImage;
        try {
            original.call(this, renderer, src, camera, parentMatrix);
        } finally {
            ctx.drawImage = drawImage;
        }
    };
    proto.tileSeamOverlap = true;
}

preventCanvasTileSeams();

function clampCameraScroll(scene: Phaser.Scene, bridge: PhaserBridge) {
    const camera = scene.cameras.main;
    if (!bridge.mapWidthPixels || !bridge.mapHeightPixels) {
        return;
    }
    camera.scrollX = camera.clampX(camera.scrollX);
    camera.scrollY = camera.clampY(camera.scrollY);
}

function fitCameraToMap(scene: Phaser.Scene, bridge: PhaserBridge) {
    const camera = scene.cameras.main;
    const mapWidth = bridge.mapWidthPixels;
    const mapHeight = bridge.mapHeightPixels;
    if (!mapWidth || !mapHeight) {
        return;
    }
    const tileSize = bridge.tileSize || TILE_SIZE;
    const { fitZoom } = getMapZoomBounds(camera.width, camera.height, mapWidth, mapHeight, tileSize);
    camera.setZoom(fitZoom);
    camera.centerOn(mapWidth / 2, mapHeight / 2);
    clampCameraScroll(scene, bridge);
    snapCameraToDevicePixels(camera);
}

function snapCameraToDevicePixels(camera: Phaser.Cameras.Scene2D.Camera) {
    camera.scrollX = snapAxisToDevicePixels(camera.scrollX, camera.zoom);
    camera.scrollY = snapAxisToDevicePixels(camera.scrollY, camera.zoom);
}

function zoomCameraAtScreenPoint(
    scene: Phaser.Scene,
    bridge: PhaserBridge,
    screenX: number,
    screenY: number,
    delta: number,
) {
    const camera = scene.cameras.main;
    const mapWidth = bridge.mapWidthPixels;
    const mapHeight = bridge.mapHeightPixels;
    if (!mapWidth || !mapHeight) {
        return;
    }
    const before = camera.getWorldPoint(screenX, screenY);
    const tileSize = bridge.tileSize || TILE_SIZE;
    const { minZoom, maxZoom } = getMapZoomBounds(camera.width, camera.height, mapWidth, mapHeight, tileSize);
    const nextZoom = snapZoomToTileGrid(camera.zoom + delta, tileSize, minZoom, maxZoom);
    camera.setZoom(nextZoom);
    const after = camera.getWorldPoint(screenX, screenY);
    camera.scrollX += before.x - after.x;
    camera.scrollY += before.y - after.y;
    clampCameraScroll(scene, bridge);
    snapCameraToDevicePixels(camera);
}

function zoomCameraAtCenter(scene: Phaser.Scene, bridge: PhaserBridge, delta: number) {
    zoomCameraAtScreenPoint(scene, bridge, scene.cameras.main.width / 2, scene.cameras.main.height / 2, delta);
}

function getTileWorldPosition(tile: Tile, visualOffset: VisualOffset, tileSize: number): { x: number; y: number } {
    return {
        x: tile.x * tileSize + tileSize / 2 + visualOffset.x * tileSize,
        y: tile.y * tileSize + tileSize / 2 + visualOffset.y * tileSize,
    };
}

function getAgentWorldPosition(agent: PixelAgent, tileSize: number): { x: number; y: number } {
    return getTileWorldPosition(agent.tile, agent.visualOffset, tileSize);
}

function getAgentRouteWorldPositions(agent: PixelAgent, tileSize: number): { x: number; y: number }[] {
    const segment = agent.movementSegment.length > 0 ? agent.movementSegment : [agent.tile];
    return segment.map((tile) => getTileWorldPosition(tile, agent.visualOffset, tileSize));
}

type MovementDirection = 'down' | 'left' | 'right' | 'up';

const DIRECTION_IDLE_FRAMES: Record<MovementDirection, number> = {
    down: 1,
    left: 4,
    right: 7,
    up: 10,
};

const DIRECTION_WALK_FRAMES: Record<MovementDirection, number[]> = {
    down: [0, 1, 2, 1],
    left: [3, 4, 5, 4],
    right: [6, 7, 8, 7],
    up: [9, 10, 11, 10],
};

function directionBetween(
    from: { x: number; y: number },
    to: { x: number; y: number },
    fallback: MovementDirection = 'down',
): MovementDirection {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (Math.abs(dx) > Math.abs(dy)) {
        return dx >= 0 ? 'right' : 'left';
    }
    if (Math.abs(dy) > 0) {
        return dy >= 0 ? 'down' : 'up';
    }
    return fallback;
}

function ensureAgentAnimations(scene: Phaser.Scene, spriteKey: string) {
    (Object.keys(DIRECTION_WALK_FRAMES) as MovementDirection[]).forEach((direction) => {
        const animationKey = `${spriteKey}-${direction}-walk`;
        if (scene.anims.exists(animationKey)) {
            return;
        }
        scene.anims.create({
            key: animationKey,
            frames: DIRECTION_WALK_FRAMES[direction].map((frame) => ({ key: spriteKey, frame })),
            frameRate: 7,
            repeat: -1,
        });
    });
}

function playWalkAnimation(sprite: Phaser.GameObjects.Sprite, direction: MovementDirection) {
    const animationKey = `${sprite.texture.key}-${direction}-walk`;
    if (sprite.scene.anims.exists(animationKey)) {
        sprite.anims.play(animationKey, true);
    }
}

function stopAtIdleFrame(sprite: Phaser.GameObjects.Sprite, direction: MovementDirection) {
    sprite.anims.stop();
    sprite.setFrame(DIRECTION_IDLE_FRAMES[direction]);
}

function getFitScreenPosition(agent: PixelAgent, map: WalkableMap, canvasSize: CanvasSize): AgentScreenPosition | undefined {
    if (canvasSize.width <= 0 || canvasSize.height <= 0) {
        return undefined;
    }
    const tileSize = map.tileSize || TILE_SIZE;
    const mapWidth = map.width * tileSize;
    const mapHeight = map.height * tileSize;
    if (mapWidth <= 0 || mapHeight <= 0) {
        return undefined;
    }
    const { fitZoom: zoom } = getMapZoomBounds(canvasSize.width, canvasSize.height, mapWidth, mapHeight, tileSize);
    const originX = canvasSize.width / 2;
    const originY = canvasSize.height / 2;
    const displayWidth = canvasSize.width / zoom;
    const displayHeight = canvasSize.height / zoom;
    const minScrollX = (displayWidth - canvasSize.width) / 2;
    const minScrollY = (displayHeight - canvasSize.height) / 2;
    const maxScrollX = Math.max(minScrollX, minScrollX + mapWidth - displayWidth);
    const maxScrollY = Math.max(minScrollY, minScrollY + mapHeight - displayHeight);
    const scrollX = snapAxisToDevicePixels(
        Phaser.Math.Clamp(mapWidth / 2 - originX, minScrollX, maxScrollX),
        zoom,
    );
    const scrollY = snapAxisToDevicePixels(
        Phaser.Math.Clamp(mapHeight / 2 - originY, minScrollY, maxScrollY),
        zoom,
    );
    const { x: worldX, y: worldY } = getAgentWorldPosition(agent, tileSize);
    const speechOffsetY = getCompactSpeechBubbleMetrics(tileSize, zoom).offsetY * zoom;
    const screenX = originX + (worldX - scrollX - originX) * zoom;
    const screenY = originY + (worldY - scrollY - originY) * zoom;
    return {
        x: screenX,
        y: screenY,
        spriteSize: tileSize * zoom,
        labelX: screenX,
        labelY: screenY - tileSize * 0.75 * zoom,
        speechX: screenX,
        speechY: screenY - speechOffsetY,
    };
}

function areAgentScreenPositionsEqual(
    current: Record<number, AgentScreenPosition>,
    next: Record<number, AgentScreenPosition>,
) {
    const currentKeys = Object.keys(current);
    const nextKeys = Object.keys(next);
    if (currentKeys.length !== nextKeys.length) {
        return false;
    }
    return nextKeys.every((key) => {
        const agentId = Number(key);
        const previous = current[agentId];
        const position = next[agentId];
        if (!previous || !position) {
            return false;
        }
        return Math.abs(previous.x - position.x) < 0.5
            && Math.abs(previous.y - position.y) < 0.5
            && Math.abs(previous.spriteSize - position.spriteSize) < 0.5
            && Math.abs(previous.labelX - position.labelX) < 0.5
            && Math.abs(previous.labelY - position.labelY) < 0.5
            && Math.abs(previous.speechX - position.speechX) < 0.5
            && Math.abs(previous.speechY - position.speechY) < 0.5;
    });
}

function projectWorldToContainer(
    scene: Phaser.Scene,
    container: HTMLDivElement,
    worldX: number,
    worldY: number,
) {
    const camera = scene.cameras.main;
    const canvasRect = scene.game.canvas.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const scaleX = canvasRect.width / Math.max(camera.width, 1);
    const scaleY = canvasRect.height / Math.max(camera.height, 1);
    const originX = camera.width * camera.originX;
    const originY = camera.height * camera.originY;
    const screenX = camera.x + originX + (worldX - camera.scrollX - originX) * camera.zoomX;
    const screenY = camera.y + originY + (worldY - camera.scrollY - originY) * camera.zoomY;
    return {
        x: canvasRect.left - containerRect.left + screenX * scaleX,
        y: canvasRect.top - containerRect.top + screenY * scaleY,
        scaleX,
        scaleY,
    };
}

function getAgentSpeechItems(agent: PixelAgent): Communication[] {
    return agent.stepCommunications;
}

function PixelAgentHoverCard({
    agent,
    frame,
}: {
    agent: PixelAgent;
    frame: PixelFrame;
}) {
    const { t, i18n } = useTranslation();
    const language = i18n.language;
    return (
        <div className="pixel-agent-hover-card">
            <div className="pixel-agent-hover-header">
                <div className="pixel-agent-hover-title">
                    <Text strong>{agent.name}</Text>
                    <Text type="secondary">#{agent.id} · {t('replay.pixel.hover.step', { step: frame.step + 1 })}</Text>
                </div>
                <Tag className="pixel-agent-hover-status" color={isMovingRuntimeStatus(agent.movementStatus ?? agent.status) ? 'blue' : 'green'}>
                    {formatStatusLabel(agent.movementStatus ?? agent.status, language)}
                </Tag>
            </div>

            <div className="pixel-agent-hover-grid">
                <Text type="secondary">{t('replay.pixel.hover.time')}</Text>
                <Text>{formatTime(frame.t)}</Text>
                <Text type="secondary">{t('replay.pixel.hover.action')}</Text>
                <Text>{agent.action}</Text>
                <Text type="secondary">{t('replay.pixel.hover.location')}</Text>
                <Text>
                    {agent.location}
                    {agent.locationId ? ` · ${agent.locationId}` : ''}
                </Text>
                {agent.targetLocationId && (
                    <>
                        <Text type="secondary">{t('replay.pixel.hover.target')}</Text>
                        <Text>{agent.targetLocationId}</Text>
                    </>
                )}
                {agent.emotion && (
                    <>
                        <Text type="secondary">{t('replay.pixel.hover.emotion')}</Text>
                        <Text>{agent.emotion}</Text>
                    </>
                )}
                {agent.currentPhase && (
                    <>
                        <Text type="secondary">{t('replay.pixel.hover.phase')}</Text>
                        <Text>{formatPhase(agent.currentPhase, t)}</Text>
                    </>
                )}
                {agent.latestEvent && (
                    <>
                        <Text type="secondary">{t('replay.pixel.hover.event')}</Text>
                        <Text className="pixel-agent-hover-text">{agent.latestEvent}</Text>
                    </>
                )}
                <Text type="secondary">{t('replay.pixel.hover.interactions')}</Text>
                {agent.availableInteractions.length === 0 ? (
                    <Text className="pixel-agent-hover-muted">{t('replay.pixel.hover.noInteractions')}</Text>
                ) : (
                    <div className="pixel-agent-hover-tags">
                        {agent.availableInteractions.map((interaction) => (
                            <Tag color="cyan" key={interaction.id}>{interaction.name}</Tag>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

function PixelAgentSpeechBubble({
    text,
    position,
}: {
    text: string;
    position: AgentScreenPosition;
}) {
    const bubbleBottom = position.labelY - AGENT_NAME_LABEL_HEIGHT - SPEECH_BUBBLE_LABEL_GAP;

    return (
        <div
            className="pixel-agent-speech-bubble expanded"
            style={{
                left: Math.round(position.speechX),
                top: Math.round(bubbleBottom),
            }}
        >
            {text.split('\n').slice(0, 3).map((line, index) => (
                <div className="pixel-agent-speech-line" key={`${index}-${line}`}>
                    {line}
                </div>
            ))}
        </div>
    );
}

function PixelTownCanvas({
    frame,
    map,
    stepDurationMs,
    selectedAgentId,
    onSelectAgent,
}: {
    frame?: PixelFrame;
    map: WalkableMap;
    stepDurationMs: number;
    selectedAgentId?: number;
    onSelectAgent: (agentId: number) => void;
}) {
    const { t, i18n } = useTranslation();
    const containerRef = useRef<HTMLDivElement | null>(null);
    const gameRef = useRef<Phaser.Game | null>(null);
    const bridgeRef = useRef<PhaserBridge>({
        sprites: new Map(),
        labels: new Map(),
        hitZones: new Map(),
        speechBubbles: new Map(),
        routeDrivers: new Map(),
        routeKeys: new Map(),
        locationMarkers: [],
    });
    const frameRef = useRef<PixelFrame | undefined>(frame);
    const onSelectAgentRef = useRef(onSelectAgent);
    const stepDurationMsRef = useRef(stepDurationMs);
    const mapRef = useRef(map);
    mapRef.current = map;
    const agentScreenPositionsRef = useRef<Record<number, AgentScreenPosition>>({});
    const [hoverState, setHoverState] = useState<AgentHoverState | undefined>();
    const [speechHoverAgentId, setSpeechHoverAgentId] = useState<number | undefined>();
    const [agentScreenPositions, setAgentScreenPositions] = useState<Record<number, AgentScreenPosition>>({});
    const [mapState, setMapState] = useState<'loading' | 'ready' | 'failed'>('loading');
    const [mapAttempt, setMapAttempt] = useState(0);
    const [canvasSize, setCanvasSize] = useState<CanvasSize>({ width: 0, height: 0 });
    const nameLabels = useMemo(() => {
        const anchors = (frame?.agents ?? []).flatMap(agent => {
            const point = agentScreenPositions[agent.id] ?? getFitScreenPosition(agent, map, canvasSize);
            return point ? [{ id: agent.id, ...point }] : [];
        });
        return placeAgentLabels(anchors, canvasSize.width, canvasSize.height);
    }, [agentScreenPositions, canvasSize, frame, map]);
    const hoveredAgent = frame?.agents.find((agent) => agent.id === hoverState?.agentId);
    const hoveredAgentSpeechItems = hoveredAgent ? getAgentSpeechItems(hoveredAgent) : [];
    const speechHoverAgent = frame?.agents.find((agent) => agent.id === speechHoverAgentId);
    const speechHoverText = speechHoverAgent ? getSpeechText(speechHoverAgent) : '';
    const speechHoverPosition = speechHoverAgent
        ? agentScreenPositions[speechHoverAgent.id] ?? getFitScreenPosition(speechHoverAgent, map, canvasSize)
        : undefined;

    const clampHoverPosition = useCallback((rawX: number, rawY: number): [number, number] => {
        const width = containerRef.current?.clientWidth ?? 0;
        const height = containerRef.current?.clientHeight ?? 0;
        const cardWidth = 242;
        const cardHeight = 196;
        const gap = 10;
        const maxX = Math.max(gap, width - cardWidth - gap);
        const maxY = Math.max(gap, height - cardHeight - gap);
        return [
            Phaser.Math.Clamp(rawX + 16, gap, maxX),
            Phaser.Math.Clamp(rawY + 16, gap, maxY),
        ];
    }, []);

    const readAgentScreenPosition = useCallback((agentId: number): AgentScreenPosition | undefined => {
        const scene = bridgeRef.current.scene;
        const currentFrame = frameRef.current;
        const container = containerRef.current;
        if (!scene || !currentFrame || !container) {
            return undefined;
        }
        const agent = currentFrame.agents.find((item) => item.id === agentId);
        if (!agent) {
            return undefined;
        }
        const camera = scene.cameras.main;
        const tileSize = currentFrame.map.tileSize || TILE_SIZE;
        const sprite = bridgeRef.current.sprites.get(agentId);
        const agentPosition = getAgentWorldPosition(agent, tileSize);
        const worldX = sprite?.x ?? agentPosition.x;
        const worldY = sprite?.y ?? agentPosition.y;
        const label = bridgeRef.current.labels.get(agentId);
        const speechBubble = bridgeRef.current.speechBubbles.get(agentId);
        const { offsetY } = getCompactSpeechBubbleMetrics(tileSize, camera.zoom);
        const screenPosition = projectWorldToContainer(scene, container, worldX, worldY);
        const labelPosition = projectWorldToContainer(
            scene,
            container,
            label?.x ?? worldX,
            label?.y ?? worldY - tileSize * 0.75,
        );
        const speechPosition = projectWorldToContainer(
            scene,
            container,
            speechBubble?.bubble.x ?? worldX,
            speechBubble?.bubble.y ?? worldY - offsetY,
        );
        return {
            x: screenPosition.x,
            y: screenPosition.y,
            spriteSize: (sprite?.displayHeight ?? tileSize) * camera.zoom * screenPosition.scaleY,
            labelX: labelPosition.x,
            labelY: labelPosition.y,
            speechX: speechPosition.x,
            speechY: speechPosition.y,
        };
    }, []);

    const syncAgentScreenPositions = useCallback(() => {
        const scene = bridgeRef.current.scene;
        const currentFrame = frameRef.current;
        if (!scene || !currentFrame) {
            if (Object.keys(agentScreenPositionsRef.current).length > 0) {
                agentScreenPositionsRef.current = {};
                setAgentScreenPositions({});
            }
            return;
        }
        syncCompactSpeechBubbles(bridgeRef.current, currentFrame);
        const next: Record<number, AgentScreenPosition> = {};
        currentFrame.agents.forEach((agent) => {
            const position = readAgentScreenPosition(agent.id);
            if (position) {
                next[agent.id] = position;
            }
        });
        if (!areAgentScreenPositionsEqual(agentScreenPositionsRef.current, next)) {
            agentScreenPositionsRef.current = next;
            setAgentScreenPositions(next);
        }
    }, [readAgentScreenPosition]);

    const showSpeechBubbleForAgent = useCallback((agentId: number | undefined) => {
        const bridge = bridgeRef.current;
        if (bridge.hoveredSpeechAgentId !== undefined && bridge.hoveredSpeechAgentId !== agentId) {
            setCompactSpeechBubbleVisible(bridge.speechBubbles.get(bridge.hoveredSpeechAgentId), true);
        }
        bridge.hoveredSpeechAgentId = agentId;
        if (agentId === undefined) {
            return;
        }
        setCompactSpeechBubbleVisible(bridge.speechBubbles.get(agentId), false);
    }, []);

    useEffect(() => {
        frameRef.current = frame;
    }, [frame]);

    useEffect(() => {
        onSelectAgentRef.current = onSelectAgent;
    }, [onSelectAgent]);

    useEffect(() => {
        stepDurationMsRef.current = stepDurationMs;
    }, [stepDurationMs]);

    useEffect(() => {
        const element = containerRef.current;
        if (!element) {
            return undefined;
        }
        const updateSize = () => {
            setCanvasSize({
                width: element.clientWidth,
                height: element.clientHeight,
            });
        };
        updateSize();
        const observer = new ResizeObserver(updateSize);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    const handleHoverAgent = useCallback((agentId: number | undefined, pointer?: Phaser.Input.Pointer) => {
        if (agentId === undefined || !pointer) {
            setHoverState(undefined);
            setSpeechHoverAgentId(undefined);
            showSpeechBubbleForAgent(undefined);
            return;
        }
        const immediatePosition = readAgentScreenPosition(agentId);
        if (immediatePosition) {
            setAgentScreenPositions((current) => ({
                ...current,
                [agentId]: immediatePosition,
            }));
        }
        syncAgentScreenPositions();
        showSpeechBubbleForAgent(agentId);
        const [x, y] = clampHoverPosition(pointer.x, pointer.y);
        setSpeechHoverAgentId(agentId);
        setHoverState({ agentId, x, y });
    }, [clampHoverPosition, readAgentScreenPosition, showSpeechBubbleForAgent, syncAgentScreenPositions]);

    const handleDomHoverAgent = useCallback((agentId: number, event: React.MouseEvent<HTMLDivElement>) => {
        const bounds = containerRef.current?.getBoundingClientRect();
        if (!bounds) {
            return;
        }
        const immediatePosition = readAgentScreenPosition(agentId);
        if (immediatePosition) {
            setAgentScreenPositions((current) => ({
                ...current,
                [agentId]: immediatePosition,
            }));
        }
        syncAgentScreenPositions();
        showSpeechBubbleForAgent(agentId);
        const [x, y] = clampHoverPosition(
            event.clientX - bounds.left,
            event.clientY - bounds.top,
        );
        setSpeechHoverAgentId(agentId);
        setHoverState({ agentId, x, y });
    }, [clampHoverPosition, readAgentScreenPosition, showSpeechBubbleForAgent, syncAgentScreenPositions]);

    const hoverAgentRef = useRef(handleHoverAgent);
    hoverAgentRef.current = handleHoverAgent;
    const syncPositionsRef = useRef(syncAgentScreenPositions);
    syncPositionsRef.current = syncAgentScreenPositions;

    useEffect(() => {
        const map = mapRef.current;
        const syncAgentScreenPositions = () => {
            syncPositionsRef.current();
        };
        const handleHoverAgent = (agentId: number | undefined, pointer?: Phaser.Input.Pointer) => {
            hoverAgentRef.current(agentId, pointer);
        };
        if (!containerRef.current || gameRef.current) {
            return;
        }

        let active = true;
        let missingTiles = false;
        setMapState('loading');
        class PixelTownScene extends Phaser.Scene {
            preload() {
                this.load.on(Phaser.Loader.Events.FILE_LOAD_ERROR, (file: Phaser.Loader.File) => {
                    if (file.key === 'smallville-map' || map.tilesets.some(tileset => tileset.name === file.key)) {
                        missingTiles = true;
                    }
                });
                // Use the exact map already checked for walkable tiles, including on a texture retry.
                this.load.tilemapTiledJSON('smallville-map', map.tiledData);
                map.tilesets.forEach((tileset) => {
                    this.load.image(tileset.name, tileset.image_url);
                });
                map.locations.forEach((location) => {
                    if (location.visual_asset_url) {
                        this.load.image(`location-${location.id}`, location.visual_asset_url);
                    }
                });
                if (map.characterSprites.length > 0) {
                    map.characterSprites.forEach((sprite) => {
                        this.load.spritesheet(sprite.name, sprite.image_url, {
                            frameWidth: sprite.frame_width || map.tileSize || TILE_SIZE,
                            frameHeight: sprite.frame_height || map.tileSize || TILE_SIZE,
                        });
                    });
                } else {
                    CHARACTER_NAMES.forEach((name) => {
                        this.load.spritesheet(name, `${CHARACTER_ROOT}/${name}.png`, {
                            frameWidth: TILE_SIZE,
                            frameHeight: TILE_SIZE,
                        });
                    });
                }
            }

            create() {
                if (!active) return;
                if (missingTiles || !this.cache.tilemap.exists('smallville-map')) {
                    setMapState('failed');
                    return;
                }
                // The timeline can arrive before the canvas has painted its first frame.
                this.game.events.once(Phaser.Core.Events.POST_RENDER, () => {
                    if (active) setMapState('ready');
                });
                bridgeRef.current.scene = this;
                const tilemap = this.make.tilemap({ key: 'smallville-map' });
                const tilesets = map.tilesets
                    .map((tileset) => tilemap.addTilesetImage(tileset.name, tileset.name))
                    .filter((tileset): tileset is Phaser.Tilemaps.Tileset => Boolean(tileset));

                tilemap.layers.forEach((layerData) => {
                    const rawLayer = layerData as Phaser.Tilemaps.LayerData & { type?: string };
                    if (rawLayer.type && rawLayer.type !== 'tilelayer') {
                        return;
                    }
                    if (HIDDEN_TILE_LAYER_NAMES.has(layerData.name)) {
                        return;
                    }
                    const layer = tilemap.createLayer(layerData.name, tilesets, 0, 0);
                    if (layerData.name.startsWith('Foreground')) {
                        layer?.setDepth(20);
                    }
                });

                bridgeRef.current.mapWidthPixels = tilemap.widthInPixels;
                bridgeRef.current.mapHeightPixels = tilemap.heightInPixels;
                bridgeRef.current.tileSize = map.tileSize || TILE_SIZE;
                renderLocationMarkers(this, map, bridgeRef.current);
                this.cameras.main.setBounds(0, 0, tilemap.widthInPixels, tilemap.heightInPixels);
                fitCameraToMap(this, bridgeRef.current);

                let dragStart: { x: number; y: number; scrollX: number; scrollY: number } | undefined;
                this.input.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
                    if (pointer.leftButtonDown()) {
                        dragStart = {
                            x: pointer.x,
                            y: pointer.y,
                            scrollX: this.cameras.main.scrollX,
                            scrollY: this.cameras.main.scrollY,
                        };
                    }
                });
                this.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
                    if (!dragStart || !pointer.isDown) {
                        return;
                    }
                    this.cameras.main.scrollX = dragStart.scrollX - (pointer.x - dragStart.x) / this.cameras.main.zoom;
                    this.cameras.main.scrollY = dragStart.scrollY - (pointer.y - dragStart.y) / this.cameras.main.zoom;
                    clampCameraScroll(this, bridgeRef.current);
                    syncAgentScreenPositions();
                });
                this.input.on('pointerup', () => {
                    dragStart = undefined;
                });
                this.input.on('pointerout', () => {
                    dragStart = undefined;
                    handleHoverAgent(undefined);
                });
                this.input.on('wheel', (pointer: Phaser.Input.Pointer, _objects: unknown[], _dx: number, dy: number) => {
                    zoomCameraAtScreenPoint(this, bridgeRef.current, pointer.x, pointer.y, dy > 0 ? -0.06 : 0.06);
                    syncAgentScreenPositions();
                });
                this.scale.on('resize', () => {
                    fitCameraToMap(this, bridgeRef.current);
                    syncAgentScreenPositions();
                });
                this.input.keyboard?.createCursorKeys();
                renderFrame(this, frameRef.current, bridgeRef.current, onSelectAgentRef.current, handleHoverAgent, stepDurationMsRef.current);
                syncAgentScreenPositions();
                this.events.on(Phaser.Scenes.Events.POST_UPDATE, syncAgentScreenPositions);
            }
        }

        gameRef.current = new Phaser.Game({
            type: Phaser.CANVAS,
            parent: containerRef.current,
            width: containerRef.current.clientWidth,
            height: containerRef.current.clientHeight,
            backgroundColor: map.previewUrl ? 'rgba(17, 24, 39, 0)' : '#111827',
            transparent: Boolean(map.previewUrl),
            pixelArt: true,
            physics: {
                default: 'arcade',
                arcade: { gravity: { x: 0, y: 0 } },
            },
            scale: {
                mode: Phaser.Scale.RESIZE,
                autoCenter: Phaser.Scale.CENTER_BOTH,
            },
            scene: PixelTownScene,
        });

        return () => {
            active = false;
            gameRef.current?.destroy(true);
            gameRef.current = null;
            agentScreenPositionsRef.current = {};
            bridgeRef.current = {
                sprites: new Map(),
                labels: new Map(),
                hitZones: new Map(),
                speechBubbles: new Map(),
                routeDrivers: new Map(),
                routeKeys: new Map(),
                locationMarkers: [],
            };
        };
        // Language-only updates keep this map asset. Recreating the game reloads the first frame.
    }, [map.mapId, map.tiledMapUrl, mapAttempt]);

    useEffect(() => {
        const markers = bridgeRef.current.locationMarkers ?? [];
        markers.forEach((marker) => {
            if (!(marker instanceof Phaser.GameObjects.Text)) {
                return;
            }
            const locationId = String(marker.getData('locationId') || '');
            const location = map.locations.find((item) => item.id === locationId);
            if (!location) {
                return;
            }
            marker.setText(localizeMapLocationName(map.mapId, location, i18n.language));
        });
    }, [i18n.language, map]);

    useEffect(() => {
        if (bridgeRef.current.scene) {
            renderFrame(bridgeRef.current.scene, frame, bridgeRef.current, onSelectAgentRef.current, handleHoverAgent, stepDurationMs);
            syncAgentScreenPositions();
        }
    }, [frame, handleHoverAgent, stepDurationMs, syncAgentScreenPositions]);

    useEffect(() => {
        if (hoverState && !hoveredAgent) {
            setHoverState(undefined);
        }
    }, [hoverState, hoveredAgent]);

    useEffect(() => {
        if (speechHoverAgentId !== undefined && !frame?.agents.some((agent) => agent.id === speechHoverAgentId)) {
            setSpeechHoverAgentId(undefined);
            showSpeechBubbleForAgent(undefined);
        }
    }, [frame, showSpeechBubbleForAgent, speechHoverAgentId]);

    useEffect(() => {
        if (!frame) {
            agentScreenPositionsRef.current = {};
            setAgentScreenPositions({});
            return undefined;
        }
        let attempts = 0;
        const timer = window.setInterval(() => {
            if (bridgeRef.current.scene) {
                renderFrame(
                    bridgeRef.current.scene,
                    frame,
                    bridgeRef.current,
                    onSelectAgentRef.current,
                    handleHoverAgent,
                    stepDurationMsRef.current,
                );
            }
            syncAgentScreenPositions();
            attempts += 1;
            if (attempts >= 10) {
                window.clearInterval(timer);
            }
        }, 120);
        return () => window.clearInterval(timer);
    }, [frame, handleHoverAgent, syncAgentScreenPositions]);

    useEffect(() => {
        bridgeRef.current.selectedId = selectedAgentId;
        updateSelection(bridgeRef.current);
        let attempts = 0;
        const timer = window.setInterval(() => {
            syncAgentScreenPositions();
            attempts += 1;
            if (attempts >= 8) {
                window.clearInterval(timer);
            }
        }, 80);
        return () => window.clearInterval(timer);
    }, [selectedAgentId, syncAgentScreenPositions]);

    const resetLabel = t('replay.pixel.canvas.resetFit', { map: localizeMapDisplayName(map, i18n.language) });

    return (
        <div className="pixel-town-canvas" ref={containerRef} data-map-state={mapState} aria-busy={mapState === 'loading'}>
            {mapState === 'loading' && (
                <div className="pixel-map-status" role="status">
                    <Spin /> {t('replay.pixel.canvas.loading')}
                </div>
            )}
            {mapState === 'failed' && (
                <div className="pixel-map-status" role="alert">
                    {t('replay.pixel.canvas.failed')}
                    <Button onClick={() => setMapAttempt(attempt => attempt + 1)}>{t('replay.pixel.error.retry')}</Button>
                </div>
            )}
            {map.previewUrl ? (
                <img
                    aria-hidden="true"
                    className="pixel-map-preview-bg"
                    src={map.previewUrl}
                    alt=""
                />
            ) : null}
            <div className="pixel-canvas-toolbar">
                <div className="pixel-canvas-controls">
                    <Button
                        shape="circle"
                        title={resetLabel}
                        aria-label={resetLabel}
                        icon={<AimOutlined />}
                        disabled={mapState !== 'ready'}
                        onClick={() => {
                            if (bridgeRef.current.scene) {
                                fitCameraToMap(bridgeRef.current.scene, bridgeRef.current);
                                syncAgentScreenPositions();
                            }
                        }}
                    />
                    <Button
                        shape="circle"
                        title={t('replay.pixel.canvas.zoomIn')}
                        aria-label={t('replay.pixel.canvas.zoomIn')}
                        icon={<ZoomInOutlined />}
                        disabled={mapState !== 'ready'}
                        onClick={() => {
                            if (bridgeRef.current.scene) {
                                zoomCameraAtCenter(bridgeRef.current.scene, bridgeRef.current, 0.1);
                                syncAgentScreenPositions();
                            }
                        }}
                    />
                    <Button
                        shape="circle"
                        title={t('replay.pixel.canvas.zoomOut')}
                        aria-label={t('replay.pixel.canvas.zoomOut')}
                        icon={<ZoomOutOutlined />}
                        disabled={mapState !== 'ready'}
                        onClick={() => {
                            if (bridgeRef.current.scene) {
                                zoomCameraAtCenter(bridgeRef.current.scene, bridgeRef.current, -0.1);
                                syncAgentScreenPositions();
                            }
                        }}
                    />
                </div>
            </div>
            {mapState === 'ready' && frame?.agents.map((agent) => {
                const position = nameLabels.get(agent.id);
                if (!position) {
                    return null;
                }
                return (
                    <div
                        className="pixel-agent-name-label"
                        key={`label-${agent.id}`}
                        style={{
                            left: position.x,
                            top: position.y,
                            maxWidth: AGENT_NAME_LABEL_WIDTH,
                            height: AGENT_NAME_LABEL_HEIGHT,
                        }}
                    >
                        {agent.name}
                    </div>
                );
            })}
            {mapState === 'ready' && speechHoverAgent
                && speechHoverText
                && speechHoverPosition ? (
                <PixelAgentSpeechBubble text={speechHoverText} position={speechHoverPosition} />
            ) : null}
            {mapState === 'ready' && frame?.agents.map((agent) => {
                const position = agentScreenPositions[agent.id] ?? getFitScreenPosition(agent, map, canvasSize);
                if (!position) {
                    return null;
                }
                return (
                    <div
                        aria-label={`${agent.name} hover target`}
                        className="pixel-agent-hover-target"
                        key={agent.id}
                        role="button"
                        tabIndex={-1}
                        style={{
                            left: position.x,
                            top: position.y,
                        }}
                        onClick={() => onSelectAgent(agent.id)}
                        onMouseEnter={(event) => handleDomHoverAgent(agent.id, event)}
                        onMouseMove={(event) => handleDomHoverAgent(agent.id, event)}
                        onMouseLeave={() => {
                            setHoverState(undefined);
                            setSpeechHoverAgentId(undefined);
                            showSpeechBubbleForAgent(undefined);
                        }}
                    />
                );
            })}
            {mapState === 'ready' && hoverState && hoveredAgent && frame && hoveredAgentSpeechItems.length === 0 && (
                <div
                    className="pixel-agent-hover-layer"
                    style={{ left: hoverState.x, top: hoverState.y }}
                >
                    <PixelAgentHoverCard agent={hoveredAgent} frame={frame} />
                </div>
            )}
        </div>
    );
}

function renderLocationMarkers(scene: Phaser.Scene, map: WalkableMap, bridge: PhaserBridge) {
    bridge.locationMarkers?.forEach((marker) => marker.destroy());
    bridge.locationMarkers = [];
    const tileSize = map.tileSize || TILE_SIZE;

    map.locations
        .filter((location) => Boolean(location.visual_asset_url))
        .forEach((location) => {
            const x = location.anchor_tile.x * tileSize + tileSize / 2;
            const y = location.anchor_tile.y * tileSize + tileSize / 2;
            const marker = scene.add.image(x, y - tileSize * 0.25, `location-${location.id}`);
            marker.setOrigin(0.5, 1);
            marker.setDepth(9);
            marker.setAlpha(0.95);
            marker.setScale(Math.max(1, tileSize / TILE_SIZE));

            const label = scene.add.text(x, y - tileSize * 1.25, location.name, {
                fontFamily: 'monospace',
                fontSize: '10px',
                color: '#f8fafc',
                backgroundColor: 'rgba(15, 23, 42, 0.68)',
                padding: { x: 3, y: 1 },
            });
            label.setData('locationId', location.id);
            label.setOrigin(0.5, 1);
            label.setDepth(22);
            label.setAlpha(0.82);

            bridge.locationMarkers?.push(marker, label);
        });
}

function destroySpeechBubble(bridge: PhaserBridge, agentId: number) {
    const speechBubble = bridge.speechBubbles.get(agentId);
    if (!speechBubble) {
        return;
    }
    speechBubble.bubble.destroy();
    speechBubble.text.destroy();
    speechBubble.hitZone.destroy();
    bridge.speechBubbles.delete(agentId);
}

function setCompactSpeechBubbleVisible(speechBubble: PhaserSpeechBubble | undefined, visible: boolean) {
    speechBubble?.bubble.setVisible(visible);
    speechBubble?.text.setVisible(visible);
}

function drawCompactSpeechBubble(bubble: Phaser.GameObjects.Graphics, tileSize: number) {
    const width = tileSize * 0.9;
    const height = tileSize * 0.52;
    const radius = height / 2;
    const tailWidth = tileSize * 0.18;
    const tailHeight = tileSize * 0.16;
    const tailY = height / 2 - 1;

    bubble.clear();
    bubble.fillStyle(0xffffff, 0.96);
    bubble.lineStyle(Math.max(1, tileSize * 0.045), 0x111827, 0.95);
    bubble.fillRoundedRect(-width / 2, -height / 2, width, height, radius);
    bubble.strokeRoundedRect(-width / 2, -height / 2, width, height, radius);
    bubble.fillTriangle(-tailWidth / 2, tailY, 0, tailY + tailHeight, tailWidth / 2, tailY);
    bubble.strokeTriangle(-tailWidth / 2, tailY, 0, tailY + tailHeight, tailWidth / 2, tailY);
}

function getCompactSpeechBubbleMetrics(tileSize: number, zoom: number) {
    const baseWidth = tileSize * 0.9;
    const baseHeight = tileSize * 0.52;
    const tailHeight = tileSize * 0.16;
    const desiredScreenWidth = Phaser.Math.Clamp(tileSize * zoom * 1.25, 14, 26);
    const scale = desiredScreenWidth / Math.max(1, baseWidth * zoom);
    const safeZoom = Math.max(zoom, 0.01);
    const bubbleBottomOffset = ((baseHeight / 2 - 1) + tailHeight) * scale;
    const labelTopOffset = tileSize * 0.75 + (AGENT_NAME_LABEL_HEIGHT + SPEECH_BUBBLE_LABEL_GAP) / safeZoom;
    const offsetY = labelTopOffset + bubbleBottomOffset;
    return { scale, offsetY };
}

function getTextResolution() {
    return typeof window === 'undefined'
        ? 4
        : Phaser.Math.Clamp((window.devicePixelRatio || 2) * 2, 4, 6);
}

function snapWorldToScreenPixel(scene: Phaser.Scene, x: number, y: number): { x: number; y: number } {
    const camera = scene.cameras.main;
    const zoom = Math.max(camera.zoom, 0.01);
    const originX = camera.width * camera.originX;
    const originY = camera.height * camera.originY;
    const screenX = camera.x + originX + (x - camera.scrollX - originX) * zoom;
    const screenY = camera.y + originY + (y - camera.scrollY - originY) * zoom;
    return {
        x: (Math.round(screenX) - camera.x - originX) / zoom + camera.scrollX + originX,
        y: (Math.round(screenY) - camera.y - originY) / zoom + camera.scrollY + originY,
    };
}

function applyReadableAgentLabelStyle(label: Phaser.GameObjects.Text, zoom: number) {
    const safeZoom = Math.max(zoom, 0.01);
    label.setStyle({
        fontFamily: PHASER_TEXT_FONT_FAMILY,
        fontSize: `${10.5 / safeZoom}px`,
        color: '#ffffff',
        backgroundColor: 'rgba(17, 24, 39, 0.9)',
        stroke: '#111827',
        strokeThickness: 0.75 / safeZoom,
        padding: { x: 4 / safeZoom, y: 2 / safeZoom },
        resolution: getTextResolution(),
    });
}

function applyCompactSpeechBubbleMetrics(
    speechBubble: PhaserSpeechBubble,
    tileSize: number,
    zoom: number,
) {
    const { scale } = getCompactSpeechBubbleMetrics(tileSize, zoom);
    speechBubble.bubble.setScale(scale);
    speechBubble.text.setScale(scale);
    speechBubble.hitZone.setScale(scale);
}

function syncCompactSpeechBubbles(bridge: PhaserBridge, frame: PixelFrame) {
    const scene = bridge.scene;
    if (!scene) {
        return;
    }
    const tileSize = frame.map.tileSize || TILE_SIZE;
    const zoom = scene.cameras.main.zoom;
    for (const agent of frame.agents) {
        const label = bridge.labels.get(agent.id);
        const speechBubble = bridge.speechBubbles.get(agent.id);
        const sprite = bridge.sprites.get(agent.id);
        if (!sprite) {
            continue;
        }
        if (label) {
            applyReadableAgentLabelStyle(label, zoom);
            const labelPosition = snapWorldToScreenPixel(scene, sprite.x, sprite.y - tileSize * 0.75);
            label.setPosition(labelPosition.x, labelPosition.y);
        }
        if (!speechBubble) {
            continue;
        }
        const { offsetY } = getCompactSpeechBubbleMetrics(tileSize, zoom);
        applyCompactSpeechBubbleMetrics(speechBubble, tileSize, zoom);
        const speechPosition = snapWorldToScreenPixel(scene, sprite.x, sprite.y - offsetY);
        speechBubble.bubble.setPosition(speechPosition.x, speechPosition.y);
        speechBubble.text.setPosition(speechPosition.x, speechPosition.y - tileSize * 0.02);
        speechBubble.hitZone.setPosition(speechPosition.x, speechPosition.y);
    }
    if (bridge.hoveredSpeechAgentId !== undefined) {
        setCompactSpeechBubbleVisible(bridge.speechBubbles.get(bridge.hoveredSpeechAgentId), false);
    }
}

function getSpeechText(agent: PixelAgent): string {
    return getAgentSpeechItems(agent)
        .slice(0, 3)
        .map((item) => item.content?.trim())
        .filter((content): content is string => Boolean(content))
        .join('\n');
}

function ensureCompactSpeechBubble(
    scene: Phaser.Scene,
    bridge: PhaserBridge,
    agent: PixelAgent,
    x: number,
    y: number,
    tileSize: number,
    onSelectAgent: (agentId: number) => void,
    onHoverAgent: (agentId: number | undefined, pointer?: Phaser.Input.Pointer) => void,
): PhaserSpeechBubble {
    let speechBubble = bridge.speechBubbles.get(agent.id);
    if (speechBubble) {
        return speechBubble;
    }
    const bubble = scene.add.graphics({ x, y });
    bubble.setDepth(34);
    drawCompactSpeechBubble(bubble, tileSize);

    const text = scene.add.text(x, y - tileSize * 0.02, '...', {
        fontFamily: PHASER_TEXT_FONT_FAMILY,
        fontSize: `${Math.max(7, tileSize * 0.24)}px`,
        color: '#111827',
        resolution: getTextResolution(),
    });
    text.setOrigin(0.5, 0.5);
    text.setDepth(35);

    const hitZone = scene.add.zone(x, y, tileSize * 1.1, tileSize * 0.9);
    hitZone.setDepth(46);
    hitZone.setInteractive({ useHandCursor: true });
    hitZone.on('pointerdown', () => onSelectAgent(agent.id));
    hitZone.on('pointerover', (pointer: Phaser.Input.Pointer) => onHoverAgent(agent.id, pointer));
    hitZone.on('pointermove', (pointer: Phaser.Input.Pointer) => onHoverAgent(agent.id, pointer));
    hitZone.on('pointerout', () => onHoverAgent(undefined));

    speechBubble = { bubble, text, hitZone };
    bridge.speechBubbles.set(agent.id, speechBubble);
    return speechBubble;
}

function routeKeyForAgent(frame: PixelFrame, agent: PixelAgent): string {
    const tiles = (agent.movementSegment.length > 0 ? agent.movementSegment : [agent.tile])
        .map((tile) => tileKey(tile))
        .join('|');
    return `${frame.step}:${agent.id}:${tiles}`;
}

function setAgentRenderPositions(
    sprite: Phaser.GameObjects.Sprite,
    label: Phaser.GameObjects.Text,
    hitZone: Phaser.GameObjects.Zone,
    speechBubble: PhaserSpeechBubble | undefined,
    tileSize: number,
    x: number,
    y: number,
    speechOffsetY: number,
) {
    sprite.setPosition(x, y);
    label.setPosition(x, y - tileSize * 0.75);
    hitZone.setPosition(x, y);
    if (speechBubble) {
        speechBubble.bubble.setPosition(x, y - speechOffsetY);
        speechBubble.text.setPosition(x, y - speechOffsetY - tileSize * 0.02);
        speechBubble.hitZone.setPosition(x, y - speechOffsetY);
    }
}

function cancelAgentRoute(bridge: PhaserBridge, agentId: number) {
    const scene = bridge.scene;
    const driver = bridge.routeDrivers.get(agentId);
    if (scene && driver) {
        scene.tweens.killTweensOf(driver);
    }
    bridge.routeDrivers.delete(agentId);
}

function animateAgentRoute(
    scene: Phaser.Scene,
    bridge: PhaserBridge,
    agent: PixelAgent,
    route: { x: number; y: number }[],
    stepDurationMs: number,
    objects: {
        sprite: Phaser.GameObjects.Sprite;
        label: Phaser.GameObjects.Text;
        hitZone: Phaser.GameObjects.Zone;
        speechBubble?: PhaserSpeechBubble;
        tileSize: number;
        speechOffsetY: number;
    },
) {
    cancelAgentRoute(bridge, agent.id);
    if (route.length <= 1) {
        const direction = directionBetween({ x: objects.sprite.x, y: objects.sprite.y }, route[0] ?? objects.sprite);
        setAgentRenderPositions(
            objects.sprite,
            objects.label,
            objects.hitZone,
            objects.speechBubble,
            objects.tileSize,
            route[0]?.x ?? objects.sprite.x,
            route[0]?.y ?? objects.sprite.y,
            objects.speechOffsetY,
        );
        stopAtIdleFrame(objects.sprite, direction);
        return;
    }

    const first = route[0];
    if (Math.hypot(objects.sprite.x - first.x, objects.sprite.y - first.y) > objects.tileSize * 1.1) {
        setAgentRenderPositions(
            objects.sprite,
            objects.label,
            objects.hitZone,
            objects.speechBubble,
            objects.tileSize,
            first.x,
            first.y,
            objects.speechOffsetY,
        );
    }

    const driver = { x: objects.sprite.x, y: objects.sprite.y };
    bridge.routeDrivers.set(agent.id, driver);
    const totalDuration = Phaser.Math.Clamp(stepDurationMs * 0.8, 260, 2200);
    const segmentDuration = totalDuration / Math.max(1, route.length - 1);
    let lastDirection = directionBetween(route[0], route[1]);

    const runSegment = (index: number) => {
        if (index >= route.length) {
            bridge.routeDrivers.delete(agent.id);
            stopAtIdleFrame(objects.sprite, lastDirection);
            return;
        }
        const target = route[index];
        lastDirection = directionBetween({ x: driver.x, y: driver.y }, target, lastDirection);
        playWalkAnimation(objects.sprite, lastDirection);
        scene.tweens.add({
            targets: driver,
            x: target.x,
            y: target.y,
            duration: segmentDuration,
            ease: 'Linear',
            onUpdate: () => {
                setAgentRenderPositions(
                    objects.sprite,
                    objects.label,
                    objects.hitZone,
                    objects.speechBubble,
                    objects.tileSize,
                    driver.x,
                    driver.y,
                    objects.speechOffsetY,
                );
            },
            onComplete: () => {
                setAgentRenderPositions(
                    objects.sprite,
                    objects.label,
                    objects.hitZone,
                    objects.speechBubble,
                    objects.tileSize,
                    target.x,
                    target.y,
                    objects.speechOffsetY,
                );
                runSegment(index + 1);
            },
        });
    };

    runSegment(1);
}

function renderFrame(
    scene: Phaser.Scene,
    frame: PixelFrame | undefined,
    bridge: PhaserBridge,
    onSelectAgent: (agentId: number) => void,
    onHoverAgent: (agentId: number | undefined, pointer?: Phaser.Input.Pointer) => void,
    stepDurationMs: number,
) {
    if (!frame) {
        return;
    }

    const activeIds = new Set(frame.agents.map((agent) => agent.id));
    for (const [agentId, sprite] of bridge.sprites.entries()) {
        if (!activeIds.has(agentId)) {
            sprite.destroy();
            bridge.sprites.delete(agentId);
            bridge.labels.get(agentId)?.destroy();
            bridge.labels.delete(agentId);
            bridge.hitZones.get(agentId)?.destroy();
            bridge.hitZones.delete(agentId);
            destroySpeechBubble(bridge, agentId);
            cancelAgentRoute(bridge, agentId);
            bridge.routeKeys.delete(agentId);
        }
    }

    frame.agents.forEach((agent) => {
        const tileSize = frame.map.tileSize || TILE_SIZE;
        const routePositions = getAgentRouteWorldPositions(agent, tileSize);
        const finalPosition = routePositions[routePositions.length - 1] ?? getAgentWorldPosition(agent, tileSize);
        const { x, y } = finalPosition;
        let sprite = bridge.sprites.get(agent.id);
        let label = bridge.labels.get(agent.id);
        let hitZone = bridge.hitZones.get(agent.id);
        let speechBubble: PhaserSpeechBubble | undefined;
        const hasSpeech = getAgentSpeechItems(agent).length > 0;
        const speechMetrics = getCompactSpeechBubbleMetrics(tileSize, scene.cameras.main.zoom);
        const routeKey = routeKeyForAgent(frame, agent);

        if (!sprite) {
            const firstPosition = routePositions[0] ?? { x, y };
            sprite = scene.add.sprite(firstPosition.x, firstPosition.y, agent.spriteKey, 1);
            sprite.setDepth(10);
            bridge.sprites.set(agent.id, sprite);
        }
        ensureAgentAnimations(scene, agent.spriteKey);
        sprite.setDepth(10 + sprite.y / 10000);
        if (!hitZone) {
            hitZone = scene.add.zone(sprite.x, sprite.y, tileSize * 5, tileSize * 5);
            hitZone.setDepth(40);
            hitZone.setInteractive({ useHandCursor: true });
            hitZone.on('pointerdown', () => onSelectAgent(agent.id));
            hitZone.on('pointerover', (pointer: Phaser.Input.Pointer) => onHoverAgent(agent.id, pointer));
            hitZone.on('pointermove', (pointer: Phaser.Input.Pointer) => onHoverAgent(agent.id, pointer));
            hitZone.on('pointerout', () => onHoverAgent(undefined));
            bridge.hitZones.set(agent.id, hitZone);
        }
        if (!label) {
            label = scene.add.text(sprite.x, sprite.y - tileSize * 0.75, agent.name, {
                fontFamily: PHASER_TEXT_FONT_FAMILY,
                fontSize: '10.5px',
                color: '#ffffff',
                backgroundColor: 'rgba(17, 24, 39, 0.9)',
                padding: { x: 4, y: 2 },
                resolution: getTextResolution(),
            });
            label.setOrigin(0.5, 1);
            label.setDepth(30);
            bridge.labels.set(agent.id, label);
        }
        applyReadableAgentLabelStyle(label, scene.cameras.main.zoom);
        label.setVisible(false);
        if (hasSpeech) {
            speechBubble = ensureCompactSpeechBubble(
                scene,
                bridge,
                agent,
                sprite.x,
                sprite.y - speechMetrics.offsetY,
                tileSize,
                onSelectAgent,
                onHoverAgent,
            );
            drawCompactSpeechBubble(speechBubble.bubble, tileSize);
            applyCompactSpeechBubbleMetrics(speechBubble, tileSize, scene.cameras.main.zoom);
        } else {
            destroySpeechBubble(bridge, agent.id);
        }

        const sameRoute = bridge.routeKeys.get(agent.id) === routeKey;
        if (sameRoute && bridge.routeDrivers.has(agent.id)) {
            label.setText(agent.name);
            label.setVisible(false);
            return;
        }
        if (sameRoute) {
            const direction = routePositions.length > 1
                ? directionBetween(routePositions[routePositions.length - 2], finalPosition)
                : directionBetween({ x: sprite.x, y: sprite.y }, finalPosition);
            setAgentRenderPositions(
                sprite,
                label,
                hitZone,
                speechBubble,
                tileSize,
                finalPosition.x,
                finalPosition.y,
                speechMetrics.offsetY,
            );
            stopAtIdleFrame(sprite, direction);
            label.setText(agent.name);
            label.setVisible(false);
            return;
        }
        if (!sameRoute) {
            scene.tweens.killTweensOf([
                sprite,
                label,
                hitZone,
                speechBubble?.bubble,
                speechBubble?.text,
                speechBubble?.hitZone,
            ].filter(Boolean));
            bridge.routeKeys.set(agent.id, routeKey);
        }
        animateAgentRoute(scene, bridge, agent, routePositions, stepDurationMs, {
            sprite,
            label,
            hitZone,
            speechBubble,
            tileSize,
            speechOffsetY: speechMetrics.offsetY,
        });
        label.setText(agent.name);
        label.setVisible(false);
    });

    updateSelection(bridge);
}

function updateSelection(bridge: PhaserBridge) {
    for (const [agentId, sprite] of bridge.sprites.entries()) {
        const selected = agentId === bridge.selectedId;
        sprite.setTint(selected ? 0xfff1a8 : 0xffffff);
        sprite.setScale(selected ? AGENT_SPRITE_SELECTED_SCALE : AGENT_SPRITE_BASE_SCALE);
        bridge.labels.get(agentId)?.setAlpha(selected ? 1 : 0.82);
    }
    if (bridge.selectedId && bridge.scene) {
        const sprite = bridge.sprites.get(bridge.selectedId);
        if (sprite) {
            bridge.scene.cameras.main.pan(sprite.x, sprite.y, 360, 'Sine.easeInOut');
        }
    }
}

type LoadingProgress = {
    stage: 'startingLive' | 'firstStep' | 'readingMap' | 'readingFrames' | 'retry';
    attempt?: number;
    error?: string;
};

function ReplayLoading({ progress }: { progress?: LoadingProgress }) {
    const { t } = useTranslation();
    const [seconds, setSeconds] = useState(0);
    useEffect(() => {
        const start = Date.now();
        const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, []);
    return (
        <div className="pixel-replay-loading">
            <Spin size="large" />
            <Space direction="vertical" size={6} align="center">
                <Text strong>{t('replay.pixel.loading.text')}</Text>
                {progress && <Text>{t(`replay.pixel.loading.${progress.stage}`, { ...progress })}</Text>}
                <Text type="secondary">{t('replay.pixel.loading.elapsed', { seconds })}</Text>
                {seconds >= 60 && <Text>{t('replay.pixel.loading.slow')}</Text>}
                <LanguageToggle size="small" />
            </Space>
        </div>
    );
}

export default function PixelReplay() {
    const { hypothesisId, experimentId } = useParams();
    const [searchParams] = useSearchParams();
    const session = {
        hypothesisId: hypothesisId ?? DEFAULT_HYPOTHESIS_ID,
        experimentId: experimentId ?? DEFAULT_EXPERIMENT_ID,
        workspacePath: searchParams.get('workspace_path') ?? DEFAULT_WORKSPACE_PATH,
    };
    // Keep the editor, sync retries and in-flight results scoped to one experiment.
    return <ReplaySession key={JSON.stringify(session)} {...session} />;
}

function ReplaySession({
    hypothesisId: effectiveHypothesisId,
    experimentId: effectiveExperimentId,
    workspacePath,
}: { hypothesisId: string; experimentId: string; workspacePath: string }) {
    const { t, i18n } = useTranslation();
    const currentLanguage = i18n.language;
    const translationRef = useRef(t);
    translationRef.current = t;
    const languageRef = useRef(currentLanguage);
    languageRef.current = currentLanguage;
    const [messageApi, messageContextHolder] = message.useMessage();
    const navigate = useNavigate();
    const [info, setInfo] = useState<ReplayInfo | undefined>();
    const [timeline, setTimeline] = useState<TimelinePoint[]>([]);
    const [profiles, setProfiles] = useState<AgentProfile[]>([]);
    const [walkableMap, setWalkableMap] = useState<WalkableMap | undefined>();
    const [bundle, setBundle] = useState<ReplayStepBundle | undefined>();
    const [currentIndex, setCurrentIndex] = useState(0);
    const [selectedAgentId, setSelectedAgentId] = useState<number | undefined>();
    const [playing, setPlaying] = useState(false);
    const [confirmAuto, setConfirmAuto] = useState(false);
    const [intervalMs, setIntervalMs] = useState(1000);
    const [loading, setLoading] = useState(true);
    const [stepLoading, setStepLoading] = useState(false);
    const [error, setError] = useState<string | { kind: 'map' | 'live'; detail: string }>();
    const [liveStatus, setLiveStatus] = useState<LiveStatus | undefined>();
    const [liveBusy, setLiveBusy] = useState(false);
    const [livePrompt, setLivePrompt] = useState('');
    const commandInput = useRef<React.ComponentRef<typeof Mentions>>(null);
    const firstPicker = useRef<HTMLSelectElement>(null);
    const [recipient, setRecipient] = useState<{ mode: LiveCommandMode; target: AskTarget } | null>(null);
    const [liveCompletionPrefix, setLiveCompletionPrefix] = useState<'/' | '@'>('/');
    const [liveInteractions, setLiveInteractions] = useState<LiveInteraction[]>([]);
    const [railTab, setRailTab] = useState('summary');
    const tabsRef = useRef<HTMLDivElement>(null);
    const [followLatest, setFollowLatest] = useState(true);
    const [agentBuilderOpen, setAgentBuilderOpen] = useState(false);
    const [agentDraftDirty, setAgentDraftDirty] = useState(false);
    const [agentDetailOpen, setAgentDetailOpen] = useState(false);
    const [agentRuntimeById, setAgentRuntimeById] = useState<Record<number, AgentRuntimeState>>({});
    const [agentRuntimeLoadingId, setAgentRuntimeLoadingId] = useState<number | undefined>();
    const [loadingDetail, setLoadingDetail] = useState<LoadingProgress>();
    const [syncReceipt, setSyncReceipt] = useState<SyncReceipt>();
    const [syncing, setSyncing] = useState(false);

    const replayBaseUrl = useMemo(() => {
        if (!effectiveHypothesisId || !effectiveExperimentId || !workspacePath) {
            return undefined;
        }
        return `/api/v1/replay/${encodeURIComponent(effectiveHypothesisId)}/${encodeURIComponent(effectiveExperimentId)}`;
    }, [effectiveExperimentId, effectiveHypothesisId, workspacePath]);

    const withWorkspace = useCallback((path: string) => {
        return `${replayBaseUrl}${path}?workspace_path=${encodeURIComponent(workspacePath)}`;
    }, [replayBaseUrl, workspacePath]);

    const liveBaseUrl = useMemo(() => {
        if (!effectiveHypothesisId || !effectiveExperimentId || !workspacePath) {
            return undefined;
        }
        return `/api/v1/live-experiments/${encodeURIComponent(effectiveHypothesisId)}/${encodeURIComponent(effectiveExperimentId)}`;
    }, [effectiveExperimentId, effectiveHypothesisId, workspacePath]);

    const withLiveWorkspace = useCallback((path = '') => {
        return `${liveBaseUrl}${path}?workspace_path=${encodeURIComponent(workspacePath)}`;
    }, [liveBaseUrl, workspacePath]);

    const refreshReplayData = useCallback(async (jumpToLatest = false) => {
        if (!replayBaseUrl) return { profiles: [], hasFrames: false };
        const [nextInfo, nextTimeline, nextProfiles] = await Promise.all([
            fetchJson<ReplayInfo>(withWorkspace('/info')),
            fetchJson<TimelinePoint[]>(withWorkspace('/timeline')),
            fetchJson<AgentProfile[]>(withWorkspace('/agents/profiles')),
        ]);
        setInfo(nextInfo);
        setTimeline(nextTimeline);
        setProfiles(nextProfiles);
        if (jumpToLatest && nextTimeline.length > 0) {
            setCurrentIndex(nextTimeline.length - 1);
        }
        return { profiles: nextProfiles, hasFrames: nextTimeline.length > 0 };
    }, [replayBaseUrl, withWorkspace]);

    const syncAfterSave = async (retry?: SyncReceipt) => {
        setSyncing(true);
        try {
            const result = await syncResidents(
                async () => {
                    if (!liveBaseUrl) return 'offline';
                    const current = await fetchJson<LiveStatus>(withLiveWorkspace('/status'));
                    setLiveStatus(current);
                    return current.status;
                },
                async () => {
                    const added = await postJson<{ added_agent_ids: number[]; status: LiveStatus }>(
                        withLiveWorkspace('/sync-agents'),
                    );
                    setLiveStatus(added.status);
                    return added.added_agent_ids.length;
                },
                async () => { await refreshReplayData(true); },
                retry,
            );
            setSyncReceipt(result);
            if (result.phase === 'complete' && result.count > 0) {
                messageApi.success(t('replay.pixel.drawer.hotLoadSuccess', { count: result.count }));
                setAgentBuilderOpen(false);
                setSyncReceipt(undefined);
            }
        } finally {
            setSyncing(false);
        }
    };

    const exportExperimentPack = useCallback(async () => {
        try {
            const response = await fetchCustom('/api/v1/god/experiment-packs/export', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    workspace_path: workspacePath,
                    hypothesis_id: effectiveHypothesisId,
                    experiment_id: effectiveExperimentId,
                }),
            });
            if (!response.ok) throw new Error(await response.text());
            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `${effectiveHypothesisId}-experiment-pack.zip`;
            link.click();
            URL.revokeObjectURL(url);
        } catch (err) {
            messageApi.error(toErrorMessage(err));
        }
    }, [effectiveExperimentId, effectiveHypothesisId, messageApi, workspacePath]);

    useEffect(() => {
        let cancelled = false;

        async function init() {
            if (!workspacePath) {
                setError(translationRef.current('replay.pixel.error.missingWorkspace'));
                setLoading(false);
                return;
            }
            if (!replayBaseUrl) {
                return;
            }

            setLoading(true);
            setError(undefined);
            setLoadingDetail(undefined);
            setCurrentIndex(0);
            const read = <T,>(load: () => Promise<T>) => waitForReplayRead(
                load,
                (err, attempt) => setLoadingDetail({ stage: 'retry', attempt, error: responseDetail(err) }),
                () => cancelled,
            );
            let readingMap = true;
            try {
                // Map assets are independent of the live session. Validate them before spending a step.
                setLoadingDetail({ stage: 'readingMap' });
                const nextMap = await read(async () => {
                    const map = await fetchJson<ReplayMapInfo>(withWorkspace('/map'));
                    return loadWalkableMap(map, translationRef.current, languageRef.current);
                });
                if (cancelled) return;
                readingMap = false;
                let nextLiveStatus: LiveStatus | undefined;
                let liveStartupError: unknown;
                if (liveBaseUrl) {
                    setLoadingDetail({ stage: 'startingLive' });
                    try {
                        nextLiveStatus = await ensureInitialLiveReplayFrame(liveBaseUrl, withLiveWorkspace, () => {
                            if (!cancelled) setLoadingDetail({ stage: 'firstStep' });
                        });
                    } catch (err) {
                        // A recorded replay can still work when a live backend is unavailable.
                        liveStartupError = err;
                    }
                }
                if (cancelled) return;
                setLoadingDetail({ stage: 'readingFrames' });
                const initial = await read(async () => {
                    try {
                        return await refreshReplayData(true);
                    } catch (err) {
                        // A failed start cannot create a missing database on a read retry.
                        if (liveStartupError && isReplayDatabaseNotReadyError(err)) {
                            return { profiles: [], hasFrames: false };
                        }
                        throw err;
                    }
                });
                if (cancelled) return;
                if (liveStartupError && !initial.hasFrames) {
                    setError({ kind: 'live', detail: responseDetail(liveStartupError) });
                    return;
                }
                setLiveStatus(nextLiveStatus);
                setWalkableMap({
                    ...nextMap,
                    characterSprites: mergeCharacterSprites(characterSpritesFromProfiles(initial.profiles), nextMap.characterSprites),
                });
                setSelectedAgentId(undefined);
                setAgentDetailOpen(false);
                setAgentRuntimeById({});
                setFollowLatest(true);
            } catch (err) {
                if (!cancelled) {
                    const detail = responseDetail(err) || toErrorMessage(err);
                    setError(readingMap ? { kind: 'map', detail } : detail);
                }
            } finally {
                if (!cancelled) {
                    setLoadingDetail(undefined);
                    setLoading(false);
                }
            }
        }

        init();
        return () => {
            cancelled = true;
        };
        // Language is omitted on purpose. Changing it must not reload the town or the first frame.
    }, [liveBaseUrl, refreshReplayData, replayBaseUrl, withLiveWorkspace, withWorkspace, workspacePath]);

    const liveSessionReady = Boolean(liveStatus);

    useEffect(() => {
        if (!liveBaseUrl || !workspacePath || !liveSessionReady) {
            return;
        }
        const url = new URL(withLiveWorkspace('/ws'), window.location.origin);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        const socket = new WebSocket(url.toString());
        socket.onmessage = (event) => {
            try {
                const payload = JSON.parse(event.data) as LiveEvent;
                if (payload.status) {
                    setLiveStatus(payload.status);
                }
                if (payload.type === 'step_completed') {
                    refreshReplayData(followLatest).catch((err) => {
                        setError(err instanceof Error ? err.message : String(err));
                    });
                }
                if (payload.type === 'command_completed') {
                    const command = payload.command;
                    const result = command?.result ?? payload.result;
                    const artifactName = command?.artifact_name ?? payload.artifact_name;
                    setLiveInteractions((items) => {
                        const next = [...items];
                        const index = next.findIndex((item) => (
                            item.result === undefined
                            && (!command?.type || item.type === command.type)
                        ));
                        if (index >= 0) {
                            next[index] = {
                                ...next[index],
                                result,
                                artifactName,
                            };
                        }
                        return next;
                    });
                }
                if (payload.type === 'command_failed') {
                    setLiveInteractions((items) => {
                        const next = [...items];
                        const index = next.findIndex((item) => item.result === undefined);
                        if (index >= 0) {
                            next[index] = {
                                ...next[index],
                                result: t('replay.pixel.live.callFailed', { error: payload.message ?? t('replay.pixel.live.commandNotCompleted') }),
                            };
                        }
                        return next;
                    });
                }
                if (payload.type === 'error') {
                    messageApi.error(payload.message ?? t('replay.pixel.live.executionFailed'));
                }
            } catch (err) {
                console.error('Failed to parse live event:', err);
            }
        };
        socket.onerror = () => {
            console.error('Live experiment WebSocket error');
        };
        return () => socket.close();
    }, [followLatest, liveBaseUrl, liveSessionReady, messageApi, refreshReplayData, withLiveWorkspace, workspacePath]);

    const currentStep = timeline[currentIndex]?.step ?? Math.max(0, (liveStatus?.step_count ?? 1) - 1);

    useEffect(() => {
        let cancelled = false;
        async function fetchStep() {
            if (!replayBaseUrl) {
                return;
            }
            if (timeline.length === 0) {
                setBundle(undefined);
                return;
            }
            setStepLoading(true);
            try {
                const nextBundle = await fetchJson<ReplayStepBundle>(withWorkspace(`/steps/${currentStep}/bundle`));
                if (!cancelled) {
                    setBundle(nextBundle);
                }
            } catch (err) {
                if (!cancelled) {
                    setError(err instanceof Error ? err.message : String(err));
                }
            } finally {
                if (!cancelled) {
                    setStepLoading(false);
                }
            }
        }
        fetchStep();
        return () => {
            cancelled = true;
        };
    }, [currentStep, replayBaseUrl, timeline.length, withWorkspace]);

    useEffect(() => {
        let cancelled = false;
        async function fetchAgentRuntime() {
            if (!selectedAgentId || !replayBaseUrl || agentRuntimeById[selectedAgentId]) {
                return;
            }
            setAgentRuntimeLoadingId(selectedAgentId);
            try {
                const runtime = await fetchJson<AgentRuntimeState>(
                    withWorkspace(`/agents/${selectedAgentId}/runtime-state`),
                );
                if (!cancelled) {
                    setAgentRuntimeById((items) => ({
                        ...items,
                        [selectedAgentId]: runtime,
                    }));
                }
            } catch (err) {
                if (!cancelled) {
                    messageApi.error(err instanceof Error ? err.message : String(err));
                }
            } finally {
                if (!cancelled) {
                    setAgentRuntimeLoadingId(undefined);
                }
            }
        }
        fetchAgentRuntime();
        return () => {
            cancelled = true;
        };
    }, [agentRuntimeById, messageApi, replayBaseUrl, selectedAgentId, withWorkspace]);

    useEffect(() => {
        // Give each loaded frame its full interval, even when the read takes longer.
        if (!playing || timeline.length <= 1 || bundle?.step !== currentStep) {
            return;
        }
        const timer = window.setTimeout(() => {
            if (currentIndex >= timeline.length - 1) {
                setPlaying(false);
            } else {
                setCurrentIndex(currentIndex + 1);
            }
        }, intervalMs);
        return () => window.clearTimeout(timer);
    }, [bundle?.step, currentIndex, currentStep, intervalMs, playing, timeline.length]);

    const liveWaiting = liveStatus?.status === 'waiting';
    const liveAuto = liveStatus?.status === 'auto' || liveStatus?.auto_running;
    const liveTargetMentions = useMemo<LiveTargetMention[]>(() => [
        {
            value: t('replay.pixel.target.systemMentionValue'),
            label: `@${t('replay.pixel.target.systemMentionValue')}`,
            target: { type: 'society' },
        },
        {
            value: t('replay.pixel.target.allResidentsMentionValue'),
            label: `@${t('replay.pixel.target.allResidentsMentionValue')}`,
            target: { type: 'all_agents' },
        },
        ...profiles.map((profile) => {
            const name = getAgentName(profile);
            return {
                value: `${name} #${profile.id}`,
                label: `@${name} #${profile.id}`,
                target: { type: 'agent', agent_id: profile.id } as AskTarget,
            };
        }),
    ], [profiles, t]);

    const fallbackCommandTarget = useMemo<AskTarget>(() => (
        selectedAgentId === undefined
            ? { type: 'all_agents' }
            : { type: 'agent', agent_id: selectedAgentId }
    ), [selectedAgentId]);

    const commandExample = useMemo(() => {
        const id = selectedAgentId ?? profiles[0]?.id;
        const mention = liveTargetMentions.find(item => item.target.type === 'agent' && item.target.agent_id === id);
        const hint = t('replay.pixel.command.inputHint');
        if (!mention) return hint;
        const example = t('replay.pixel.command.placeholder', { target: mention.label });
        // A resident name can contain a reserved mention. Only suggest a single, matching target.
        const parsed = parseLiveCommandInput(example, liveTargetMentions, profiles, fallbackCommandTarget);
        return parsed.ok && parsed.target.type === 'agent' && parsed.target.agent_id === id ? example : hint;
    }, [fallbackCommandTarget, liveTargetMentions, profiles, selectedAgentId, t]);

    const choosingTarget = !recipient && !livePrompt.trimStart().startsWith('/');
    const liveCommandParseResult = useMemo<LiveCommandParseResult>(() => {
        if (!recipient) return parseLiveCommandInput(livePrompt, liveTargetMentions, profiles, fallbackCommandTarget);
        // A name or @mention inside a question must not redirect an explicitly selected recipient.
        const { mode, target } = recipient;
        if (target.type === 'agent' && !profiles.some(profile => profile.id === target.agent_id)) {
            return { ok: false, errorKey: 'unknownTarget', errorValues: { target: target.agent_id } };
        }
        const prompt = livePrompt.trim();
        return prompt ? { ok: true, mode, target, prompt } : { ok: false, errorKey: 'bodyRequired' };
    }, [recipient, fallbackCommandTarget, livePrompt, liveTargetMentions, profiles]);

    const liveCommandError = choosingTarget || (liveCommandParseResult.ok === false && liveCommandParseResult.errorKey === 'bodyRequired')
        ? undefined
        : formatLiveCommandError(liveCommandParseResult, t);

    const destination = recipient ?? (liveCommandParseResult.ok ? liveCommandParseResult : null);
    const liveCommandTargetLabel = destination
        ? describeInteractionTarget(destination.target, profiles, destination.mode, t, currentLanguage)
        : t('replay.pixel.command.title');

    const liveCommandOptions = useMemo(() => (
        liveCompletionPrefix === '/'
            ? [
                { value: 'ask', label: t('replay.pixel.command.askOption') },
                { value: 'intervene', label: t('replay.pixel.command.interveneOption') },
            ]
            : liveTargetMentions.map((mention) => ({
                value: mention.value,
                label: mention.label,
            }))
    ), [liveCompletionPrefix, liveTargetMentions, t]);

    const runLiveStep = useCallback(async () => {
        if (!liveBaseUrl) {
            return;
        }
        setPlaying(false);
        setLiveBusy(true);
        try {
            const status = await postJson<LiveStatus>(withLiveWorkspace('/run-step'), {
                tick: liveStatus?.default_tick,
            });
            setLiveStatus(status);
            await refreshReplayData(true);
        } catch (err) {
            messageApi.error(err instanceof Error ? err.message : String(err));
        } finally {
            setLiveBusy(false);
        }
    }, [liveBaseUrl, liveStatus?.default_tick, messageApi, refreshReplayData, withLiveWorkspace]);

    const toggleLiveAuto = useCallback(async () => {
        if (!liveBaseUrl) {
            return;
        }
        setLiveBusy(true);
        try {
            if (!liveAuto) setPlaying(false);
            const status = liveAuto
                ? await postJson<LiveStatus>(withLiveWorkspace('/pause'))
                : await postJson<LiveStatus>(withLiveWorkspace('/auto'), {
                    enabled: true,
                    tick: liveStatus?.default_tick,
                    interval_ms: intervalMs,
                });
            // An HTTP acknowledgement can arrive after the socket reports a step or a completed pause.
            setLiveStatus(current => {
                if (!current || current === liveStatus) return status;
                if (current.step_count > status.step_count) return current;
                return current.step_count === status.step_count && status.status === 'auto' ? current : status;
            });
            if (!liveAuto) setFollowLatest(true);
        } catch (err) {
            messageApi.error(err instanceof Error ? err.message : String(err));
        } finally {
            setLiveBusy(false);
        }
    }, [intervalMs, liveAuto, liveBaseUrl, liveStatus, messageApi, withLiveWorkspace]);

    const submitLiveInteraction = useCallback(async () => {
        if (!liveWaiting || liveBusy) return;
        if (choosingTarget) {
            firstPicker.current?.focus();
            messageApi.info(t('replay.pixel.command.chooseTarget'));
            return;
        }
        const parsedCommand = liveCommandParseResult;
        if (!liveBaseUrl || !parsedCommand.ok) {
            const errorMessage = formatLiveCommandError(parsedCommand, t);
            if (errorMessage) {
                messageApi.warning(errorMessage);
            }
            return;
        }
        const pending: LiveInteraction = {
            id: `${Date.now()}`,
            type: parsedCommand.mode,
            prompt: parsedCommand.prompt,
            command: recipient ? undefined : livePrompt.trim(),
            agentId: parsedCommand.mode === 'ask' && parsedCommand.target.type === 'agent'
                ? parsedCommand.target.agent_id : undefined,
            targetLabel: liveCommandTargetLabel,
        };
        setLiveInteractions((items) => [...items, pending]);
        setRailTab('live');
        tabsRef.current?.scrollIntoView({ block: 'nearest' });
        setLivePrompt('');
        setRecipient(null);
        setLiveBusy(true);
        try {
            const response = await postJson<{
                result: string;
                artifact_name?: string;
                status: LiveStatusValue;
                step_count: number;
                simulation_time?: string;
            }>(
                withLiveWorkspace(parsedCommand.mode === 'ask' ? '/ask' : '/intervene'),
                parsedCommand.mode === 'ask'
                    ? {
                        question: parsedCommand.prompt,
                        target: parsedCommand.target,
                        response_language: currentLanguage.startsWith('zh') ? 'zh' : 'en',
                    }
                    : {
                        instruction: parsedCommand.prompt,
                        target: parsedCommand.target,
                        response_language: currentLanguage.startsWith('zh') ? 'zh' : 'en',
                    },
            );
            setLiveStatus((status) => status ? {
                ...status,
                status: response.status,
                step_count: response.step_count,
                simulation_time: response.simulation_time,
                auto_running: false,
                current_command: null,
            } : status);
            setLiveInteractions((items) => {
                const next = [...items];
                const exactIndex = next.findIndex((item) => item.id === pending.id);
                const fallbackIndex = next.findIndex((item) => (
                    item.result === undefined && item.type === pending.type
                ));
                const index = exactIndex >= 0 ? exactIndex : fallbackIndex;
                if (index >= 0) {
                    next[index] = {
                        ...next[index],
                        result: response.result,
                        artifactName: response.artifact_name,
                    };
                }
                return next;
            });
            if (response.artifact_name) messageApi.success(t('replay.pixel.live.resultSaved'));
        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : String(err);
            setLiveInteractions((items) => items.map((item) => (
                item.id === pending.id
                    ? { ...item, result: t('replay.pixel.live.callFailed', { error: errorMessage }) }
                    : item
            )));
            setLiveStatus((status) => status ? {
                ...status,
                status: 'waiting',
                auto_running: false,
                current_command: null,
                error: errorMessage,
            } : status);
            messageApi.error(errorMessage);
        } finally {
            setLiveBusy(false);
        }
    }, [choosingTarget, currentLanguage, liveBaseUrl, liveBusy, liveCommandParseResult, liveCommandTargetLabel,
        livePrompt, liveWaiting, messageApi, recipient, t, withLiveWorkspace]);

    const frame = useMemo(() => {
        if (!walkableMap) {
            return undefined;
        }
        const frameStep = bundle?.step ?? currentStep;
        return buildPixelFrame(profiles, bundle, frameStep, walkableMap, {
            idleAction: formatStatusLabel(undefined, currentLanguage),
            defaultLocation: walkableMap.displayName,
            language: currentLanguage,
        });
    }, [bundle, currentLanguage, currentStep, profiles, walkableMap]);

    const selectedAgent = frame?.agents.find((agent) => agent.id === selectedAgentId);
    const selectedProfile = profiles.find((profile) => profile.id === selectedAgentId);
    const selectedAgentRuntime = selectedAgentId === undefined ? undefined : agentRuntimeById[selectedAgentId];
    const selectedAgentSummary = buildAgentSummary(selectedAgent);
    const selectedAgentSnapshot = selectedAgentRuntime?.agent_state_snapshot;
    const selectedSnapshotProfile = asRecord(selectedAgentSnapshot?.profile);
    const selectedSkillStates = asRecord(selectedAgentSnapshot?.skill_states);
    const selectedSkillRuntimeSummary = selectedAgentSnapshot ? {
        mounted_skill_ids: selectedAgentSnapshot.mounted_skill_ids,
        last_skill_decision: selectedAgentSnapshot.last_skill_decision,
        last_skill_result: selectedAgentSnapshot.last_skill_result,
        last_environment_effects: selectedAgentSnapshot.last_environment_effects,
    } : undefined;
    const envSnapshot = firstEnvRow(bundle);
    const communications = translateStoredCommunications(parseCommunications(envSnapshot), currentLanguage);
    const missingReplayTileCount = frame?.agents.filter((agent) => !agent.hasReplayTile).length ?? 0;

    const toggleSelectedAgent = useCallback((agentId: number) => {
        setSelectedAgentId((current) => {
            if (current === agentId) {
                setAgentDetailOpen(false);
                return undefined;
            }
            return agentId;
        });
    }, []);

    const clearSelectedAgent = useCallback(() => {
        setSelectedAgentId(undefined);
        setAgentDetailOpen(false);
    }, []);

    const canSendLiveCommand = Boolean(liveBaseUrl)
        && liveWaiting
        && !liveBusy
        && liveCommandParseResult.ok;

    const chooseRecipient = (mode: LiveCommandMode, mention: LiveTargetMention) => {
        setRecipient({ mode, target: mention.target });
        window.requestAnimationFrame(() => commandInput.current?.focus());
    };

    const clearRecipient = () => {
        setRecipient(null);
        window.requestAnimationFrame(() => (firstPicker.current ?? commandInput.current)?.focus());
    };

    const handleLiveCommandKeyDown = useCallback((event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        event.stopPropagation();
        if (!recipient && event.key === 'Tab' && !event.shiftKey) {
            const completion = completeLivePromptAtCursor(
                event.currentTarget.value,
                event.currentTarget.selectionStart ?? event.currentTarget.value.length,
                liveTargetMentions,
            );
            if (completion) {
                event.preventDefault();
                const textarea = event.currentTarget;
                setLivePrompt(completion.value);
                window.requestAnimationFrame(() => {
                    textarea.focus();
                    textarea.setSelectionRange(completion.cursor, completion.cursor);
                });
                return;
            }
        }
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) {
            return;
        }
        event.preventDefault();
        submitLiveInteraction();
    }, [recipient, liveTargetMentions, submitLiveInteraction]);

    const commandComposer = (
        <div
            className="pixel-map-command-composer"
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <div className="pixel-command-header">
                {!liveWaiting ? (
                    <Text>{t('replay.pixel.live.status', { status: formatStatusLabel(liveStatus?.status, currentLanguage, 'offline') })}</Text>
                ) : choosingTarget ? (
                    <div className="pixel-command-pickers">
                        {(['ask', 'intervene'] as const).map(mode => (
                            <select
                                key={mode}
                                ref={mode === 'ask' ? firstPicker : undefined}
                                aria-label={t(`replay.pixel.command.${mode}Target`)}
                                disabled={liveBusy}
                                value=""
                                onChange={event => chooseRecipient(mode, liveTargetMentions[Number(event.target.value)])}
                            >
                                <option value="" disabled>{t(`replay.pixel.live.${mode}`)}</option>
                                {liveTargetMentions.map((mention, index) => (
                                    <option key={index} value={index}>
                                        {mention.target.type === 'all_agents'
                                            ? t('replay.pixel.target.allResidents', { count: profiles.length })
                                            : mention.value}
                                    </option>
                                ))}
                            </select>
                        ))}
                    </div>
                ) : (
                    <Space size={4}>
                        <Text strong>{liveCommandTargetLabel}</Text>
                        {recipient && (
                            <Button
                                type="text"
                                icon={<CloseOutlined />}
                                aria-label={t('replay.pixel.command.changeTarget')}
                                onClick={clearRecipient}
                            />
                        )}
                    </Space>
                )}
                <Tooltip
                    trigger={['hover', 'focus', 'click']}
                    title={(
                        <Space direction="vertical" size={6}>
                            {!recipient && <span>{t('replay.pixel.command.defaultTargetHint')}</span>}
                            <span>{t('replay.pixel.command.hint')}</span>
                        </Space>
                    )}
                >
                    <Button
                        type="text"
                        icon={<QuestionCircleOutlined />}
                        aria-label={t('replay.pixel.command.help')}
                    />
                </Tooltip>
            </div>
            <div className="pixel-command-row">
                <Mentions
                    ref={commandInput}
                    className="pixel-command-input"
                    aria-label={liveCommandTargetLabel}
                    value={livePrompt}
                    onChange={setLivePrompt}
                    onKeyDown={handleLiveCommandKeyDown}
                    onSearch={(_text, prefix) => setLiveCompletionPrefix(prefix === '/' ? '/' : '@')}
                    disabled={!liveWaiting || liveBusy}
                    rows={2}
                    prefix={recipient ? [] : ['/', '@']}
                    placeholder={recipient ? t(`replay.pixel.live.${recipient.mode}Placeholder`) : commandExample}
                    status={liveCommandError ? 'error' : undefined}
                    options={liveCommandOptions}
                />
                <Button
                    className="pixel-command-send"
                    type="primary"
                    icon={<SendOutlined />}
                    loading={liveBusy && (liveStatus?.status === 'asking' || liveStatus?.status === 'intervening')}
                    disabled={!canSendLiveCommand}
                    onClick={submitLiveInteraction}
                >
                    {t('replay.pixel.live.send')}
                </Button>
            </div>
            {liveCommandError && <Text type="danger" role="alert">{liveCommandError}</Text>}
        </div>
    );

    if (shouldShowInitialReplayLoader(loading, Boolean(frame))) {
        return <ReplayLoading progress={loadingDetail} />;
    }

    if (error) {
        return (
            <div className="pixel-replay-error">
                <div className="pixel-replay-error-actions">
                    <LanguageToggle />
                </div>
                <Alert
                    type="error"
                    showIcon
                    message={t('replay.pixel.error.title')}
                    description={typeof error === 'string' ? error : (
                        <Space direction="vertical">
                            <span>{error.kind === 'map'
                                ? t('replay.pixel.error.restoreMap')
                                : t('replay.pixel.error.liveStart')}</span>
                            {error.detail && <Text type="secondary">{error.detail}</Text>}
                        </Space>
                    )}
                />
                <Space wrap>
                    {workspacePath && <Button type="primary" onClick={() => window.location.reload()}>{t('replay.pixel.error.retry')}</Button>}
                    <Button onClick={() => navigate('/setup')}>{t('replay.pixel.error.openSetup')}</Button>
                </Space>
            </div>
        );
    }

    if (!frame) {
        return (
            <div className="pixel-replay-error">
                <Empty description={t('replay.pixel.error.empty')} />
            </div>
        );
    }

    return (
        <div className="pixel-replay-page">
            {messageContextHolder}
            <Modal
                centered
                open={confirmAuto}
                title={t('replay.pixel.topbar.autoTitle')}
                okText={t('replay.pixel.topbar.startAuto')}
                cancelText={t('replay.pixel.topbar.cancelAuto')}
                onCancel={() => setConfirmAuto(false)}
                onOk={() => {
                    setConfirmAuto(false);
                    if (liveWaiting && !liveAuto && !liveBusy) void toggleLiveAuto();
                }}
            >
                {t('replay.pixel.topbar.autoCost')}
            </Modal>
            <header className="pixel-session-header">
                <h1 aria-label={`GOD · ${localizeMapDisplayName(frame.map, currentLanguage)}`}>
                    {logo && <img src={logo} width="30" height="34" alt="" />}
                    <strong>GOD</strong>
                    <span>{localizeMapDisplayName(frame.map, currentLanguage)}</span>
                </h1>
                <div className="pixel-canvas-actions">
                    <Button
                        title={t('replay.pixel.canvas.newExperimentTooltip')}
                        icon={<SettingOutlined aria-hidden />}
                        onClick={() => navigate('/setup')}
                    >
                        {t('replay.pixel.canvas.newExperiment')}
                    </Button>
                    <Button
                        title={t('replay.pixel.canvas.skillsTooltip')}
                        icon={<ThunderboltOutlined aria-hidden />}
                        onClick={() => navigate('/skills')}
                    >
                        {t('replay.pixel.canvas.skills')}
                    </Button>
                    <LanguageToggle
                        className="pixel-canvas-language-toggle"
                        showLabel={false}
                        shape="circle"
                        size="small"
                    />
                </div>
            </header>
            <PixelTownCanvas
                key={frame.map.mapId}
                frame={frame}
                map={frame.map}
                stepDurationMs={intervalMs}
                selectedAgentId={selectedAgentId}
                onSelectAgent={setSelectedAgentId}
            />

            {commandComposer}
            <aside className="pixel-right-rail">
                <Card className="pixel-rail-controls" variant="borderless">
                    <div className="pixel-rail-control-header">
                        <div className="pixel-step-position">
                            <strong>{t('replay.pixel.topbar.stepTag', { step: frame.step + 1 })}</strong>
                            <span role="status" className={`pixel-live-status status-${liveStatus?.status ?? 'offline'}`}>
                                {formatStatusLabel(liveStatus?.status, currentLanguage, 'offline')}
                            </span>
                            {liveStatus && <span>{t('replay.pixel.topbar.liveSteps', { count: liveStatus.step_count })}</span>}
                        </div>
                        <Text type="secondary">{formatTime(frame.t ?? timeline.find(point => point.step === frame.step)?.t)}</Text>
                    </div>
                    <div className="pixel-rail-control-actions">
                        <div className="pixel-rail-auto-actions">
                            <Button
                                className="pixel-run-step-button"
                                type="primary"
                                icon={<StepForwardOutlined aria-hidden />}
                                loading={liveBusy && liveStatus?.status === 'running_step'}
                                disabled={!liveWaiting || liveBusy}
                                onClick={runLiveStep}
                            >
                                {t('replay.pixel.topbar.runStep')}
                            </Button>
                            <Button
                                icon={liveAuto ? <PauseOutlined aria-hidden /> : <SyncOutlined aria-hidden />}
                                disabled={liveBusy || (!liveAuto && !liveWaiting)}
                                onClick={() => liveAuto ? void toggleLiveAuto() : setConfirmAuto(true)}
                            >
                                {liveAuto ? t('replay.pixel.topbar.pauseAuto') : t('replay.pixel.topbar.auto')}
                            </Button>
                            {stepLoading && <Spin size="small" />}
                        </div>
                        <div className="pixel-rail-main-actions">
                            <Button
                                icon={playing ? <PauseOutlined aria-hidden /> : <CaretRightOutlined aria-hidden />}
                                disabled={timeline.length < 2}
                                onClick={() => {
                                    if (!playing) {
                                        setFollowLatest(false);
                                        if (currentIndex === timeline.length - 1) setCurrentIndex(0);
                                    }
                                    setPlaying(value => !value);
                                }}
                            >
                                {playing ? t('replay.pixel.topbar.pause') : t('replay.pixel.topbar.play')}
                            </Button>
                            <div className="pixel-step-nav-buttons">
                                <Button
                                    shape="circle"
                                    icon={<StepBackwardOutlined />}
                                    disabled={currentIndex <= 0}
                                    onClick={() => {
                                        setFollowLatest(false);
                                        setCurrentIndex((index) => Math.max(0, index - 1));
                                    }}
                                />
                                <Button
                                    shape="circle"
                                    icon={<StepForwardOutlined />}
                                    disabled={currentIndex >= timeline.length - 1}
                                    onClick={() => {
                                        setFollowLatest(false);
                                        setCurrentIndex((index) => Math.min(timeline.length - 1, index + 1));
                                    }}
                                />
                            </div>
                            <Select
                                value={intervalMs}
                                className="pixel-rail-speed-select"
                                onChange={setIntervalMs}
                                options={[
                                    { value: 1500, label: '0.7x' },
                                    { value: 1000, label: '1x' },
                                    { value: 500, label: '2x' },
                                    { value: 250, label: '4x' },
                                ]}
                            />
                        </div>
                    </div>
                    <input
                        className="pixel-replay-range"
                        type="range"
                        min={0}
                        max={Math.max(0, timeline.length - 1)}
                        value={Math.min(currentIndex, Math.max(0, timeline.length - 1))}
                        disabled={timeline.length < 2}
                        onChange={(event) => {
                            setFollowLatest(false);
                            setCurrentIndex(Number(event.target.value));
                        }}
                    />
                </Card>

                <div className="pixel-rail-tabs-shell" ref={tabsRef}>
                    <Tabs
                        className="pixel-rail-tabs"
                        activeKey={railTab}
                        onChange={setRailTab}
                        items={[
                            {
                                key: 'summary',
                                label: t('replay.pixel.rail.summary'),
                                children: (
                                    <div className="pixel-rail-pane pixel-summary-pane">
                                        <section className="pixel-rail-section pixel-overview-card">
                                            <div className="pixel-overview-header">
                                                <div>
                                                    <Title level={4}>{t('replay.pixel.overview.title')}</Title>
                                                    <Text type="secondary">
                                                        {t('replay.pixel.overview.subtitle', { hypothesis: effectiveHypothesisId, experiment: effectiveExperimentId })}
                                                    </Text>
                                                </div>
                                                <Button size="small" icon={<DownloadOutlined />} onClick={exportExperimentPack}>
                                                    {t('replay.pixel.overview.exportExperiment')}
                                                </Button>
                                            </div>
                                            <div className="pixel-replay-stats">
                                                <span>{t('replay.pixel.overview.residents', { count: info?.agent_count ?? profiles.length })}</span>
                                                <span>{t('replay.pixel.overview.steps', { count: info?.total_steps ?? timeline.length })}</span>
                                                {envSnapshot?.total_messages_sent !== undefined && (
                                                    <span>{t('replay.pixel.overview.messages', { count: Number(envSnapshot.total_messages_sent) || 0 })}</span>
                                                )}
                                                <span>
                                                    {t('replay.pixel.overview.communications', { count: communications.length })}
                                                </span>
                                                {missingReplayTileCount > 0 && (
                                                    <Tag color="orange">{t('replay.pixel.overview.missingTiles', { count: missingReplayTileCount })}</Tag>
                                                )}
                                            </div>
                                        </section>

                                        <section className="pixel-rail-section pixel-step-card">
                                            <div className="pixel-section-heading">
                                                <Text strong>{t('replay.pixel.step.title')}</Text>
                                                <Tag color="blue">{t('replay.pixel.step.tag', { step: frame.step + 1 })}</Tag>
                                            </div>
                                            <div className="pixel-step-summary">
                                                <Text type="secondary">{t('replay.pixel.step.phase')}</Text>
                                                <Text strong>{formatPhase(envSnapshot?.current_phase, t)}</Text>
                                            </div>
                                            {envSnapshot?.latest_event !== undefined && (
                                                <Text className="pixel-step-event">
                                                    {displayStoredText(
                                                        localizeSystemEvent(
                                                            envSnapshot.latest_event,
                                                            currentLanguage,
                                                            frame.map,
                                                            frame.map.locations,
                                                        ),
                                                        currentLanguage,
                                                    )}
                                                </Text>
                                            )}
                                        </section>
                                    </div>
                                ),
                            },
                            {
                                key: 'chat',
                                label: t('replay.pixel.rail.chat'),
                                children: (
                                    <div className="pixel-rail-pane pixel-chat-pane">
                                        <div className="pixel-section-heading">
                                            <Text strong>{t('replay.pixel.chat.title')}</Text>
                                            <Tag color={communications.length > 0 ? 'blue' : undefined}>
                                                {t('replay.pixel.chat.count', { count: communications.length })}
                                            </Tag>
                                        </div>
                                        <div className="pixel-communication-list">
                                            {communications.length === 0 ? (
                                                <Text type="secondary">{t('replay.pixel.chat.empty')}</Text>
                                            ) : communications.map((item, index) => (
                                                <div className="pixel-communication-row" key={`${item.sender_name}-${index}`}>
                                                    <div className="pixel-communication-meta">
                                                        <Text strong>{item.sender_name ?? t('replay.pixel.chat.resident')}</Text>
                                                        <Tag color={item.type === 'direct' ? 'purple' : 'cyan'}>
                                                            {item.type === 'direct' ? t('replay.pixel.chat.direct') : t('replay.pixel.chat.group')}
                                                        </Tag>
                                                    </div>
                                                    <Text type="secondary">
                                                        {item.type === 'direct'
                                                            ? t('replay.pixel.chat.sendTo', { name: item.receiver_name ?? t('replay.pixel.chat.resident') })
                                                            : t('replay.pixel.chat.sendToGroup', {
                                                                name: localizeGroupName(item.group_name, currentLanguage) || t('replay.pixel.chat.group'),
                                                                suffix: item.recipient_count ? t('replay.pixel.chat.recipientCount', { count: item.recipient_count }) : '',
                                                            })}
                                                    </Text>
                                                    <Text className="pixel-message-text">
                                                        {displayStoredText(item.content, currentLanguage)}
                                                    </Text>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                ),
                            },
                            {
                                key: 'residents',
                                label: t('replay.pixel.rail.residents'),
                                children: (
                                    <div className="pixel-rail-pane pixel-residents-pane">
                                        <div className="pixel-section-heading">
                                            <Space direction="vertical" size={0}>
                                                <Text strong>{t('replay.pixel.residents.title')}</Text>
                                                <Text type="secondary">{t('replay.pixel.residents.hint')}</Text>
                                            </Space>
                                            <Button
                                                size="small"
                                                type="primary"
                                                ghost
                                                icon={<UserAddOutlined />}
                                                onClick={() => setAgentBuilderOpen(true)}
                                            >
                                                {t('replay.pixel.residents.addAgent')}
                                            </Button>
                                        </div>
                                        {selectedAgent && (
                                            <div className="pixel-replay-selected">
                                                <Text type="secondary">{t('replay.pixel.residents.selected')}</Text>
                                                <Text strong>{selectedAgent.name}</Text>
                                                <Text>
                                                    {displayStoredText(selectedAgent.action, currentLanguage)}
                                                </Text>
                                                <Text type="secondary">{t('replay.pixel.residents.location', { location: selectedAgent.location })}</Text>
                                                <Space size={4} wrap>
                                                    {selectedAgent.locationId && <Tag>{selectedAgent.locationId}</Tag>}
                                                    {selectedAgent.movementStatus && (
                                                        <Tag color={isMovingRuntimeStatus(selectedAgent.movementStatus) ? 'blue' : 'green'}>
                                                            {formatStatusLabel(selectedAgent.movementStatus, currentLanguage)}
                                                        </Tag>
                                                    )}
                                                    <Tag color={selectedAgent.hasReplayTile ? 'geekblue' : 'orange'}>
                                                        {t('replay.pixel.residents.tile', { x: selectedAgent.tile.x, y: selectedAgent.tile.y })}
                                                    </Tag>
                                                </Space>
                                                {selectedAgent.availableInteractions.length > 0 && (
                                                    <div className="pixel-interaction-list">
                                                        {selectedAgent.availableInteractions.map((interaction) => (
                                                            <Tooltip title={interaction.description} key={interaction.id}>
                                                                <Tag color="cyan">{interaction.name}</Tag>
                                                            </Tooltip>
                                                        ))}
                                                    </div>
                                                )}
                                                {selectedAgent.emotion && <Text type="secondary">{t('replay.pixel.residents.emotion', { emotion: selectedAgent.emotion })}</Text>}
                                                {selectedAgent.lastMessage && (
                                                    <Text className="pixel-message-text">
                                                        {t('replay.pixel.residents.lastReceived', {
                                                            message: displayStoredText(
                                                                selectedAgent.lastMessage,
                                                                currentLanguage,
                                                            ),
                                                        })}
                                                    </Text>
                                                )}
                                                <Space size={8} wrap>
                                                    <Button
                                                        size="small"
                                                        type="link"
                                                        onClick={() => setAgentDetailOpen(true)}
                                                    >
                                                        {t('replay.pixel.residents.viewDetail')}
                                                    </Button>
                                                    <Button
                                                        size="small"
                                                        type="link"
                                                        onClick={clearSelectedAgent}
                                                    >
                                                        {t('replay.pixel.residents.clearSelection')}
                                                    </Button>
                                                </Space>
                                            </div>
                                        )}
                                        <div className="pixel-agent-list">
                                            {frame.agents.map((agent) => (
                                                <div
                                                    key={agent.id}
                                                    role="button"
                                                    tabIndex={0}
                                                    aria-pressed={agent.id === selectedAgentId}
                                                    className={`pixel-agent-row ${agent.id === selectedAgentId ? 'selected' : ''}`}
                                                    onClick={() => toggleSelectedAgent(agent.id)}
                                                    onKeyDown={(event) => {
                                                        if (event.key === 'Enter' || event.key === ' ') {
                                                            event.preventDefault();
                                                            toggleSelectedAgent(agent.id);
                                                        }
                                                    }}
                                                >
                                                    <span className="pixel-agent-name">{agent.name}</span>
                                                    <span className="pixel-agent-action">
                                                        {displayStoredText(agent.action, currentLanguage)}
                                                    </span>
                                                    <span className="pixel-agent-location">{agent.location}</span>
                                                    <span className="pixel-agent-location">
                                                        {agent.hasReplayTile
                                                            ? t('replay.pixel.residents.tile', { x: agent.tile.x, y: agent.tile.y })
                                                            : t('replay.pixel.residents.missingCoords')}
                                                    </span>
                                                    {agent.lastMessage && (
                                                        <span className="pixel-agent-location">
                                                            {t('replay.pixel.residents.lastReceived', {
                                                                message: displayStoredText(
                                                                    agent.lastMessage,
                                                                    currentLanguage,
                                                                ),
                                                            })}
                                                        </span>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                ),
                            },
                            {
                                key: 'live',
                                label: t('replay.pixel.rail.live'),
                                children: (
                                    <div className="pixel-rail-pane pixel-live-pane">
                                        <div className="pixel-live-result-stream">
                                            {liveInteractions.length === 0 ? (
                                                <div className="pixel-live-empty">
                                                    <Text type="secondary">{t('replay.pixel.live.empty')}</Text>
                                                </div>
                                            ) : liveInteractions.slice().reverse().slice(0, 8).map((item) => {
                                                const reply = residentReply(item.result ?? t('replay.pixel.live.waitingResult'), item.agentId);
                                                return (
                                                    <div className="pixel-live-result-card" key={item.id}>
                                                        <Text className="pixel-live-target">{item.targetLabel}</Text>
                                                        <Text strong className="pixel-live-prompt">{item.prompt}</Text>
                                                        <Text className="pixel-live-result-text" aria-live="polite">
                                                            {reply.text}
                                                        </Text>
                                                        {(item.command || item.artifactName || reply.header) && (
                                                            <details>
                                                                <summary>{t('replay.pixel.live.details')}</summary>
                                                                {item.command && <div>{item.command}</div>}
                                                                {item.artifactName && <Text code copyable>{item.artifactName}</Text>}
                                                                {reply.header && <div>{reply.header}</div>}
                                                            </details>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                ),
                            },
                        ]}
                    />
                </div>
            </aside>
            <Drawer
                title={selectedAgent ? t('replay.pixel.drawer.detailTitle', { name: selectedAgent.name }) : t('replay.pixel.drawer.detailTitleFallback')}
                open={agentDetailOpen && Boolean(selectedAgent)}
                onClose={() => setAgentDetailOpen(false)}
                width="min(520px, 92vw)"
                mask={false}
                destroyOnHidden
            >
                {selectedAgent && (
                    <div className="pixel-agent-detail-drawer-content">
                        <div className="pixel-replay-selected compact">
                            <Text type="secondary">{t('replay.pixel.drawer.selectedResident')}</Text>
                            <Text strong>{selectedAgent.name}</Text>
                            <Text>{selectedAgent.action}</Text>
                            <Text type="secondary">{t('replay.pixel.residents.location', { location: selectedAgent.location })}</Text>
                            <Space size={4} wrap>
                                {selectedAgent.locationId && <Tag>{selectedAgent.locationId}</Tag>}
                                {selectedAgent.movementStatus && (
                                    <Tag color={isMovingRuntimeStatus(selectedAgent.movementStatus) ? 'blue' : 'green'}>
                                        {formatStatusLabel(selectedAgent.movementStatus, currentLanguage)}
                                    </Tag>
                                )}
                                <Tag color={selectedAgent.hasReplayTile ? 'geekblue' : 'orange'}>
                                    {t('replay.pixel.residents.tile', { x: selectedAgent.tile.x, y: selectedAgent.tile.y })}
                                </Tag>
                            </Space>
                        </div>
                        {agentRuntimeLoadingId === selectedAgent.id && (
                            <Space>
                                <Spin size="small" />
                                <Text type="secondary">{t('replay.pixel.drawer.loadingStatus')}</Text>
                            </Space>
                        )}
                        {renderPlainDetail(t('replay.pixel.drawer.tokenUsage'), formatTokenUsage(selectedAgentRuntime?.token_usage, t, currentLanguage))}
                        {renderPlainDetail(
                            t('replay.pixel.drawer.currentStatus'),
                            formatRuntimeInlineFields(
                                selectedAgentSummary,
                                frame,
                                t,
                                currentLanguage,
                                t('replay.pixel.drawer.noStatus'),
                            ),
                        )}
                        {renderPlainDetail(
                            t('replay.pixel.drawer.interactions'),
                            selectedAgent.availableInteractions.length > 0
                                ? selectedAgent.availableInteractions.map((interaction) => `${interaction.name} (${interaction.id}): ${interaction.description ?? ''}`).join('\n')
                                : t('replay.pixel.drawer.noInteractions'),
                        )}
                        {renderPlainDetail(t('replay.pixel.drawer.profile'), formatInlineFields(selectedProfile?.profile ?? selectedSnapshotProfile, t('replay.pixel.drawer.noProfile')))}
                        {renderPlainDetail(t('replay.pixel.drawer.skillRuntime'), formatInlineFields(selectedSkillRuntimeSummary, t('replay.pixel.drawer.noSkillRuntime')))}
                        {renderPlainDetail(t('replay.pixel.drawer.sessionState'), joinDetailBlocks([
                            ['session_state', formatInlineFields(selectedAgentRuntime?.session_state, t('replay.pixel.drawer.noSessionState'))],
                            ['agent_state_snapshot', formatInlineFields(selectedAgentSnapshot, t('replay.pixel.drawer.noSnapshot'))],
                            ['skill_states', formatInlineFields(selectedSkillStates, t('replay.pixel.drawer.noSkillStates'))],
                        ]))}
                    </div>
                )}
            </Drawer>
            <Drawer
                title={t('replay.pixel.drawer.agentConfig')}
                open={agentBuilderOpen}
                onClose={() => {
                    if (agentDraftDirty && !window.confirm(t('agentBuilder.messages.discardOnClose'))) return;
                    setAgentDraftDirty(false);
                    setAgentBuilderOpen(false);
                }}
                width="min(1180px, 96vw)"
                destroyOnHidden
            >
                {syncReceipt && (
                    <Alert
                        type={syncReceipt.phase === 'complete' ? 'info' : 'warning'}
                        showIcon
                        message={t(`replay.pixel.drawer.sync.${syncReceipt.phase}`, {
                            status: t(`replay.pixel.status.${syncReceipt.status}`),
                            count: syncReceipt.count,
                        })}
                        description={syncReceipt.detail}
                        action={syncReceipt.phase !== 'complete' && (
                            <Button disabled={agentDraftDirty} loading={syncing} onClick={() => void syncAfterSave(syncReceipt)}>
                                {t(syncReceipt.phase === 'refresh'
                                    ? 'replay.pixel.drawer.sync.retryRefresh'
                                    : 'replay.pixel.drawer.sync.retrySync')}
                            </Button>
                        )}
                        style={{ marginBottom: 12 }}
                    />
                )}
                {!syncReceipt && liveStatus && liveStatus.status !== 'stopped' && liveStatus.status !== 'failed' && (
                    <Alert
                        type={liveStatus.status === 'waiting' ? 'success' : 'info'}
                        showIcon
                        message={liveStatus.status === 'waiting'
                            ? t('replay.pixel.drawer.hotLoadReady')
                            : t('replay.pixel.drawer.hotLoadPending')}
                        description={liveStatus.status === 'waiting'
                            ? t('replay.pixel.drawer.hotLoadReadyDescription')
                            : t('replay.pixel.drawer.hotLoadPendingDescription')}
                        style={{ marginBottom: 12 }}
                    />
                )}
                <Spin spinning={syncing}>
                    <React.Suspense fallback={<Spin />}>
                        <AgentBuilderPanel
                            embedded
                            autoLoad
                            autoSaveOnAgentSave
                            initialWorkspacePath={workspacePath}
                            initialHypothesisId={effectiveHypothesisId}
                            initialExperimentId={effectiveExperimentId}
                            onDirtyChange={setAgentDraftDirty}
                            onSaved={() => syncAfterSave()}
                        />
                    </React.Suspense>
                </Spin>
            </Drawer>
        </div>
    );
}

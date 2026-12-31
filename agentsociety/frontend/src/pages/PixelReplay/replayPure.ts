// Pure helpers for the control-room regressions. No Phaser or React imports.

type LabelAnchor = { id: number; labelX: number; labelY: number; y: number; spriteSize: number };

export const AGENT_NAME_LABEL_HEIGHT = 18;
export const AGENT_NAME_LABEL_WIDTH = 96;

export function placeAgentLabels(anchors: LabelAnchor[], width: number, height: number) {
    const labels = new Map<number, { x: number; y: number }>();
    const half = Math.min(width, AGENT_NAME_LABEL_WIDTH) / 2;
    const row = AGENT_NAME_LABEL_HEIGHT + 2;
    // CSS anchors the bottom center of each name. Reserve its maximum width
    // so that camera movement never needs a synchronous DOM measurement.
    for (const anchor of [...anchors].sort((a, b) => a.labelY - b.labelY || a.id - b.id)) {
        if (anchor.labelX < 0 || anchor.labelX > width || anchor.y < 0 || anchor.y > height) continue;
        const x = Math.round(Math.max(half, Math.min(width - half, anchor.labelX)));
        const above = Math.round(anchor.labelY);
        const below = Math.ceil(anchor.y + anchor.spriteSize / 2) + row;
        const available = (bottom: number) => {
            if (bottom < AGENT_NAME_LABEL_HEIGHT || bottom > height) return false;
            for (const label of labels.values()) {
                if (Math.abs(x - label.x) < AGENT_NAME_LABEL_WIDTH && Math.abs(bottom - label.y) < row) return false;
            }
            return true;
        };
        // Prefer the usual overhead position, then try below the sprite.
        let y = above;
        for (let offset = 0; offset <= height; offset += row) {
            if (available(above - offset)) {
                y = above - offset;
                break;
            }
            if (available(below + offset)) {
                y = below + offset;
                break;
            }
        }
        labels.set(anchor.id, { x, y });
    }
    return labels;
}

// The backend creates the replay database during startup. Other missing files need a user fix.
export function retryReplayRead(error: unknown): boolean {
    if (error instanceof TypeError) return /fetch|network|load failed/i.test(error.message);
    if (!(error instanceof Error)) return false;
    return /^(408|429|5\d\d)\b/.test(error.message) ||
        (error.message.startsWith('404 ') && error.message.includes('Database not found'));
}

export const STORED_REPLAY_TEXT_EN: Record<string, string> = {
    'Jiuwen Alice 正在公园和大家碰头':
        'Jiuwen Alice is meeting everyone in Johnson Park.',
    'Jiuwen Charlie 正在学校进行课后答疑':
        'Jiuwen Charlie is holding office hours in the school classroom.',
    'Jiuwen Hana 正在家里做饭': 'Jiuwen Hana is cooking at home.',
    'Jiuwen Mei 正在市场店铺值班':
        'Jiuwen Mei is working a shop shift at The Willows Market.',
    前往哈维橡树供给店: 'Heading to Harvey Oak Supply Store.',
    前往学校教室: 'Heading to the school classroom.',
    前往家: 'Heading home.',
    前往柳树市场: 'Heading to The Willows Market.',
    前往约翰逊公园: 'Heading to Johnson Park.',
    'Jiuwen Bob 正在前往哈维橡树供给店。':
        'Jiuwen Bob is heading to Harvey Oak Supply Store.',
    '我会把当前情况整理清楚，并同步给需要知道的人。':
        'I will organize the current situation clearly and update the people who need to know.',
    '我先把摊位收拾好，再接待顾客。': 'I will tidy the stall first, then help customers.',
    '我用年轻人听得进去的方式聊。': 'I will talk in a way younger people can actually hear.',
    'Jiuwen Alice 在公园说：执行社区协调':
        'Jiuwen Alice says in Johnson Park: coordinating the community.',
};

export function translateKnownStoredReplayText(value: unknown, language: string): string | undefined {
    const text = String(value || '').trim();
    if (!language?.startsWith('en') || !text) {
        return undefined;
    }
    return STORED_REPLAY_TEXT_EN[text];
}

// Known phrases can be translated. Any other stored text, including Chinese, is shown as stored.
export function displayStoredReplayText(value: unknown, language: string): string {
    const text = String(value ?? '').trim();
    if (!text) {
        return '';
    }
    if (!language?.startsWith('en')) {
        return text;
    }
    return STORED_REPLAY_TEXT_EN[text] ?? text;
}

const CAMERA_MIN_ZOOM_FLOOR = 0.01;
const CAMERA_MAX_ZOOM = 1.8;

function crispCoverZoom(
    viewportWidth: number,
    viewportHeight: number,
    mapWidth: number,
    mapHeight: number,
    tileSize: number,
): number {
    if (viewportWidth <= 0 || viewportHeight <= 0 || mapWidth <= 0 || mapHeight <= 0) {
        return 1;
    }
    const cover = Math.max(viewportWidth / mapWidth, viewportHeight / mapHeight);
    const safeTile = Math.max(1, tileSize);
    const steps = Math.max(1, Math.ceil(cover * safeTile - 1e-9));
    return steps / safeTile;
}

export function snapZoomToTileGrid(
    zoom: number,
    tileSize: number,
    minZoom: number,
    maxZoom: number,
): number {
    const safeTile = Math.max(1, tileSize);
    const minSteps = Math.max(1, Math.ceil(minZoom * safeTile - 1e-9));
    const maxSteps = Math.max(minSteps, Math.floor(maxZoom * safeTile + 1e-9));
    const steps = Math.min(maxSteps, Math.max(minSteps, Math.round(zoom * safeTile)));
    return steps / safeTile;
}

export function getMapZoomBounds(
    viewportWidth: number,
    viewportHeight: number,
    mapWidth: number,
    mapHeight: number,
    tileSize: number,
) {
    const containZoom = Math.min(viewportWidth / mapWidth, viewportHeight / mapHeight);
    const coverZoom = crispCoverZoom(viewportWidth, viewportHeight, mapWidth, mapHeight, tileSize);
    const minZoom = Math.max(CAMERA_MIN_ZOOM_FLOOR, containZoom);
    // Keep the fitted zoom reachable when a small map needs more than the usual maximum.
    const maxZoom = Math.max(CAMERA_MAX_ZOOM, coverZoom, minZoom);
    const fitZoom = snapZoomToTileGrid(coverZoom, tileSize, minZoom, maxZoom);
    return { fitZoom, minZoom, maxZoom };
}

export function snapAxisToDevicePixels(scroll: number, zoom: number): number {
    const safeZoom = Math.max(zoom, 0.0001);
    return Math.round(scroll * safeZoom) / safeZoom;
}

// The first-frame loader replaces the canvas. Once a frame exists, keep that canvas mounted.
export function shouldShowInitialReplayLoader(loading: boolean, hasFrame: boolean): boolean {
    return loading && !hasFrame;
}

/** Fold only the router's own single-resident header. Leave other output intact. */
export function residentReply(result: string, agentId?: number) {
    if (agentId === undefined) return { text: result };
    const end = result.indexOf('\n\n');
    if (end < 0) return { text: result };
    const [target, time, steps, ...rest] = result.slice(0, end).split('\n');
    const name = target.replace(/^(?:Target|目标): /, '');
    if (target === name || !name.endsWith(` (agent_id=${agentId})`) || rest.length
        || !/^(?:Simulation time|仿真时间): .+/.test(time)
        || !/^(?:Completed steps|已执行 step): \d+$/.test(steps)) return { text: result };
    const header = result.slice(0, end + 2) + '### ' + name + '\n';
    if (!result.startsWith(header) || !result.slice(header.length).trim()) return { text: result };
    return { text: result.slice(header.length), header: header.trimEnd() };
}

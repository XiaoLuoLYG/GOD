import assert from 'node:assert/strict';
import test from 'node:test';
import { livePhase, pendingLaunch } from '../src/pages/Setup/launchProgress.ts';
import { syncResidents } from '../src/pages/PixelReplay/residentSync.ts';
import { repairGroups } from '../src/pages/MapStudio/validation.ts';
import { copyResident, nameTaken } from '../src/pages/AgentBuilder/agentEditor.ts';
import { emptyImageConfig, updateImageConfig } from '../src/utils/imageConfig.ts';

test('image settings use the server model and keep edits made while status was loading', () => {
    const config = {
        IMAGE_GEN_API_BASE: { value: 'https://images.example/v1' },
        IMAGE_GEN_MODEL_NAME: { value: 'saved-model' },
        IMAGE_GEN_API_KEY: { value: '••••1234' },
    };
    const initial = updateImageConfig(config, emptyImageConfig, emptyImageConfig);
    assert.equal(initial.image_api_base, 'https://images.example/v1');
    assert.equal(initial.image_model, 'saved-model');
    assert.equal(initial.image_api_key, '');
    const edited = { ...emptyImageConfig, image_model: 'typed', image_api_key: 'new-key' };
    const merged = updateImageConfig(config, emptyImageConfig, edited);
    assert.equal(merged.image_model, 'typed');
    assert.equal(merged.image_api_key, 'new-key');
    assert.equal(merged.image_api_base, 'https://images.example/v1');
    assert.equal(updateImageConfig(config, edited, edited).image_api_key, '');
});

test('retry temporary replay reads while surfacing missing maps, access errors and malformed assets immediately', () => {
    for (const status of [408, 429, 500, 502, 503, 504]) {
        assert.equal(retryReplayRead(new Error(`${status} Service unavailable: temporary`)), true);
    }
    assert.equal(retryReplayRead(new TypeError('Failed to fetch')), true);
    assert.equal(retryReplayRead(new Error('404 Not Found: {"detail":"Database not found: replay.db"}')), true);
    for (const status of [400, 401, 403, 404, 422]) {
        assert.equal(retryReplayRead(new Error(`${status} Not Found: {"detail":"Map package not found"}`)), false);
    }
    assert.equal(retryReplayRead(new Error('Missing Collisions layer')), false);
    assert.equal(retryReplayRead(new SyntaxError('Invalid JSON')), false);
});

test('duplicate keeps skills and appearance with a fresh identity, without copying runtime history or credentials', () => {
    const original = { agent_id: 3, agent_type: 'JiuwenClawAgent', kwargs: {
        id: 3, name: 'Ari', profile: { name: 'Ari', appearance: { character_sprite: 'Guide' } },
        skill_ids: ['care.basic'], channel_id: 'town', session_id: 'old', api_key: 'private', messages: ['history'],
    } };
    const others = [original, { agent_id: 8, kwargs: { name: 'ARI COPY' } }];
    const duplicate = copyResident(original, others, 'Ari copy');
    assert.equal(duplicate.agent_id, 9);
    assert.equal(duplicate.kwargs.id, 9);
    assert.equal(duplicate.kwargs.name, 'Ari copy 2');
    assert.equal(duplicate.kwargs.profile.name, duplicate.kwargs.name);
    assert.equal(duplicate.kwargs.channel_id, 'town');
    assert.notEqual(duplicate.kwargs.session_id, 'old');
    assert.notEqual(duplicate.kwargs.session_id, copyResident(original, others, 'Ari copy').kwargs.session_id);
    assert.equal(duplicate.kwargs.api_key, undefined);
    assert.equal(duplicate.kwargs.messages, undefined);
    duplicate.kwargs.skill_ids.push('social.reach');
    duplicate.kwargs.profile.appearance.character_sprite = 'Guest';
    assert.deepEqual(original.kwargs.skill_ids, ['care.basic']);
    assert.equal(original.kwargs.profile.appearance.character_sprite, 'Guide');
    assert.equal(original.kwargs.profile.name, 'Ari');
    assert.equal(nameTaken(others, '  Ari  '), true);
    assert.equal(nameTaken(others, 'Ari', 3), false);
});

test('show a blocked entrance once and keep unrelated routes and interactions actionable', () => {
    const blocked = { group: 'collisions', location_id: 'gate', code: 'blocked' };
    const route = { group: 'routes', location_id: 'lab', target_id: 'cafe' };
    const interaction = { group: 'interactions', location_id: 'lab', interaction_id: 'read' };
    const groups = repairGroups([
        { group: 'routes', location_id: 'gate', target_id: 'cafe' },
        { group: 'routes', location_id: 'lab', target_id: 'gate' },
        blocked, route, interaction,
    ]);
    assert.deepEqual(groups, { collisions: [blocked], routes: [route], interactions: [interaction] });
    assert.deepEqual(repairGroups([route]), { routes: [route] });
    assert.deepEqual(repairGroups([]), {});
});

test('busy and offline sessions keep the saved config without attempting to add residents', async () => {
    const unexpected = async () => assert.fail('must not sync');
    const paused = await syncResidents(async () => 'running_step', unexpected, unexpected);
    assert.equal(paused.phase, 'blocked');
    assert.equal(paused.status, 'running_step');
    const offline = await syncResidents(async () => { throw new Error('network'); }, unexpected, unexpected);
    assert.equal(offline.status, 'offline');
    assert.equal(offline.phase, 'blocked');
});

test('a rejected sync keeps the safe backend detail and a retry can add residents', async () => {
    const waiting = async () => 'waiting';
    const fail = async (detail) => syncResidents(waiting, async () => {
        throw new Error('409 Conflict: ' + JSON.stringify({ detail }));
    }, async () => {});
    assert.match((await fail('Session is busy: asking')).detail, /Session is busy: asking/);
    assert.doesNotMatch((await fail('Bearer private')).detail, /private/);
    const result = await syncResidents(waiting, async () => 2, async () => {});
    assert.equal(result.count, 2);
    assert.equal(result.phase, 'complete');
});

test('retrying the replay refresh does not repeat a successful sync', async () => {
    let syncs = 0;
    const waiting = async () => 'waiting';
    const add = async () => ++syncs;
    const receipt = await syncResidents(waiting, add, async () => { throw new Error('offline'); });
    assert.equal(receipt.phase, 'refresh');
    const retry = await syncResidents(waiting, add, async () => {}, receipt);
    assert.equal(retry.phase, 'complete');
    assert.equal(retry.count, 1);
    assert.equal(syncs, 1);
});

test('launch handoff persists only the identifiers and original start time', () => {
    const ids = { hypothesis_id: 'town', experiment_id: '1', workspace_path: '/tmp/demo' };
    const pending = pendingLaunch({ ...ids, start_request: { request_id: 'known' }, extra: 'private' }, 100);
    assert.deepEqual(pending, { ...ids, request_id: 'known', startedAt: 100 });
    assert.deepEqual(pendingLaunch(pending, 200), pending);
    assert.equal(pendingLaunch({ ...ids, request_id: 'resume' }, 200).request_id, 'resume');
    assert.equal(pendingLaunch(ids, 300).startedAt, 300);
});

test('a failed or stopped launch cannot be mistaken for a ready first frame', () => {
    assert.equal(livePhase({ status: 'failed', step_count: 1 }), 'failed');
    assert.equal(livePhase({ status: 'stopped', step_count: 0 }), 'stopped');
    assert.equal(livePhase({ status: 'running_step', step_count: 0 }), 'running');
    assert.equal(livePhase({ status: 'initializing', step_count: 0 }, false), 'starting');
    assert.equal(livePhase({ status: 'waiting', step_count: 0 }), 'starting');
    assert.equal(livePhase({ status: 'waiting', step_count: 0 }, false), 'ready');
    assert.equal(livePhase({ status: 'waiting', step_count: 1 }), 'ready');
});

import {
    displayStoredReplayText,
    getMapZoomBounds,
    shouldShowInitialReplayLoader,
    retryReplayRead,
    snapAxisToDevicePixels,
    snapZoomToTileGrid,
} from '../src/pages/PixelReplay/replayPure.ts';

const PLACEHOLDER = 'Stored message contains non-English content.';
const VILLE_WIDTH = 140 * 32;
const VILLE_HEIGHT = 100 * 32;

test('english replay keeps stored Chinese instead of the placeholder', () => {
    const stored = 'Jiuwen Mei 正在前往学校教室。';
    const shown = displayStoredReplayText(stored, 'en');
    assert.equal(shown, stored);
    assert.notEqual(shown, PLACEHOLDER);
    assert.equal(
        displayStoredReplayText('我会把当前情况整理清楚，并同步给需要知道的人。', 'en-US')
            .includes('non-English'),
        false,
    );
});

test('chinese ui returns the stored text unchanged', () => {
    const stored = 'Jiuwen Alice 正在公园和大家碰头';
    assert.equal(displayStoredReplayText(stored, 'zh'), stored);
});

test('default cover zoom lands on whole tile pixels and still covers the view', () => {
    const viewportWidth = 980;
    const viewportHeight = 872;
    const { fitZoom } = getMapZoomBounds(viewportWidth, viewportHeight, VILLE_WIDTH, VILLE_HEIGHT, 32);
    const cover = Math.max(viewportWidth / VILLE_WIDTH, viewportHeight / VILLE_HEIGHT);
    assert.ok(fitZoom + 1e-9 >= cover);
    assert.equal(Math.round(fitZoom * 32), fitZoom * 32);
    const scroll = snapAxisToDevicePixels(VILLE_WIDTH / 2 - viewportWidth / 2, fitZoom);
    assert.equal(Math.round(scroll * fitZoom), scroll * fitZoom);
});

test('wheel zoom stays on the tile grid inside the camera limits', () => {
    const zoom = snapZoomToTileGrid(0.3, 32, 0.2, 1.8);
    assert.equal(Math.round(zoom * 32), zoom * 32);
    assert.ok(zoom >= 0.2);
    assert.ok(zoom <= 1.8);
});

test('wheel zoom can return to the fitted zoom for a small map', () => {
    const { fitZoom, minZoom, maxZoom } = getMapZoomBounds(980, 872, 384, 384, 32);
    assert.equal(snapZoomToTileGrid(fitZoom + 0.06, 32, minZoom, maxZoom), fitZoom);

    const zoomedOut = snapZoomToTileGrid(fitZoom - 0.06, 32, minZoom, maxZoom);
    assert.ok(zoomedOut < fitZoom);
    assert.equal(snapZoomToTileGrid(zoomedOut + 0.06, 32, minZoom, maxZoom), fitZoom);
});

test('language refresh does not show the first-frame loader once a frame exists', () => {
    assert.equal(shouldShowInitialReplayLoader(true, false), true);
    assert.equal(shouldShowInitialReplayLoader(true, true), false);
    assert.equal(shouldShowInitialReplayLoader(false, true), false);
});

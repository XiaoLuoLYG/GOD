export type LaunchResult = {
    hypothesis_id: string;
    experiment_id: string;
    workspace_path: string;
    request_id?: string;
    start_request?: { request_id: string } | null;
};

export type PendingLaunch = LaunchResult & { startedAt: number };
export type LaunchPhase = 'queued' | 'preparing' | 'setupFailed' | 'restarting'
    | 'starting' | 'running' | 'failed' | 'stopped' | 'ready';

export function pendingLaunch(result: LaunchResult & { startedAt?: number }, now = Date.now()): PendingLaunch {
    return {
        hypothesis_id: result.hypothesis_id,
        experiment_id: result.experiment_id,
        workspace_path: result.workspace_path,
        request_id: result.start_request?.request_id ?? result.request_id,
        startedAt: Number.isFinite(result.startedAt) ? result.startedAt : now,
    };
}

export function livePhase(
    live: { status: string; step_count: number },
    primeFirstStep = true,
): LaunchPhase {
    if (live.status === 'failed' || live.status === 'stopped') return live.status;
    if (live.step_count > 0 || (!primeFirstStep && live.status === 'waiting')) return 'ready';
    return live.status === 'running_step' ? 'running' : 'starting';
}

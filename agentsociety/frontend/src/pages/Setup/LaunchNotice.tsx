import { useEffect, useRef, useState } from 'react';
import { Button, Spin, Steps } from 'antd';
import { useTranslation } from 'react-i18next';
import { fetchCustom } from '../../components/fetch';
import { livePhase, type LaunchPhase, type PendingLaunch } from './launchProgress';

type Props = {
    pending: PendingLaunch;
    restored: boolean;
    name?: string;
    preview?: string;
    onReady: (result: PendingLaunch) => void;
    onDismiss: (returnToModel: boolean) => void;
};

const terminal = (phase: LaunchPhase) => ['setupFailed', 'failed', 'stopped'].includes(phase);

const elapsedSeconds = (start: number) => Math.max(0, Math.floor((Date.now() - start) / 1000));

export default function LaunchNotice({ pending, restored, name, preview, onReady, onDismiss }: Props) {
    const { t } = useTranslation();
    const panel = useRef<HTMLElement>(null);
    const [reportedPhase, setPhase] = useState<LaunchPhase>();
    const phase = reportedPhase ?? (restored ? 'restarting' : 'queued');
    const [seconds, setSeconds] = useState(() => elapsedSeconds(pending.startedAt));

    useEffect(() => {
        panel.current?.focus();
        let closed = false;
        let timer: number;
        let controller: AbortController;
        let watchingSetup = Boolean(pending.request_id);
        let primeFirstStep = true;
        const liveUrl = `/api/v1/live-experiments/${encodeURIComponent(pending.hypothesis_id)}`
            + `/${encodeURIComponent(pending.experiment_id)}/status`
            + `?workspace_path=${encodeURIComponent(pending.workspace_path)}`;

        const check = async () => {
            controller = new AbortController();
            const timeout = window.setTimeout(() => controller.abort(), 10000);
            let next: LaunchPhase;
            try {
                const url = watchingSetup
                    ? `/api/v1/god/setup/start-request?request_id=${encodeURIComponent(pending.request_id)}`
                    : liveUrl;
                const response = await fetchCustom(url, { signal: controller.signal, cache: 'no-store' });
                if (watchingSetup && response.ok) {
                    const progress = await response.json();
                    next = progress.phase;
                    if (next === 'starting') {
                        watchingSetup = false;
                        primeFirstStep = progress.prime_first_step !== false;
                        // The live session may already be running when the browser reconnects.
                        if (!closed) timer = window.setTimeout(check, 0);
                        return;
                    }
                } else if (response.ok) {
                    next = livePhase(await response.json(), primeFirstStep);
                } else {
                    next = response.status === 404 && !watchingSetup ? 'starting' : 'restarting';
                }
            } catch {
                // The launcher restarts the control services after optional downloads.
                next = 'restarting';
            } finally {
                window.clearTimeout(timeout);
            }
            if (closed) return;
            if (next === 'ready') {
                onReady(pending);
                return;
            }
            // The setup API may briefly reappear while the launcher restarts the services.
            setPhase(previous => next === 'queued' && previous === 'restarting' ? previous : next);
            setSeconds(elapsedSeconds(pending.startedAt));
            if (!terminal(next)) timer = window.setTimeout(check, 2000);
        };
        void check();
        return () => {
            closed = true;
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [pending, onReady]);

    const failed = terminal(phase);
    const stage = phase === 'queued' ? 0
        : ['preparing', 'setupFailed', 'restarting'].includes(phase) ? 1 : 2;
    const hint = phase === 'setupFailed' ? 'retryHelp'
        : failed ? 'failureHelp' : seconds >= 60 ? 'slowHelp' : 'description';

    return (
        <section className="setup-launch" ref={panel} tabIndex={-1} aria-labelledby="setup-launch-name">
            {preview && <img src={preview} alt="" />}
            <div className="setup-launch-body">
                <h2 id="setup-launch-name">{name || pending.hypothesis_id}</h2>
                <Steps
                    size="small"
                    current={stage}
                    status={failed ? 'error' : 'process'}
                    items={['request', 'runtime', 'session'].map(key => ({ title: t(`setup.launchPending.${key}`) }))}
                />
                <div className="setup-launch-state">
                    {!failed && <Spin size="small" />}
                    <strong role={failed ? 'alert' : 'status'}>{t(`setup.launchPending.${phase}`)}</strong>
                    <span>{t('setup.launchPending.elapsed', { seconds })}</span>
                </div>
                <p>{t(`setup.launchPending.${hint}`)}</p>
                <Button type={failed ? 'primary' : 'default'} onClick={() => onDismiss(failed)}>
                    {t(failed ? 'setup.launchPending.back' : 'setup.launchPending.dismiss')}
                </Button>
            </div>
        </section>
    );
}

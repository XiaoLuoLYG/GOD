import { useEffect, useState } from 'react';
import { Alert, Button, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { fetchCustom } from '../../components/fetch';
import { livePhase, type LaunchPhase, type PendingLaunch } from './launchProgress';

type Props = {
    pending: PendingLaunch;
    onReady: (result: PendingLaunch) => void;
    onDismiss: (returnToModel: boolean) => void;
};

const terminal = (phase: LaunchPhase) => ['setupFailed', 'failed', 'stopped'].includes(phase);

export default function LaunchNotice({ pending, onReady, onDismiss }: Props) {
    const { t } = useTranslation();
    const [phase, setPhase] = useState<LaunchPhase>('queued');
    const [seconds, setSeconds] = useState(0);

    useEffect(() => {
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
            setPhase(next);
            setSeconds(Math.max(0, Math.floor((Date.now() - pending.startedAt) / 1000)));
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
    return (
        <Alert
            className="setup-launch"
            type={failed ? 'error' : 'info'}
            showIcon
            message={t(`setup.launchPending.${phase}`)}
            description={(
                <Space direction="vertical" size={4}>
                    <Typography.Text>
                        {pending.hypothesis_id} / experiment_{pending.experiment_id}
                        {' · '}{t('setup.launchPending.elapsed', { seconds })}
                    </Typography.Text>
                    <Typography.Text>
                        {t(`setup.launchPending.${phase === 'setupFailed' ? 'retryHelp'
                            : failed ? 'failureHelp' : seconds >= 60 ? 'slowHelp' : 'description'}`)}
                    </Typography.Text>
                    <Button size="small" onClick={() => onDismiss(failed)}>
                        {t(failed ? 'setup.launchPending.back' : 'setup.launchPending.dismiss')}
                    </Button>
                </Space>
            )}
        />
    );
}

import { Alert, Button, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import { repairGroups, type MapIssue } from './validation';

type Props = {
    validation: { ok: boolean; errors: string[]; issues?: MapIssue[] };
    warnings: string[];
    placeholder: boolean;
    dirty: boolean;
    busy: boolean;
    path: string;
    locations: Array<{ id: string; label: string; x: number; y: number }>;
    onLocate: (id: string, brush: boolean) => void;
    onUnblock: (tile: { x: number; y: number }) => void;
};

export default function ValidationPanel({
    validation, warnings, placeholder, dirty, busy, path, locations, onLocate, onUnblock,
}: Props) {
    const { t } = useTranslation();
    const label = (key: string) => t(`mapStudio.repair.${key}`) as string;
    const groups = Object.entries(repairGroups(validation.issues || []));
    const find = (id?: string) => locations.find(location => location.id === id);
    return (
        <>
            {placeholder && <Alert type="info" showIcon message={label('placeholder')} />}
            {dirty ? (
                <Alert type="warning" showIcon message={label('pending')} />
            ) : validation.ok ? (
                <Alert type="success" showIcon message={t('mapStudio.validate.passed')} />
            ) : groups.length ? groups.map(([group, issues]) => (
                <Alert key={group} type="error" showIcon message={label(group)} description={
                    <Space direction="vertical" size="small">
                        {issues.map((issue, index) => {
                            const location = find(issue.location_id);
                            const target = find(issue.target_id);
                            const blocked = issue.code === 'blocked' && location;
                            const subject = [
                                location?.label || issue.location_id,
                                target?.label || issue.target_id,
                                issue.interaction_id, issue.field,
                            ].filter(Boolean).join(' → ');
                            return (
                                <Space wrap size="small" key={index}>
                                    <span>{subject} {blocked && `(${location.x}, ${location.y})`}</span>
                                    {location && (
                                        <Button size="small" disabled={busy}
                                            onClick={() => onLocate(location.id, group === 'routes' || !!blocked)}>
                                            {label('locate')}
                                        </Button>
                                    )}
                                    {blocked && (
                                        <Button size="small" disabled={busy}
                                            onClick={() => onUnblock({ x: location.x, y: location.y })}>
                                            {label('unblock')}
                                        </Button>
                                    )}
                                </Space>
                            );
                        })}
                    </Space>
                } />
            )) : <Alert type="error" message={t('mapStudio.validate.failed')} description={validation.errors.join(' ')} />}
            <details style={{ overflowWrap: 'anywhere' }}>
                <summary>{label('details')} ({validation.errors.length + warnings.length})</summary>
                <ul>{[...validation.errors, ...warnings].map((text, i) => <li key={i}>{text}</li>)}</ul>
                <code>{path}</code>
            </details>
        </>
    );
}

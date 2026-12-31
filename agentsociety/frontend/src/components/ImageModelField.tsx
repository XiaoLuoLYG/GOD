import { useId } from 'react';
import { Button, Form, Input } from 'antd';
import { useTranslation } from 'react-i18next';
import { isRetiredOpenAIModel, type ImageConfig } from '../utils/imageConfig';

type Props = {
    config: ImageConfig;
    defaultModel: string;
    onChange: (model: string) => void;
};

export default function ImageModelField({ config, defaultModel, onChange }: Props) {
    const { t } = useTranslation();
    const fieldId = useId();
    const upgrade = defaultModel && isRetiredOpenAIModel(config) ? (
        <>
            {t('mapStudio.imageConfig.retired', { model: config.image_model })}
            <Button type="link" size="small" onClick={() => onChange(defaultModel)}>
                {t('mapStudio.imageConfig.useModel', { model: defaultModel })}
            </Button>
        </>
    ) : null;
    return (
        <Form.Item label={<span title="IMAGE_GEN_MODEL_NAME">{t('mapStudio.imageConfig.model')}</span>} htmlFor={fieldId} extra={upgrade}>
            <Input id={fieldId} value={config.image_model} onChange={(event) => onChange(event.target.value)} />
        </Form.Item>
    );
}

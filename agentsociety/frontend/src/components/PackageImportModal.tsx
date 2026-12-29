import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Radio, Space, Table, Tag, Upload, message } from 'antd';
import { InboxOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  cancelPackagePreview,
  installPackage,
  previewPackage,
  type PackageInstallResult,
  type PackagePreview,
  type PackageType,
} from './packageImport';

type PackageImportModalProps = {
  open: boolean;
  expectedType?: PackageType;
  startExperimentOnInstall?: boolean;
  onCancel: () => void;
  onInstalled: (result: PackageInstallResult) => void;
};

type PreviewRow = {
  id: string;
  kind: string;
  message: string;
};

const cancelPreview = async (previewToken?: string | null) => {
  if (!previewToken) return;
  try {
    await cancelPackagePreview(previewToken);
  } catch {
    // Preview cleanup is best-effort; the backend will reject expired tokens.
  }
};

const PackageImportModal: React.FC<PackageImportModalProps> = ({
  open,
  expectedType,
  startExperimentOnInstall = false,
  onCancel,
  onInstalled,
}) => {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<PackagePreview | null>(null);
  const [strategy, setStrategy] = useState<'save_as' | 'overwrite' | 'cancel'>('save_as');
  const [requestedId, setRequestedId] = useState('');
  const [busy, setBusy] = useState<'preview' | 'install' | null>(null);
  const [previewError, setPreviewError] = useState('');
  const selection = useRef(0);
  const chooser = useRef<HTMLDivElement>(null);
  const installing = busy === 'install';

  useEffect(() => () => {
    selection.current += 1;
  }, []);

  const reset = () => {
    selection.current += 1;
    setPreview(null);
    setPreviewError('');
    setStrategy('save_as');
    setRequestedId('');
    setBusy(null);
  };

  const clearSelection = () => {
    void cancelPreview(preview?.preview_token);
    reset();
  };

  const returnToChooser = () => {
    // The overwrite radio or remove button may own focus when its preview disappears.
    chooser.current?.focus({ preventScroll: true });
    clearSelection();
  };

  const close = () => {
    if (installing) return;
    clearSelection();
    onCancel();
  };

  const uploadFile = async (file: File) => {
    // A new file invalidates the old install token even if reading the new file fails.
    returnToChooser();
    const request = selection.current;
    setBusy('preview');
    try {
      const payload = await previewPackage(file);
      if (selection.current !== request) {
        void cancelPreview(payload.preview_token);
        return;
      }
      if (expectedType && payload.package_type !== expectedType) {
        setPreviewError(t('packageImport.unexpectedType', { type: payload.package_type }));
        void cancelPreview(payload.preview_token);
        return;
      }
      setPreview(payload);
    } catch (error) {
      if (selection.current === request) {
        setPreviewError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (selection.current === request) setBusy(null);
    }
  };

  const install = async () => {
    if (!preview || busy || !preview.validation.ok || strategy === 'cancel') return;
    setBusy('install');
    try {
      const result = await installPackage(
        preview.preview_token,
        strategy,
        strategy === 'save_as' ? requestedId.trim() : undefined,
        { startImmediately: startExperimentOnInstall && preview.package_type === 'experiment' },
      );
      message.success(t('packageImport.installed', { id: result.resource_id || preview.resource_id }));
      reset();
      onInstalled(result);
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const rows: PreviewRow[] = preview
    ? [
      ...preview.validation.errors.map((item, index) => ({
        id: `error-${index}`,
        kind: t('packageImport.error'),
        message: item,
      })),
      ...preview.validation.warnings.map((item, index) => ({
        id: `warning-${index}`,
        kind: t('packageImport.warning'),
        message: item,
      })),
      ...preview.dependencies.map((item, index) => ({ id: `dependency-${index}`, kind: item.type, message: item.id })),
    ]
    : [];
  const ignoredRunWarning = preview?.validation.warnings.find((item) => (
    item.toLowerCase().includes('ignored run content')
  ));

  return (
    <Modal
      title={t('packageImport.title')}
      open={open}
      onCancel={close}
      closable={!installing}
      maskClosable={!installing}
      keyboard={!installing}
      width="min(840px, 92vw)"
      destroyOnHidden
      footer={[
        <Button key="cancel" disabled={installing} onClick={close}>{t('common.cancel')}</Button>,
        <Button
          key="install"
          type="primary"
          loading={installing}
          disabled={!!busy || !preview?.validation.ok || strategy === 'cancel'}
          onClick={install}
        >
          {t('packageImport.install')}
        </Button>,
      ]}
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <div ref={chooser} tabIndex={-1} role="group" aria-label={t('packageImport.dropZip')}>
          <Upload.Dragger
            beforeUpload={(file) => {
              void uploadFile(file);
              return false;
            }}
            onRemove={returnToChooser}
            maxCount={1}
            accept=".zip"
            disabled={installing}
          >
            <p className="ant-upload-drag-icon"><InboxOutlined /></p>
            <p className="ant-upload-text">{t('packageImport.dropZip')}</p>
          </Upload.Dragger>
        </div>
        {busy === 'preview' && <div role="status">{t('packageImport.reading')}</div>}
        {previewError && (
          <Alert type="error" showIcon message={t('packageImport.previewFailed')} description={previewError} />
        )}
        {preview && (
          <>
            <Alert
              type={preview.validation.ok ? 'success' : 'error'}
              showIcon
              message={t('packageImport.previewReady', { type: preview.package_type, id: preview.resource_id })}
              description={preview.install_path}
            />
            {ignoredRunWarning && (
              <Alert
                type="warning"
                showIcon
                message={t('packageImport.ignoredRunTitle')}
                description={t('packageImport.ignoredRunDescription')}
              />
            )}
            <Space wrap>
              <Tag>{preview.package_type}</Tag>
              <Tag>{preview.display_name || preview.resource_id}</Tag>
              {preview.conflict && <Tag color="orange">{t('packageImport.conflict')}</Tag>}
            </Space>
            {preview.conflict && (
              <Space direction="vertical" style={{ width: '100%' }}>
                <Radio.Group disabled={installing} value={strategy} onChange={(event) => setStrategy(event.target.value)}>
                  <Radio.Button value="save_as">{t('packageImport.saveAs')}</Radio.Button>
                  <Radio.Button value="overwrite">{t('packageImport.overwrite')}</Radio.Button>
                  <Radio.Button value="cancel">{t('packageImport.cancelImport')}</Radio.Button>
                </Radio.Group>
                {strategy === 'save_as' && (
                  <Input
                    aria-label={t('packageImport.saveAs')}
                    placeholder={t('packageImport.autoId')}
                    disabled={installing}
                    value={requestedId}
                    onChange={(event) => setRequestedId(event.target.value)}
                  />
                )}
              </Space>
            )}
            {rows.length > 0 && (
              <Table<PreviewRow>
                size="small"
                pagination={false}
                rowKey="id"
                dataSource={rows}
                scroll={{ x: true }}
                columns={[
                  { title: t('packageImport.kind'), dataIndex: 'kind', width: 120 },
                  { title: t('packageImport.message'), dataIndex: 'message' },
                ]}
              />
            )}
          </>
        )}
      </Space>
    </Modal>
  );
};

export default PackageImportModal;

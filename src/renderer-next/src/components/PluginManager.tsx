import { useCallback, useEffect, useRef, useState } from 'react';
import { installPackage, listPackages, packageAction, pickInstallDirectory, type PackageUiRow } from '../api/packages';
import { useI18n } from '../i18n';
import { LegacyIcon } from './LegacyIcon';
import { PluginConfigPanel } from './PluginConfigPanel';
import { PluginIframeHost } from './PluginIframeHost';
import { SharedButton } from './SharedFormControls';
import { prepareEduSeedClient } from '../api/eduseedBot';
import { EDUSEED_PACKAGE } from '../../../shared/eduseed-bot-contract';
import '../../../renderer/modules/ui-modal.js';

const modalController = (globalThis as typeof globalThis & {
  uiModalController: (options: {
    overlay: HTMLElement;
    dialog: HTMLElement;
    initialFocus: string;
    onRequestClose: () => void;
  }) => { open(): void; close(reason: string): void };
}).uiModalController;

type LoadState = 'idle' | 'loading' | 'ready' | 'error';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function PluginManager({ t, initialPackage, onOpenEducation, onEducationSignIn }: {
  t: ReturnType<typeof useI18n>['t']; initialPackage?: string; onOpenEducation?: (id: string) => void;
  onEducationSignIn?: () => Promise<void>;
}) {
  const [packages, setPackages] = useState<PackageUiRow[]>([]);
  const [state, setState] = useState<LoadState>('idle');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string | null>(initialPackage ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState<PackageUiRow | null>(null);
  const [installOpen, setInstallOpen] = useState(false);
  const [installSource, setInstallSource] = useState('');
  const [installName, setInstallName] = useState('');
  const [installError, setInstallError] = useState('');
  const [installSuccess, setInstallSuccess] = useState('');
  const [picking, setPicking] = useState(false);
  const [pickingError, setPickingError] = useState('');
  const request = useRef(0);
  const accountGeneration = useRef(0);
  const activeAction = useRef<string | null>(null);
  const activePicker = useRef<symbol | null>(null);
  const removeOverlay = useRef<HTMLDivElement>(null);
  const removeDialog = useRef<HTMLDivElement>(null);
  const installOverlay = useRef<HTMLDivElement>(null);
  const installDialog = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const current = ++request.current;
    const generation = accountGeneration.current;
    setState('loading');
    setError('');
    try {
      const rows = await listPackages();
      if (current !== request.current || generation !== accountGeneration.current) return;
      setPackages(rows);
      setSelected((name) => name && rows.some((row) => row.name === name) ? name : null);
      setState('ready');
    } catch (cause) {
      if (current !== request.current || generation !== accountGeneration.current) return;
      setPackages([]);
      setError(errorText(cause));
      setState('error');
    }
  }, []);

  useEffect(() => {
    void load();
    return () => { request.current += 1; accountGeneration.current += 1; };
  }, [load]);

  useEffect(() => {
    const invalidate = () => {
      accountGeneration.current += 1;
      request.current += 1;
      setPackages([]);
      setSelected(null);
      setBusy(null);
      activeAction.current = null;
      setActionError('');
      setConfirmRemove(null);
      setInstallOpen(false);
      setInstallError('');
      setInstallSuccess('');
      activePicker.current = null;
      setPicking(false);
      setPickingError('');
      void load();
    };
    const cogseed = window.cogseed as (typeof window.cogseed & {
      onPushEvent?: (channel: string, callback: () => void) => (() => void) | void;
    }) | undefined;
    const cleanups = [
      cogseed?.onPushEvent?.('hub-account:state-changed', invalidate),
    ].filter((value): value is () => void => typeof value === 'function');
    return () => { for (const cleanup of cleanups) cleanup(); };
  }, [load]);

  useEffect(() => {
    if (!confirmRemove || !removeOverlay.current || !removeDialog.current) return;
    const controller = modalController({
      overlay: removeOverlay.current,
      dialog: removeDialog.current,
      initialFocus: '[data-plugin-remove-cancel]',
      onRequestClose: () => { if (!activeAction.current) setConfirmRemove(null); },
    });
    controller.open();
    return () => controller.close('unmount');
  }, [confirmRemove]);

  const closeInstall = useCallback(() => {
    activePicker.current = null;
    setPicking(false);
    setInstallOpen(false);
  }, []);

  useEffect(() => {
    if (!installOpen || !installOverlay.current || !installDialog.current) return;
    const controller = modalController({
      overlay: installOverlay.current,
      dialog: installDialog.current,
      initialFocus: '[data-plugin-install-cancel]',
      onRequestClose: () => { if (!activeAction.current) closeInstall(); },
    });
    controller.open();
    return () => controller.close('unmount');
  }, [installOpen, closeInstall]);

  const openInstall = useCallback(() => {
    if (activeAction.current) return;
    setInstallSource('');
    setInstallName('');
    setInstallError('');
    setPickingError('');
    setInstallOpen(true);
  }, []);

  const pickDirectory = useCallback(async () => {
    if (activePicker.current || activeAction.current) return;
    const generation = accountGeneration.current;
    const picker = Symbol();
    activePicker.current = picker;
    const isCurrent = () => generation === accountGeneration.current && activePicker.current === picker;
    setPicking(true);
    setPickingError('');
    try {
      const result = await pickInstallDirectory(t('plugins.install_pick_dir', '选择本地目录…'));
      if (!isCurrent()) return;
      if (!result.cancelled && result.path) setInstallSource(result.path);
    } catch (cause) {
      if (isCurrent()) setPickingError(errorText(cause));
    } finally {
      if (isCurrent()) {
        activePicker.current = null;
        setPicking(false);
      }
    }
  }, [t]);

  const validateInstall = useCallback((source: string, name: string): string | null => {
    if (!source || !name) return t('plugins.install_invalid', '请填写来源与插件名');
    if (source.length > 2000 || /[\u0000-\u001f\u007f]/.test(source) || source.startsWith('-')) {
      return t('plugins.install_source_invalid', '来源必须是已存在的绝对本地目录或 http(s) Git URL。');
    }
    const url = /^https?:\/\/\S+$/i.test(source);
    const local = source.startsWith('/') || /^[A-Za-z]:[\\/]/.test(source) || source.startsWith('\\\\');
    if (!url && !local) return t('plugins.install_source_invalid', '来源必须是已存在的绝对本地目录或 http(s) Git URL。');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name.includes('..')) {
      return t('plugins.install_name_invalid', '包名必须以字母或数字开头，只允许英文、数字、点、下划线和连字符。');
    }
    return null;
  }, [t]);

  const submitInstall = useCallback(async () => {
    if (activeAction.current || activePicker.current) return;
    const source = installSource.trim();
    const name = installName.trim();
    const invalid = validateInstall(source, name);
    if (invalid) {
      setInstallError(invalid);
      return;
    }
    const generation = accountGeneration.current;
    const token = `install:${name}`;
    activeAction.current = token;
    setBusy(token);
    setInstallError('');
    setInstallSuccess('');
    try {
      await installPackage(source, name);
      if (generation !== accountGeneration.current) return;
      // Never trust the command receipt alone: the installed package must be
      // visible through the owning list before the UI calls it installed.
      request.current += 1;
      const rows = await listPackages();
      if (generation !== accountGeneration.current) return;
      if (!rows.some((row) => row.name === name)) {
        throw new Error(t('plugins.install_unverified', '安装命令返回成功，但 packages.list 未确认该包，未显示为已安装。'));
      }
      setPackages(rows);
      setSelected(name);
      setState('ready');
      setInstallOpen(false);
      setInstallSuccess(name);
    } catch (cause) {
      if (generation === accountGeneration.current) setInstallError(errorText(cause));
    } finally {
      if (generation === accountGeneration.current) {
        activeAction.current = null;
        setBusy(null);
      }
    }
  }, [installName, installSource, t, validateInstall]);

  const selectedRow = packages.find((row) => row.name === selected) ?? null;
  const showEduSeedInstall = state === 'ready' && !packages.some(row => row.name === EDUSEED_PACKAGE);

  async function installEduSeed() {
    if (activeAction.current) return;
    const account = accountGeneration.current;
    activeAction.current = EDUSEED_PACKAGE;
    setBusy(EDUSEED_PACKAGE);
    setActionError('');
    try {
      const status = await prepareEduSeedClient();
      if (account !== accountGeneration.current) return;
      if (!status.installed) throw new Error(t('eduseed.bot.installFailed', '未能安装 EduSeed 课程客户端，请重试。'));
      setSelected(EDUSEED_PACKAGE);
      await load();
    } catch (cause) {
      if (account === accountGeneration.current) setActionError(errorText(cause));
    } finally {
      if (account === accountGeneration.current) {
        activeAction.current = null;
        setBusy(null);
      }
    }
  }

  const runAction = useCallback(async (row: PackageUiRow, command: 'enable' | 'disable' | 'remove') => {
    if (activeAction.current) return;
    const generation = accountGeneration.current;
    const token = `${row.name}:${command}`;
    activeAction.current = token;
    setBusy(token);
    setActionError('');
    try {
      await packageAction(command, row.name);
      if (generation !== accountGeneration.current) return;
      if (command === 'remove') {
        setInstallSuccess(previous => previous === row.name ? '' : previous);
        setSelected(null);
        setConfirmRemove(null);
      }
      await load();
    } catch (cause) {
      if (generation === accountGeneration.current) setActionError(errorText(cause));
    } finally {
      if (generation === accountGeneration.current) {
        activeAction.current = null;
        setBusy(null);
      }
    }
  }, [load]);

  return (
    <section className="plugin-page" aria-labelledby="plugin-page-title">
      <header className="plugin-header">
        <div>
          <p className="eyebrow">{t('rail.connections', '连接与技能')}</p>
          <h2 id="plugin-page-title">{t('plugins.title', '插件')}</h2>
          <p className="thread-subtitle">{t('plugins.subtitle', '查看已安装插件、版本与状态；启停和移除由原 packages 命令执行。')}</p>
        </div>
        <div className="plugin-header-actions">
          <button type="button" className="primary-button" data-plugin-install-open
            onClick={openInstall} disabled={state === 'loading' || Boolean(busy)}>
            {t('plugins.install', '安装插件')}
          </button>
          <button type="button" className="icon-button" aria-label={t('rendererNext.refresh', '刷新')}
            title={t('rendererNext.refresh', '刷新')} onClick={() => void load()} disabled={state === 'loading' || Boolean(busy)}>
            <LegacyIcon name="refresh" />
          </button>
        </div>
      </header>

      {installSuccess && (
        <div className="state-card plugin-success" role="status" data-plugin-install-success>
          <LegacyIcon name="check-circle" />
          <div><strong>{t('plugins.install_success', '插件 {name} 已安装并确认存在。', { name: installSuccess })}</strong></div>
        </div>
      )}
      {actionError && (
        <div className="state-card plugin-error" role="alert">
          <LegacyIcon name="x-circle" />
          <div><strong>{t('plugins.action_failed', '操作失败')}</strong><p>{actionError}</p></div>
        </div>
      )}
      {state === 'loading' && (
        <div className="state-row" role="status"><LegacyIcon name="loader" />{t('plugins.loading', '正在读取插件…')}</div>
      )}
      {state === 'error' && (
        <div className="state-card plugin-error" role="alert">
          <LegacyIcon name="x-circle" />
          <div><strong>{t('plugins.load_failed', '读取插件失败')}</strong><p>{error}</p></div>
          <button type="button" className="text-button" onClick={() => void load()}>{t('rendererNext.retry', '重试')}</button>
        </div>
      )}
      {showEduSeedInstall && (
        <div className="plugin-detail">
          <h3>EduSeed</h3>
          <p className="plugin-install-hint">{t('eduseed.lifecycle.installHint', '安装并授权后，可创建用于课程任务的教育助手。')}</p>
          <SharedButton label={busy === EDUSEED_PACKAGE ? t('plugins.busy', '处理中…') : t('eduseed.bot.install', '安装 EduSeed')}
            disabled={Boolean(busy)} attrs={{ 'data-eduseed-install': '' }} onClick={() => void installEduSeed()} />
        </div>
      )}

      {state === 'ready' && packages.length > 0 && (
        <div className="plugin-layout">
          <div className="plugin-list" aria-label={t('plugins.list', '插件列表')}>
            {packages.map((row) => (
              <button
                key={row.name}
                type="button"
                className={`plugin-row${selected === row.name ? ' is-selected' : ''}`}
                data-plugin-name={row.name}
                aria-current={selected === row.name ? 'true' : undefined}
                onClick={() => setSelected(row.name)}
              >
                <span className="plugin-row-main">
                  <span className="plugin-name">{row.display_name || row.name}</span>
                  <span className="plugin-meta">{t(`plugins.kind_${row.kind}`, row.kind)}</span>
                </span>
                <span className={`plugin-status${row.enabled ? ' is-enabled' : ''}`}>
                  {row.enabled ? t('plugins.enabled', '已启用') : t('plugins.disabled', '已停用')}
                </span>
              </button>
            ))}
          </div>

          <aside className="plugin-detail" aria-label={t('plugins.detail', '插件详情')}>
            {!selectedRow && <p className="section-empty">{t('plugins.select_hint', '选择一个插件查看详情。')}</p>}
            {selectedRow && (
              <>
                <div className="plugin-detail-head">
                  <div>
                    <h3>{selectedRow.display_name || selectedRow.name}</h3>
                    <p className="plugin-id">{selectedRow.name}</p>
                  </div>
                  <span className={`plugin-status${selectedRow.enabled ? ' is-enabled' : ''}`}>
                    {selectedRow.enabled ? t('plugins.enabled', '已启用') : t('plugins.disabled', '已停用')}
                  </span>
                </div>
                <dl className="plugin-facts">
                  <dt>{t('plugins.version', '版本')}</dt>
                  <dd>{selectedRow.manifest?.version || t('plugins.version_unknown', '未记录')}</dd>
                  <dt>{t('plugins.type', '类型')}</dt>
                  <dd>{t(`plugins.kind_${selectedRow.kind}`, selectedRow.kind)}</dd>
                  <dt>{t('plugins.skills', '技能')}</dt>
                  <dd>{selectedRow.skill_count ?? 0}</dd>
                  <dt>{t('plugins.cli', '命令行')}</dt>
                  <dd>{selectedRow.bin_names?.length ? selectedRow.bin_names.join(', ') : '—'}</dd>
                  <dt>{t('plugins.updated', '更新')}</dt>
                  <dd>{selectedRow.updated_at || '—'}</dd>
                  {selectedRow.has_ui && <><dt>{t('plugins.ui', '插件界面')}</dt><dd>{t('plugins.ui_available', '已声明')}</dd></>}
                </dl>
                <div className="plugin-actions">
                  <button type="button" className="primary-button" data-plugin-action={selectedRow.enabled ? 'disable' : 'enable'} disabled={Boolean(busy)}
                    onClick={() => void runAction(selectedRow, selectedRow.enabled ? 'disable' : 'enable')}>
                    {busy === `${selectedRow.name}:${selectedRow.enabled ? 'disable' : 'enable'}`
                      ? t('plugins.busy', '处理中…')
                      : selectedRow.enabled ? t('plugins.disable', '停用') : t('plugins.enable', '启用')}
                  </button>
                  <button type="button" className="text-button danger-text" data-plugin-action="remove" disabled={Boolean(busy)}
                    onClick={() => setConfirmRemove(selectedRow)}>
                    {t('plugins.remove', '移除')}
                  </button>
                </div>
                <PluginConfigPanel key={selectedRow.name} pkg={selectedRow} t={t} generation={accountGeneration}
                  onOpenEducation={onOpenEducation} onEducationSignIn={onEducationSignIn} />
                {/* EduSeed's bundled iframe expects a pending write. Its workbench owns confirmation. */}
                {selectedRow.name !== EDUSEED_PACKAGE && <PluginIframeHost
                  key={JSON.stringify([selectedRow.name, selectedRow.enabled, selectedRow.updated_at, selectedRow.manifest?.version, accountGeneration.current])}
                  pkg={selectedRow} t={t} accountGeneration={accountGeneration} />}
              </>
            )}
          </aside>
        </div>
      )}

      {confirmRemove && (
        <div ref={removeOverlay} className="plugin-confirm">
          <div ref={removeDialog} className="plugin-confirm-panel" role="alertdialog" aria-modal="true"
            aria-labelledby="plugin-remove-title" aria-describedby="plugin-remove-desc" tabIndex={-1}>
            <h3 id="plugin-remove-title">{t('plugins.remove_title', '移除插件')}</h3>
            <p id="plugin-remove-desc">{t('plugins.remove_desc', '确定移除 {name}？其技能将不再可用。', { name: confirmRemove.display_name || confirmRemove.name })}</p>
            <div className="plugin-confirm-actions">
              <button type="button" className="text-button" data-plugin-remove-cancel disabled={Boolean(busy)} onClick={() => setConfirmRemove(null)}>
                {t('plugins.cancel', '取消')}
              </button>
              <button type="button" className="primary-button danger-button" data-plugin-remove-confirm
                disabled={Boolean(busy)} onClick={() => void runAction(confirmRemove, 'remove')}>
                {busy === `${confirmRemove.name}:remove` ? t('plugins.busy', '处理中…') : t('plugins.remove', '移除')}
              </button>
            </div>
          </div>
        </div>
      )}
      {installOpen && (
        <div ref={installOverlay} className="plugin-confirm">
          <div ref={installDialog} className="plugin-confirm-panel plugin-install-panel" role="dialog"
            aria-modal="true" aria-labelledby="plugin-install-title" aria-describedby="plugin-install-desc" tabIndex={-1}>
            <h3 id="plugin-install-title">{t('plugins.install_title', '安装插件')}</h3>
            <p id="plugin-install-desc">{t('plugins.install_desc', '确认后在后台执行 cogseed-pkg install；不会安装 npm/pip 依赖。')}</p>
            <div className="plugin-install-field">
              <label htmlFor="plugin-install-source">{t('plugins.install_source', '来源（本地目录或 Git URL）')}</label>
              <div className="plugin-install-source-row">
                <input id="plugin-install-source" data-plugin-install-source value={installSource}
                  onChange={(event) => setInstallSource(event.target.value)}
                  placeholder={t('plugins.install_source', '本地目录或 http(s) Git URL')}
                  disabled={Boolean(busy)} autoComplete="off" />
                <button type="button" className="text-button" data-plugin-install-pick
                  onClick={() => void pickDirectory()} disabled={Boolean(busy) || picking}>
                  {picking ? t('plugins.busy', '处理中…') : t('plugins.install_pick_dir', '选择本地目录…')}
                </button>
              </div>
              <p className="plugin-install-hint">{t('plugins.install_source_hint_candidate', '本地目录需已存在；Git URL 仅支持 http(s)，不会在此探测远端。')}</p>
            </div>
            <div className="plugin-install-field">
              <label htmlFor="plugin-install-name">{t('plugins.install_name', '插件名（英文/数字/._-）')}</label>
              <input id="plugin-install-name" data-plugin-install-name value={installName}
                onChange={(event) => setInstallName(event.target.value)}
                placeholder="my-plugin" disabled={Boolean(busy)} autoComplete="off" />
              <p className="plugin-install-hint">{t('plugins.install_name_hint_candidate', '必填；仅允许英文、数字、点、下划线和连字符，安装后不可更改。')}</p>
            </div>
            <div className="plugin-install-preview" data-plugin-install-preview>
              <strong>{t('plugins.install_preview', '即将安装')}</strong>
              <dl>
                <dt>{t('plugins.install_source', '来源')}</dt><dd>{installSource.trim() || '—'}</dd>
                <dt>{t('plugins.install_name', '包名')}</dt><dd>{installName.trim() || '—'}</dd>
              </dl>
            </div>
            {pickingError && <p className="plugin-install-error" role="alert">{pickingError}</p>}
            {installError && <p className="plugin-install-error" role="alert">{installError}</p>}
            <div className="plugin-confirm-actions">
              <button type="button" className="text-button" data-plugin-install-cancel
                disabled={Boolean(busy)} onClick={closeInstall}>
                {t('plugins.cancel', '取消')}
              </button>
              <button type="button" className="primary-button" data-plugin-install-confirm
                disabled={Boolean(busy) || picking} onClick={() => void submitInstall()}>
                {busy?.startsWith('install:') ? t('plugins.busy', '处理中…') : t('plugins.install_confirm', '确认安装')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

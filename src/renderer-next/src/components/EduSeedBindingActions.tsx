import { useCallback, useEffect, useRef, useState } from 'react';
import { EDUSEED_PACKAGE, type EduSeedStatus } from '../../../shared/eduseed-bot-contract';
import { createEducationBot, loadEduSeedBot } from '../api/eduseedBot';
import { disconnectPluginAuth } from '../api/pluginUi';
import type { useI18n } from '../i18n';
import { botCreationError, openBotCreationForm } from './BotCreator';
import { SharedButton } from './SharedFormControls';

type T = ReturnType<typeof useI18n>['t'];

export function EduSeedBindingActions({ t, onOpen, generation }: {
  t: T; onOpen?: (id: string) => void; generation: { current: number };
}) {
  const [status, setStatus] = useState<EduSeedStatus>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const creationModal = useRef<ReturnType<typeof openBotCreationForm> | null>(null);
  const revision = useRef(0);
  const mounted = useRef(false);
  const reload = useCallback(async () => {
    const request = ++revision.current;
    const account = generation.current;
    try {
      const next = await loadEduSeedBot();
      if (request === revision.current && account === generation.current) setStatus(next);
    } catch (cause) {
      if (request === revision.current && account === generation.current) {
        setStatus(undefined);
        setError((cause as Error).message);
      }
    }
  }, [generation]);

  useEffect(() => {
    mounted.current = true;
    void reload();
    const update = window.cogseed?.onPushEvent?.('packages:eduseed-bot-changed', () => void reload());
    const auth = window.cogseed?.onPushEvent?.('packages:auth-changed', event => {
      if (!event.name || event.name === EDUSEED_PACKAGE) void reload();
    });
    return () => {
      mounted.current = false;
      revision.current++;
      creationModal.current?.close(undefined, 'unmount');
      update?.();
      auth?.();
    };
  }, [reload]);

  function readyToCreate() {
    if (!status?.connectionId || creationModal.current || writing.current) return;
    const { connectionId } = status;
    const replace = status.bot?.state === 'identity_changed';
    const account = generation.current;
    const isCurrent = () => mounted.current && account === generation.current;
    const modal = openBotCreationForm(t, {
      prefix: 'eduseed-bot',
      title: t('eduseed.lifecycle.create', '创建教育 BOT'),
      initialName: status.bot?.state === 'creating' || status.bot?.state === 'unbound' ? status.bot.name : replace
        ? t('eduseed.lifecycle.newIdentityName', '教育 BOT（新课程）') : t('eduseed.bot.title', '教育 BOT'),
      description: replace
        ? t('eduseed.lifecycle.replaceNotice', '课程身份已变化。创建新的教育 BOT，原 BOT 和它的历史会保留。')
        : t('eduseed.lifecycle.createIdentity', '课程身份：{identity} · {role}', {
          identity: status.identity || '', role: status.role ? t(`eduseed.bot.role.${status.role}`) : '',
        }),
      submitMarker: 'data-eduseed-create-confirm',
      onSubmit: async event => {
        if (writing.current || !isCurrent()) return;
        const fields = new FormData(event.currentTarget as HTMLFormElement);
        const name = String(fields.get('name') ?? '').trim();
        if (!name) {
          modal.setFeedback(t('personal_bot.create_name_missing'));
          return;
        }
        writing.current = true;
        modal.setFeedback('');
        modal.setBusy(true);
        try {
          const next = await createEducationBot({
            name, connectionId, replace, description: String(fields.get('description') ?? ''),
            instructions: String(fields.get('instructions') ?? ''),
          });
          if (!isCurrent()) return;
          setStatus(next);
          modal.close(next.bot?.id, 'saved');
          if (next.bot?.state === 'ready') onOpen?.(next.bot.id);
        } catch (cause) {
          if (isCurrent()) modal.setFeedback(botCreationError(t, cause));
        } finally {
          writing.current = false;
          modal.setBusy(false);
        }
      },
    });
    creationModal.current = modal;
    void modal.then(() => { if (creationModal.current === modal) creationModal.current = null; });
  }

  const bot = status?.bot;
  const canCreate = status?.enabled && status.connectionId && bot?.state !== 'ready'
    && bot?.state !== 'deleting' && bot?.state !== 'disconnecting';
  async function retryDisconnect() {
    if (writing.current) return;
    const account = generation.current;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      await disconnectPluginAuth(EDUSEED_PACKAGE);
      if (mounted.current && account === generation.current) await reload();
    } catch (cause) {
      if (mounted.current && account === generation.current) setError((cause as Error).message);
    } finally {
      writing.current = false;
      if (mounted.current && account === generation.current) setBusy(false);
    }
  }
  return <>
    {status?.enabled && !status.connectionId && bot?.state !== 'deleting' && bot?.state !== 'disconnecting'
      && <p className="plugin-install-hint" data-eduseed-before-create>
        {t('eduseed.lifecycle.connectToCreate', '完成课程授权后，可以在这里创建教育助手。')}
      </p>}
    {canCreate && !bot && <p className="plugin-install-hint">
      {t('eduseed.lifecycle.readyToCreate', '课程平台已授权。创建后，教育助手会出现在主页面的助手列表中。')}
    </p>}
    {bot && bot.state !== 'recycled' && <p className="plugin-install-hint">
      {t('eduseed.lifecycle.currentBot', '教育 BOT：{name}', { name: bot.name })}
      {bot.state === 'unbound' && <> · {t('eduseed.lifecycle.unbound', '已退出绑定')}</>}
    </p>}
    {status?.serverRevoked === false && !status.connectionId && <p className="plugin-install-hint" role="status">
      {t('eduseed.lifecycle.revokeUnconfirmed', '本机已退出，平台撤销未确认。')}
    </p>}
    {bot?.state === 'ready' && onOpen && <SharedButton role="primary" label={t('eduseed.lifecycle.open', '打开教育 BOT')}
      attrs={{ 'data-eduseed-open-bot': '' }} onClick={() => onOpen(bot.id)} />}
    {bot?.state === 'disconnecting' && <SharedButton role="secondary" label={t('eduseed.lifecycle.retryDisconnect', '继续退出绑定')}
      disabled={busy} onClick={() => void retryDisconnect()} />}
    {canCreate && <SharedButton role="primary" label={bot?.state === 'creating' || bot?.state === 'unbound'
      ? t('eduseed.lifecycle.continue', '继续绑定教育 BOT') : t('eduseed.lifecycle.create', '创建教育 BOT')}
      attrs={{ 'data-eduseed-create-bot': '' }} onClick={readyToCreate} />}
    {error && <p role="alert">{error}</p>}
  </>;
}

/** The same complete-contract interaction for conversational creation/editing.
 * This grants one reviewed operation, never an always-allow permission. */
import { t } from '../../i18n';
import { createLogger } from '../../logger';
import { cancelInteractionsForTurn, requestInteraction } from '../chat_events/interaction-hub';

const log = createLogger('cognition-confirmation');

/** Cancellation is trusted execution context, never part of a model contract. */
export function assertCognitionManagementActive(host: { signal?: AbortSignal }): void {
  host.signal?.throwIfAborted();
}
export async function confirmCognitionManagement(host: { userId: string; cid?: string; turnId?: string; signal?: AbortSignal },
  detail: string, titleKey = 'cognition.edit.confirm_title'): Promise<string | undefined> {
  const trace = { cid: host.cid, turnId: host.turnId };
  if (!host.cid || !host.turnId || host.signal?.aborted) {
    log.warn('confirmation skipped', { ...trace, signalAborted: Boolean(host.signal?.aborted) });
    return undefined;
  }
  const cancel = () => {
    const closed = cancelInteractionsForTurn(host.turnId!, { uid: host.userId, cid: host.cid! });
    log.info('confirmation aborted', { ...trace, closed });
  };
  host.signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await requestInteraction({ uid: host.userId, cid: host.cid, turnId: host.turnId,
      kind: 'approval', allowAlways: false, prompt: t(titleKey), detail });
    const accepted = !host.signal?.aborted && result.reason === 'answered' && result.decision === 'allow';
    log.info('confirmation completed', {
      ...trace, interactionId: result.interactionId, reason: result.reason, decision: result.decision,
      signalAborted: Boolean(host.signal?.aborted), accepted,
    });
    return accepted ? result.interactionId : undefined;
  } finally {
    host.signal?.removeEventListener('abort', cancel);
  }
}

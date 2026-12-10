import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildP3394BridgeManifest } from '../../../../src/main/features/p3394_bridge/manifest';
import { P3394HttpChannel } from '../../../../src/main/features/p3394_bridge/http-channel';
import { buildP3394ChannelDescriptor, type P3394ChannelListener } from '../../../../src/main/features/p3394_bridge/channel-adapter';
import type { P3394Envelope } from '../../../../src/main/features/p3394_bridge/envelope';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p3394-app-roundtrip-'));
vi.stubEnv('COGSEED_WORKSPACE_ROOT', path.join(root, 'data'));
vi.stubEnv('COGSEED_VARIANT_BASE_DIR', root);
vi.stubEnv('COGSEED_RUNTIME_VARIANT', 'cogseed');
vi.resetModules();

function agentManifest(id: string) {
  const result = buildP3394BridgeManifest({ agent_id: id, name: id, description_zh: '', description_en: '', workflow: '', category: 'general' } as never);
  if (!result.ok) throw new Error(result.error.message);
  return result.manifest;
}

function transportChannel(onSubscribe: (listener: P3394ChannelListener) => void) {
  return () => {
    return {
      endpoint: 'p3394+fixture://roundtrip', port: 0, token: 'fixture-roundtrip',
      channel: {
        descriptor: buildP3394ChannelDescriptor({
          id: 'fixture-roundtrip', schemes: ['p3394+fixture'], roles: ['dialer'], bindings: ['umf-json'],
          capabilities: { streaming: 'none', artifacts: 'none', durable_tasks: true, cancellation: true, multi_party_sessions: true, identity_proofs: ['bearer-token'] },
        }),
        subscribe(next: P3394ChannelListener) { onSubscribe(next); return () => {}; },
        async close() {},
      },
      connect: async () => {},
    };
  };
}

async function freePort(): Promise<number> {
  const net = await import('node:net');
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function reply(taskId: string, sessionId: string, requestId: string, sender = 'peer-a', id = 'reply-1', idem = 'idem-reply-1'): P3394Envelope {
  return {
    spec_version: 'p3394/1.0', message_id: id, session_id: sessionId, task_id: taskId,
    kind: 'message', performative: 'inform', role: 'responder',
    sender: { agent_id: sender }, recipients: [{ agent_id: 'cogseed' }],
    reply_to: requestId, payload: { parts: [{ type: 'text', text: 'delegation completed' }] },
    idempotency_key: idem,
  };
}

it('runs the original authenticated delegation roundtrip, rejects a wrong peer, and survives bridge restart', async () => {
  let close: (() => Promise<void>) | undefined;
  let closeSecond: (() => Promise<void>) | undefined;
  const peerChannels: P3394HttpChannel[] = [];
  try {
    const users = await import('../../../../src/main/features/users');
    users.activateUser('p3394-roundtrip-fixture');
    const wiring = await import('../../../../src/main/features/p3394_bridge/app-wiring');
    const delegation = await import('../../../../src/main/features/personal_bot_delegation');
    const outbox = await import('../../../../src/main/features/p3394_bridge/outbound-outbox');
    let receive: P3394ChannelListener | undefined;
    const started = await wiring.startP3394AppBridge(transportChannel(listener => { receive = listener; }), false);
    close = started?.handle.close;
    expect(started).not.toBeNull();
    if (!started) throw new Error('app bridge did not start');
    const peerPort = await freePort();
    const peerToken = 'fixture-peer-token';
    const peerChannel = new P3394HttpChannel('roundtrip-peer', { listen: { host: '127.0.0.1', port: peerPort }, authToken: peerToken });
    peerChannel.setLocalManifest(agentManifest('peer-a'));
    const peerReceived: P3394Envelope[] = [];
    peerChannel.subscribe(envelope => { peerReceived.push(envelope); });
    await peerChannel.listen();
    peerChannels.push(peerChannel);
    const peerEndpoint = `http://127.0.0.1:${peerPort}`;
    started.handle.registry.register({ identity: { agent_id: 'peer-a', display_name: 'Peer A' }, manifest: agentManifest('peer-a'), endpoints: [peerEndpoint], dial_token: peerToken, locality: 'in_process' });
    const uid = 'p3394-roundtrip-fixture';
    const association = {
      conversationId: 'gconv-roundtrip-fixture', ownerAgentId: 'cogseed-agent',
      protocolSessionId: 'ses-roundtrip-fixture', protocolMessageId: 'req-roundtrip-fixture', protocolSenderId: 'cogseed',
    };
    const bound = await delegation.bindDelegation(uid, {
      parentTaskId: 'task-roundtrip-fixture', peerId: 'peer-a', protocolTaskId: 'proto-roundtrip-fixture', association,
    });
    expect(bound.ok).toBe(true);
    const wrong = reply('proto-roundtrip-fixture', association.protocolSessionId, association.protocolMessageId, 'peer-b', 'reply-wrong', 'idem-wrong');
    expect(await receive!(wrong, { kind: 'local-bearer' })).toMatchObject({ ok: false, error: { message: 'p3394_delegation_peer_mismatch' } });
    expect(started.handle.registry.list().some(peer => peer.identity.agent_id === 'peer-b')).toBe(false);
    expect((await delegation.readDelegationByParent(uid, 'task-roundtrip-fixture'))?.state).toBe('pending');

    // The real hub delivers the request over its loopback peer transport and
    // completes the outbox record on the transport receipt. That receipt is not
    // business acceptance: the delegation remains pending until the inbound reply.
    const request: P3394Envelope = {
      spec_version: 'p3394/1.0', message_id: association.protocolMessageId,
      session_id: association.protocolSessionId, task_id: 'proto-roundtrip-fixture',
      kind: 'task', performative: 'request', role: 'requester',
      sender: { agent_id: 'cogseed' }, recipients: [{ agent_id: 'peer-a' }],
      payload: { parts: [{ type: 'text', text: 'Prepare the fixture report' }] }, idempotency_key: 'idem-request',
    };
    const deliveryBinding = { uid, cid: association.conversationId, actorId: association.ownerAgentId, parentTaskId: 'task-roundtrip-fixture' };
    await started.hub.sendOnce('peer-a', request, undefined, { delegationBinding: deliveryBinding, authorize: () => {} });
    expect(peerReceived.some(envelope => envelope.message_id === request.message_id)).toBe(true);
    expect(outbox.outboxListRecords().find(record => record.message_id === request.message_id)).toMatchObject({
      status: 'completed', delegationBinding: deliveryBinding, peer: 'peer-a',
    });
    expect((await delegation.readDelegationByParent(uid, 'task-roundtrip-fixture'))?.state).toBe('pending');

    const answer = reply('proto-roundtrip-fixture', association.protocolSessionId, association.protocolMessageId);
    expect(await receive!(answer, { kind: 'local-bearer' })).toMatchObject({ ok: true });
    const applied = await delegation.readDelegationByParent(uid, 'task-roundtrip-fixture');
    expect(applied).toMatchObject({ state: 'delivered', peerId: 'peer-a', protocolTaskId: 'proto-roundtrip-fixture' });
    expect(applied?.appliedEventIds.filter(id => id === answer.message_id)).toHaveLength(1);

    // A duplicate protocol event is admitted idempotently but advances no state twice.
    expect(await receive!(answer, { kind: 'local-bearer' })).toMatchObject({ ok: true });
    expect((await delegation.readDelegationByParent(uid, 'task-roundtrip-fixture'))?.appliedEventIds.filter(id => id === answer.message_id)).toHaveLength(1);

    const waiting = await delegation.bindDelegation(uid, {
      parentTaskId: 'task-restart-fixture', peerId: 'peer-a', protocolTaskId: 'proto-restart-fixture',
      association: { ...association, protocolSessionId: 'ses-restart-fixture', protocolMessageId: 'req-restart-fixture' },
    });
    expect(waiting.ok).toBe(true);
    await close?.();
    close = undefined;
    receive = undefined;

    const reopened = await wiring.startP3394AppBridge(transportChannel(listener => { receive = listener; }), false);
    closeSecond = reopened?.handle.close;
    expect(reopened?.handle.registry.list().some(peer => peer.identity.agent_id === 'peer-a')).toBe(true);
    expect((await delegation.readDelegationByParent(uid, 'task-restart-fixture'))?.state).toBe('pending');
    const restartedReply = reply('proto-restart-fixture', 'ses-restart-fixture', 'req-restart-fixture', 'peer-a', 'reply-restart', 'idem-restart');
    expect(await receive!(restartedReply, { kind: 'local-bearer' })).toMatchObject({ ok: true });
    expect((await delegation.readDelegationByParent(uid, 'task-restart-fixture'))?.state).toBe('delivered');
  } finally {
    await close?.();
    await closeSecond?.();
    for (const channel of peerChannels) await channel.close();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

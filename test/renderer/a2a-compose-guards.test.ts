import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * Compose guards exist because both mistakes are silent: a dropped attachment or a
 * message addressed to two recipients would look like a normal send. The cases pin
 * that a plain local message is untouched, and that only an A2A send can be blocked.
 */
const source = readFileSync(resolve(__dirname, '../../src/renderer/modules/a2a-compose-guards.js'), 'utf8');
const conversationSource = readFileSync(resolve(__dirname, '../../src/renderer/modules/conversation.js'), 'utf8');

function extractFunction(name: string): string {
  const marker = `function ${name}`;
  let start = conversationSource.indexOf(marker);
  if (start < 0) throw new Error(`missing function: ${name}`);
  if (conversationSource.slice(Math.max(0, start - 6), start) === 'async ') start -= 6;
  const paramsStart = conversationSource.indexOf('(', start);
  let parenDepth = 0;
  let bodyStart = -1;
  for (let i = paramsStart; i < conversationSource.length; i += 1) {
    if (conversationSource[i] === '(') parenDepth += 1;
    else if (conversationSource[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        bodyStart = conversationSource.indexOf('{', i);
        break;
      }
    }
  }
  if (bodyStart < 0) throw new Error(`missing body: ${name}`);
  let depth = 0;
  for (let i = bodyStart; i < conversationSource.length; i += 1) {
    if (conversationSource[i] === '{') depth += 1;
    else if (conversationSource[i] === '}') {
      depth -= 1;
      if (depth === 0) return conversationSource.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function: ${name}`);
}

function load() {
  const sandbox: Record<string, any> = { console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'a2a-compose-guards.js' });
  return sandbox.window.a2aComposeGuards;
}

function loadSendHarness(
  sendResults: Array<Record<string, any>>,
  options: {
    conversation?: Record<string, any> | null;
    mentionIds?: string[];
    mentionTokens?: Array<{ start: number; end: number }>;
    prepare?: (payload: Record<string, any>, call: number) => any;
    t?: (key: string, fallback?: string) => string;
  } = {},
) {
  const prepareRequests: Array<Record<string, any>> = [];
  const sendRequests: Array<Record<string, any>> = [];
  const alerts: string[] = [];
  const warnings: any[][] = [];
  let prepareSequence = 0;
  const input = { value: 'hello' };
  const sandbox: Record<string, any> = {
    console,
    DRAFT_CID: '__draft__',
    _convLog: { warn(...args: any[]) { warnings.push(args); } },
    _conversationById: () => options.conversation || null,
    getChatRecipient: () => ({ kind: 'agent', id: 'cs_bob' }),
    _chatAttachList: () => [],
    document: { getElementById: () => input },
    t: options.t || ((key: string, fallback?: string) => fallback || key),
    uiAlert: async (message: string) => { alerts.push(message); },
    uiToast: () => {},
    autoGrow: () => {},
    _clearDraft: () => {},
    _clearQuotes: () => {},
    loadConversations: async () => {},
    setView: () => {},
  };
  sandbox.window = sandbox;
  sandbox.getComposerContactCandidates = () => [{ user_id: 'cs_bob', name: 'Bob' }];
  sandbox.composerMembers = {
    mentionIdsForTarget: () => options.mentionIds || [],
    mentionTokensForTarget: () => options.mentionTokens || [],
    resetDraftTracking: () => {},
  };
  sandbox.cogseed = {
    async invoke(channel: string, payload: Record<string, any>) {
      if (channel === 'a2a.conversation.prepare') {
        prepareRequests.push(payload);
        prepareSequence += 1;
        if (options.prepare) return options.prepare(payload, prepareSequence);
        return { prepared: true, requestId: `req-${prepareSequence}` };
      }
      if (channel === 'a2a.question.send') {
        sendRequests.push(payload);
        return sendResults.shift();
      }
      throw new Error(`unexpected channel: ${channel}`);
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'a2a-compose-guards.js' });
  const cacheDeclaration = conversationSource.includes('const _a2aPreparedNewByComposer')
    ? 'const _a2aPreparedNewByComposer = new Map();'
    : '';
  const cacheFunctions = ['_a2aPreparedRequestId', '_clearA2APreparedRequest']
    .filter((name) => conversationSource.includes(`function ${name}`))
    .map(extractFunction);
  vm.runInContext([
    cacheDeclaration,
    ...cacheFunctions,
    extractFunction('_contactMentionFromText'),
    extractFunction('_tryA2AContactSend'),
    'this.tryA2ASend = _tryA2AContactSend;',
  ].join('\n'), sandbox, { filename: 'conversation-a2a-send.js' });
  return { tryA2ASend: sandbox.tryA2ASend, prepareRequests, sendRequests, alerts, warnings };
}

describe('a2a compose guards › FR-19 attachments', () => {
  it('blocks a contact mention that carries an attachment', () => {
    const guards = load();
    const result = guards.checkCompose({ contactMentions: 1, attachments: 1 });
    expect(result).toMatchObject({ blocked: true, reason: 'attachments' });
  });

  it('leaves a local message with an attachment alone', () => {
    const guards = load();
    expect(guards.checkCompose({ contactMentions: 0, attachments: 3 })).toEqual({ blocked: false });
  });
});

describe('a2a compose guards › FR-20 mixed recipients', () => {
  it('blocks a contact and a local agent in the same message', () => {
    const guards = load();
    expect(guards.checkCompose({ contactMentions: 1, agentMentions: 1 }))
      .toMatchObject({ blocked: true, reason: 'mixed_recipients' });
  });

  it('allows agents-only and contacts-only messages', () => {
    const guards = load();
    expect(guards.checkCompose({ contactMentions: 0, agentMentions: 2 })).toEqual({ blocked: false });
    expect(guards.checkCompose({ contactMentions: 2, agentMentions: 0 })).toEqual({ blocked: false });
  });
});

describe('a2a compose guards › localized message', () => {
  it('uses the translated text when i18n is available', () => {
    const guards = load();
    const t = (key: string) => (key === 'composer.a2a.blocked_attachments' ? '附件不支持' : key);
    expect(guards.checkComposeLocalized({ contactMentions: 1, attachments: 1 }, t).message).toBe('附件不支持');
  });

  it('falls back to the built-in wording when i18n is missing', () => {
    const guards = load();
    expect(guards.checkComposeLocalized({ contactMentions: 1, attachments: 1 }, null).message)
      .toContain('附件');
  });

describe('a2a compose guards › mention ids', () => {
  it('counts only the mentioned ids that are contacts', () => {
    const guards = load();
    expect(guards.countContactMentions(['cs_bob', 'cli-codex', 'cs_alice'], ['cs_bob', 'cs_alice'])).toBe(2);
    expect(guards.countContactMentions(['cli-codex'], ['cs_bob'])).toBe(0);
    expect(guards.countContactMentions(null, ['cs_bob'])).toBe(0);
  });

  it('derives the mixed-recipient block from those counts', () => {
    const guards = load();
    const mentioned = ['cs_bob', 'cli-codex'];
    const contactIds = ['cs_bob'];
    const contacts = guards.countContactMentions(mentioned, contactIds);
    const agents = mentioned.filter((id) => !contactIds.includes(id)).length;
    expect(guards.checkCompose({ contactMentions: contacts, agentMentions: agents }))
      .toMatchObject({ blocked: true, reason: 'mixed_recipients' });
  });
});
});

describe('a2a compose guards › question route', () => {
  it('routes a send inside an a2a thread as continue', () => {
    const guards = load();
    expect(guards.questionRoute({
      contactUserId: 'cs_bob', threadConversationId: 'a2a-live', requestId: '',
    })).toEqual({
      contactUserId: 'cs_bob', mode: 'continue', conversationId: 'a2a-live',
    });
  });

  it('routes a contact mention outside an a2a thread as new', () => {
    const guards = load();
    expect(guards.questionRoute({
      contactUserId: 'cs_bob', threadConversationId: '', requestId: 'req-main-1',
    })).toEqual({
      contactUserId: 'cs_bob', mode: 'new', requestId: 'req-main-1',
    });
  });

  it('reuses a prepared request for a failed same-draft retry and clears it after success', async () => {
    const harness = loadSendHarness([
      { sent: false, error: 'delivery_failed' },
      { sent: true, conversationId: 'a2a-new-1' },
      { sent: false, error: 'delivery_failed' },
    ]);

    await harness.tryA2ASend('new-chat', '__draft__', 'hello');
    await harness.tryA2ASend('new-chat', '__draft__', 'hello');

    expect(harness.prepareRequests).toHaveLength(1);
    expect(harness.sendRequests.slice(0, 2)).toEqual([
      { contactUserId: 'cs_bob', mode: 'new', requestId: 'req-1', text: 'hello' },
      { contactUserId: 'cs_bob', mode: 'new', requestId: 'req-1', text: 'hello' },
    ]);

    await harness.tryA2ASend('new-chat', '__draft__', 'hello');

    expect(harness.prepareRequests).toHaveLength(2);
    expect(harness.sendRequests[2]).toEqual({
      contactUserId: 'cs_bob', mode: 'new', requestId: 'req-2', text: 'hello',
    });
  });

  it('continues the current a2a thread when the same contact is mentioned', async () => {
    const harness = loadSendHarness(
      [{ sent: false, error: 'delivery_failed' }],
      {
        conversation: { a2a: { state: 'active', peer_user_id: 'cs_bob' } },
        mentionIds: ['cs_bob'],
        mentionTokens: [{ start: 0, end: 4 }],
      },
    );

    await harness.tryA2ASend('conversation', 'a2a-live', '@Bob hello');

    expect(harness.prepareRequests).toHaveLength(0);
    expect(harness.sendRequests).toEqual([{
      contactUserId: 'cs_bob', mode: 'continue', conversationId: 'a2a-live', text: 'hello',
    }]);
  });

  it('still blocks a local-agent mention inside an a2a thread', async () => {
    const harness = loadSendHarness(
      [{ sent: true, conversationId: 'a2a-live' }],
      {
        conversation: { a2a: { state: 'active', peer_user_id: 'cs_bob' } },
        mentionIds: ['cs_bob', 'cli-local'],
      },
    );

    await harness.tryA2ASend('conversation', 'a2a-live', 'hello');

    expect(harness.prepareRequests).toHaveLength(0);
    expect(harness.sendRequests).toHaveLength(0);
  });

  it('handles a rejected prepare and allows the next attempt to prepare again', async () => {
    const harness = loadSendHarness(
      [{ sent: false, error: 'delivery_failed' }],
      {
        prepare: (_payload, call) => {
          if (call === 1) throw new Error('private transport detail');
          return { prepared: true, requestId: 'req-retry' };
        },
        t: (key, fallback) => (key === 'composer.a2a.send_failed' ? 'Localized send failure' : (fallback || key)),
      },
    );

    await expect(harness.tryA2ASend('new-chat', '__draft__', 'hello'))
      .resolves.toEqual({ handled: true });
    expect(harness.sendRequests).toHaveLength(0);
    expect(harness.alerts).toEqual(['Localized send failure']);
    expect(harness.warnings).toEqual([['a2a conversation prepare failed']]);

    await harness.tryA2ASend('new-chat', '__draft__', 'hello');

    expect(harness.prepareRequests).toHaveLength(2);
    expect(harness.sendRequests).toEqual([{
      contactUserId: 'cs_bob', mode: 'new', requestId: 'req-retry', text: 'hello',
    }]);
  });

  it('coalesces simultaneous identical prepare attempts', async () => {
    let resolvePrepare: (value: Record<string, any>) => void = () => {};
    const pendingPrepare = new Promise<Record<string, any>>((resolve) => { resolvePrepare = resolve; });
    const harness = loadSendHarness(
      [
        { sent: false, error: 'delivery_failed' },
        { sent: false, error: 'delivery_failed' },
      ],
      { prepare: () => pendingPrepare },
    );

    const first = harness.tryA2ASend('new-chat', '__draft__', 'hello');
    const second = harness.tryA2ASend('new-chat', '__draft__', 'hello');
    await Promise.resolve();

    expect(harness.prepareRequests).toHaveLength(1);
    resolvePrepare({ prepared: true, requestId: 'req-shared' });
    await Promise.all([first, second]);
    expect(harness.sendRequests).toEqual([
      { contactUserId: 'cs_bob', mode: 'new', requestId: 'req-shared', text: 'hello' },
      { contactUserId: 'cs_bob', mode: 'new', requestId: 'req-shared', text: 'hello' },
    ]);
  });

  it('prepares simultaneous attempts with different text independently', async () => {
    const harness = loadSendHarness([
      { sent: false, error: 'delivery_failed' },
      { sent: false, error: 'delivery_failed' },
    ]);

    await Promise.all([
      harness.tryA2ASend('new-chat', '__draft__', 'first question'),
      harness.tryA2ASend('new-chat', '__draft__', 'second question'),
    ]);

    expect(harness.prepareRequests).toHaveLength(2);
    expect(harness.sendRequests.map((request) => request.requestId).sort()).toEqual(['req-1', 'req-2']);
  });

  it('retains prepared ids for alternating failed identities on the same composer', async () => {
    const harness = loadSendHarness([
      { sent: false, error: 'delivery_failed' },
      { sent: false, error: 'delivery_failed' },
      { sent: false, error: 'delivery_failed' },
      { sent: false, error: 'delivery_failed' },
    ]);

    await harness.tryA2ASend('new-chat', '__draft__', 'first question');
    await harness.tryA2ASend('new-chat', '__draft__', 'second question');
    await harness.tryA2ASend('new-chat', '__draft__', 'first question');
    await harness.tryA2ASend('new-chat', '__draft__', 'second question');

    expect(harness.prepareRequests).toHaveLength(2);
    expect(harness.sendRequests.map((request) => request.requestId))
      .toEqual(['req-1', 'req-2', 'req-1', 'req-2']);
  });

  it('clears only the successful prepared identity', async () => {
    const harness = loadSendHarness([
      { sent: false, error: 'delivery_failed' },
      { sent: false, error: 'delivery_failed' },
      { sent: true, conversationId: 'a2a-first' },
      { sent: false, error: 'delivery_failed' },
      { sent: false, error: 'delivery_failed' },
    ]);

    await harness.tryA2ASend('new-chat', '__draft__', 'first question');
    await harness.tryA2ASend('new-chat', '__draft__', 'second question');
    await harness.tryA2ASend('new-chat', '__draft__', 'first question');
    await harness.tryA2ASend('new-chat', '__draft__', 'second question');
    await harness.tryA2ASend('new-chat', '__draft__', 'first question');

    expect(harness.prepareRequests).toHaveLength(3);
    expect(harness.sendRequests.map((request) => request.requestId))
      .toEqual(['req-1', 'req-2', 'req-1', 'req-2', 'req-3']);
  });

  it('rejects malformed prepared request ids and allows a clean retry', async () => {
    for (const malformed of ['   ', 42, { id: 'req-object' }]) {
      const harness = loadSendHarness(
        [{ sent: false, error: 'delivery_failed' }],
        {
          prepare: (_payload, call) => ({
            prepared: true,
            requestId: call === 1 ? malformed : '  req-valid  ',
          }),
          t: (key, fallback) => (key === 'composer.a2a.send_failed' ? 'Localized send failure' : (fallback || key)),
        },
      );

      await expect(harness.tryA2ASend('new-chat', '__draft__', 'hello'))
        .resolves.toEqual({ handled: true });
      expect(harness.sendRequests).toHaveLength(0);
      expect(harness.alerts).toEqual(['Localized send failure']);

      await harness.tryA2ASend('new-chat', '__draft__', 'hello');

      expect(harness.prepareRequests).toHaveLength(2);
      expect(harness.sendRequests[0]).toEqual({
        contactUserId: 'cs_bob', mode: 'new', requestId: 'req-valid', text: 'hello',
      });
    }
  });
});

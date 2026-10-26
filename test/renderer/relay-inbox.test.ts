import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * The relay strip is where the reception decision becomes visible (AC-04/05):
 * a first question asks the receiver, an already-accepted exchange shows that the
 * assistant is answering and offers no second reply path, and a sender who is not a
 * contact gets no entry at all. Everything is driven through the IPC boundary, so a
 * fake bridge is enough to pin the UI contract without a real window.
 */
const source = readFileSync(resolve(__dirname, '../../src/renderer/modules/relay-inbox.js'), 'utf8');
// 真实页面里 marks 先于收件箱加载（index.html 顺序），这里照搬。
const marksSource = readFileSync(resolve(__dirname, '../../src/renderer/modules/a2a-message-marks.js'), 'utf8');

interface Harness {
  stripHtml: () => string;
  stripHidden: () => boolean;
  calls: Array<{ channel: string; payload: any }>;
  push: (event: unknown) => Promise<void>;
  switchView: (view: string, cid?: string) => void;
  clickRow: (messageId: string) => void;
}

function createHarness(): Harness {
  const calls: Array<{ channel: string; payload: any }> = [];
  const pageEvents = new Map<string, (event: any) => void>();
  const pushEvents = new Map<string, (event: unknown) => void>();
  const rowClicks = new Map<string, () => void>();
  let stripHtml = '';
  let stripHidden = true;
  const strip = {
    set innerHTML(value: string) { stripHtml = value; rowClicks.clear(); },
    get innerHTML() { return stripHtml; },
    set hidden(value: boolean) { stripHidden = value; },
    get hidden() { return stripHidden; },
    querySelectorAll: (selector: string) => {
      if (selector !== '[data-relay-cid][role="link"]') return [];
      return Array.from(stripHtml.matchAll(/<div\b[^>]*data-relay-message="([^"]*)"[^>]*data-relay-cid="([^"]*)"[^>]*role="link"[^>]*>/g), (match) => ({
        getAttribute: (name: string) => ({ 'data-relay-message': match[1], 'data-relay-cid': match[2] } as Record<string, string>)[name],
        addEventListener: (name: string, handler: () => void) => {
          if (name === 'click') rowClicks.set(match[1], handler);
        },
      }));
    },
  };
  const sandbox: Record<string, any> = {
    console: { warn: () => {} },
    setTimeout,
    clearTimeout,
    document: {
      getElementById: (id: string) => (id === 'a2a-relay-strip' ? strip : null),
    },
    addEventListener: (name: string, handler: (event: any) => void) => { pageEvents.set(name, handler); },
    setView: (view: string, cid: string) => { pageEvents.get('cogseed:view-changed')!({ detail: { view, cid } }); },
    // 前缀让断言落在 i18n key 上，而不是某一种语言的具体文案。
    t: (key: string) => `T:${key}`,
    uiIconHtml: (name: string) => `<i data-icon="${name}"></i>`,
    uiButton: (o: any) => `<button ${Object.entries(o.attrs || {}).map(([k, v]) => `${k}="${v}"`).join(' ')}>${o.label}</button>`,
    uiStatusPill: (o: any) => `<pill data-tone="${o.tone}">${o.label}</pill>`,
    cogseed: {
      invoke: async (channel: string, payload: any) => {
        calls.push({ channel, payload });
        return { ok: true };
      },
      onPushEvent: (channel: string, handler: (event: unknown) => void) => {
        pushEvents.set(channel, handler);
        return () => { pushEvents.delete(channel); };
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(marksSource, sandbox, { filename: 'a2a-message-marks.js' });
  vm.runInContext(source, sandbox, { filename: 'relay-inbox.js' });
  const api = sandbox.window.a2aRelayInbox;
  api.start();
  return {
    stripHtml: () => stripHtml,
    stripHidden: () => stripHidden,
    calls,
    // 推送是同步的（渲染即刻完成）；包成 Promise 让测试读起来像异步入口。
    push: async (event: unknown) => { pushEvents.get('a2a:relay')!(event); },
    switchView: (view, cid) => { pageEvents.get('cogseed:view-changed')!({ detail: { view, cid } }); },
    clickRow: (messageId) => { rowClicks.get(messageId)!(); },
  };
}

const questionMessage = {
  messageId: 'amsg-1',
  fromAccount: 'cs_alice',
  fromName: 'Alice',
  conversationId: 'a2a-0123456789abcdef0123',
  kind: 'question',
  text: '报价能给八折吗？',
  createdAt: '2026-10-22T10:00:00.000Z',
};

const answerMessage = {
  messageId: 'amsg-2',
  fromAccount: 'cs_alice',
  fromName: 'Alice',
  conversationId: 'a2a-0123456789abcdef0123',
  kind: 'answer',
  text: '最多九折',
  createdAt: '2026-10-22T10:01:00.000Z',
};

describe('a2a relay inbox › reception decision on screen', () => {
  it('submits only conversation identity and receiver selections for confirmation', () => {
    const start = source.indexOf("bridge.invoke('a2a.reception.confirm'");
    const end = source.indexOf('if (!result || result.confirmed === false)', start);
    const confirmation = source.slice(start, end);
    expect(confirmation).toContain('conversationId: message.conversationId');
    expect(confirmation).toContain('assistantAgentId');
    expect(confirmation).not.toContain('messageId:');
    expect(confirmation).not.toContain('fromAccount:');
    expect(confirmation).not.toContain('fromName:');
    expect(confirmation).not.toContain('text:');
  });

  it('asks the receiver before anything is answered', async () => {
    const harness = createHarness();
    await harness.push({ type: 'question', message: questionMessage, conversationId: questionMessage.conversationId, awaitingConfirmation: true });

    const html = harness.stripHtml();
    expect(html).toContain('a2a.reception.confirm');
    expect(html).toContain('a2a.reception.awaiting');
    expect(html).toContain('a2a.reception.decline');
    expect(html).toContain('a2a.visible_to_peer');
    expect(harness.stripHidden()).toBe(false);
  });

  it('says the assistant is answering and offers no second reply path', async () => {
    const harness = createHarness();
    await harness.push({ type: 'question', message: questionMessage, conversationId: questionMessage.conversationId, awaitingConfirmation: false });

    const html = harness.stripHtml();
    expect(html).toContain('a2a.reception.answering');
    expect(html).not.toContain('data-relay-reply');
    expect(html).not.toContain('data-relay-confirm');
  });

  it('hides a question from someone who is not a contact', async () => {
    const harness = createHarness();
    await harness.push({ type: 'ignored', message: questionMessage, reason: 'not_contact' });

    expect(harness.stripHtml()).toBe('');
    expect(harness.stripHidden()).toBe(true);
  });

  it('prefills the reception scope from the contact and reports the answer', async () => {
    const harness = createHarness();
    await harness.push({
      type: 'question', message: questionMessage, conversationId: questionMessage.conversationId,
      awaitingConfirmation: true, defaultWorkspace: '/tmp/scope',
    });
    await harness.push({ type: 'reception-result', messageId: 'amsg-1', conversationId: questionMessage.conversationId, status: 'answered' });

    expect(harness.stripHtml()).toContain('a2a.reception.answered');
    expect(harness.stripHtml()).not.toContain('data-relay-confirm');
  });
});

describe('a2a relay inbox › peer marks', () => {
  it('marks a reply from the peer as cross-side and never as local', async () => {
    const harness = createHarness();
    await harness.push({ type: 'message', message: answerMessage });

    const html = harness.stripHtml();
    expect(html).toContain('a2a.source_assistant');
    expect(html).toContain('a2a.visible_to_peer');
    // 回答不需要接待决定：收件箱不会为它打开任何确认入口。
    expect(html).not.toContain('data-relay-confirm');
  });
});

describe('a2a relay inbox › read state across page events', () => {
  it.each(['answered', 'failed'])('consumes a question completed as %s while its conversation stays open', async (status) => {
    const harness = createHarness();
    harness.switchView('conversation', questionMessage.conversationId);
    await harness.push({ type: 'question', message: questionMessage, awaitingConfirmation: false });
    expect(harness.stripHidden()).toBe(true);

    await harness.push({ type: 'reception-result', messageId: questionMessage.messageId, status });
    expect(harness.stripHidden()).toBe(true);
    harness.switchView('contacts');

    expect(harness.stripHtml()).toBe('');
    expect(harness.stripHidden()).toBe(true);
  });

  it('consumes a peer answer received while its conversation stays open', async () => {
    const harness = createHarness();
    harness.switchView('conversation', answerMessage.conversationId);
    await harness.push({ type: 'message', message: answerMessage });
    expect(harness.stripHidden()).toBe(true);
    harness.switchView('contacts');

    expect(harness.stripHtml()).toBe('');
    expect(harness.stripHidden()).toBe(true);
  });

  it('keeps the waiting question and confirmation actions across views', async () => {
    const harness = createHarness();
    await harness.push({ type: 'question', message: questionMessage, awaitingConfirmation: true });

    for (const view of ['conversation', 'contacts', 'conversation', 'contacts']) {
      harness.switchView(view, view === 'conversation' ? questionMessage.conversationId : undefined);
      expect(harness.stripHidden()).toBe(false);
      expect(harness.stripHtml()).toContain(questionMessage.text);
      expect(harness.stripHtml()).toContain('data-relay-confirm="amsg-1"');
      expect(harness.stripHtml()).toContain('data-relay-skip="amsg-1"');
      expect(harness.stripHtml()).toContain('data-relay-state="waiting"');
    }
  });

  it('preserves unread rows belonging to other conversations when settling the open one', async () => {
    const harness = createHarness();
    const otherCid = 'a2a-abcdef0123456789abcd';
    await harness.push({ type: 'message', message: { ...answerMessage, conversationId: otherCid } });
    await harness.push({
      type: 'question', message: { ...questionMessage, messageId: 'other-question', conversationId: otherCid },
      awaitingConfirmation: false,
    });
    harness.switchView('conversation', questionMessage.conversationId);
    await harness.push({ type: 'question', message: questionMessage, awaitingConfirmation: false });
    await harness.push({ type: 'reception-result', messageId: questionMessage.messageId, status: 'answered' });
    harness.switchView('contacts');

    expect(harness.stripHidden()).toBe(false);
    expect(harness.stripHtml()).toContain('data-relay-message="amsg-2"');
    expect(harness.stripHtml()).toContain('data-relay-message="other-question"');
    expect(harness.stripHtml()).toContain('data-relay-state="answered"');
    expect(harness.stripHtml()).toContain('data-relay-state="answering"');
    expect(harness.stripHtml()).not.toContain('data-relay-message="amsg-1"');
    expect(harness.stripHtml().match(/data-relay-message=/g)).toHaveLength(2);
  });

  it('retains an answering question through a visit so a later completion can still update it', async () => {
    const harness = createHarness();
    await harness.push({ type: 'question', message: questionMessage, awaitingConfirmation: false });
    harness.switchView('conversation', questionMessage.conversationId);
    expect(harness.stripHidden()).toBe(true);
    harness.switchView('contacts');
    expect(harness.stripHtml()).toContain('data-relay-state="answering"');

    await harness.push({ type: 'reception-result', messageId: questionMessage.messageId, status: 'answered' });
    expect(harness.stripHidden()).toBe(false);
    expect(harness.stripHtml()).toContain('data-relay-message="amsg-1"');
    expect(harness.stripHtml()).toContain(questionMessage.text);
    expect(harness.stripHtml()).toContain('data-relay-state="answered"');
  });

  it('consumes an unread terminal row when its conversation is opened', async () => {
    const harness = createHarness();
    await harness.push({ type: 'message', message: answerMessage });
    expect(harness.stripHidden()).toBe(false);
    harness.switchView('conversation', answerMessage.conversationId);
    expect(harness.stripHidden()).toBe(true);
    harness.switchView('contacts');

    expect(harness.stripHtml()).toBe('');
    expect(harness.stripHidden()).toBe(true);
  });

  it('retains completion context when clicking an answering row to open its conversation', async () => {
    const harness = createHarness();
    await harness.push({ type: 'question', message: questionMessage, awaitingConfirmation: false });
    harness.clickRow(questionMessage.messageId);
    expect(harness.stripHidden()).toBe(true);
    harness.switchView('contacts');
    await harness.push({ type: 'reception-result', messageId: questionMessage.messageId, status: 'answered' });

    expect(harness.stripHtml()).toContain('data-relay-message="amsg-1"');
    expect(harness.stripHtml()).toContain('data-relay-state="answered"');
    expect(harness.stripHtml()).toContain(questionMessage.text);
  });
});

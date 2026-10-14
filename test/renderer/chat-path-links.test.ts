import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';

const SOURCE = fs.readFileSync(path.join(__dirname, '../../src/renderer/modules/chat-path-links.js'), 'utf8');

class FakeClassList {
  readonly items = new Set<string>();
  add(...names: string[]) { for (const n of names) this.items.add(n); }
  contains(name: string) { return this.items.has(name); }
}

// Minimal element: enough for decorate (querySelectorAll / closest) and
// activation (dataset / attributes). `ancestors` stands in for the DOM chain.
class FakeCode {
  dataset: Record<string, string> = {};
  classList = new FakeClassList();
  attrs: Record<string, string> = {};
  constructor(public textContent: string, private ancestors: string[] = [], private cid = '') {}
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  closest(selector: string) {
    if (selector === '[data-cid]') return this.cid ? { dataset: { cid: this.cid } } : null;
    const wanted = selector.split(',').map((s) => s.trim());
    return this.ancestors.some((a) => wanted.includes(a)) ? {} : null;
  }
}

function load(overrides: Record<string, any> = {}) {
  const context: any = {
    console,
    t: (key: string) => ({ 'chat.produced_open': 'Open file' }[key] || key),
    window: {},
    ...overrides,
  };
  context.window = { ...context.window, cogseed: overrides.cogseed };
  vm.createContext(context);
  vm.runInContext(SOURCE, context);
  return context;
}

describe('looksLikeFilePathHint', () => {
  const ctx = load();
  // Bridge through the classic-script globals to keep one evaluation path.
  const looks = (s: string) => {
    const code = new FakeCode(s);
    ctx.window.decorateChatPathCodes({ querySelectorAll: () => [code] });
    return code.classList.contains('chat-path-link');
  };

  it.each([
    '.../跟进下下午和张浩的会议-4/2026-10-14_下午_张浩会议_会议纪要_v001.md',
    '…/跟进-4/转写-纠错.md',
    '/Users/u/.cogseed/userWorkSpace/跟进-4/转写.md',
    '~/notes/plan.md',
    '跟进-4/任务清单.md',
    'C:\\work\\report.docx',
  ])('accepts a cited file path: %s', (hint) => {
    expect(looks(hint)).toBe(true);
  });

  it.each([
    'v002',
    'README.md',
    'https://example.com/a.md',
    'cat a/b.md',
    'state=ready',
    'meetings/2026-10-14-会议/',
    'a/b.md\nc/d.md',
  ])('rejects non-path inline code: %s', (hint) => {
    expect(looks(hint)).toBe(false);
  });
});

describe('decorateChatPathCodes', () => {
  it('marks inline path codes as keyboard-reachable links and skips block or linked code', () => {
    const ctx = load();
    const inline = new FakeCode('.../跟进-4/纪要.md');
    const block = new FakeCode('.../跟进-4/纪要.md', ['pre']);
    const linked = new FakeCode('.../跟进-4/纪要.md', ['a']);
    ctx.window.decorateChatPathCodes({ querySelectorAll: () => [inline, block, linked] });

    expect(inline.classList.contains('chat-path-link')).toBe(true);
    expect(inline.dataset.pathHint).toBe('.../跟进-4/纪要.md');
    expect(inline.attrs).toMatchObject({ role: 'link', tabindex: '0', title: 'Open file' });
    expect(block.classList.contains('chat-path-link')).toBe(false);
    expect(linked.classList.contains('chat-path-link')).toBe(false);
  });
});

describe('activateChatPathLink', () => {
  it('resolves the hint for the owning conversation and opens the resolved file', async () => {
    const calls: any[] = [];
    const opened: any[] = [];
    const ctx = load({
      cogseed: {
        invoke: async (channel: string, payload: any) => {
          calls.push({ channel, payload });
          return { ok: true, exists: true, path: '/ws/跟进-4/纪要.md' };
        },
      },
      openSideBrowser: () => false,
      openChatFileViewer: (p: string, name: string, opts: any) => opened.push({ p, name, opts }),
    });
    const code = new FakeCode('.../跟进-4/纪要.md', [], 'c1');
    ctx.window.decorateChatPathCodes({ querySelectorAll: () => [code] });

    expect(await ctx.window.activateChatPathLink(code)).toBe(true);
    expect(calls).toEqual([{ channel: 'workspace.resolvePathHint', payload: { hint: '.../跟进-4/纪要.md', cid: 'c1' } }]);
    expect(opened).toEqual([{ p: '/ws/跟进-4/纪要.md', name: '纪要.md', opts: { cid: 'c1' } }]);
  });

  it('tells the user when the cited file cannot be found and opens nothing', async () => {
    const toasts: any[] = [];
    const opened: any[] = [];
    const ctx = load({
      cogseed: { invoke: async () => ({ ok: true, exists: false }) },
      uiToast: (_msg: string, opts: any) => toasts.push(opts),
      openSideBrowser: () => { opened.push('side'); return true; },
      openChatFileViewer: () => opened.push('viewer'),
    });
    const code = new FakeCode('.../gone/纪要.md');
    ctx.window.decorateChatPathCodes({ querySelectorAll: () => [code] });

    expect(await ctx.window.activateChatPathLink(code)).toBe(false);
    expect(opened).toEqual([]);
    expect(code.dataset.pathMissing).toBe('1');
    expect(toasts).toEqual([{ variant: 'warning', i18nKey: 'chat.file_missing_toast', i18nVars: { name: '纪要.md' } }]);
  });

  it('treats a failed resolve call as missing instead of throwing', async () => {
    const ctx = load({
      cogseed: { invoke: async () => { throw new Error('ipc down'); } },
      uiToast: () => {},
    });
    const code = new FakeCode('.../x/纪要.md');
    ctx.window.decorateChatPathCodes({ querySelectorAll: () => [code] });

    expect(await ctx.window.activateChatPathLink(code)).toBe(false);
    expect(code.dataset.pathBusy).toBeUndefined();
  });
});

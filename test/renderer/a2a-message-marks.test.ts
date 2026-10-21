import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * The「对方可见」badge is the only thing telling a user their words reach the peer
 * (FR-27), so the cases pin that it appears on exactly the cross-side sources and
 * nowhere else. `confirmingHint` pins the two D-23 wordings.
 */
const source = readFileSync(resolve(__dirname, '../../src/renderer/modules/a2a-message-marks.js'), 'utf8');

function load() {
  const sandbox: Record<string, any> = {
    console,
    t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key}:${JSON.stringify(vars)}` : key),
    uiIconHtml: (name: string) => `<i data-icon="${name}"></i>`,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'a2a-message-marks.js' });
  return sandbox.window.a2aMessageMarks;
}

describe('a2a message marks › visibility badge', () => {
  it('marks every cross-side source with 对方可见', () => {
    const marks = load();
    for (const kind of ['remote', 'peer', 'reply']) {
      const html = marks.sourceLabel(kind, 'Alice');
      expect(html, kind).toContain('a2a-vis');
      expect(html, kind).toContain('对方可见');
    }
  });

  it('marks the remote assistant reply with who it came from', () => {
    const marks = load();
    // 带变量的 i18n 在沙箱里返回 key（真实渲染走 locale），断言 key 即可。
    expect(marks.sourceLabel('remote', 'Alice')).toContain('a2a.source_assistant');
    expect(marks.sourceLabel('reply', 'Alice')).toContain('a2a.source_reply');
    expect(marks.sourceLabel('peer', 'Alice')).toContain('Alice');
  });

  it('never labels a local message as cross-side', () => {
    const marks = load();
    for (const kind of ['mine', 'user', 'ask', '', undefined]) {
      expect(marks.sourceLabel(kind as any, 'Alice'), String(kind)).toBe('');
    }
    expect(marks.sourceLabel('remote', '')).toBe('');
  });
});

describe('a2a message marks › confirming hint (D-23)', () => {
  it('uses the waiting wording, then the nudged one', () => {
    const marks = load();
    expect(marks.confirmingHint(false)).toContain('助理正在确认');
    expect(marks.confirmingHint(true)).toContain('需要本人确认');
    expect(marks.confirmingHint(false)).toContain('role="status"');
  });
});

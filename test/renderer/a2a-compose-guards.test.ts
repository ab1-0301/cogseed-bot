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

function load() {
  const sandbox: Record<string, any> = { console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'a2a-compose-guards.js' });
  return sandbox.window.a2aComposeGuards;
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
});

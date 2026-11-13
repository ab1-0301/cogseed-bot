import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(__dirname, '../..');

function read(relativePath: string) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8').replace(/\r\n/g, '\n');
}

describe('skill evolution panel (skill detail page)', () => {
  it('mounts the evolution section in the production skill detail page', () => {
    const html = read('src/renderer/index.html');
    expect(html).toContain('id="skills-section-evolution"');
    expect(html).toContain('id="skills-evolution-panel"');
    expect(html).toContain('data-i18n="skills.evolution.label"');
  });

  it('wires list/confirm/promote through the shared IPC surface with a real click timestamp', () => {
    const source = read('src/renderer/modules/skills.js');
    expect(source).toContain("_renderSkillEvolutionPanel(source, id)");
    expect(source).toContain("window.cogseed.invoke('skills.evolution.list', { skillId: id })");
    expect(source).toContain("'skills.evolution.confirm' : 'skills.evolution.promote'");
    expect(source).toContain('acknowledgedAt: new Date().toISOString()');
    // 仅自建技能显示（E1 的服务端闸之外，界面不做误导性展示）。
    expect(source).toContain("_skillSource(source) !== 'custom'");
  });

  it('uses shared controls instead of page-local buttons', () => {
    const source = read('src/renderer/modules/skills.js');
    const panel = source.slice(source.indexOf('async function _renderSkillEvolutionPanel'));
    expect(panel).toContain('_skillUiButton({');
    expect(panel).toContain('_skillUiEmptyState({');
    expect(panel).toContain('uiStatusPill({');
    expect(panel).not.toMatch(/<button[\s>]/);
  });

  it('ships the panel copy in every locale', () => {
    for (const locale of ['zh', 'en', 'ja', 'pt']) {
      const json = JSON.parse(read(`src/renderer/locales/${locale}.json`));
      for (const key of [
        'skills.evolution.label',
        'skills.evolution.loading',
        'skills.evolution.empty_title',
        'skills.evolution.empty_hint',
        'skills.evolution.confirm',
        'skills.evolution.promote',
        'skills.evolution.action_failed',
        'skills.evolution.status_staged',
        'skills.evolution.status_confirmed',
        'skills.evolution.status_promoted',
        'skills.evolution.status_rejected',
      ]) {
        expect(typeof json[key], `${locale}:${key}`).toBe('string');
        expect(json[key].trim().length, `${locale}:${key}`).toBeGreaterThan(0);
      }
    }
  });

  it('keeps the panel styling token-based', () => {
    const css = read('src/renderer/style.css');
    const start = css.indexOf('.skills-evolution-list {');
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf('.skills-evolution-hint', start));
    expect(block).toContain('var(--space-3)');
    expect(block).toContain('var(--line-default)');
    expect(block).toContain('var(--radius-card)');
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
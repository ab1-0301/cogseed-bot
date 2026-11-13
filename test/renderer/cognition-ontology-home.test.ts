import { describe, expect, it } from 'vitest';
import { loadCognitionAssets, renderCognition } from './helpers/cognition-renderer';

describe('本体页单一入口', () => {
  it('只渲染本体工作台挂载点，不再有知识条目子页签或扁平列表', () => {
    const html = renderCognition({ name: 'ontology' }, {});
    expect(html).toContain('id="ca-ontology-mount"');
    expect(html).not.toContain('结构与图谱');
    expect(html).not.toContain('知识条目');
    expect(html).not.toContain('data-act="open-knowledge-object"');
  });

  it('旧资产深链归一到本体对象，不再保留子视图键', () => {
    const loaded = loadCognitionAssets({}, { name: 'activity' });
    loaded.ns.router.go({ name: 'overview', assetId: 'aa-obj-1' });
    expect(loaded.store.route).toMatchObject({
      name: 'ontology', objectId: 'aa-obj-1', assetId: 'aa-obj-1',
    });
    expect(loaded.store.route.ontologyView).toBeUndefined();
  });

  it('挂载时把对象 id 解析到模块与记录，交给本体工作台定位', async () => {
    const loaded = loadCognitionAssets({}, { name: 'ontology', objectId: 'aa-obj-1' });
    const mount = { innerHTML: '', querySelector: () => null };
    loaded.context.document.getElementById = (id: string) => id === 'ca-ontology-mount' ? mount : null;
    const captured: Array<Record<string, unknown>> = [];
    loaded.window.mountCognitionOntology = async (_mount: unknown, options: Record<string, unknown>) => { captured.push(options); };
    loaded.window.cogseed.invoke = async () => ({
      target: { home: 'ontology', id: 'aa-obj-1', moduleId: 'mod-personal', recordId: 'rule-cognition-bottom-up-explanation' },
    });

    await loaded.ns.mountPersonalOntology({ objectId: 'aa-obj-1' });

    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      moduleId: 'mod-personal',
      recordId: 'rule-cognition-bottom-up-explanation',
      resetToOverview: false,
    });
  });

  it('对象解析成 SKILL 时改走 SKILL 详情', async () => {
    const loaded = loadCognitionAssets({}, { name: 'ontology', objectId: 'aa-dd8f9351d80857eb466c969a' });
    const mount = { innerHTML: '', querySelector: () => null };
    loaded.context.document.getElementById = (id: string) => id === 'ca-ontology-mount' ? mount : null;
    loaded.window.mountCognitionOntology = async () => { throw new Error('ontology should not mount'); };
    loaded.window.cogseed.invoke = async () => ({
      target: { home: 'skill', id: 'cognition-asset-template' },
    });

    await loaded.ns.mountPersonalOntology({ objectId: 'aa-dd8f9351d80857eb466c969a' });

    expect(loaded.store.route).toMatchObject({ name: 'skill', skillId: 'cognition-asset-template' });
  });

  it('SKILL 详情保持只读呈现', () => {
    const skill = { id: 'cognition-asset-template', title: '认知资产内容模板', description: '整理认知时核对内容与边界。', version: '8', status: 'active', pointer: { id: 'ref-skill-cognition-asset-template' } };
    const html = renderCognition(
      { name: 'skill', skillId: skill.id },
      { skillHome: { loaded: true, loading: false, items: [skill] }, skillDetail: { skillId: skill.id, content: '# 认知资产内容模板\n\n模板正文' } },
    );
    expect(html).toContain('认知资产内容模板');
    expect(html).toContain('模板正文');
    expect(html).toContain('data-act="open-skill"');
    expect(html).toContain('这里只读呈现');
  });
});

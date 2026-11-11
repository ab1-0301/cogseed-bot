import { describe, expect, it } from 'vitest';
import { loadCognitionAssets, renderCognition } from './helpers/cognition-renderer';

const objectAsset = {
  id: 'aa-obj-1',
  type: 'rule',
  title: '技术表达与解释规范',
  statement: '解释技术内容时补一句白话说明。',
  scope: 'general',
  status: 'active',
  version: '10',
  activeVersion: '10',
  maturity: 'transfer_validated',
  lifecycleStatus: 'user_confirmed_unverified',
  evidenceRefs: [],
  applicableWhen: ['解释技术方案'],
  forbiddenWhen: ['用户要求逐字摘录'],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-11T00:00:00.000Z',
  home: 'ontology',
  homeKind: 'rule',
};

const knowledgeItems = [{
  id: objectAsset.id,
  title: objectAsset.title,
  kind: 'rule',
  assetType: 'rule',
  status: 'active',
  scope: 'general',
  version: 10,
  updatedAt: objectAsset.updatedAt,
  statement: objectAsset.statement,
}];

describe('本体页知识条目', () => {
  it('renders the structure/objects subnav and the flat knowledge list', () => {
    const html = renderCognition(
      { name: 'ontology', ontologyView: 'objects' },
      { assets: [objectAsset], knowledgeItems },
    );
    expect(html).toContain('结构与图谱');
    expect(html).toContain('知识条目');
    expect(html).toContain('技术表达与解释规范');
    expect(html).toContain('本体·规则');
    expect(html).toContain('data-act="open-knowledge-object"');
    expect(html).not.toContain('我的认知');
  });

  it('renders the selected object detail inside the ontology page', () => {
    const html = renderCognition(
      { name: 'ontology', ontologyView: 'objects', objectId: objectAsset.id, assetId: objectAsset.id },
      { assets: [objectAsset], knowledgeItems },
    );
    expect(html).toContain('ca-ontology-object-detail');
    expect(html).toContain('技术表达与解释规范');
    expect(html).toContain('本体·规则');
  });

  it('normalizes the retired overview deep link to the ontology object view', () => {
    const loaded = loadCognitionAssets({ assets: [objectAsset] }, { name: 'activity' });
    loaded.ns.router.go({ name: 'overview', assetId: objectAsset.id });
    expect(loaded.store.route).toMatchObject({
      name: 'ontology', ontologyView: 'objects', objectId: objectAsset.id, assetId: objectAsset.id,
    });
  });

  it('renders the SKILL detail read-only when a skill is selected', () => {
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

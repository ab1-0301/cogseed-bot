import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { loadCognitionAssets } from './helpers/cognition-renderer';
import { nightlyFormation } from './helpers/nightly-candidate';

const appSource = readFileSync(resolve(__dirname, '../../src/renderer/modules/cognition-assets/app.js'), 'utf8');
const asset = (id: string) => ({ id, type: 'template', title: `模板 ${id}`, statement: '核对目标、事实、风险与下一步行动。', scope: 'report', status: 'active', version: '1', activeVersion: '1', updatedAt: '2026-10-11T00:00:00Z' });

function delegatedFixture(route: Record<string, unknown> = { name: 'activity' }) {
  const confirm = vi.fn(async () => false);
  const loaded = loadCognitionAssets({ assets: [asset('asset-a'), asset('asset-b')] }, route, {
    matchMedia: () => ({ matches: true, addEventListener() {} }), uiConfirm: confirm,
  });
  const handlers = new Map<string, Array<(event: unknown) => Promise<void>>>();
  const root = loaded.context.document.getElementById('ca-root');
  root.addEventListener = (kind: string, handler: (event: unknown) => Promise<void>) => {
    handlers.set(kind, [...(handlers.get(kind) || []), handler]);
  };
  root.querySelector = () => null;
  loaded.context.document.readyState = 'loading';
  loaded.context.document.addEventListener = () => {};
  // Expose only the real event binder. Bootstrap/background requests are outside
  // this interaction test; every click below runs the actual delegated handler.
  loaded.ns.notify = vi.fn();
  const instrumented = appSource.replace('  let booted = false;', '  let booted = false;\n  NS.__bindLibraryEventsForTest = bindEvents;');
  vm.runInContext(instrumented, loaded.context, { filename: 'cognition-assets/app.js' });
  loaded.ns.__bindLibraryEventsForTest(root);
  delete loaded.ns.__bindLibraryEventsForTest;
  const click = async (act: string, id: string, form?: { dataset: { assetEditId: string } }, data = {}) => {
    const node: any = {
      dataset: act === 'data-go-asset' ? { goAsset: id } : { act, id, kind: 'agent', ...data },
      getAttribute: () => null,
      classList: { add() {}, remove() {} }, setAttribute() {}, removeAttribute() {},
      closest: (selector: string) => selector === '[data-go-asset]' ? (act === 'data-go-asset' ? node : null)
        : selector === '[data-act]' ? node : selector === '.ca-asset-edit' ? form || null : null,
    };
    await handlers.get('click')![0]({ target: node });
  };
  return { ...loaded, click, confirm };
}

describe('我的认知外部导航与范围草稿委托', () => {
  it('routes deleted-list retention reads through the actions namespace', () => {
    expect(appSource).not.toContain('NS.loadDeletedAssets');
    expect(appSource).toContain('A.loadDeletedAssets');
  });

  it('records a deleted-list read failure and exposes retry state', async () => {
    const loaded = loadCognitionAssets({ assets: [] }, { name: 'overview' });
    loaded.window.cogseed.invoke = async () => { throw new Error('synthetic offline'); };
    await loaded.ns.actions.loadDeletedAssets(true);
    expect(loaded.store.deletedAssets).toMatchObject({ stale: true, error: expect.stringContaining('synthetic offline') });
  });

  it('does not save a hidden asset draft from another page or an open modal', async () => {
    const loaded = loadCognitionAssets({ assets: [asset('asset-a')] }, { name: 'overview', assetEdit: 1 });
    const save = vi.fn();
    let panelActive = false;
    let modalOpen = false;
    loaded.context.document.querySelector = (selector: string) => {
      if (selector === '.ca-library-detail, .ca-library-page') return {};
      if (selector === '[data-act="asset-edit-save"]') return { click: save };
      if (selector === '.ui-modal:not([hidden]), .ca-modal:not([hidden])') return modalOpen ? {} : null;
      return null;
    };
    loaded.context.document.getElementById = (id: string) => id === 'panel-recall'
      ? { classList: { contains: () => panelActive } } : null;
    const event = { key: 's', metaKey: true, ctrlKey: false, isComposing: false, keyCode: 0, defaultPrevented: false, preventDefault: vi.fn(), target: { closest: () => null } };

    expect(await loaded.ns.library.handleKeydown(event)).toBe(false);
    expect(save).not.toHaveBeenCalled();

    panelActive = true;
    expect(await loaded.ns.library.handleKeydown(event)).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);

    modalOpen = true;
    expect(await loaded.ns.library.handleKeydown(event)).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it.each(['data-go-asset', 'open-asset', 'go-inbox-asset'])('%s显式资产入口统一落到本体知识条目', async action => {
    const loaded = delegatedFixture();
    await loaded.click(action, 'zz-target');
    expect(loaded.store.route).toMatchObject({ name: 'ontology', ontologyView: 'objects', objectId: 'zz-target' });
  });

  it('会话全局资产入口先解析两家落点，再打开本体知识条目', async () => {
    const loaded = delegatedFixture();
    loaded.ns.reload = vi.fn(async () => {});
    loaded.window.cogseed.invoke = vi.fn(async () => ({ target: { home: 'ontology', id: 'zz-created' } }));
    expect(loaded.window.openCognitionAssetById('zz-created')).toBe(true);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(loaded.window.cogseed.invoke).toHaveBeenCalledWith('cognition.knowledge.resolve', { assetId: 'zz-created' });
    expect(loaded.store.route).toMatchObject({ name: 'ontology', ontologyView: 'objects', objectId: 'zz-created' });
    expect(loaded.ns.reload).toHaveBeenCalledOnce();
  });

  it('仅点击取消对象限制也触发未保存确认，取消离开保留草稿、确认放弃才清除', async () => {
    const loaded = delegatedFixture({ name: 'overview', assetId: 'asset-a', assetEdit: '1' });
    loaded.store.assets[0].scopePolicy = { agentIds: ['agent-private'] };
    loaded.store.assetEditDrafts = { 'asset-a': { baseVersion: '1', baseActiveVersion: '1' } };
    expect(loaded.ns.library.state.dirty).toBe(false);
    await loaded.click('asset-scope-unrestrict', 'asset-a', { dataset: { assetEditId: 'asset-a' } });
    expect(loaded.ns.library.state.dirty).toBe(true);
    expect(loaded.store.assetEditDrafts['asset-a'].scopeUnrestrict).toEqual(['agent']);
    expect(loaded.store.assets[0].scopePolicy).toEqual({ agentIds: ['agent-private'] });
    await loaded.click('library-select', 'asset-b');
    expect(loaded.confirm).toHaveBeenCalledOnce();
    expect(loaded.store.route).toMatchObject({ assetId: 'asset-a', assetEdit: '1' });
    expect(loaded.store.assetEditDrafts['asset-a'].scopeUnrestrict).toEqual(['agent']);
    loaded.confirm.mockResolvedValue(true);
    await loaded.click('library-select', 'asset-b');
    expect(loaded.confirm).toHaveBeenCalledTimes(2);
    expect(loaded.store.route).toMatchObject({ assetId: 'asset-b', assetEdit: '' });
    expect(loaded.store.assetEditDrafts).not.toHaveProperty('asset-a');
    expect(loaded.store.assets[0].scopePolicy).toEqual({ agentIds: ['agent-private'] });
  });
});

describe('活动详情打开附件来源', () => {
  it.each(['available', 'changed'])('%s 来源在打开前回读，只有可读附件才退出抽屉', async state => {
    const loaded = delegatedFixture({ name: 'activity', candidateId: 'synthetic-review' });
    loaded.store.candidates = [{ ...nightlyFormation(), id: 'synthetic-review', summary: '合成检查',
      judgment: '预计检查通过后可用。', status: 'pending_review', suggestedType: 'cognition', suggestedScope: 'general',
      capabilities: { countsAsPending: true, canPromote: true, canEdit: true, canReject: true } }];
    expect(loaded.render()).toContain('ca-activity-detail is-drawer-open');
    loaded.ns.api.call = vi.fn(async () => ({ items: [{ state, ref: { id: 'synthetic-attachment' },
      openTarget: { conversationId: 'synthetic-chat', messageId: 'synthetic-message', attachmentName: 'synthetic.txt' } }] }));
    loaded.window.cogseed.invoke = vi.fn(async () => ({ ok: true, path: '/synthetic/attachments/synthetic.txt' }));
    loaded.context.openChatFileViewer = vi.fn(async () => {
      expect(loaded.render()).not.toContain('ca-activity-detail is-drawer-open');
    });
    loaded.ns.alertUser = vi.fn();
    await loaded.click('open-review-source', 'synthetic-attachment', undefined, { evidenceKey: 'candidate:synthetic-review' });
    expect(loaded.ns.api.call).toHaveBeenCalledWith('recall.reviewEvidence.read', { candidateId: 'synthetic-review' });
    if (state === 'available') {
      expect(loaded.context.openChatFileViewer).toHaveBeenCalledWith('/synthetic/attachments/synthetic.txt', 'synthetic.txt', { cid: 'synthetic-chat' });
      expect(loaded.store.route.candidateId).toBe('synthetic-review');
    } else {
      expect(loaded.context.openChatFileViewer).not.toHaveBeenCalled();
      expect(loaded.render()).toContain('ca-activity-detail is-drawer-open');
      expect(loaded.ns.alertUser).toHaveBeenCalled();
    }
  });
});

describe('旧会话来源的点击核对', () => {
  it.each(['activity','overview'])('%s 页面依据点击时的状态决定跳转，保留失效提示', async page => {
    const loaded = delegatedFixture({name:page, ...(page==='activity'?{candidateId:'synthetic-review'}:{assetId:'asset-a'})});
    const key=page==='activity'?'candidate:synthetic-review':'asset:asset-a';
    loaded.ns.openConversation=vi.fn(); loaded.ns.alertUser=vi.fn();
    const ref={kind:'conversation',id:'synthetic-source',title:'Synthetic legacy source'};
    loaded.ns.api.call=vi.fn(async()=>({items:[{ref,state:'available',conversationId:'synthetic-source'}]}));
    await loaded.click('open-review-source',ref.id,undefined,{evidenceKey:key,sourceKind:ref.kind});
    expect(loaded.ns.openConversation).toHaveBeenCalledWith('synthetic-source');
    loaded.ns.openConversation.mockClear();
    for(const state of ['unavailable','read_failed']) {
      loaded.ns.api.call.mockResolvedValue({items:[{ref,state}]});
      await loaded.click('open-review-source',ref.id,undefined,{evidenceKey:key,sourceKind:ref.kind});
      expect(loaded.ns.openConversation).not.toHaveBeenCalled();
      const html=loaded.ui.cognitionSources([ref],key,{fold:true});
      expect(html).toContain('ca-detail-source-alerts');
      expect(html).not.toContain('data-act="open-review-source"');
    }
    expect(loaded.ns.alertUser).toHaveBeenCalledTimes(2);
  });
});

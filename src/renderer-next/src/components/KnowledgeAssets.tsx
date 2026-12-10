import { useEffect, useRef, useState } from 'react';
import {
  archiveKnowledgeAsset, listKnowledgeAssets, prepareKnowledgeArchive, readKnowledgeDetail,
  type ArchiveKnowledgeCommand, type KnowledgeAsset, type KnowledgeDetail,
} from '../api/kstar';
import { readOntologyRecords, type OntologyRecord } from '../api/cognitionWorkspace';
import type { useI18n } from '../i18n';
import { ContactsDialog } from './ContactsDialog';

type T = ReturnType<typeof useI18n>['t'];

const recordLabels = {
  module: ['ontologyWorkspace.module', '本体'],
  definition: ['ontologyWorkspace.definition', '定义'],
  entity: ['ontologyWorkspace.entity', '具体对象'],
  assertion: ['ontologyWorkspace.assertion', '事实'],
  rule: ['ontologyWorkspace.rule', '规则'],
  reference: ['ontologyWorkspace.reference', '引用'],
} as const;

function recordKindLabel(t: T, kind: OntologyRecord['kind']) {
  const [key, fallback] = recordLabels[kind];
  return t(key, fallback);
}

const recordTitle = (row: OntologyRecord) => row.name || row.description || row.targetRecordId || row.id;

export function KnowledgeAssets({ t, accountGeneration, onBack, initialRecordId }: {
  t: T;
  accountGeneration: { current: number };
  onBack: () => void;
  initialRecordId?: string;
}) {
  const [assets, setAssets] = useState<KnowledgeAsset[]>([]);
  const [records, setRecords] = useState<Record<string, OntologyRecord>>({});
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<KnowledgeDetail | null>(null);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [command, setCommand] = useState<ArchiveKnowledgeCommand | null>(null);
  const request = useRef(0);
  const pending = useRef(false);
  const mounted = useRef(false);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const initialRecord = useRef(initialRecordId);

  const current = (generation: number, token: number) =>
    mounted.current && accountGeneration.current === generation && request.current === token;
  const reportError = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));

  async function read(assetId: string | null) {
    const token = ++request.current;
    const account = accountGeneration.current;
    setLoading(true);
    setError('');
    try {
      if (!assetId) {
        const [list, ontology] = await Promise.allSettled([listKnowledgeAssets(), readOntologyRecords()]);
        if (!current(account, token)) return;
        if (list.status === 'fulfilled') setAssets(list.value);
        if (ontology.status === 'fulfilled') setRecords(ontology.value);
        if (list.status === 'rejected') reportError(list.reason);
        else if (ontology.status === 'rejected') reportError(ontology.reason);
        const recordId = initialRecord.current;
        initialRecord.current = undefined;
        if (recordId) {
          if (ontology.status === 'fulfilled' && ontology.value[recordId] && !listHasId(list, recordId)) setSelected(recordId);
          else if (listHasId(list, recordId)) {
            setSelected(recordId);
            void read(recordId);
          }
        }
      } else {
        const next = await readKnowledgeDetail(assetId);
        if (current(account, token)) {
          setDetail(next);
          setAssets(rows => rows.map(row => row.id === assetId ? next.asset : row));
        }
      }
    } catch (cause) {
      if (current(account, token)) reportError(cause);
    } finally {
      if (current(account, token)) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    void read(null);
    return () => { mounted.current = false; request.current += 1; };
  }, []);

  const asset = detail?.asset;
  const selectedRecord = selected ? records[selected] : undefined;
  const structural = selectedRecord && !assets.some(row => row.id === selected);
  const displayedId = structural ? selectedRecord.id : asset?.id;
  useEffect(() => {
    if (displayedId) detailHeading.current?.focus();
  }, [displayedId]);

  async function prepare() {
    if (!detail || pending.current || loading) return;
    const token = request.current;
    const account = accountGeneration.current;
    pending.current = true;
    setBusy(true);
    setError('');
    setReceipt('');
    try {
      const next = await prepareKnowledgeArchive(detail.asset, t('rendererNext.kstar.archiveSource', '用户在认知资产页确认停用'), () => current(account, token));
      if (!current(account, token)) return;
      if (next) setCommand(next);
      else setError(t('rendererNext.kstar.archiveChanged', '资产已变化，请刷新版本后重新确认。'));
    } catch (cause) {
      if (current(account, token)) reportError(cause);
    } finally {
      pending.current = false;
      if (current(account, token)) setBusy(false);
    }
  }

  async function archive() {
    if (!command || !detail || pending.current) return;
    const token = request.current;
    const account = accountGeneration.current;
    const assetId = detail.asset.id;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await archiveKnowledgeAsset(command);
      if (!current(account, token)) return;
      const next = await readKnowledgeDetail(assetId);
      if (!current(account, token)) return;
      setDetail(next);
      setAssets(rows => rows.map(row => row.id === assetId ? next.asset : row));
      setCommand(null);
      if (next.asset.status === 'archived') setReceipt(t('rendererNext.kstar.archiveReceipt', '已读回停用状态，历史版本仍可查看。'));
      else setError(t('rendererNext.kstar.archiveChanged', '资产已变化，请刷新版本后重新确认。'));
    } catch (cause) {
      if (current(account, token)) reportError(cause);
    } finally {
      pending.current = false;
      if (current(account, token)) setBusy(false);
    }
  }

  const searchLabel = t('cognition.library_search', '搜索标题、正文或范围');
  const query = search.trim().toLocaleLowerCase();
  const matches = (...values: (string | undefined)[]) => values.some(value => value?.toLocaleLowerCase().includes(query));
  const visibleAssets = assets.filter(row => !query || matches(row.title, row.statement, row.scope, row.id));
  const assetIds = new Set(assets.map(row => row.id));
  const visibleRecords = Object.values(records).filter(row => !assetIds.has(row.id)
    && (!query || matches(row.name, row.description, row.requirement, row.id, row.moduleId, row.targetRecordId)));
  const select = (id: string) => {
    setSelected(id);
    setDetail(null);
    setReceipt('');
    setError('');
    if (assetIds.has(id)) {
      void read(id);
    } else {
      request.current += 1;
      setLoading(false);
    }
  };
  const canArchive = asset?.home === 'ontology' && asset.status === 'active'
    && asset.ontologyRefs?.some(ref => ref.recordId === asset.id && ref.moduleId);
  return <section className="recall-kstar" aria-labelledby="knowledge-assets-title">
    <header className="plugin-header">
      <h2 id="knowledge-assets-title">{t('cognition.tab_ontology', '本体')}</h2>
      <div className="plugin-header-actions">
        <button type="button" className="secondary-button" data-kstar-return-to-review disabled={busy} onClick={onBack}>
          {t('rendererNext.kstar.title', 'KSTAR 任务复盘')}
        </button>
        <button type="button" className="secondary-button" disabled={busy || loading} onClick={() => void read(structural ? null : selected)}>
          {t('rendererNext.refresh', '刷新')}
        </button>
      </div>
    </header>
    {loading && <p className="state-row" role="status">{t('common.loading', '加载中…')}</p>}
    {error && !command && <p className="plugin-install-error" role="alert">{error}</p>}
    {!loading && !error && !assets.length && !Object.keys(records).length && <p className="section-empty">{t('rendererNext.kstar.noAssets', '暂无认知资产')}</p>}
    <div className="recall-kstar-layout" data-kstar-has-selection={Boolean(selected)}>
      <nav className="recall-kstar-list cognition-ontology-list" aria-label={t('cognition.tab_ontology', '本体')}>
        <input type="search" className="cognition-workspace-search" value={search} aria-label={searchLabel}
          placeholder={searchLabel} onChange={event => setSearch(event.currentTarget.value)} />
        {query && !visibleRecords.length && !visibleAssets.length && <p className="section-empty">
          {t('ontologyWorkspace.noSearchResults', '没有找到匹配内容。')}
        </p>}
        {visibleRecords.map(row => <button key={row.id} type="button" className="recall-kstar-card" data-cognition-ontology-id={row.id}
          aria-current={selected === row.id ? 'true' : undefined} disabled={busy}
          onClick={() => select(row.id)}>
          <strong>{recordTitle(row)}</strong><span>{recordKindLabel(t, row.kind)} · v{row.version}</span>
        </button>)}
        {visibleAssets.map(row => <button key={row.id} type="button" className="recall-kstar-card" data-kstar-asset-id={row.id}
          aria-current={selected === row.id ? 'true' : undefined} disabled={busy} onClick={() => select(row.id)}>
          <strong>{row.title}</strong><span>v{row.activeVersion ?? row.version}</span>
        </button>)}
      </nav>
      <div className="plugin-detail recall-kstar-detail">
        {selected && <button type="button" className="text-button recall-kstar-back" disabled={busy} onClick={() => {
          const id = selected;
          request.current += 1;
          setSelected(null);
          setDetail(null);
          setLoading(false);
          setError('');
          setReceipt('');
          requestAnimationFrame(() => {
            const escaped = CSS.escape(id);
            document.querySelector<HTMLElement>(`[data-kstar-asset-id="${escaped}"],[data-cognition-ontology-id="${escaped}"]`)?.focus();
          });
        }}>{t('contacts.back', '返回')}</button>}
        {structural && <>
          <h3 ref={detailHeading} tabIndex={-1}>{recordTitle(selectedRecord)}</h3>
          <p>{recordKindLabel(t, selectedRecord.kind)} · {t(`cognition.asset_status.${selectedRecord.status}`, selectedRecord.status)} · v{selectedRecord.version}</p>
          {selectedRecord.description && selectedRecord.name && <p className="recall-kstar-text">{selectedRecord.description}</p>}
          {selectedRecord.requirement && <p className="recall-kstar-text">{selectedRecord.requirement}</p>}
          <dl className="plugin-facts">
            {([
              ['ontologyWorkspace.moduleId', '所属本体', selectedRecord.moduleId],
              ['ontologyWorkspace.typeId', '所属类型', selectedRecord.typeId],
              ['ontologyWorkspace.subjectId', '起点对象', selectedRecord.subjectId],
              ['ontologyWorkspace.predicate', '关系或属性', selectedRecord.definitionId],
              ['ontologyWorkspace.targetModule', '引用本体', selectedRecord.targetModuleId],
              ['ontologyWorkspace.openRecord', '引用对象', selectedRecord.targetRecordId],
            ] as const).filter(([, , id]) => id).map(([key, label, id]) => <div className="cognition-ontology-fact" key={key}>
              <dt>{t(key, label)}</dt><dd>{id && (records[id] || assetIds.has(id))
                ? <button type="button" className="text-button" onClick={() => select(id)}>{records[id] ? recordTitle(records[id]) : id}</button>
                : id}</dd>
            </div>)}
            <dt>{t('ontologyWorkspace.sourceLabel', '来源说明')}</dt><dd>{selectedRecord.source.label}</dd>
          </dl>
        </>}
        {detail && asset && <>
          <h3 ref={detailHeading} tabIndex={-1}>{asset.title}</h3>
          <p data-kstar-asset-state={asset.status}>{t(`cognition.asset_status.${asset.status}`, asset.status)} · v{asset.activeVersion ?? asset.version}</p>
          <p>{asset.scope}</p><p>{asset.statement}</p>
          {canArchive && <button type="button" className="secondary-button" data-kstar-archive
            disabled={busy || loading} onClick={() => void prepare()}>{t('rendererNext.kstar.archive', '停用资产')}</button>}
          {receipt && <p role="status">{receipt}</p>}
          <h4>{t('rendererNext.kstar.assetSources', '来源证据')}</h4>
          <ul>{detail.chain.sourceRefs.map(source => <li key={`${source.kind}:${source.id}`}>{source.title || source.id}</li>)}</ul>
          <h4>{t('rendererNext.kstar.assetVersions', '历史版本')}</h4>
          {detail.versions.map(row => <details key={row.version} data-kstar-asset-version={row.version}>
            <summary>v{row.version} · {row.at} · {row.snapshot.title}</summary><p>{row.snapshot.statement}</p>
          </details>)}
          <h4>{t('rendererNext.kstar.assetUsage', '复用回执')}</h4>
          <p>{t('rendererNext.kstar.assetInjectionSessions', '带入 {count} 个会话', { count: detail.chain.usedInSessions })}</p>
          <ul>{detail.items.map(row => <li key={row.id}>
            {row.taskRunId} · v{row.assetVersion} · {t(`cognition.usage_status.${row.status}`, row.status)} · {row.boundary}
          </li>)}</ul>
          <ul>{detail.chain.withheld.map((row, index) =>
            <li key={`${row.at}:${index}`}>{row.at} · {t(`cognition.block_reason_${row.reason}`, row.reason)}</li>)}</ul>
        </>}
      </div>
    </div>
    {command && asset && <ContactsDialog
      title={t('rendererNext.kstar.archive', '停用资产')}
      description={t('rendererNext.kstar.archiveDescription', '停用后，后续任务将停止采用这条内容，历史与来源仍可核对。')}
      onClose={() => { if (!pending.current) setCommand(null); }}
      initialFocus="[data-kstar-archive-cancel]"
      footer={<>
        <button type="button" className="secondary-button" data-kstar-archive-cancel disabled={busy}
          onClick={() => setCommand(null)}>{t('common.cancel', '取消')}</button>
        <button type="button" className="primary-button" data-kstar-archive-confirm disabled={busy} onClick={() => void archive()}>
          {t('rendererNext.kstar.archive', '停用资产')}
        </button>
      </>}>
      <p>{asset.title} · v{asset.version} · {asset.scope}</p>
      {error && <p className="plugin-install-error" role="alert">{error}</p>}
    </ContactsDialog>}
  </section>;
}

function listHasId(result: PromiseSettledResult<KnowledgeAsset[]>, id: string) {
  return result.status === 'fulfilled' && result.value.some(row => row.id === id);
}

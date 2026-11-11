/**
 * 引用行归属解析：把历史遗留的资产引用（aa-*）映射到两家世界。
 *
 * 引用卡是"本轮关联了哪些知识"的呈现，不再代表旧资产库。本体对象按同 id
 * 命中（迁移保留原 id）；模板类迁出的资产按 SKILL 指针的 source.refs 命中。
 * 解析不到（未迁移/已删除）返回 null，界面保留原文案，不臆造归属。
 */
import * as fs from 'node:fs';

import { cognitionStorePath, loadCognitionStoreSync } from '../cognition_kernel/store';

export interface CitationHomeInfo {
  home: 'ontology' | 'skill';
  /** 展示用类别（本体·陈述 / 本体·规则 / 本体·模板包 / SKILL）。 */
  homeLabel: string;
  /** 新家标题（本体对象标题 / 技能 id）。 */
  title?: string;
}

const SKILL_REFERENCE_PREFIX = 'ref-skill-';

function kindLabel(kind: string): string {
  if (kind === 'rule') return '本体·规则';
  if (kind === 'bundle') return '本体·模板包';
  return '本体·陈述';
}

export function resolveCitationHome(userId: string, assetId: string): CitationHomeInfo | null {
  if (!assetId) return null;
  if (!fs.existsSync(cognitionStorePath(userId))) return null;
  let doc;
  try {
    doc = loadCognitionStoreSync(userId);
  } catch {
    return null;
  }
  const object = doc.objects?.[assetId];
  if (object) {
    return {
      home: 'ontology',
      homeLabel: kindLabel(String(object.kind || '')),
      ...(object.title ? { title: String(object.title) } : {}),
    };
  }
  const records = (doc.ontology?.records ?? {}) as Record<string, {
    kind?: string;
    id?: string;
    source?: { refs?: Array<{ kind?: string; id?: string }> };
    targetRecordId?: string;
  }>;
  for (const record of Object.values(records)) {
    if (record.kind !== 'reference' || !String(record.id).startsWith(SKILL_REFERENCE_PREFIX)) continue;
    if (record.source?.refs?.[0]?.id !== assetId) continue;
    return {
      home: 'skill',
      homeLabel: 'SKILL',
      ...(record.targetRecordId ? { title: String(record.targetRecordId) } : {}),
    };
  }
  return null;
}

/** 给历史消息的 recall_citations 补 home/home_label/home_title（只读增强）。 */
export function enrichHistoryCitationHomes<T extends { recall_citations?: unknown }>(
  userId: string,
  history: T[],
): T[] {
  if (!Array.isArray(history) || !history.length) return history;
  return history.map((message) => {
    const citations = (message as { recall_citations?: unknown }).recall_citations;
    if (!Array.isArray(citations) || !citations.length) return message;
    const enriched = citations.map((citation) => {
      if (!citation || typeof citation !== 'object') return citation;
      const raw = citation as Record<string, unknown>;
      const assetId = String(raw.asset_id || raw.assetId || '');
      const info = resolveCitationHome(userId, assetId);
      return info
        ? { ...raw, home: info.home, home_label: info.homeLabel, ...(info.title ? { home_title: info.title } : {}) }
        : raw;
    });
    return { ...message, recall_citations: enriched };
  });
}
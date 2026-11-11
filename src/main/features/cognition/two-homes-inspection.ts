/**
 * 两家一致性巡检：核对 SKILL 指针、对象来源、候选血缘与退役家残留。
 * 只产修正候选（不直接改正文）；按 issue key 幂等，重复巡检不重复建候选。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { userCognitionDir, userSkillsDir } from '../../paths';
import { nowIso, safeId, writeTextAtomicSync } from '../../storage';
import { loadCognitionStoreSync } from '../cognition_kernel/store';
import { cognitionAbilityAssetsRetired } from '../cognition_bridge';
import { resolveHome } from '../cognition_kernel/home-aliases';
import { SKILL_REFERENCE_PREFIX } from '../cognition/skill-home';

export interface TwoHomesInspectionIssue {
  key: string;
  kind: 'skill_reference_missing' | 'skill_reference_version_drift' | 'skill_body_duplicate'
    | 'object_source_missing' | 'candidate_lineage_dangling' | 'retired_home_object' | 'home_registry_invalid'
    | 'asset_store_leftover' | 'object_asset_type_missing';
  severity: 'low' | 'medium' | 'high';
  summary: string;
  detail: string;
}

export interface TwoHomesInspectionResult {
  scanned: { skills: number; objects: number; candidates: number };
  issues: TwoHomesInspectionIssue[];
  candidates: string[];
  errors: string[];
}

function candidateKey(issue: TwoHomesInspectionIssue): string {
  return 'inspect-' + createHash('sha256').update(issue.key).digest('hex').slice(0, 20);
}

interface InspectionReportIssue extends TwoHomesInspectionIssue {
  id: string;
  status: 'open' | 'resolved';
  createdAt: string;
  updatedAt?: string;
  resolvedAt?: string;
}

interface InspectionReport {
  schemaVersion: 1;
  ownerId: string;
  generatedAt: string;
  issues: InspectionReportIssue[];
}

function inspectionReportPath(userId: string): string {
  return path.join(userCognitionDir(userId), 'two-homes-inspection.json');
}

/** 读上一份报告：坏文件或旧格式都当空报告，不让巡检因历史文件失败。 */
export function readTwoHomesInspectionReport(userId: string): InspectionReport | undefined {
  if (!safeId(userId)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(inspectionReportPath(userId), 'utf8')) as Partial<InspectionReport>;
    if (!Array.isArray(parsed.issues)) return undefined;
    return { schemaVersion: 1, ownerId: userId, generatedAt: String(parsed.generatedAt ?? ''),
      issues: parsed.issues.filter((row): row is InspectionReportIssue => !!row && typeof row === 'object'
        && typeof row.id === 'string' && typeof row.key === 'string' && typeof row.summary === 'string') };
  } catch { return undefined; }
}

function skillExists(uid: string, skillId: string): boolean {
  try { return fs.statSync(path.join(userSkillsDir(uid), skillId, 'SKILL.md')).isFile(); } catch { return false; }
}

export async function inspectTwoHomes(
  userId: string,
  options: { signal?: AbortSignal; createCandidates?: boolean } = {},
): Promise<TwoHomesInspectionResult> {
  const result: TwoHomesInspectionResult = {
    scanned: { skills: 0, objects: 0, candidates: 0 },
    issues: [],
    candidates: [],
    errors: [],
  };
  if (!safeId(userId)) { result.errors.push('invalid user'); return result; }
  const doc = loadCognitionStoreSync(userId);
  const compatibility = doc.compatibility;
  const assets = (compatibility?.records['ability-assets'] ?? {}) as Record<string, Record<string, unknown>>;
  const candidates = (compatibility?.records.candidates ?? {}) as Record<string, Record<string, unknown>>;
  const issue = (row: TwoHomesInspectionIssue) => { if (!options.signal?.aborted) result.issues.push(row); };

  if (compatibility?.assetRetirement && Object.keys(assets).length) {
    issue({ key: 'asset-store-leftover', kind: 'asset_store_leftover', severity: 'high',
      summary: '旧资产读口已退休，兼容记录仍有残留', detail: `${Object.keys(assets).length} 条` });
  }

  const homeIds = doc.homes.map((entry) => entry.home);
  if (!homeIds.includes('ontology') || !homeIds.includes('skill') || homeIds.some((home) => resolveHome(home) === 'retired')) {
    issue({ key: 'home-registry', kind: 'home_registry_invalid', severity: 'high', summary: '家注册表不是两家', detail: homeIds.join(',') });
  }

  const references = Object.values(doc.ontology?.records ?? {}).filter((record) => record.kind === 'reference'
    && record.id.startsWith(SKILL_REFERENCE_PREFIX)
    && record.status === 'active');
  const assetExists = (id: string): boolean => Object.hasOwn(doc.objects, id)
    || Object.hasOwn(assets, id)
    || references.some((ref) => ref.kind === 'reference' && ref.targetRecordId === id);
  result.scanned.skills = references.length;
  for (const reference of references) {
    if (reference.kind !== 'reference' || !reference.targetRecordId) continue;
    const skillId = reference.targetRecordId;
    if (!skillExists(userId, skillId)) {
      issue({ key: `skill-ref:${skillId}`, kind: 'skill_reference_missing', severity: 'high',
        summary: `SKILL 指针指向缺失的技能：${skillId}`, detail: `reference=${reference.id}` });
      continue;
    }
    if (reference.versionPolicy === 'pinned' && reference.targetVersion) {
      const assetId = reference.source.kind === 'legacy' ? reference.source.refs?.[0]?.id : undefined;
      const asset = assetId ? assets[assetId] : undefined;
      const object = assetId ? doc.objects[assetId] : undefined;
      const activeVersion = object ? Number(object.activeVersion ?? object.version)
        : asset ? Number(asset.activeVersion ?? asset.version) : undefined;
      if (activeVersion !== undefined && activeVersion !== reference.targetVersion) {
        issue({ key: `skill-version:${skillId}:${reference.targetVersion}`, kind: 'skill_reference_version_drift', severity: 'medium',
          summary: `SKILL 指针版本与实际资产不一致：${skillId}`, detail: `pinned=${reference.targetVersion}; active=${activeVersion}` });
      }
    }
  }

  for (const object of Object.values(doc.objects)) {
    result.scanned.objects++;
    if (resolveHome(object.home) === 'retired') {
      issue({ key: `retired-object:${object.id}`, kind: 'retired_home_object', severity: 'low',
        summary: `退役家仍有对象：${object.id}`, detail: object.home });
      continue;
    }
    // 退休后第一类对象不再有 managedSource；缺 assetType 会让管理面无法
    // 判断它对应哪一类知识。
    if (!object.managedSource && !object.assetType) {
      issue({ key: `object-asset-type:${object.id}`, kind: 'object_asset_type_missing', severity: 'medium',
        summary: `知识条目缺少管理类型：${object.id}`, detail: object.kind });
    }
    if (!object.managedSource?.startsWith('recall:')) continue;
    const assetId = object.managedSource.slice('recall:'.length);
    const asset = assets[assetId];
    if (!asset) {
      issue({ key: `object-source:${object.id}`, kind: 'object_source_missing', severity: 'medium',
        summary: `本体对象来源已消失：${object.id}`, detail: `asset=${assetId}` });
      continue;
    }
    if (compatibility?.twoHomes && (String(asset.type) === 'template' || String(asset.type) === 'skill_method')) {
      issue({ key: `skill-body-duplicate:${object.id}`, kind: 'skill_body_duplicate', severity: 'high',
        summary: `SKILL 正文仍在本体对象里：${object.id}`, detail: `type=${String(asset.type)}` });
    }
  }

  for (const [id, candidate] of Object.entries(candidates)) {
    result.scanned.candidates++;
    const mergedInto = typeof candidate.mergedInto === 'string' ? candidate.mergedInto : '';
    if (mergedInto && !Object.hasOwn(candidates, mergedInto)) {
      issue({ key: `candidate-merge:${id}`, kind: 'candidate_lineage_dangling', severity: 'medium',
        summary: `候选取代链断裂：${id}`, detail: `mergedInto=${mergedInto}` });
    }
    const targetAssetId = typeof candidate.targetAssetId === 'string' ? candidate.targetAssetId : '';
    if (targetAssetId && !assetExists(targetAssetId)) {
      issue({ key: `candidate-target:${id}`, kind: 'candidate_lineage_dangling', severity: 'medium',
        summary: `候选改进对象不存在：${id}`, detail: `targetAssetId=${targetAssetId}` });
    }
    const promotedAssetId = typeof candidate.promotedAssetId === 'string' ? candidate.promotedAssetId : '';
    if (promotedAssetId && !assetExists(promotedAssetId)) {
      issue({ key: `candidate-promoted:${id}`, kind: 'candidate_lineage_dangling', severity: 'medium',
        summary: `候选晋升去向不存在：${id}`, detail: `promotedAssetId=${promotedAssetId}` });
    }
  }

  // 被中断的巡检不覆盖上一份完整报告，也不建半套候选：部分结果当结论会
  // 把「没扫到」误记成「已修好」。
  if (options.signal?.aborted) {
    result.errors.push('inspection aborted; report and candidates unchanged');
    return result;
  }

  const previous = readTwoHomesInspectionReport(userId);
  const at = nowIso();
  const currentKeys = new Set(result.issues.map((row) => row.key));
  const openRows: InspectionReportIssue[] = result.issues.map((row) => {
    const id = candidateKey(row);
    const prior = previous?.issues.find((entry) => entry.key === row.key);
    return { id, ...row, status: 'open', createdAt: prior?.createdAt ?? at, updatedAt: at };
  });
  // 本轮不再出现的 issue 标 resolved 并保留历史：只覆盖会丢掉「修好了什么」，
  // 界面也无从判断一条建议是否已经处理完。
  const resolvedRows: InspectionReportIssue[] = (previous?.issues ?? [])
    .filter((entry) => !currentKeys.has(entry.key) && entry.status !== 'resolved')
    .map((entry) => ({ ...entry, status: 'resolved', resolvedAt: at, updatedAt: at }));
  const rows = [...openRows, ...resolvedRows].slice(0, 500);

  try {
    fs.mkdirSync(path.dirname(inspectionReportPath(userId)), { recursive: true });
    writeTextAtomicSync(inspectionReportPath(userId), JSON.stringify({
      schemaVersion: 1, ownerId: userId, generatedAt: at, issues: rows,
    }, null, 2) + '\n');
  } catch (error) {
    result.errors.push(`inspection report write failed: ${(error as Error).message}`);
  }

  if (options.createCandidates !== false && openRows.length && !cognitionAbilityAssetsRetired(userId)) {
    // 修正建议必须进候选池才可能被确认与结晶：只写一份 JSON 等于发现了问题
    // 却没有任何可执行出口。统一走单入口（受控准入 + 授权门）。
    try {
      const { submitCognitionCandidate } = await import('./candidate-submission');
      const { normalizeCognitionSourceRefsForWrite } = await import('../recall/source-service');
      const refs = normalizeCognitionSourceRefsForWrite([
        { kind: 'ontology', id: 'two-homes-inspection', title: '两家一致性巡检' },
      ]);
      for (const row of openRows) {
        if (options.signal?.aborted) break;
        try {
          const saved = await submitCognitionCandidate(userId, {
            rawStatement: true,
            judgment: `${row.summary}\n${row.detail}`.slice(0, 2_000),
            value: '修正两家知识的一致性、指针与血缘，避免后续读到失效或重复内容。',
            summary: row.summary.slice(0, 200),
            suggestedType: 'cognition',
            suggestedScope: 'general',
            suggestedAction: 'create',
            // 巡检属于结构性修正：一律人工确认，不给夜间自动晋升开口子。
            risk: 'medium',
            captureKey: `two-homes-inspection-${row.id}`,
            inspectionProvenance: {
              kind: 'two_homes_inspection', schemaVersion: 1, ownerId: userId,
              issueKey: row.key, issueId: row.id, generatedAt: at,
            },
            sourceRefs: refs,
            evidenceRefs: refs,
          });
          result.candidates.push(saved.id);
        } catch (error) {
          result.errors.push(`inspection candidate ${row.id}: ${(error as Error).message}`);
        }
      }
    } catch (error) {
      result.errors.push(`inspection candidate submission unavailable: ${(error as Error).message}`);
    }
  }
  return result;
}

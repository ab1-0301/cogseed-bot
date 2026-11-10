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
import { resolveHome } from '../cognition_kernel/home-aliases';
import { SKILL_REFERENCE_PREFIX } from '../cognition/skill-home';

export interface TwoHomesInspectionIssue {
  key: string;
  kind: 'skill_reference_missing' | 'skill_reference_version_drift' | 'skill_body_duplicate'
    | 'object_source_missing' | 'candidate_lineage_dangling' | 'retired_home_object' | 'home_registry_invalid';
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

  const homeIds = doc.homes.map((entry) => entry.home);
  if (!homeIds.includes('ontology') || !homeIds.includes('skill') || homeIds.some((home) => resolveHome(home) === 'retired')) {
    issue({ key: 'home-registry', kind: 'home_registry_invalid', severity: 'high', summary: '家注册表不是两家', detail: homeIds.join(',') });
  }

  const references = Object.values(doc.ontology?.records ?? {}).filter((record) => record.kind === 'reference' && record.id.startsWith(SKILL_REFERENCE_PREFIX));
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
      const activeVersion = asset ? Number(asset.activeVersion ?? asset.version) : undefined;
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
    if (targetAssetId && !Object.hasOwn(assets, targetAssetId) && !references.some((ref) => ref.kind === 'reference' && ref.targetRecordId === targetAssetId)) {
      issue({ key: `candidate-target:${id}`, kind: 'candidate_lineage_dangling', severity: 'medium',
        summary: `候选改进对象不存在：${id}`, detail: `targetAssetId=${targetAssetId}` });
    }
    const promotedAssetId = typeof candidate.promotedAssetId === 'string' ? candidate.promotedAssetId : '';
    if (promotedAssetId && !Object.hasOwn(assets, promotedAssetId)) {
      issue({ key: `candidate-promoted:${id}`, kind: 'candidate_lineage_dangling', severity: 'medium',
        summary: `候选晋升去向不存在：${id}`, detail: `promotedAssetId=${promotedAssetId}` });
    }
  }

  if (options.createCandidates !== false) {
    const pathFile = path.join(userCognitionDir(userId), 'two-homes-inspection.json');
    let previous: Array<{ id: string; key: string; createdAt: string }> = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(pathFile, 'utf8')) as { issues?: Array<{ id?: string; key?: string; createdAt?: string }> };
      previous = (parsed.issues ?? []).filter((row) => typeof row.id === 'string' && typeof row.key === 'string' && typeof row.createdAt === 'string') as typeof previous;
    } catch { /* 首次巡检 */ }
    const at = nowIso();
    const issues = result.issues.map((row) => {
      const id = candidateKey(row);
      const prior = previous.find((entry) => entry.key === row.key);
      result.candidates.push(id);
      return { id, ...row, status: 'proposed' as const, createdAt: prior?.createdAt ?? at };
    });
    try {
      fs.mkdirSync(path.dirname(pathFile), { recursive: true });
      writeTextAtomicSync(pathFile, JSON.stringify({ schemaVersion: 1, ownerId: userId, generatedAt: at, issues }, null, 2) + '\n');
    } catch (error) {
      result.errors.push(`inspection report write failed: ${(error as Error).message}`);
    }
  }
  return result;
}

/**
 * 旧 recall ability-assets 退役：把 7 条资产（6 条陈述/规则 + 1 条模板）
 * 的读取来源切到 doc.objects + SKILL，并把版本/审计支撑账迁到本体目录。
 *
 * 只搬不改义：对象保留原 id、正文、边界、版本与授权指纹；模板正文留在
 * SKILL 包，本体只保留指针。迁移前整目录备份，marker 幂等；验证通过后
 * 才允许删除旧文件。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { userCloudRoot, userLocalRoot, userSkillsDir } from '../../paths';
import { nowIso, safeId, writeTextAtomicSync } from '../../storage';
import { loadCognitionStoreSync, editCognitionDocument } from '../cognition_kernel/store';
import { withCognitionTransition } from '../cognition_bridge';
import { assetRecordToObjectFields, findSkillAlias, objectToAssetRecord } from './object-compat';
import { upsertSkillReference } from './skill-home';
import type { CognitionObject } from '../cognition_kernel/object-model';
import type { RecallAbilityAssetRecord } from '../recall/candidate-service';

export const ASSET_RETIREMENT_VERSION = 1;
const TEMPLATE_ASSET_ID = 'aa-dd8f9351d80857eb466c969a';

interface AssetBaseline {
  records: Record<string, Record<string, unknown>>;
  versionLines: Record<string, number>;
  versionExpected: Record<string, number>;
  auditLines: Record<string, number>;
}

export interface AssetRetirementReport {
  at: string;
  uid: string;
  dryRun: boolean;
  alreadyRetired: boolean;
  backupDir?: string;
  retired: string[];
  skills: string[];
  objects: string[];
  missing: string[];
  versionLines: Record<string, number>;
  auditLines: Record<string, number>;
  differences: string[];
  errors: string[];
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function assertUid(uid: string): void {
  if (!safeId(uid)) throw new Error('invalid uid');
}

export function assetRetirementMarkerPath(uid: string): string {
  return path.join(userLocalRoot(uid), 'migrations', `cognition-asset-retirement-v${ASSET_RETIREMENT_VERSION}.json`);
}

export function findLatestRetirementBackup(uid: string): string | undefined {
  try {
    const names = fs.readdirSync(userCloudRoot(uid))
      .filter((name) => name.startsWith('cognition-asset-retirement-backup-'))
      .sort()
      .reverse();
    return names.length ? path.join(userCloudRoot(uid), names[0]) : undefined;
  } catch {
    return undefined;
  }
}

function copyTree(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: true });
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeTextAtomicSync(file, JSON.stringify(value, null, 2) + '\n');
}

function readJsonl(file: string): Array<Record<string, unknown>> {
  if (!fs.existsSync(file)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const text of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!text.trim()) continue;
    try { out.push(JSON.parse(text) as Record<string, unknown>); } catch { /* 坏行不阻断迁移，原样保留在旧备份 */ }
  }
  return out;
}

function oldVersionPath(uid: string, assetId: string): string {
  return path.join(userCloudRoot(uid), 'recall', 'jsonl', 'ability-asset-versions', `${assetId}.jsonl`);
}

function oldAuditPath(uid: string, assetId: string): string {
  return path.join(userCloudRoot(uid), 'recall', 'jsonl', 'ability-asset-audit', `${assetId}.jsonl`);
}

function newVersionPath(uid: string, assetId: string): string {
  return path.join(userCloudRoot(uid), 'cognition', 'asset-versions', `${assetId}.jsonl`);
}

function newAuditPath(uid: string, assetId: string): string {
  return path.join(userCloudRoot(uid), 'cognition', 'asset-audit', `${assetId}.jsonl`);
}

function stagingDirectory(uid: string): string {
  return path.join(userCloudRoot(uid), 'recall', 'records', 'ability-assets');
}

function baselineFor(uid: string, records: Record<string, Record<string, unknown>>): AssetBaseline {
  const versionLines: Record<string, number> = {};
  const versionExpected: Record<string, number> = {};
  const auditLines: Record<string, number> = {};
  for (const id of Object.keys(records)) {
    const versions = readJsonl(oldVersionPath(uid, id));
    const audits = readJsonl(oldAuditPath(uid, id));
    versionLines[id] = versions.length;
    versionExpected[id] = Math.max(1, versions.length);
    auditLines[id] = audits.length;
  }
  return { records, versionLines, versionExpected, auditLines };
}

/** 版本/审计先迁：主档切换失败时旧读路径仍完整，重跑幂等。 */
function migrateAssetLedgers(uid: string, records: Record<string, RecallAbilityAssetRecord>): void {
  for (const [id, record] of Object.entries(records)) {
    const versions = readJsonl(oldVersionPath(uid, id));
    const deduped = new Map<string, Record<string, unknown>>();
    for (const line of versions) deduped.set(String(line.version ?? line.id ?? deduped.size), line);
    if (!deduped.size) {
      deduped.set('1', {
        schemaVersion: 1, ownerId: uid, id: `${id}-v1`, assetId: id, version: '1',
        at: String(record.createdAt ?? nowIso()), reason: 'retirement-baseline', snapshot: record,
      });
    }
    const target = newVersionPath(uid, id);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeTextAtomicSync(target, [...deduped.values()].map((line) => JSON.stringify(line)).join('\n') + '\n');
    const audits = readJsonl(oldAuditPath(uid, id));
    if (audits.length) {
      const auditTarget = newAuditPath(uid, id);
      fs.mkdirSync(path.dirname(auditTarget), { recursive: true });
      writeTextAtomicSync(auditTarget, audits.map((line) => JSON.stringify(line)).join('\n') + '\n');
    }
  }
}

/** 在主档里完成对象第一类化与兼容记录清理。 */
async function commitRetirement(uid: string, records: Record<string, RecallAbilityAssetRecord>, backupDir: string): Promise<void> {
  await withCognitionTransition(uid, async () => {
    await editCognitionDocument(uid, (doc) => {
      const c = doc.compatibility;
      if (!c) throw new Error('missing cognition compatibility state');
      for (const record of Object.values(records)) {
        if (record.type === 'template' || record.type === 'skill_method') {
          delete doc.objects[record.id];
          continue;
        }
        const fields = assetRecordToObjectFields(record);
        const existing = doc.objects[record.id];
        if (existing) {
          const { assetMeta, evidenceRefs: _evidenceRefs, ...core } = fields;
          Object.assign(existing, core);
          delete existing.managedSource;
          if (assetMeta) existing.assetMeta = { ...(existing.assetMeta ?? {}), ...assetMeta };
        } else {
          Object.defineProperty(doc.objects, record.id, {
            value: { id: record.id, home: 'ontology', kind: fields.kind ?? 'assertion', origin: 'import', ...fields } as CognitionObject,
            writable: true, enumerable: true, configurable: true,
          });
        }
      }
      c.assetRetirement = {
        version: ASSET_RETIREMENT_VERSION,
        at: nowIso(),
        backupDir,
        retiredIds: Object.keys(records),
        templateSkillId: 'cognition-asset-template',
      };
      delete c.records['ability-assets'];
      doc.updatedAt = nowIso();
    }, { skipVersionJournal: true });
  });
}


export async function retireRecallAbilityAssets(uid: string, options: { dryRun: boolean }): Promise<AssetRetirementReport> {
  assertUid(uid);
  const report: AssetRetirementReport = {
    at: nowIso(), uid, dryRun: options.dryRun, alreadyRetired: false,
    retired: [], skills: [], objects: [], missing: [], versionLines: {}, auditLines: {}, differences: [], errors: [],
  };
  const doc = loadCognitionStoreSync(uid);
  const c = doc.compatibility;
  if (!c) { report.errors.push('missing cognition compatibility state'); return report; }
  report.alreadyRetired = Boolean(c.assetRetirement);
  const records = (c.records['ability-assets'] ?? {}) as Record<string, RecallAbilityAssetRecord>;
  const baseline = baselineFor(uid, records as unknown as Record<string, Record<string, unknown>>);
  report.retired = Object.keys(records);
  report.versionLines = baseline.versionLines;
  report.auditLines = baseline.auditLines;
  if (c.assetRetirement) {
    // 已退休：只做只读核对，不再写盘。
    for (const id of report.retired) {
      if (records[id]?.type === 'template' || records[id]?.type === 'skill_method') {
        const alias = findSkillAlias(uid, id);
        if (alias) report.skills.push(alias.skillId);
        else report.missing.push(id);
      } else if (doc.objects[id]) report.objects.push(id);
      else report.missing.push(id);
    }
    return report;
  }
  if (options.dryRun) {
    for (const id of report.retired) {
      if (records[id].type === 'template' || records[id].type === 'skill_method') report.skills.push('cognition-asset-template');
      else report.objects.push(id);
    }
    return report;
  }

  const backupDir = path.join(userCloudRoot(uid), `cognition-asset-retirement-backup-${stamp()}`);
  for (const dir of ['cognition', 'recall', 'skills']) copyTree(path.join(userCloudRoot(uid), dir), path.join(backupDir, dir));
  writeJsonAtomic(path.join(backupDir, 'baseline.json'), baseline);
  report.backupDir = backupDir;

  try {
    migrateAssetLedgers(uid, records);
    await commitRetirement(uid, records, backupDir);
    // 模板指针回填：refs 指向旧资产 id，版本钉在迁移时的 activeVersion。
    for (const record of Object.values(records)) {
      if (record.type !== 'template' && record.type !== 'skill_method') continue;
      const skillId = TEMPLATE_ASSET_ID === record.id ? 'cognition-asset-template' : undefined;
      if (!skillId) continue;
      await upsertSkillReference(uid, {
        skillId,
        assetId: record.id,
        assetVersion: Number(record.activeVersion ?? record.version) || undefined,
      });
    }
    writeJsonAtomic(assetRetirementMarkerPath(uid), {
      version: ASSET_RETIREMENT_VERSION, at: nowIso(), backupDir, retired: report.retired,
    });
  } catch (error) {
    report.errors.push((error as Error).message);
    return report;
  }

  const after = loadCognitionStoreSync(uid);
  for (const id of report.retired) {
    if (records[id].type === 'template' || records[id].type === 'skill_method') {
      const alias = findSkillAlias(uid, id);
      if (alias) report.skills.push(alias.skillId);
      else report.missing.push(id);
    } else if (after.objects[id]) report.objects.push(id);
    else report.missing.push(id);
  }
  return report;
}

function withoutVolatile(record: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...record };
  for (const key of ['updatedAt', 'pendingVersionSnapshots', 'recommendationAt', 'home', 'homeKind', 'skillId']) delete copy[key];
  // 空数组与缺省在管理面上等价；迁移只核对语义，不把「有没有传空数组」当差异。
  for (const [key, value] of Object.entries(copy)) if (Array.isArray(value) && value.length === 0) delete copy[key];
  return copy;
}

export interface AssetRetirementVerifyResult {
  ok: boolean;
  backupDir?: string;
  checked: number;
  differences: string[];
  errors: string[];
}

export async function verifyRecallAbilityAssetRetirement(uid: string): Promise<AssetRetirementVerifyResult> {
  assertUid(uid);
  const result: AssetRetirementVerifyResult = { ok: false, checked: 0, differences: [], errors: [] };
  const doc = loadCognitionStoreSync(uid);
  const c = doc.compatibility;
  if (!c?.assetRetirement) { result.errors.push('retirement marker missing'); return result; }
  result.backupDir = c.assetRetirement.backupDir;
  const baselineFile = result.backupDir ? path.join(result.backupDir, 'baseline.json') : undefined;
  if (!baselineFile || !fs.existsSync(baselineFile)) { result.errors.push('retirement baseline missing'); return result; }
  const baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf8')) as AssetBaseline;
  const records = baseline.records as unknown as Record<string, RecallAbilityAssetRecord>;
  for (const [id, record] of Object.entries(records)) {
    result.checked += 1;
    if (record.type === 'template' || record.type === 'skill_method') {
      const alias = findSkillAlias(uid, id);
      if (!alias) { result.differences.push(`${id}: skill alias missing`); continue; }
      const expectedVersion = String(record.activeVersion ?? record.version);
      if (String(alias.targetVersion ?? '') && String(alias.targetVersion) !== expectedVersion) {
        result.differences.push(`${id}: skill version ${String(alias.targetVersion)} != ${expectedVersion}`);
      }
      const skillFile = path.join(userSkillsDir(uid), alias.skillId, 'SKILL.md');
      if (!fs.existsSync(skillFile)) { result.differences.push(`${id}: SKILL.md missing`); continue; }
      const body = fs.readFileSync(skillFile, 'utf8');
      const statement = String(record.statement ?? '').trim();
      if (statement && !body.includes(statement)) result.differences.push(`${id}: template body not found in SKILL.md`);
      continue;
    }
    const object = doc.objects[id];
    if (!object) { result.differences.push(`${id}: object missing`); continue; }
    const current = objectToAssetRecord(uid, object) as unknown as Record<string, unknown>;
    if (!isDeepStrictEqual(withoutVolatile(current), withoutVolatile(record as unknown as Record<string, unknown>))) {
      result.differences.push(`${id}: record differs after object round-trip`);
    }
    const versionCount = readJsonl(newVersionPath(uid, id)).length;
    const expected = baseline.versionExpected[id] ?? 0;
    if (versionCount < expected) result.differences.push(`${id}: version lines ${versionCount} < ${expected}`);
    const auditCount = readJsonl(newAuditPath(uid, id)).length;
    if (auditCount < (baseline.auditLines[id] ?? 0)) result.differences.push(`${id}: audit lines ${auditCount} < ${baseline.auditLines[id]}`);
  }
  if (c.records['ability-assets'] && Object.keys(c.records['ability-assets']).length) {
    result.differences.push('compatibility ability-assets still present');
  }
  result.ok = result.differences.length === 0 && result.errors.length === 0;
  return result;
}

export interface AssetRetirementDeleteResult {
  ok: boolean;
  removed: string[];
  errors: string[];
}

export async function deleteRetiredAbilityAssetFiles(uid: string): Promise<AssetRetirementDeleteResult> {
  assertUid(uid);
  const result: AssetRetirementDeleteResult = { ok: false, removed: [], errors: [] };
  const doc = loadCognitionStoreSync(uid);
  if (!doc.compatibility?.assetRetirement) { result.errors.push('retirement marker missing; run apply first'); return result; }
  const targets = [
    stagingDirectory(uid),
    path.join(userCloudRoot(uid), 'recall', 'jsonl', 'ability-asset-versions'),
    path.join(userCloudRoot(uid), 'recall', 'jsonl', 'ability-asset-audit'),
    path.join(userCloudRoot(uid), 'cognition', 'assets.json'),
  ];
  for (const target of targets) {
    try {
      if (!fs.existsSync(target)) continue;
      fs.rmSync(target, { recursive: true, force: true });
      result.removed.push(target);
    } catch (error) {
      result.errors.push(`${target}: ${(error as Error).message}`);
    }
  }
  result.ok = result.errors.length === 0;
  return result;
}

export interface AssetRetirementRollbackResult {
  ok: boolean;
  restoredFrom?: string;
  errors: string[];
}

export async function rollbackRecallAbilityAssetRetirement(uid: string, backupDir: string): Promise<AssetRetirementRollbackResult> {
  assertUid(uid);
  const result: AssetRetirementRollbackResult = { ok: false, errors: [] };
  if (!backupDir || !fs.existsSync(backupDir)) { result.errors.push('backup dir not found'); return result; }
  try {
    for (const dir of ['cognition', 'recall', 'skills']) {
      const src = path.join(backupDir, dir);
      if (!fs.existsSync(src)) continue;
      const dest = path.join(userCloudRoot(uid), dir);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(src, dest, { recursive: true });
    }
    fs.rmSync(assetRetirementMarkerPath(uid), { force: true });
    result.ok = true;
    result.restoredFrom = backupDir;
  } catch (error) {
    result.errors.push((error as Error).message);
  }
  return result;
}

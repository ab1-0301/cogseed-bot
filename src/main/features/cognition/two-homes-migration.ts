/**
 * 两家存储迁移：旧 7 家主档 → ontology/skill 两家。
 *
 * 只搬不改义：6 条陈述性资产原样留在 doc.objects（home=ontology），
 * template/skill_method 逐字搬进 SKILL 正文+本体 reference 指针；
 * 9 条候选零改动；旧 ability-assets 兼容记录保留只读一版。
 * dry-run 零写盘；apply 先整目录备份再原子提交；marker 保证幂等。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { userCloudRoot, userLocalRoot, userSkillsDir } from '../../paths';
import { nowIso, safeId, writeTextAtomicSync } from '../../storage';
import { createLogger } from '../../logger';
import { cognitionStorePath, editCognitionDocument, loadCognitionStoreSync } from '../cognition_kernel/store';
import { withCognitionTransition, recoverCognitionProjection } from '../cognition_bridge';
import { resolveHome } from '../cognition_kernel/home-aliases';
import {
  normalizeHomeRegistry,
  type CognitionObject,
  type CognitionStoreDocument,
  type HomeRegistryEntry,
} from '../cognition_kernel/object-model';
import { emptyOntologyDocument, type OntologyRecord } from './ontology/model';
import { shadowCompareTwoHomes } from './two-homes-shadow';

const log = createLogger('cognition.two-homes-migration');

export const TWO_HOMES_MIGRATION_VERSION = 1;
const TWO_HOMES_SKILLS_MODULE_ID = 'mod-skills';

export interface TwoHomesMigrationBaseline {
  schemaVersion: 1;
  at: string;
  uid: string;
  homes: HomeRegistryEntry[];
  objects: Record<string, CognitionObject>;
  assets: Record<string, Record<string, unknown>>;
  candidates: Record<string, Record<string, unknown>>;
  skills: Array<{ id: string; name: string; bodySha256: string }>;
  /** 迁移前的本体记录与修订号。迁移只允许新增 SKILL 描述指针，既有记录
   *  必须逐条不变——影子读靠这份基线判「迁移是否动过用户本体」。 */
  ontology?: { revision: number; records: Record<string, unknown> };
}

export interface TwoHomesMigrationReport {
  at: string;
  uid: string;
  dryRun: boolean;
  alreadyMigrated: boolean;
  backupDir?: string;
  baselinePath?: string;
  homesBefore: string[];
  homesAfter: string[];
  assets: { total: number; toOntology: string[]; toSkill: string[]; retired: string[] };
  candidates: { total: number; changed: string[] };
  skillPackages: { created: string[]; skipped: string[]; failed: string[] };
  references: { created: string[]; skipped: string[]; failed: string[] };
  objects: { retained: string[]; removed: string[] };
  differences: { added: number; updated: number; removed: number; unchanged: number };
  errors: string[];
}

function assertUid(uid: string): void {
  if (!safeId(uid)) throw new Error('invalid uid');
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

export function twoHomesMigrationMarkerPath(uid: string): string {
  return path.join(userLocalRoot(uid), 'migrations', `cognition-two-homes-v${TWO_HOMES_MIGRATION_VERSION}.json`);
}

function latestBackupDir(uid: string): string | undefined {
  try {
    const names = fs.readdirSync(userCloudRoot(uid)).filter((name) => name.startsWith('cognition-two-homes-backup-')).sort().reverse();
    return names.length ? path.join(userCloudRoot(uid), names[0]) : undefined;
  } catch {
    return undefined;
  }
}

function readRawPersistedHomes(uid: string): string[] {
  try {
    const raw = JSON.parse(fs.readFileSync(cognitionStorePath(uid), 'utf8')) as { homes?: unknown };
    return Array.isArray(raw.homes)
      ? raw.homes.map((entry) => String((entry as { home?: unknown })?.home ?? '')).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function skillBody(statement: string): string {
  return statement.replace(/^\n+/, '');
}

function escapeFrontmatter(value: string): string {
  return value.replace(/\n/g, ' ').replace(/"/g, '\\"');
}

/** 与 skills.ts::skillMdContent 的磁盘格式一致（只写 name/description + 正文）。 */
export function twoHomesSkillMd(title: string, statement: string): string {
  return `---\nname: "${escapeFrontmatter(title)}"\ndescription: ""\n---\n\n${skillBody(statement)}`;
}

export function splitSkillMdBody(text: string): string {
  if (!text.startsWith('---')) return text;
  const end = text.indexOf('---', 3);
  return end === -1 ? text : text.slice(end + 3).replace(/^\n+/, '');
}

function readSkillFrontmatterName(text: string, fallback: string): string {
  if (!text.startsWith('---')) return fallback;
  const end = text.indexOf('---', 3);
  if (end === -1) return fallback;
  const match = /^name:\s*"?([^"\n]+)"?\s*$/m.exec(text.slice(3, end));
  return match?.[1]?.trim() || fallback;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function listDiskSkills(uid: string): Array<{ id: string; name: string; bodySha256: string }> {
  const root = userSkillsDir(uid);
  let names: string[] = [];
  try { names = fs.readdirSync(root); } catch { return []; }
  const out: Array<{ id: string; name: string; bodySha256: string }> = [];
  for (const id of names) {
    if (!safeId(id)) continue;
    const file = path.join(root, id, 'SKILL.md');
    try {
      const text = fs.readFileSync(file, 'utf8');
      out.push({ id, name: readSkillFrontmatterName(text, id), bodySha256: sha256(splitSkillMdBody(text)) });
    } catch { /* 没有 SKILL.md 的目录不是技能 */ }
  }
  return out;
}

function copyTree(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: false, errorOnExist: false });
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeTextAtomicSync(file, JSON.stringify(value, null, 2) + '\n');
}

function moduleRecord(uid: string, at: string): OntologyRecord {
  return {
    id: TWO_HOMES_SKILLS_MODULE_ID,
    kind: 'module',
    version: 1,
    status: 'active',
    access: 'task',
    createdAt: at,
    updatedAt: at,
    source: { kind: 'legacy', label: 'two-homes-migration' },
    name: '技能',
    description: 'SKILL 正文的描述与指针；正文随技能包留磁盘目录。',
    scope: { kind: 'personal' },
    scopeNote: '系统结构模块，不承载用户知识正文。',
  } as OntologyRecord;
}

function referenceRecord(input: {
  uid: string;
  at: string;
  skillId: string;
  assetId?: string;
  assetVersion?: number;
  title: string;
}): OntologyRecord {
  const pinned = Number.isSafeInteger(input.assetVersion) && (input.assetVersion as number) > 0;
  return {
    id: `ref-skill-${input.skillId}`,
    kind: 'reference',
    version: 1,
    status: 'active',
    access: 'task',
    createdAt: input.at,
    updatedAt: input.at,
    source: {
      kind: 'legacy',
      label: 'two-homes-migration',
      ...(input.assetId ? { refs: [{ kind: 'asset' as const, id: input.assetId }] } : {}),
    },
    moduleId: TWO_HOMES_SKILLS_MODULE_ID,
    targetModuleId: TWO_HOMES_SKILLS_MODULE_ID,
    targetRecordId: input.skillId,
    versionPolicy: pinned ? 'pinned' : 'current',
    ...(pinned ? { targetVersion: input.assetVersion } : {}),
  } as OntologyRecord;
}

function writeSkillPackage(uid: string, asset: Record<string, unknown>, at: string): { status: 'created' | 'skipped' | 'failed'; error?: string } {
  const skillId = String(asset.id ?? '');
  if (!safeId(skillId)) return { status: 'failed', error: `invalid skill id: ${skillId || '(empty)'}` };
  const dir = path.join(userSkillsDir(uid), skillId);
  const file = path.join(dir, 'SKILL.md');
  const content = twoHomesSkillMd(String(asset.title ?? skillId), String(asset.statement ?? ''));
  try {
    if (fs.existsSync(file)) {
      const existing = fs.readFileSync(file, 'utf8');
      if (splitSkillMdBody(existing) === skillBody(String(asset.statement ?? ''))) return { status: 'skipped' };
      return { status: 'failed', error: `skill package already exists with different body: ${skillId}` };
    }
    fs.mkdirSync(dir, { recursive: true });
    writeTextAtomicSync(file, content);
    const meta = path.join(dir, '_meta.json');
    if (!fs.existsSync(meta)) writeJsonAtomic(meta, { status: 'approved' });
    try { fs.utimesSync(file, new Date(at), new Date(at)); } catch { /* best effort */ }
    return { status: 'created' };
  } catch (error) {
    return { status: 'failed', error: (error as Error).message };
  }
}

function plan(uid: string, doc: CognitionStoreDocument): {
  baseline: TwoHomesMigrationBaseline;
  assets: Record<string, Record<string, unknown>>;
  candidates: Record<string, Record<string, unknown>>;
  skillAssets: Array<Record<string, unknown>>;
  diskSkills: Array<{ id: string; name: string; bodySha256: string }>;
} {
  const c = doc.compatibility;
  if (!c) throw new Error('missing cognition compatibility state');
  const assets = (c.records['ability-assets'] ?? {}) as Record<string, Record<string, unknown>>;
  const candidates = (c.records.candidates ?? {}) as Record<string, Record<string, unknown>>;
  const skillAssets = Object.values(assets).filter((asset) => asset.type === 'template' || asset.type === 'skill_method');
  const diskSkills = listDiskSkills(uid);
  return {
    baseline: {
      schemaVersion: 1,
      at: nowIso(),
      uid,
      homes: doc.homes,
      objects: JSON.parse(JSON.stringify(doc.objects)) as Record<string, CognitionObject>,
      assets: JSON.parse(JSON.stringify(assets)),
      candidates: JSON.parse(JSON.stringify(candidates)),
      skills: diskSkills,
      ontology: {
        revision: Number(doc.ontology?.revision ?? 0),
        records: JSON.parse(JSON.stringify(doc.ontology?.records ?? {})) as Record<string, unknown>,
      },
    },
    assets,
    candidates,
    skillAssets,
    diskSkills,
  };
}

export async function migrateCognitionTwoHomes(
  uid: string,
  options: { dryRun: boolean },
): Promise<TwoHomesMigrationReport> {
  assertUid(uid);
  const at = new Date().toISOString();
  const doc = loadCognitionStoreSync(uid);
  const c = doc.compatibility;
  const base: TwoHomesMigrationReport = {
    at, uid, dryRun: options.dryRun, alreadyMigrated: Boolean(c?.twoHomes),
    homesBefore: readRawPersistedHomes(uid),
    homesAfter: normalizeHomeRegistry(doc.homes).map((entry) => entry.home),
    assets: { total: 0, toOntology: [], toSkill: [], retired: [] },
    candidates: { total: 0, changed: [] },
    skillPackages: { created: [], skipped: [], failed: [] },
    references: { created: [], skipped: [], failed: [] },
    objects: { retained: [], removed: [] },
    differences: { added: 0, updated: 0, removed: 0, unchanged: 0 },
    errors: [],
  };
  if (!c) { base.errors.push('missing cognition compatibility state'); return base; }
  if (c.mode !== 'unified') { base.errors.push(`compatibility mode is ${c.mode}; require unified`); return base; }
  if (c.twoHomes) {
    base.alreadyMigrated = true;
    // 迁移已生效但 marker 可能因崩溃/写失败缺失；补写 marker 便于下次复核。
    if (!options.dryRun && !fs.existsSync(twoHomesMigrationMarkerPath(uid))) {
      base.backupDir = latestBackupDir(uid);
      writeJsonAtomic(twoHomesMigrationMarkerPath(uid), {
        version: TWO_HOMES_MIGRATION_VERSION,
        at: c.twoHomes.at,
        alreadyMigrated: true,
        backupDir: base.backupDir,
        report: base,
      });
    }
    return base;
  }

  const { baseline, assets, candidates, skillAssets, diskSkills } = plan(uid, doc);
  base.assets.total = Object.keys(assets).length;
  base.candidates.total = Object.keys(candidates).length;
  const migratedSkillIds = new Set(skillAssets.map((asset) => String(asset.id)));

  for (const asset of Object.values(assets)) {
    const id = String(asset.id);
    const type = String(asset.type);
    if (type === 'template' || type === 'skill_method') base.assets.toSkill.push(id);
    else if (resolveHome(typeToHome(type)) === 'ontology') base.assets.toOntology.push(id);
    else base.assets.retired.push(id);
  }

  if (options.dryRun) {
    base.objects.retained = Object.values(doc.objects).filter((object) => resolveHome(object.home) === 'ontology').map((object) => object.id);
    base.objects.removed = Object.keys(doc.objects).filter((id) => migratedSkillIds.has(id));
    return base;
  }

  const backupDir = path.join(userCloudRoot(uid), `cognition-two-homes-backup-${stamp()}`);
  try {
    for (const dir of ['cognition', 'recall', 'skills']) copyTree(path.join(userCloudRoot(uid), dir), path.join(backupDir, dir));
    const baselinePath = path.join(backupDir, 'baseline.json');
    writeJsonAtomic(baselinePath, baseline);
    base.backupDir = backupDir;
    base.baselinePath = baselinePath;
  } catch (error) {
    base.errors.push(`backup failed: ${(error as Error).message}`);
    return base;
  }

  // 先写 SKILL 正文；失败项不阻断其他资产，最终报告列出。
  const successfulSkillIds = new Set<string>();
  for (const asset of skillAssets) {
    const id = String(asset.id);
    const result = writeSkillPackage(uid, asset, at);
    if (result.status === 'created') base.skillPackages.created.push(id);
    else if (result.status === 'skipped') base.skillPackages.skipped.push(id);
    else { base.skillPackages.failed.push(id); base.errors.push(result.error ?? `skill package failed: ${id}`); continue; }
    successfulSkillIds.add(id);
  }

  try {
    await withCognitionTransition(uid, async () => {
      await editCognitionDocument(uid, (draft) => {
        const compatibility = draft.compatibility;
        if (!compatibility) throw new Error('missing compatibility state');
        if (compatibility.twoHomes) return false;
        draft.homes = normalizeHomeRegistry(draft.homes);
        const ontology = draft.ontology ?? emptyOntologyDocument(uid);
        if (!ontology.records[TWO_HOMES_SKILLS_MODULE_ID]) {
          ontology.records[TWO_HOMES_SKILLS_MODULE_ID] = moduleRecord(uid, at);
        }
        for (const [id, object] of Object.entries(draft.objects)) {
          const resolved = resolveHome(object.home);
          if (resolved === 'ontology') { object.home = 'ontology'; base.objects.retained.push(id); continue; }
          if (resolved === 'skill' && successfulSkillIds.has(id)) {
            delete draft.objects[id];
            base.objects.removed.push(id);
          }
        }
        const skillEntries = [
          ...skillAssets.filter((asset) => successfulSkillIds.has(String(asset.id))).map((asset) => ({
            skillId: String(asset.id),
            assetId: String(asset.id),
            assetVersion: Number(asset.activeVersion ?? asset.version),
            title: String(asset.title ?? asset.id),
          })),
          ...diskSkills
            .filter((skill) => !successfulSkillIds.has(skill.id))
            .map((skill) => ({ skillId: skill.id, title: skill.name, assetId: undefined, assetVersion: undefined })),
        ];
        for (const entry of skillEntries) {
          const ref = referenceRecord({ uid, at, ...entry });
          if (ontology.records[ref.id]) { base.references.skipped.push(entry.skillId); continue; }
          ontology.records[ref.id] = ref;
          base.references.created.push(entry.skillId);
        }
        draft.ontology = ontology;
        compatibility.twoHomes = {
          version: 1,
          at,
          ...(skillAssets[0] ? { templateAssetId: String(skillAssets[0].id) } : {}),
          migratedAssetIds: [...successfulSkillIds],
        };
        draft.updatedAt = at;
        return;
      });
    });
    await recoverCognitionProjection(uid, true);
  } catch (error) {
    base.errors.push(`commit failed: ${(error as Error).message}`);
    return base;
  }

  // 迁移后立刻跑一次影子读，把真实差异写进报告：`unchanged` 不再是
  // 「资产数 + 候选数」的估算，而是与迁移前基线逐条比对的结果。
  try {
    const shadow = shadowCompareTwoHomes(uid, baseline);
    base.differences = shadow.differences;
    if (!shadow.zeroDiff) {
      base.errors.push(`post-migration shadow diff: ${shadow.errors.slice(0, 3).join('; ') || 'nonzero differences'}`);
    }
  } catch (error) {
    base.differences.unchanged = Object.keys(assets).length + Object.keys(candidates).length;
    base.errors.push(`post-migration verify unavailable: ${(error as Error).message}`);
  }
  writeJsonAtomic(twoHomesMigrationMarkerPath(uid), { version: TWO_HOMES_MIGRATION_VERSION, at, backupDir, baselinePath: base.baselinePath, report: base });
  log.info('two homes migration applied', { uid, backupDir, toSkill: base.assets.toSkill.length, candidates: base.candidates.total });
  return base;
}

function typeToHome(type: string): string {
  if (type === 'template' || type === 'skill_method') return 'template';
  if (type === 'rule') return 'rule';
  if (type === 'personal' || type === 'fact') return 'personal_fact';
  return 'cognition';
}

export interface TwoHomesRollbackReport {
  ok: boolean;
  restoredFrom?: string;
  errors: string[];
}

export async function rollbackCognitionTwoHomes(uid: string, backupDir: string): Promise<TwoHomesRollbackReport> {
  assertUid(uid);
  const report: TwoHomesRollbackReport = { ok: false, errors: [] };
  if (!backupDir || !fs.existsSync(backupDir)) { report.errors.push('backup dir not found'); return report; }
  try {
    for (const dir of ['cognition', 'recall', 'skills']) {
      const src = path.join(backupDir, dir);
      if (!fs.existsSync(src)) continue;
      const dest = path.join(userCloudRoot(uid), dir);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(src, dest, { recursive: true });
    }
    fs.rmSync(twoHomesMigrationMarkerPath(uid), { force: true });
    report.ok = true;
    report.restoredFrom = backupDir;
  } catch (error) {
    report.errors.push((error as Error).message);
  }
  return report;
}

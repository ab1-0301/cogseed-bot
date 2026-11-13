/**
 * SKILL 自进化最小引擎：proposal → bounded patch → 三道门 → 人工确认 → staged。
 *
 * 边界（判断 E1/E2）：
 *   - 仅自建技能（<uid>/cloud/skills/<id>）；marketplace/内置技能一律拒绝；
 *   - 补丁有界：只改 SKILL.md / references/*.md，单次 ≤200 行、≤8k 字符；
 *   - 三道门：eval-cases 结构 → 安全扫描 → staged 封顶（绝不写 live 正文）；
 *   - 人工确认后仍只落 staged，不是生产发布。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { userLocalRoot, userSkillsDir } from '../../paths';
import { safeId } from '../../storage';
import { createLogger } from '../../logger';
import { validateSkillDir } from '../../quality';
import { scanSkillDir, scanVerdictBlocksInstall } from '../security/sentry-adapter';
import { confirmCognitionManagement } from '../cognition/management-confirmation';
import { getCustomSkillForUser, isSelfBuiltSkillForUser, assertCustomSkillIdAvailableForUser, deleteCustomSkillForUser } from '../skills';
import { unmarkSkillCognitionForUser } from '../cognition/skill-home';
import { captureSkillTree, materializeSkillTree } from '../skills/snapshot-service';
import { applySkillTreeVersion } from '../skills/version-mutation-service';
import { readSkillVersionEnvelope, writeSkillVersionEnvelope } from '../skills/version-store';
import { rollbackSkillToVersion } from '../skills/rollback-service';
import { writeReviewDecision } from '../cognition/review-decision';
import { validateMaterializedSkillPackage, validateSkillPackageFiles, type SkillPackageFile } from '../skills/package-builder';
import { runSkillEvals, type SkillEvalResult, type SkillEvalRunModel } from './eval-runner';

const log = createLogger('skill.evolution');

export const SKILL_EVOLUTION_VERSION = 1;
export const MAX_PATCH_FILE_CHARS = 8_000;
export const MAX_PATCH_LINES = 200;
export const MAX_SKILL_FILE_CHARS = 16_000;

export interface SkillEvolutionPatch {
  file: string;
  /** 精确替换；与 content 二选一。 */
  find?: string;
  replace?: string;
  /** 整文件写入；与 find/replace 二选一。 */
  content?: string;
}

export interface SkillEvolutionProposalInput {
  skillId: string;
  rationale: string;
  evidenceRefs?: string[];
  baseVersion?: string;
  patch: SkillEvolutionPatch;
}

export type SkillEvolutionMode = 'patch' | 'create';
export type SkillEvolutionGate = 'eval_cases' | 'security_scan' | 'staged_ceiling' | 'structure';

export interface SkillEvolutionProposal {
  schemaVersion: 1;
  id: string;
  skillId: string;
  mode?: SkillEvolutionMode;
  baseVersion: string;
  rationale: string;
  evidenceRefs: string[];
  patch?: SkillEvolutionPatch;
  files?: Array<{ path: string; contentHash: string }>;
  title?: string;
  status: 'staged' | 'rejected' | 'confirmed' | 'promoted' | 'rolled_back';
  gates: Array<{ gate: SkillEvolutionGate; ok: boolean; detail?: string }>;
  stagedDir?: string;
  cardId?: string;
  reviewIds?: string[];
  baseRevisionId?: string;
  baseManifestHash?: string;
  promotedVersion?: string;
  promotedRevisionId?: string;
  promotionMode?: 'kstar' | 'human';
  /** 晋升前用例检查结果；旧提案缺省。 */
  eval?: SkillEvalResult;
  createdAt: string;
  updatedAt: string;
}

export interface SkillEvolutionResult {
  proposalId: string;
  status: 'staged' | 'rejected';
  reasons: string[];
  stagedDir?: string;
}

export interface SkillEvolutionOptions {
  /** 测试/宿主注入；默认走 security/sentry-adapter。 */
  scan?: (dir: string) => Promise<{ blocked: boolean; detail?: string }>;
}

function customSkillDir(userId: string, skillId: string): string {
  return path.join(userSkillsDir(userId), skillId);
}

function evolutionRoot(userId: string, skillId: string): string {
  return path.join(userLocalRoot(userId), 'skill-evolution', skillId);
}

function isPatchableFile(file: string): boolean {
  return file === 'SKILL.md'
    || /^references\/[A-Za-z0-9_-]+\.md$/.test(file)
    || /^scripts\/[A-Za-z0-9_.-]+$/.test(file)
    || file === 'evals/evals.json';
}

function readJson<T>(file: string): T | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return null; }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function copyDir(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}

function evalCaseCount(dir: string): number | null {
  const file = path.join(dir, 'evals', 'evals.json');
  const parsed = readJson<{ cases?: unknown[] }>(file);
  return Array.isArray(parsed?.cases) ? parsed.cases.length : null;
}

/** live 与 staged 间内容不同的文件（相对路径，按内容哈希比）。
 *  封顶门用它证明补丁只动了声明的那个文件，没有把整包换掉。 */
function changedFiles(liveDir: string, stagedDir: string): string[] {
  const walk = (root: string, dir = root, out = new Map<string, string>()): Map<string, string> => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (entry.isDirectory()) walk(root, full, out);
      else if (entry.isFile()) out.set(rel, createHash('sha256').update(fs.readFileSync(full)).digest('hex'));
    }
    return out;
  };
  const live = walk(liveDir);
  const staged = walk(stagedDir);
  const changed: string[] = [];
  for (const [rel, hash] of staged) if (live.get(rel) !== hash) changed.push(rel);
  for (const rel of live.keys()) if (!staged.has(rel)) changed.push(rel);
  return changed.sort();
}

function resolvePatch(content: string, patch: SkillEvolutionPatch): string {
  if (patch.content !== undefined) {
    if (patch.content.length > MAX_PATCH_FILE_CHARS || patch.content.length > MAX_SKILL_FILE_CHARS) throw new Error('patch content exceeds size cap');
    return patch.content;
  }
  const find = String(patch.find ?? '');
  const replace = String(patch.replace ?? '');
  if (!find) throw new Error('patch find is required');
  if (find.length > MAX_PATCH_FILE_CHARS || replace.length > MAX_PATCH_FILE_CHARS) throw new Error('patch exceeds size cap');
  if (!content.includes(find)) throw new Error('patch find text not found in current file');
  return content.replace(find, replace);
}

function changedLineCount(before: string, after: string): number {
  const a = before.split('\n');
  const b = after.split('\n');
  let changed = 0;
  const max = Math.max(a.length, b.length);
  for (let index = 0; index < max; index += 1) if (a[index] !== b[index]) changed += 1;
  return changed;
}

function proposalIdFor(skillId: string, patch: SkillEvolutionPatch, at: string): string {
  return 'sev-' + createHash('sha256').update(JSON.stringify([skillId, patch, at])).digest('hex').slice(0, 16);
}

async function defaultScan(dir: string): Promise<{ blocked: boolean; detail?: string }> {
  const result = await scanSkillDir(dir, 'thirdparty');
  return { blocked: scanVerdictBlocksInstall(result.outcome), detail: result.outcome };
}

export async function proposeSkillEvolution(
  userId: string,
  input: SkillEvolutionProposalInput,
  options: SkillEvolutionOptions = {},
): Promise<SkillEvolutionResult> {
  if (!safeId(userId)) throw new Error('invalid user');
  if (!safeId(input.skillId)) throw new Error('invalid skill id');
  // E1 按血统判定，不按目录位置：导入线与 Hub fork 的副本也落在同一目录，
  // 只看「目录里有 SKILL.md」会把第三方内容当成自建放行。
  if (!isSelfBuiltSkillForUser(userId, input.skillId)) throw new Error('custom skill not found (only self-built skills may evolve)');
  const liveDir = customSkillDir(userId, input.skillId);
  const liveSnapshot = await captureSkillTree(liveDir);
  const envelope = await readSkillVersionEnvelope(userId, input.skillId);
  const currentRecord = envelope.records.find((record) => record.revisionId === envelope.currentRevisionId);
  if (!isPatchableFile(input.patch.file)) throw new Error('patch may only touch SKILL.md or references/*.md (scripts/* and evals/evals.json are also allowed)');

  const at = new Date().toISOString();
  const proposalId = proposalIdFor(input.skillId, input.patch, at);
  const root = path.join(evolutionRoot(userId, input.skillId), proposalId);
  const stagedDir = path.join(root, 'staged');
  fs.rmSync(root, { recursive: true, force: true });
  copyDir(liveDir, stagedDir);

  const target = path.join(stagedDir, input.patch.file);
  if (!fs.existsSync(target)) throw new Error(`patch target missing: ${input.patch.file}`);
  const before = fs.readFileSync(target, 'utf8');
  const after = resolvePatch(before, input.patch);
  if (changedLineCount(before, after) > MAX_PATCH_LINES) throw new Error('patch exceeds 200 changed lines');
  fs.writeFileSync(target, after, 'utf8');

  const gates: SkillEvolutionProposal['gates'] = [];
  const reasons: string[] = [];
  // 门一：结构完整 + 回归用例只增不减。结构校验结果必须进判据，
  // 否则门形同虚设（补丁写出结构破损的 SKILL.md 也能过）。
  const quality = validateSkillDir(stagedDir);
  const liveCases = evalCaseCount(liveDir);
  const stagedCases = evalCaseCount(stagedDir);
  const evalOk = quality.ok && stagedCases !== null && (liveCases === null || stagedCases >= liveCases);
  gates.push({ gate: 'eval_cases', ok: evalOk, ...(evalOk ? {} : {
    detail: !quality.ok
      ? `structure violations: ${quality.violations.filter(row => row.level === 'EXTREME').map(row => row.rule).slice(0, 5).join(', ')}`
      : 'evals/evals.json missing, invalid, or lost cases',
  }) });
  if (!evalOk) reasons.push('eval-cases gate failed');

  const scan = options.scan ?? defaultScan;
  const security = await scan(stagedDir);
  gates.push({ gate: 'security_scan', ok: !security.blocked, ...(security.detail ? { detail: security.detail } : {}) });
  if (security.blocked) reasons.push('security scan blocked the staged patch');

  // 门三：封顶复验——补丁必须真的只改了它声明的那个文件。之前这一档
  // 用的是「前面没报错」，同义反复，等于没有门。
  const changed = changedFiles(liveDir, stagedDir);
  const ceilingOk = changed.length > 0 && changed.every((file) => file === input.patch.file);
  gates.push({ gate: 'staged_ceiling', ok: ceilingOk, detail: ceilingOk
    ? `ceiling=staged; changed=${changed.join(',')}; production_release_allowed=false`
    : changed.length === 0
      ? 'patch produced no change'
      : `patch touched undeclared files: ${changed.filter(file => file !== input.patch.file).join(',')}` });
  if (!ceilingOk) reasons.push('staged ceiling rejected the patch payload');

  const stagedOk = reasons.length === 0;
  if (!stagedOk) fs.rmSync(stagedDir, { recursive: true, force: true });

  const status: 'staged' | 'rejected' = stagedOk ? 'staged' : 'rejected';
  const proposal: SkillEvolutionProposal = {
    schemaVersion: 1,
    id: proposalId,
    skillId: input.skillId,
    baseVersion: input.baseVersion || 'current',
    rationale: input.rationale.slice(0, 2_000),
    evidenceRefs: (input.evidenceRefs ?? []).slice(0, 32),
    patch: input.patch,
    status,
    gates,
    ...(stagedOk ? { stagedDir } : {}),
    ...(currentRecord?.revisionId ? { baseRevisionId: currentRecord.revisionId } : {}),
    baseManifestHash: liveSnapshot.manifestHash,
    createdAt: at,
    updatedAt: at,
  };
  writeJson(path.join(root, 'proposal.json'), proposal);
  log.info('skill evolution proposal evaluated', { userId, skillId: input.skillId, proposalId, status: proposal.status });
  return { proposalId, status, reasons, ...(stagedOk ? { stagedDir } : {}) };
}

export interface SkillCreationInput {
  skillId: string;
  title?: string;
  rationale: string;
  evidenceRefs?: string[];
  files: SkillPackageFile[];
  cardId?: string;
  reviewIds?: string[];
}

/** Create a complete new skill package. It is always staged: promotion is a
 *  separate user-confirmed action. */
export async function proposeSkillCreation(
  userId: string,
  input: SkillCreationInput,
  options: SkillEvolutionOptions = {},
): Promise<SkillEvolutionResult> {
  if (!safeId(userId)) throw new Error('invalid user');
  if (!safeId(input.skillId)) throw new Error('invalid skill id');
  assertCustomSkillIdAvailableForUser(userId, input.skillId);
  const packageVerdict = validateSkillPackageFiles(input.files);
  if (!packageVerdict.ok) return { proposalId: '', status: 'rejected', reasons: packageVerdict.issues };
  const at = new Date().toISOString();
  const contents = input.files.map((file) => ({ ...file, contentHash: file.contentHash || createHash('sha256').update(file.content).digest('hex') }));
  const proposalId = 'sec-' + createHash('sha256').update(JSON.stringify([input.skillId, contents.map((file) => [file.path, file.contentHash]), at])).digest('hex').slice(0, 16);
  const root = path.join(evolutionRoot(userId, input.skillId), proposalId);
  const stagedDir = path.join(root, 'staged');
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(stagedDir, { recursive: true });
  await materializeSkillTree(stagedDir, contents);
  const structure = validateMaterializedSkillPackage(stagedDir);
  const evalOk = (evalCaseCount(stagedDir) || 0) > 0;
  const scan = options.scan ?? defaultScan;
  const security = await scan(stagedDir);
  const gates: SkillEvolutionProposal['gates'] = [
    { gate: 'structure', ok: structure.ok, ...(structure.ok ? {} : { detail: structure.issues.join(', ') }) },
    { gate: 'eval_cases', ok: evalOk, ...(evalOk ? {} : { detail: 'at least one executable eval case is required' }) },
    { gate: 'security_scan', ok: !security.blocked, ...(security.detail ? { detail: security.detail } : {}) },
  ];
  const reasons = gates.filter((gate) => !gate.ok).map((gate) => `${gate.gate} failed${gate.detail ? `: ${gate.detail}` : ''}`);
  const stagedOk = reasons.length === 0;
  if (!stagedOk) fs.rmSync(stagedDir, { recursive: true, force: true });
  const proposal: SkillEvolutionProposal = {
    schemaVersion: 1,
    id: proposalId,
    skillId: input.skillId,
    mode: 'create',
    baseVersion: 'none',
    ...(input.title ? { title: input.title } : {}),
    rationale: input.rationale.slice(0, 2_000),
    evidenceRefs: (input.evidenceRefs ?? []).slice(0, 32),
    files: contents.map((file) => ({ path: file.path, contentHash: file.contentHash! })),
    status: stagedOk ? 'staged' : 'rejected',
    gates,
    ...(stagedOk ? { stagedDir } : {}),
    ...(input.cardId ? { cardId: input.cardId } : {}),
    ...(input.reviewIds?.length ? { reviewIds: [...input.reviewIds] } : {}),
    createdAt: at,
    updatedAt: at,
  };
  writeJson(path.join(root, 'proposal.json'), proposal);
  log.info('skill creation proposal evaluated', { userId, skillId: input.skillId, proposalId, status: proposal.status });
  return { proposalId, status: stagedOk ? 'staged' : 'rejected', reasons, ...(stagedOk ? { stagedDir } : {}) };
}

/** Stage a complete-tree update for an existing skill. Unlike a bounded patch,
 *  this supports script changes that exceed the one-file patch cap. */
export async function proposeSkillTreeUpdate(
  userId: string,
  input: SkillCreationInput,
  options: SkillEvolutionOptions = {},
): Promise<SkillEvolutionResult> {
  if (!safeId(userId) || !safeId(input.skillId)) throw new Error('invalid reference');
  const liveSkill = await getCustomSkillForUser(userId, input.skillId);
  if (!liveSkill?.dir || !isSelfBuiltSkillForUser(userId, input.skillId)) {
    throw new Error('custom skill not found (only self-built skills may evolve)');
  }
  const packageVerdict = validateSkillPackageFiles(input.files);
  if (!packageVerdict.ok) return { proposalId: '', status: 'rejected', reasons: packageVerdict.issues };
  const at = new Date().toISOString();
  const contents = input.files.map((file) => ({ ...file, contentHash: file.contentHash || createHash('sha256').update(file.content).digest('hex') }));
  const proposalId = 'seu-' + createHash('sha256').update(JSON.stringify([input.skillId, contents.map((file) => [file.path, file.contentHash]), at])).digest('hex').slice(0, 16);
  const root = path.join(evolutionRoot(userId, input.skillId), proposalId);
  const stagedDir = path.join(root, 'staged');
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(stagedDir, { recursive: true });
  await materializeSkillTree(stagedDir, contents);
  const structure = validateMaterializedSkillPackage(stagedDir);
  const evalOk = (evalCaseCount(stagedDir) || 0) > 0;
  const scan = options.scan ?? defaultScan;
  const security = await scan(stagedDir);
  const gates: SkillEvolutionProposal['gates'] = [
    { gate: 'structure', ok: structure.ok, ...(structure.ok ? {} : { detail: structure.issues.join(', ') }) },
    { gate: 'eval_cases', ok: evalOk, ...(evalOk ? {} : { detail: 'at least one executable eval case is required' }) },
    { gate: 'security_scan', ok: !security.blocked, ...(security.detail ? { detail: security.detail } : {}) },
  ];
  const reasons = gates.filter((gate) => !gate.ok).map((gate) => `${gate.gate} failed${gate.detail ? `: ${gate.detail}` : ''}`);
  const stagedOk = reasons.length === 0;
  if (!stagedOk) fs.rmSync(stagedDir, { recursive: true, force: true });
  const live = await captureSkillTree(liveSkill.dir);
  const envelope = await readSkillVersionEnvelope(userId, input.skillId);
  const current = envelope.records.find((record) => record.revisionId === envelope.currentRevisionId);
  const proposal: SkillEvolutionProposal = {
    schemaVersion: 1,
    id: proposalId,
    skillId: input.skillId,
    mode: 'patch',
    baseVersion: current?.version || 'current',
    ...(input.title ? { title: input.title } : {}),
    rationale: input.rationale.slice(0, 2_000),
    evidenceRefs: (input.evidenceRefs ?? []).slice(0, 32),
    files: contents.map((file) => ({ path: file.path, contentHash: file.contentHash! })),
    status: stagedOk ? 'staged' : 'rejected',
    gates,
    ...(stagedOk ? { stagedDir } : {}),
    ...(current?.revisionId ? { baseRevisionId: current.revisionId } : {}),
    baseManifestHash: live.manifestHash,
    ...(input.cardId ? { cardId: input.cardId } : {}),
    ...(input.reviewIds?.length ? { reviewIds: [...input.reviewIds] } : {}),
    createdAt: at,
    updatedAt: at,
  };
  writeJson(path.join(root, 'proposal.json'), proposal);
  log.info('skill tree update proposal evaluated', { userId, skillId: input.skillId, proposalId, status: proposal.status });
  return { proposalId, status: stagedOk ? 'staged' : 'rejected', reasons, ...(stagedOk ? { stagedDir } : {}) };
}

export function readSkillEvolutionProposal(userId: string, skillId: string, proposalId: string): SkillEvolutionProposal | null {
  if (!safeId(userId) || !safeId(skillId) || !safeId(proposalId)) return null;
  return readJson<SkillEvolutionProposal>(path.join(evolutionRoot(userId, skillId), proposalId, 'proposal.json'));
}

/** 列出某技能（或该用户全部自建技能）的进化提案，最近的在前。
 *  读口只读，不触发任何评估或写入。 */
export function listSkillEvolutionProposals(
  userId: string,
  options: { skillId?: string; limit?: number } = {},
): SkillEvolutionProposal[] {
  if (!safeId(userId)) return [];
  const root = path.join(userLocalRoot(userId), 'skill-evolution');
  let skillDirs: string[];
  try { skillDirs = fs.readdirSync(root); } catch { return []; }
  const wanted = options.skillId && safeId(options.skillId) ? [options.skillId] : skillDirs;
  const out: SkillEvolutionProposal[] = [];
  for (const skillId of wanted) {
    let proposalDirs: string[];
    try { proposalDirs = fs.readdirSync(path.join(root, skillId)); } catch { continue; }
    for (const proposalId of proposalDirs) {
      const proposal = readJson<SkillEvolutionProposal>(path.join(root, skillId, proposalId, 'proposal.json'));
      if (proposal?.schemaVersion === 1 && typeof proposal.id === 'string') out.push(proposal);
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, Math.max(1, Math.min(options.limit ?? 50, 200)));
}

/** 人工确认有两条通道：对话内卡片（有 host 轮次）与渲染层按钮。
 *  两者都是用户本人确认，区别只在记录方式，不能互相冒充。 */
export interface SkillEvolutionConfirmOptions {
  confirm?: typeof confirmCognitionManagement;
  /** 渲染层按钮已取得的用户确认（时间戳由渲染层在点击后传入）。 */
  rendererAcknowledgement?: { acknowledgedAt: string };
}

/** 人工确认后仍只落 staged：写确认标记，不覆盖 live SKILL.md。 */
export async function confirmSkillEvolution(
  userId: string,
  skillId: string,
  proposalId: string,
  host: { userId: string; cid?: string; turnId?: string; signal?: AbortSignal },
  options: SkillEvolutionConfirmOptions = {},
): Promise<{ confirmed: boolean; reason?: string }> {
  const proposal = readSkillEvolutionProposal(userId, skillId, proposalId);
  if (!proposal || proposal.status !== 'staged' || !proposal.stagedDir) return { confirmed: false, reason: 'proposal is not staged' };
  const confirmedVia: 'dialog' | 'renderer' = options.rendererAcknowledgement ? 'renderer' : 'dialog';
  let interactionId: string | undefined;
  if (options.rendererAcknowledgement) {
    interactionId = 'renderer-ack:' + createHash('sha256')
      .update(JSON.stringify([userId, skillId, proposalId, options.rendererAcknowledgement.acknowledgedAt]))
      .digest('hex').slice(0, 24);
  } else {
    const confirm = options.confirm ?? confirmCognitionManagement;
    interactionId = await confirm(host, [
      `技能：${skillId}`,
      `补丁：${proposal.mode === 'create' ? '新技能包' : proposal.patch?.file || ''}`,
      `理由：${proposal.rationale}`,
      '确认后仍只进入 staged 灰度，不覆盖生产正文。',
    ].join('\n'), 'cognition.create.confirm_title');
  }
  if (!interactionId) return { confirmed: false, reason: 'not confirmed' };
  const confirmedDir = path.join(path.dirname(proposal.stagedDir), 'confirmed');
  fs.rmSync(confirmedDir, { recursive: true, force: true });
  copyDir(proposal.stagedDir, confirmedDir);
  writeJson(path.join(path.dirname(proposal.stagedDir), 'confirmation.json'), {
    version: SKILL_EVOLUTION_VERSION,
    interactionId,
    confirmedVia,
    confirmedAt: new Date().toISOString(),
    promotionCeiling: 'staged',
    productionReleaseAllowed: false,
  });
  const updated: SkillEvolutionProposal = { ...proposal, status: 'confirmed', updatedAt: new Date().toISOString() };
  writeJson(path.join(evolutionRoot(userId, skillId), proposalId, 'proposal.json'), updated);
  return { confirmed: true };
}

export interface SkillEvolutionPromoteOptions {
  /** 测试/宿主注入；默认走 security/sentry-adapter。 */
  scan?: (dir: string) => Promise<{ blocked: boolean; detail?: string }>;
  /** 测试/宿主注入；缺省用配置模型跑一次用例检查。 */
  evalModel?: SkillEvalRunModel;
  modelCandidates?: readonly { provider: string; model: string }[];
}

/** 显式晋升：confirmed 的 staged 补丁经用户再次确认后落 live 正文。
 * 封顶语义不变——自动链路永远到 staged 为止；晋升是独立的用户动作，
 * 落 live 前按 R09 重跑结构与安全复验，只写提案声明的那一个文件。 */
export async function promoteConfirmedSkillEvolution(
  userId: string,
  skillId: string,
  proposalId: string,
  acknowledgement: { acknowledgedAt: string },
  options: SkillEvolutionPromoteOptions = {},
): Promise<{ promoted: boolean; reason?: string }> {
  if (!safeId(userId) || !safeId(skillId) || !safeId(proposalId)) return { promoted: false, reason: 'invalid reference' };
  if (!acknowledgement || typeof acknowledgement.acknowledgedAt !== 'string' || !acknowledgement.acknowledgedAt.trim()) {
    return { promoted: false, reason: 'explicit user acknowledgement is required' };
  }
  const proposal = readSkillEvolutionProposal(userId, skillId, proposalId);
  if (!proposal || proposal.status !== 'confirmed') return { promoted: false, reason: 'proposal is not confirmed' };
  const isCreate = proposal.mode === 'create';
  if (!isCreate && !isSelfBuiltSkillForUser(userId, skillId)) return { promoted: false, reason: 'only self-built skills may evolve' };
  const root = path.join(evolutionRoot(userId, skillId), proposalId);
  const confirmedDir = path.join(root, 'confirmed');
  const confirmation = readJson<{ promotionCeiling?: string }>(path.join(root, 'confirmation.json'));
  if (!confirmation || confirmation.promotionCeiling !== 'staged' || !fs.existsSync(confirmedDir)) {
    return { promoted: false, reason: 'confirmation record missing' };
  }
  const quality = isCreate ? validateMaterializedSkillPackage(confirmedDir) : validateSkillDir(confirmedDir);
  if (!quality.ok) return { promoted: false, reason: 'structure re-verification failed' };
  const scan = options.scan ?? defaultScan;
  const security = await scan(confirmedDir);
  if (security.blocked) return { promoted: false, reason: 'security re-verification blocked' };
  const evalResult = await runSkillEvals({
    userId, skillId, dir: confirmedDir,
    ...(options.evalModel ? { runModel: options.evalModel } : {}),
    ...(options.modelCandidates?.length ? { modelCandidates: options.modelCandidates } : {}),
  });
  try {
    const snapshot = await captureSkillTree(confirmedDir);
    if (isCreate) {
      assertCustomSkillIdAvailableForUser(userId, skillId);
      const result = await applySkillTreeVersion({
        userId, skillId, files: snapshot.files, operation: 'install',
        source: { kind: 'skill_evolution', proposalId },
        extraMetadata: { cognition_owned: true, cognition_source: 'formed' },
        note: `Create skill ${skillId} (proposal ${proposalId})`,
      });
      writeJson(path.join(root, 'promotion.json'), {
        schemaVersion: SKILL_EVOLUTION_VERSION, proposalId, file: 'SKILL.md',
        version: result.record.version, revisionId: result.record.revisionId,
        eval: evalResult, acknowledgedAt: acknowledgement.acknowledgedAt,
        promotedAt: new Date().toISOString(), production_release_allowed: false,
      });
      const updated: SkillEvolutionProposal = {
        ...proposal, eval: evalResult, status: 'promoted', promotionMode: 'human',
        promotedVersion: result.record.version, promotedRevisionId: result.record.revisionId,
        updatedAt: new Date().toISOString(),
      };
      writeJson(path.join(root, 'proposal.json'), updated);
      const { invalidateSkills } = await import('../../model/core-agent/skill-registry');
      await invalidateSkills();
      return { promoted: true };
    }
    const liveSkill = await getCustomSkillForUser(userId, skillId);
    if (!liveSkill?.dir) return { promoted: false, reason: 'skill is not installed' };
    const live = await captureSkillTree(liveSkill.dir);
    if (!proposal.baseManifestHash || live.manifestHash !== proposal.baseManifestHash) {
      return { promoted: false, reason: 'base_changed' };
    }
    const result = await applySkillTreeVersion({
      userId, skillId, files: snapshot.files, operation: 'evolution',
      source: { kind: 'skill_evolution', proposalId },
      expectedManifestHash: proposal.baseManifestHash,
      ...(proposal.baseRevisionId ? { expectedCurrentRevisionId: proposal.baseRevisionId } : {}),
      note: `Human promotion ${proposalId}`,
    });
    writeJson(path.join(root, 'promotion.json'), {
      schemaVersion: SKILL_EVOLUTION_VERSION, proposalId, file: proposal.patch?.file || 'SKILL.md',
      version: result.record.version, revisionId: result.record.revisionId,
      eval: evalResult, acknowledgedAt: acknowledgement.acknowledgedAt,
      promotedAt: new Date().toISOString(), production_release_allowed: false,
    });
    const updated: SkillEvolutionProposal = {
      ...proposal, eval: evalResult, status: 'promoted', promotionMode: 'human',
      promotedVersion: result.record.version, promotedRevisionId: result.record.revisionId,
      updatedAt: new Date().toISOString(),
    };
    writeJson(path.join(root, 'proposal.json'), updated);
    const { invalidateSkills } = await import('../../model/core-agent/skill-registry');
    await invalidateSkills();
    log.info('skill evolution promoted to live', { userId, skillId, proposalId, version: result.record.version });
    return { promoted: true };
  } catch (error) {
    return { promoted: false, reason: (error as Error).message };
  }
}

export interface KstarSkillPromotionInput {
  cardId: string;
  reviewIds: string[];
}

export interface KstarSkillPromotionResult {
  promoted: boolean;
  reason?: string;
  version?: string;
  revisionId?: string;
  baseRevisionId?: string;
}

export interface KstarSkillRollbackResult {
  rolledBack: boolean;
  reason?: string;
  version?: string;
}

/** KSTAR 直接晋升：staged 补丁过结构与安全复验后，以 evolution 版本落 live。
 * 预写 pre-image 版本，确保任何一次晋升都有可回滚的目标。 */
export async function promoteSkillEvolutionForKstar(
  userId: string,
  skillId: string,
  proposalId: string,
  input: KstarSkillPromotionInput,
  options: SkillEvolutionPromoteOptions = {},
): Promise<KstarSkillPromotionResult> {
  if (!safeId(userId) || !safeId(skillId) || !safeId(proposalId)) return { promoted: false, reason: 'invalid reference' };
  const proposal = readSkillEvolutionProposal(userId, skillId, proposalId);
  if (!proposal || proposal.status !== 'staged' || !proposal.stagedDir) {
    return { promoted: false, reason: 'proposal is not staged' };
  }
  if (proposal.mode === 'create') {
    const structure = validateMaterializedSkillPackage(proposal.stagedDir);
    if (!structure.ok) return { promoted: false, reason: 'structure verification failed' };
    const scan = options.scan ?? defaultScan;
    const security = await scan(proposal.stagedDir);
    if (security.blocked) return { promoted: false, reason: 'security verification blocked' };
    const evalResult = await runSkillEvals({
      userId, skillId, dir: proposal.stagedDir,
      ...(options.evalModel ? { runModel: options.evalModel } : {}),
      ...(options.modelCandidates?.length ? { modelCandidates: options.modelCandidates } : {}),
    });
    if (evalResult.status !== 'passed') {
      writeJson(path.join(evolutionRoot(userId, skillId), proposalId, 'proposal.json'), {
        ...proposal, eval: evalResult, updatedAt: new Date().toISOString(),
      });
      return { promoted: false, reason: `eval_not_passed:${evalResult.status}` };
    }
    try {
      assertCustomSkillIdAvailableForUser(userId, skillId);
      const staged = await captureSkillTree(proposal.stagedDir);
      const result = await applySkillTreeVersion({
        userId, skillId, files: staged.files, operation: 'install',
        source: { kind: 'skill_evolution', proposalId, cardId: input.cardId, reviewIds: [...input.reviewIds] },
        extraMetadata: { cognition_owned: true, cognition_source: 'formed' },
        note: `KSTAR create ${input.cardId}`,
      });
      writeJson(path.join(evolutionRoot(userId, skillId), proposalId, 'promotion.json'), {
        schemaVersion: SKILL_EVOLUTION_VERSION, proposalId, cardId: input.cardId,
        reviewIds: input.reviewIds, file: 'SKILL.md', version: result.record.version,
        revisionId: result.record.revisionId, eval: evalResult,
        promotedAt: new Date().toISOString(), production_release_allowed: false,
      });
      const updated: SkillEvolutionProposal = {
        ...proposal, status: 'promoted', cardId: input.cardId, reviewIds: [...input.reviewIds],
        promotedVersion: result.record.version, promotedRevisionId: result.record.revisionId,
        promotionMode: 'kstar', eval: evalResult, updatedAt: new Date().toISOString(),
      };
      writeJson(path.join(evolutionRoot(userId, skillId), proposalId, 'proposal.json'), updated);
      await writeReviewDecision(userId, {
        targetRef: `skill_evolution:${skillId}:${proposalId}`,
        decisionType: 'accept', decision: 'create_skill_evolution', actor: 'system',
        reason: `KSTAR skill creation card ${input.cardId}`,
        modifiedContent: JSON.stringify({ version: result.record.version, revisionId: result.record.revisionId }),
        idempotencyKey: `skill-creation-promote:${proposalId}:${result.record.revisionId}`,
      }).catch(() => undefined);
      return { promoted: true, version: result.record.version, revisionId: result.record.revisionId };
    } catch (error) {
      return { promoted: false, reason: (error as Error).message };
    }
  }
  if (!isSelfBuiltSkillForUser(userId, skillId)) return { promoted: false, reason: 'only self-built skills may evolve' };
  const quality = validateSkillDir(proposal.stagedDir);
  if (!quality.ok) return { promoted: false, reason: 'structure verification failed' };
  const scan = options.scan ?? defaultScan;
  const security = await scan(proposal.stagedDir);
  if (security.blocked) return { promoted: false, reason: 'security verification blocked' };
  const evalResult = await runSkillEvals({
    userId, skillId, dir: proposal.stagedDir,
    ...(options.evalModel ? { runModel: options.evalModel } : {}),
    ...(options.modelCandidates?.length ? { modelCandidates: options.modelCandidates } : {}),
  });
  if (evalResult.status !== 'passed') {
    const blocked: SkillEvolutionProposal = {
      ...proposal, eval: evalResult, updatedAt: new Date().toISOString(),
    };
    writeJson(path.join(evolutionRoot(userId, skillId), proposalId, 'proposal.json'), blocked);
    log.info('skill evolution blocked by eval', {
      userId, skillId, proposalId, status: evalResult.status,
    });
    return { promoted: false, reason: `eval_not_passed:${evalResult.status}` };
  }
  const liveSkill = await getCustomSkillForUser(userId, skillId);
  if (!liveSkill?.dir) return { promoted: false, reason: 'skill is not installed' };
  try {
    let live = await captureSkillTree(liveSkill.dir);
    if (proposal.baseManifestHash && live.manifestHash !== proposal.baseManifestHash) {
      return { promoted: false, reason: 'base_changed' };
    }
    let envelope = await readSkillVersionEnvelope(userId, skillId);
    let current = envelope.records.find((record) => record.revisionId === envelope.currentRevisionId);
    if (!current || current.manifestHash !== live.manifestHash) {
      await applySkillTreeVersion({
        userId, skillId, files: live.files,
        operation: 'manual_edit',
        source: { kind: 'manual_edit' },
        note: 'Pre-image before KSTAR evolution',
      });
      live = await captureSkillTree(liveSkill.dir);
      envelope = await readSkillVersionEnvelope(userId, skillId);
      current = envelope.records.find((record) => record.revisionId === envelope.currentRevisionId);
    }
    if (!current) return { promoted: false, reason: 'pre-image version unavailable' };
    const staged = await captureSkillTree(proposal.stagedDir);
    const baseRevisionId = current.revisionId;
    const baseManifestHash = current.manifestHash || live.manifestHash;
    const result = await applySkillTreeVersion({
      userId, skillId, files: staged.files,
      operation: 'evolution',
      source: {
        kind: 'skill_evolution', proposalId, cardId: input.cardId,
        reviewIds: [...input.reviewIds], baseRevisionId,
      },
      expectedManifestHash: live.manifestHash,
      expectedCurrentRevisionId: envelope.currentRevisionId,
      note: `KSTAR evolution ${input.cardId}`,
      onVersionCommitted: async (record) => {
        const { refreshBindingsForSkill } = await import('../recall/skill-binding-service');
        await refreshBindingsForSkill(userId, skillId, record.version, record.revisionId, record.manifestHash || '');
      },
    });
    writeJson(path.join(evolutionRoot(userId, skillId), proposalId, 'promotion.json'), {
      schemaVersion: SKILL_EVOLUTION_VERSION,
      proposalId,
      cardId: input.cardId,
      reviewIds: input.reviewIds,
      file: proposal.patch?.file || 'SKILL.md',
      version: result.record.version,
      revisionId: result.record.revisionId,
      baseRevisionId,
      baseManifestHash,
      eval: evalResult,
      promotedAt: new Date().toISOString(),
      production_release_allowed: false,
    });
    const updated: SkillEvolutionProposal = {
      ...proposal,
      status: 'promoted',
      cardId: input.cardId,
      reviewIds: [...input.reviewIds],
      baseRevisionId,
      baseManifestHash,
      promotedVersion: result.record.version,
      promotedRevisionId: result.record.revisionId,
      promotionMode: 'kstar',
      eval: evalResult,
      updatedAt: new Date().toISOString(),
    };
    writeJson(path.join(evolutionRoot(userId, skillId), proposalId, 'proposal.json'), updated);
    await writeReviewDecision(userId, {
      targetRef: `skill_evolution:${skillId}:${proposalId}`,
      decisionType: 'accept',
      decision: 'promote_skill_evolution',
      actor: 'system',
      reason: `KSTAR evolution card ${input.cardId}`,
      modifiedContent: JSON.stringify({ version: result.record.version, revisionId: result.record.revisionId }),
      idempotencyKey: `skill-evolution-promote:${proposalId}:${result.record.revisionId}`,
    }).catch((error) => {
      log.warn('skill evolution promotion audit degraded', {
        userId, skillId, proposalId, error: (error as Error).message,
      });
    });
    log.info('skill evolution promoted by kstar', {
      userId, skillId, proposalId, version: result.record.version, cardId: input.cardId,
    });
    return { promoted: true, version: result.record.version, revisionId: result.record.revisionId, baseRevisionId };
  } catch (error) {
    log.warn('skill evolution kstar promotion failed', {
      userId, skillId, proposalId, error: (error as Error).message,
    });
    return { promoted: false, reason: (error as Error).message };
  }
}

/** 回归回滚：恢复到晋升前版本；人工编辑后 manifest 不一致时拒绝覆盖。 */
export async function rollbackSkillEvolutionForKstar(
  userId: string,
  skillId: string,
  proposalId: string,
  reason: string,
): Promise<KstarSkillRollbackResult> {
  if (!safeId(userId) || !safeId(skillId) || !safeId(proposalId)) return { rolledBack: false, reason: 'invalid reference' };
  const proposal = readSkillEvolutionProposal(userId, skillId, proposalId);
  if (!proposal || proposal.status !== 'promoted') {
    return { rolledBack: false, reason: 'proposal is not a promoted evolution' };
  }
  if (proposal.mode === 'create') {
    const liveSkill = await getCustomSkillForUser(userId, skillId);
    if (!liveSkill?.dir) return { rolledBack: false, reason: 'skill is not installed' };
    const envelope = await readSkillVersionEnvelope(userId, skillId);
    if (!proposal.promotedRevisionId || envelope.currentRevisionId !== proposal.promotedRevisionId) {
      return { rolledBack: false, reason: 'skill changed since creation' };
    }
    try {
      await unmarkSkillCognitionForUser(userId, skillId);
      const deleted = await deleteCustomSkillForUser(userId, skillId);
      if (!deleted) return { rolledBack: false, reason: 'skill delete failed' };
      const retired = await readSkillVersionEnvelope(userId, skillId);
      retired.retirement = { at: new Date().toISOString(), reason: reason.slice(0, 2_000), proposalId };
      await writeSkillVersionEnvelope(userId, skillId, retired);
      const root = path.join(evolutionRoot(userId, skillId), proposalId);
      writeJson(path.join(root, 'rollback.json'), {
        schemaVersion: SKILL_EVOLUTION_VERSION, proposalId, cardId: proposal.cardId,
        restoredFromVersion: proposal.promotedRevisionId, version: proposal.promotedVersion,
        reason: reason.slice(0, 2_000), rolledBackAt: new Date().toISOString(),
      });
      const updated: SkillEvolutionProposal = { ...proposal, status: 'rolled_back', updatedAt: new Date().toISOString() };
      writeJson(path.join(root, 'proposal.json'), updated);
      await writeReviewDecision(userId, {
        targetRef: `skill_evolution:${skillId}:${proposalId}`,
        decisionType: 'reject', decision: 'rollback_skill_creation', actor: 'system',
        reason: reason.slice(0, 2_000),
        idempotencyKey: `skill-creation-rollback:${proposalId}:${proposal.promotedRevisionId}`,
      }).catch(() => undefined);
      return { rolledBack: true, version: proposal.promotedVersion };
    } catch (error) {
      return { rolledBack: false, reason: (error as Error).message };
    }
  }
  if (!proposal.baseRevisionId) {
    return { rolledBack: false, reason: 'proposal is not a promoted evolution' };
  }
  const liveSkill = await getCustomSkillForUser(userId, skillId);
  if (!liveSkill?.dir) return { rolledBack: false, reason: 'skill is not installed' };
  try {
    const live = await captureSkillTree(liveSkill.dir);
    const envelope = await readSkillVersionEnvelope(userId, skillId);
    const result = await rollbackSkillToVersion(userId, {
      skillId,
      version: proposal.baseRevisionId,
      expectedManifestHash: live.manifestHash,
      expectedCurrentRevisionId: envelope.currentRevisionId,
    });
    const root = path.join(evolutionRoot(userId, skillId), proposalId);
    writeJson(path.join(root, 'rollback.json'), {
      schemaVersion: SKILL_EVOLUTION_VERSION,
      proposalId,
      cardId: proposal.cardId,
      restoredFromVersion: proposal.baseRevisionId,
      version: result.version,
      reason: reason.slice(0, 2_000),
      rolledBackAt: new Date().toISOString(),
    });
    const updated: SkillEvolutionProposal = {
      ...proposal,
      status: 'rolled_back',
      updatedAt: new Date().toISOString(),
    };
    writeJson(path.join(root, 'proposal.json'), updated);
    await writeReviewDecision(userId, {
      targetRef: `skill_evolution:${skillId}:${proposalId}`,
      decisionType: 'reject',
      decision: 'rollback_skill_evolution',
      actor: 'system',
      reason: reason.slice(0, 2_000),
      idempotencyKey: `skill-evolution-rollback:${proposalId}:${result.version}`,
    }).catch((error) => {
      log.warn('skill evolution rollback audit degraded', {
        userId, skillId, proposalId, error: (error as Error).message,
      });
    });
    log.info('skill evolution rolled back by kstar', {
      userId, skillId, proposalId, version: result.version, reason,
    });
    return { rolledBack: true, version: result.version };
  } catch (error) {
    log.warn('skill evolution kstar rollback failed', {
      userId, skillId, proposalId, error: (error as Error).message,
    });
    return { rolledBack: false, reason: (error as Error).message };
  }
}

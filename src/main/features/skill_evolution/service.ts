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
import type { CognitionEditHost } from '../cognition/edit-service';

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

export type SkillEvolutionGate = 'eval_cases' | 'security_scan' | 'staged_ceiling';

export interface SkillEvolutionProposal {
  schemaVersion: 1;
  id: string;
  skillId: string;
  baseVersion: string;
  rationale: string;
  evidenceRefs: string[];
  patch: SkillEvolutionPatch;
  status: 'staged' | 'rejected' | 'confirmed';
  gates: Array<{ gate: SkillEvolutionGate; ok: boolean; detail?: string }>;
  stagedDir?: string;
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
  return file === 'SKILL.md' || /^references\/[A-Za-z0-9_-]+\.md$/.test(file);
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
  const liveDir = customSkillDir(userId, input.skillId);
  if (!fs.existsSync(path.join(liveDir, 'SKILL.md'))) throw new Error('custom skill not found (only self-built skills may evolve)');
  if (!isPatchableFile(input.patch.file)) throw new Error('patch may only touch SKILL.md or references/*.md');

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
  const quality = validateSkillDir(stagedDir);
  const liveCases = evalCaseCount(liveDir);
  const stagedCases = evalCaseCount(stagedDir);
  const evalOk = stagedCases !== null && (liveCases === null || stagedCases >= liveCases);
  gates.push({ gate: 'eval_cases', ok: evalOk, ...(evalOk ? {} : { detail: 'evals/evals.json missing, invalid, or lost cases' }) });
  if (!evalOk) reasons.push('eval-cases gate failed');

  const scan = options.scan ?? defaultScan;
  const security = await scan(stagedDir);
  gates.push({ gate: 'security_scan', ok: !security.blocked, ...(security.detail ? { detail: security.detail } : {}) });
  if (security.blocked) reasons.push('security scan blocked the staged patch');

  const stagedOk = reasons.length === 0;
  gates.push({ gate: 'staged_ceiling', ok: stagedOk, detail: 'ceiling=staged; production_release_allowed=false' });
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
    createdAt: at,
    updatedAt: at,
  };
  writeJson(path.join(root, 'proposal.json'), proposal);
  log.info('skill evolution proposal evaluated', { userId, skillId: input.skillId, proposalId, status: proposal.status });
  return { proposalId, status, reasons, ...(stagedOk ? { stagedDir } : {}) };
}

export function readSkillEvolutionProposal(userId: string, skillId: string, proposalId: string): SkillEvolutionProposal | null {
  if (!safeId(userId) || !safeId(skillId) || !safeId(proposalId)) return null;
  return readJson<SkillEvolutionProposal>(path.join(evolutionRoot(userId, skillId), proposalId, 'proposal.json'));
}

/** 人工确认后仍只落 staged：写确认标记，不覆盖 live SKILL.md。 */
export async function confirmSkillEvolution(
  userId: string,
  skillId: string,
  proposalId: string,
  host: CognitionEditHost,
  options: { confirm?: typeof confirmCognitionManagement } = {},
): Promise<{ confirmed: boolean; reason?: string }> {
  const proposal = readSkillEvolutionProposal(userId, skillId, proposalId);
  if (!proposal || proposal.status !== 'staged' || !proposal.stagedDir) return { confirmed: false, reason: 'proposal is not staged' };
  const confirm = options.confirm ?? confirmCognitionManagement;
  const interactionId = await confirm(host, [
    `技能：${skillId}`,
    `补丁：${proposal.patch.file}`,
    `理由：${proposal.rationale}`,
    '确认后仍只进入 staged 灰度，不覆盖生产正文。',
  ].join('\n'), 'cognition.create.confirm_title');
  if (!interactionId) return { confirmed: false, reason: 'not confirmed' };
  const confirmedDir = path.join(path.dirname(proposal.stagedDir), 'confirmed');
  fs.rmSync(confirmedDir, { recursive: true, force: true });
  copyDir(proposal.stagedDir, confirmedDir);
  writeJson(path.join(path.dirname(proposal.stagedDir), 'confirmation.json'), {
    version: SKILL_EVOLUTION_VERSION,
    interactionId,
    confirmedAt: new Date().toISOString(),
    promotionCeiling: 'staged',
    productionReleaseAllowed: false,
  });
  const updated: SkillEvolutionProposal = { ...proposal, status: 'confirmed', updatedAt: new Date().toISOString() };
  writeJson(path.join(evolutionRoot(userId, skillId), proposalId, 'proposal.json'), updated);
  return { confirmed: true };
}

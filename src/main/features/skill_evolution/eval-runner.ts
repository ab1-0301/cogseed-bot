/**
 * 晋升前的技能用例检查：一次模型调用，对 staged 技能跑最多 5 条用例。
 *
 * 只判断「这批用例是否全部通过」；不执行脚本、不进 runtime 沙箱。没有可
 * 执行用例或没有可用模型时如实返回，自动晋升据此拒绝，人工晋升保留逃生口。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { createLogger } from '../../logger';
import { buildRunner } from '../../model/core-agent/runner';
import { hasConfiguredModel } from '../auth';

const log = createLogger('skill.eval-runner');
const MAX_CASES = 5;
const MAX_CASE_CHARS = 2_000;
const MAX_BODY_CHARS = 16_000;
const CALL_TIMEOUT_MS = 30_000;

export type SkillEvalStatus = 'passed' | 'failed' | 'not_executable' | 'unavailable';

export interface SkillEvalResult {
  status: SkillEvalStatus;
  cases: number;
  reason?: string;
}

export type SkillEvalRunModel = (input: { systemPrompt: string; message: string }) => Promise<string>;

interface EvalCase {
  id: string;
  input: string;
  expected: string;
}

function readCases(dir: string): EvalCase[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'evals', 'evals.json'), 'utf8')) as { cases?: unknown };
    const cases = Array.isArray(parsed?.cases) ? parsed.cases : [];
    return cases.map((raw, index) => {
      const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      return {
        id: typeof row.id === 'string' && row.id.trim() ? row.id.trim() : `case-${index + 1}`,
        input: typeof row.input === 'string' ? row.input.trim().slice(0, MAX_CASE_CHARS) : '',
        expected: typeof (row.expected ?? row.expect) === 'string'
          ? String(row.expected ?? row.expect).trim().slice(0, MAX_CASE_CHARS)
          : '',
      };
    }).filter((row) => row.input && row.expected).slice(0, MAX_CASES);
  } catch {
    return [];
  }
}

function parseVerdict(raw: string): { passed: boolean; reason?: string } | null {
  try {
    const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    const parsed = JSON.parse(text) as { passed?: unknown; reason?: unknown };
    if (!parsed || typeof parsed !== 'object' || typeof parsed.passed !== 'boolean') return null;
    return {
      passed: parsed.passed,
      ...(typeof parsed.reason === 'string' && parsed.reason.trim()
        ? { reason: parsed.reason.trim().slice(0, 500) }
        : {}),
    };
  } catch {
    return null;
  }
}

async function defaultEvalModel(
  userId: string,
  skillId: string,
  systemPrompt: string,
): Promise<SkillEvalRunModel> {
  let configured = false;
  try { configured = hasConfiguredModel().configured; } catch { configured = false; }
  if (!configured) throw new Error('eval model is not configured');
  const { runner } = await buildRunner({
    sessionId: `skill-eval-${skillId}-${Date.now()}`.slice(0, 120),
    userId,
    systemPrompt,
    disableTools: true,
    ephemeralSession: true,
    skillList: [],
  });
  return async (input) => {
    const result = await runner.run({ message: input.message, thinkingLevel: 'off', cacheRetention: 'none' });
    if (result.meta.aborted || result.meta.error) throw new Error('eval model unavailable');
    return result.text;
  };
}

export async function runSkillEvals(input: {
  userId: string;
  skillId: string;
  dir: string;
  runModel?: SkillEvalRunModel;
}): Promise<SkillEvalResult> {
  const cases = readCases(input.dir);
  if (!cases.length) return { status: 'not_executable', cases: 0, reason: 'no executable cases' };
  let body = '';
  try { body = fs.readFileSync(path.join(input.dir, 'SKILL.md'), 'utf8').slice(0, MAX_BODY_CHARS); } catch { body = ''; }
  if (!body) return { status: 'not_executable', cases: cases.length, reason: 'SKILL.md missing' };
  const systemPrompt = [
    body,
    '',
    'You are evaluating this skill against test cases.',
    'Apply the skill to each case and compare the result with the expected result.',
    'Return ONLY strict JSON: {"passed":boolean,"reason":"..."}.',
    '"passed" is true only if every case passes.',
  ].join('\n');
  const message = JSON.stringify({ cases });
  try {
    const runModel = input.runModel ?? await defaultEvalModel(input.userId, input.skillId, systemPrompt);
    const verdict = parseVerdict(await withTimeout(runModel({ systemPrompt, message })));
    if (!verdict) return { status: 'failed', cases: cases.length, reason: 'eval verdict unavailable or timed out' };
    return {
      status: verdict.passed ? 'passed' : 'failed',
      cases: cases.length,
      ...(verdict.reason ? { reason: verdict.reason } : {}),
    };
  } catch (error) {
    log.warn('skill eval unavailable', { skillId: input.skillId, error: (error as Error).message });
    return { status: 'unavailable', cases: cases.length, reason: (error as Error).message };
  }
}

async function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('eval timed out')), CALL_TIMEOUT_MS);
      timer.unref?.();
    }),
  ]);
}

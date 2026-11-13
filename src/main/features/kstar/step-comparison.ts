/**
 * 逐步比对（判断 6 的比对埋点）：每一步工具执行落地后，与行动前冻结的预期
 * 做一次比对并追加落账。终态 ΔA/ΔR 仍以收口对账为准，这里补的是「过程中
 * 每一步的偏离」——没有预测快照时 deltaA 记 unknown，不伪造 0。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { appendJsonlAtomic, safeId } from '../../storage';
import { userCloudRoot } from '../../paths';

const MAX_OBSERVED_TOOLS = 50;
const MAX_EXPECTED_TOOLS = 100;
const MAX_READ_RECORDS = 500;

export interface KstarStepToolObservation {
  name: string;
  status?: string;
}

export interface KstarStepComparisonRecord {
  schemaVersion: 1;
  ownerId: string;
  id: string;
  at: string;
  runId: string;
  requestId?: string;
  traceId?: string;
  round?: number;
  step: number;
  expectedTools: string[];
  actualTools: KstarStepToolObservation[];
  matchedTools: string[];
  unexpectedTools: string[];
  /** 命中预期的比例（matched/actual）；没有预测快照时为 unknown。 */
  deltaA: number | 'unknown';
}

function runFileStem(runId: string): string {
  if (safeId(runId)) return runId;
  return 'rs-' + createHash('sha256').update(runId).digest('hex').slice(0, 24);
}

export function stepComparisonPath(userId: string, runId: string): string {
  return path.join(userCloudRoot(userId), 'kstar', 'step-comparisons', `${runFileStem(runId)}.jsonl`);
}

export function computeStepComparison(
  expectedTools: string[],
  actualTools: KstarStepToolObservation[],
): Pick<KstarStepComparisonRecord, 'matchedTools' | 'unexpectedTools' | 'deltaA'> {
  const expected = [...new Set(expectedTools.map((name) => String(name || '').trim()).filter(Boolean))];
  const actual = [...new Set(actualTools.map((tool) => String(tool.name || '').trim()).filter(Boolean))];
  const matchedTools = actual.filter((name) => expected.includes(name));
  const unexpectedTools = actual.filter((name) => !expected.includes(name));
  const deltaA = expected.length === 0 || actual.length === 0
    ? 'unknown' as const
    : Number((matchedTools.length / actual.length).toFixed(4));
  return { matchedTools, unexpectedTools, deltaA };
}

export async function listStepComparisons(
  userId: string,
  runId: string,
): Promise<KstarStepComparisonRecord[]> {
  if (!safeId(userId) || !runId) return [];
  let text: string;
  try {
    text = await fs.promises.readFile(stepComparisonPath(userId, runId), 'utf8');
  } catch {
    return [];
  }
  const records: KstarStepComparisonRecord[] = [];
  for (const line of text.split('\n').filter(Boolean).slice(-MAX_READ_RECORDS)) {
    try {
      const parsed = JSON.parse(line) as KstarStepComparisonRecord;
      if (parsed && parsed.schemaVersion === 1 && typeof parsed.step === 'number') records.push(parsed);
    } catch {
      // 半行/坏行跳过，不影响后续追加。
    }
  }
  return records;
}

export async function appendStepComparison(
  userId: string,
  input: {
    runId: string;
    requestId?: string;
    traceId?: string;
    round?: number;
    actualTools: KstarStepToolObservation[];
  },
): Promise<KstarStepComparisonRecord | null> {
  if (!safeId(userId) || !input.runId) return null;
  const actualTools = input.actualTools
    .map((tool) => ({
      name: String(tool.name || '').trim().slice(0, 120),
      ...(tool.status ? { status: String(tool.status).slice(0, 40) } : {}),
    }))
    .filter((tool) => tool.name)
    .slice(0, MAX_OBSERVED_TOOLS);
  if (!actualTools.length) return null;
  const existing = await listStepComparisons(userId, input.runId);
  const step = (existing.length ? Number(existing[existing.length - 1].step) || 0 : 0) + 1;
  let expectedTools: string[] = [];
  try {
    const { listActionSnapshots } = await import('./action-snapshot');
    const snapshots = await listActionSnapshots(userId, input.runId);
    expectedTools = [...new Set(snapshots.flatMap((snapshot) => (snapshot.aHat?.expectedTools || []).map(String)))]
      .slice(0, MAX_EXPECTED_TOOLS);
  } catch {
    expectedTools = [];
  }
  const comparison = computeStepComparison(expectedTools, actualTools);
  const record: KstarStepComparisonRecord = {
    schemaVersion: 1,
    ownerId: userId,
    id: `sc-${runFileStem(input.runId)}-${step}`,
    at: new Date().toISOString(),
    runId: input.runId,
    ...(input.requestId ? { requestId: input.requestId } : {}),
    ...(input.traceId ? { traceId: input.traceId } : {}),
    ...(typeof input.round === 'number' ? { round: input.round } : {}),
    step,
    expectedTools,
    actualTools,
    ...comparison,
  };
  await appendJsonlAtomic(stepComparisonPath(userId, input.runId), record);
  return record;
}
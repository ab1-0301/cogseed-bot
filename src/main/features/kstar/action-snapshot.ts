/**
 * KSTAR 行动前快照：append-only JSONL，按 runtime session 记录预期；
 * 实际动作复用现有 session-store 工具记录，不每步覆写 episode。
 * 只存预测/引用，不存用户可见正文。
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { userCloudRoot } from '../../paths';
import { appendJsonlAtomic, safeId } from '../../storage';
import { loadCognitionStoreSync } from '../cognition_kernel/store';
import type { RuntimeKernelRequest } from '../cogseed_runtime/kernel/types';
import type { KstarForecastEnvelope } from '../cogseed_runtime/kernel/kstar-forecast';
import type { WorldModelForecast } from '../recall/world-model-types';

export interface KstarActionSnapshot {
  schemaVersion: 1;
  id: string;
  seq: number;
  instance: { runtimeSessionId: string; requestId: string; traceId?: string };
  knowledgePin: {
    ontologyRevision?: number;
    skillVersionPins: Record<string, string>;
  };
  aHat: { plan: string[]; expectedTools: string[]; expectedActors: string[] };
  rHat: { summary: string; acceptanceSignals: string[] };
  frozenAt: string;
}

export interface RuntimeObservationRef {
  schemaVersion: 1;
  at: string;
  runtimeSessionId: string;
  requestId: string;
  traceId?: string;
  forecastIds: string[];
  finalTextChars: number;
  observationRefs: string[];
}

function sessionFileStem(runtimeSessionId: string): string {
  if (safeId(runtimeSessionId)) return runtimeSessionId;
  return 'rs-' + createHash('sha256').update(runtimeSessionId).digest('hex').slice(0, 24);
}

export function actionSnapshotPath(userId: string, runtimeSessionId: string): string {
  return path.join(userCloudRoot(userId), 'kstar', 'action-snapshots', `${sessionFileStem(runtimeSessionId)}.jsonl`);
}

export function runtimeObservationPath(userId: string, runtimeSessionId: string): string {
  return path.join(userCloudRoot(userId), 'kstar', 'runtime-observations', `${sessionFileStem(runtimeSessionId)}.jsonl`);
}

export async function appendActionSnapshots(
  userId: string,
  request: Pick<RuntimeKernelRequest, 'runtimeSessionId' | 'requestId' | 'traceId' | 'skillVersionPins'>,
  envelope: KstarForecastEnvelope,
  options: { frozenAt?: string } = {},
): Promise<KstarActionSnapshot[]> {
  if (!safeId(userId)) throw new Error('invalid user');
  const existing = await listActionSnapshots(userId, request.runtimeSessionId);
  const frozenAt = options.frozenAt ?? new Date().toISOString();
  const ontologyRevision = loadCognitionStoreSync(userId).ontology?.revision;
  const skillVersionPins = Object.fromEntries((request.skillVersionPins ?? []).map((pin) => [pin.skillId, pin.version]));
  const snapshots: KstarActionSnapshot[] = [];
  for (let index = 0; index < envelope.actions.length; index += 1) {
    const action = envelope.actions[index];
    const seq = existing.length + index;
    const snapshot: KstarActionSnapshot = {
      schemaVersion: 1,
      id: `fc-${sessionFileStem(request.runtimeSessionId)}-${seq}`,
      seq,
      instance: {
        runtimeSessionId: request.runtimeSessionId,
        requestId: request.requestId,
        ...(request.traceId ? { traceId: request.traceId } : {}),
      },
      knowledgePin: {
        ...(ontologyRevision !== undefined ? { ontologyRevision } : {}),
        skillVersionPins,
      },
      aHat: {
        plan: [action.action],
        expectedTools: action.expectedTools,
        expectedActors: action.expectedActors,
      },
      rHat: {
        summary: action.expectedResult,
        acceptanceSignals: action.acceptanceSignals,
      },
      frozenAt,
    };
    await appendJsonlAtomic(actionSnapshotPath(userId, request.runtimeSessionId), snapshot);
    snapshots.push(snapshot);
  }
  return snapshots;
}

export async function listActionSnapshots(userId: string, runtimeSessionId: string): Promise<KstarActionSnapshot[]> {
  if (!safeId(userId) || !runtimeSessionId) return [];
  let text: string;
  try { text = await fs.readFile(actionSnapshotPath(userId, runtimeSessionId), 'utf8'); } catch { return []; }
  const out: KstarActionSnapshot[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as KstarActionSnapshot;
      if (row?.schemaVersion === 1 && typeof row.id === 'string' && typeof row.seq === 'number') out.push(row);
    } catch { /* 坏行不拖垮聚合 */ }
  }
  return out.sort((a, b) => a.seq - b.seq);
}

/** 把首条行动前快照转换为既有世界模型复盘输入。 */
export function forecastFromSnapshot(snapshot: KstarActionSnapshot): WorldModelForecast {
  return {
    aHat: {
      plan: [...snapshot.aHat.plan],
      expectedTools: [...snapshot.aHat.expectedTools],
      expectedActors: [...snapshot.aHat.expectedActors],
    },
    rHat: {
      summary: snapshot.rHat.summary,
      acceptanceSignals: [...snapshot.rHat.acceptanceSignals],
      predictedFiles: [],
    },
    predictedRisks: [],
    forecastCreatedAt: snapshot.frozenAt,
  };
}

export async function appendRuntimeObservationRef(
  userId: string,
  input: {
    runtimeSessionId: string;
    requestId: string;
    traceId?: string;
    forecastIds: string[];
    finalTextChars: number;
    observationRefs: string[];
  },
): Promise<void> {
  if (!safeId(userId)) return;
  const record: RuntimeObservationRef = {
    schemaVersion: 1,
    at: new Date().toISOString(),
    runtimeSessionId: input.runtimeSessionId,
    requestId: input.requestId,
    ...(input.traceId ? { traceId: input.traceId } : {}),
    forecastIds: input.forecastIds.slice(0, 32),
    finalTextChars: Math.max(0, Math.floor(input.finalTextChars)),
    observationRefs: input.observationRefs.slice(0, 32),
  };
  await appendJsonlAtomic(runtimeObservationPath(userId, input.runtimeSessionId), record);
}

export async function listRuntimeObservationRefs(userId: string, runtimeSessionId: string): Promise<RuntimeObservationRef[]> {
  if (!safeId(userId) || !runtimeSessionId) return [];
  let text: string;
  try { text = await fs.readFile(runtimeObservationPath(userId, runtimeSessionId), 'utf8'); } catch { return []; }
  const out: RuntimeObservationRef[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as RuntimeObservationRef); } catch { /* ignore */ }
  }
  return out;
}

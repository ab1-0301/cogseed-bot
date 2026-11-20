import { readJson, safeId, writeJson } from '../../../storage';
import {
  cognitionScanLastRunPath,
  cognitionScanRunPath,
  cognitionScanRuntimePath,
  cognitionScanStatePath,
} from './paths';
import type {
  CognitionScanReceipt,
  CognitionScanRuntime,
  CognitionScanState,
} from './types';

function assertBase(value: unknown, userId: string, id: string, context: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`malformed ${context}`);
  const row = value as Record<string, unknown>;
  if (row.schemaVersion !== 1 || row.ownerId !== userId || row.id !== id) throw new Error(`malformed ${context}`);
}

function assertReceipt(value: unknown, userId: string, runId: string): asserts value is CognitionScanReceipt {
  assertBase(value, userId, runId, 'cognition scan receipt');
  const row = value as unknown as CognitionScanReceipt;
  if (row.runId !== runId || typeof row.startedAt !== 'string' || typeof row.status !== 'string'
    || !Array.isArray(row.workOrders) || !Array.isArray(row.proposals) || !Array.isArray(row.errors)) {
    throw new Error('malformed cognition scan receipt');
  }
}

export async function readCognitionScanState(userId: string): Promise<CognitionScanState | null> {
  if (!safeId(userId)) throw new Error('invalid cognition scan user');
  const value = await readJson(cognitionScanStatePath(userId));
  if (!value || Object.keys(value).length === 0) return null;
  assertBase(value, userId, 'state', 'cognition scan state');
  return value as unknown as CognitionScanState;
}

export async function writeCognitionScanState(userId: string, state: CognitionScanState): Promise<void> {
  if (!safeId(userId)) throw new Error('invalid cognition scan user');
  assertBase(state, userId, 'state', 'cognition scan state');
  await writeJson(cognitionScanStatePath(userId), state);
}

export async function readCognitionScanRuntime(userId: string): Promise<CognitionScanRuntime | null> {
  if (!safeId(userId)) throw new Error('invalid cognition scan user');
  const value = await readJson(cognitionScanRuntimePath(userId));
  if (!value || Object.keys(value).length === 0) return null;
  assertBase(value, userId, 'runtime', 'cognition scan runtime');
  return value as unknown as CognitionScanRuntime;
}

export async function writeCognitionScanRuntime(userId: string, runtime: CognitionScanRuntime): Promise<void> {
  if (!safeId(userId)) throw new Error('invalid cognition scan user');
  assertBase(runtime, userId, 'runtime', 'cognition scan runtime');
  await writeJson(cognitionScanRuntimePath(userId), runtime);
}

export async function readCognitionScanRun(userId: string, runId: string): Promise<CognitionScanReceipt | null> {
  if (!safeId(userId) || !safeId(runId)) throw new Error('invalid cognition scan reference');
  const value = await readJson(cognitionScanRunPath(userId, runId));
  if (!value || Object.keys(value).length === 0) return null;
  assertReceipt(value, userId, runId);
  return value;
}

export async function writeCognitionScanRun(userId: string, receipt: CognitionScanReceipt): Promise<void> {
  if (!safeId(userId) || !safeId(receipt.runId)) throw new Error('invalid cognition scan reference');
  assertReceipt(receipt, userId, receipt.runId);
  await writeJson(cognitionScanRunPath(userId, receipt.runId), receipt);
}

export async function readCognitionScanLastRun(userId: string): Promise<CognitionScanReceipt | null> {
  if (!safeId(userId)) throw new Error('invalid cognition scan user');
  const value = await readJson(cognitionScanLastRunPath(userId));
  if (!value || Object.keys(value).length === 0) return null;
  const runId = (value as Record<string, unknown>).runId;
  if (typeof runId !== 'string' || !safeId(runId)) throw new Error('malformed cognition scan last run');
  assertReceipt(value, userId, runId);
  return value;
}

export async function writeCognitionScanLastRun(userId: string, receipt: CognitionScanReceipt): Promise<void> {
  if (!safeId(userId)) throw new Error('invalid cognition scan user');
  assertReceipt(receipt, userId, receipt.runId);
  await writeJson(cognitionScanLastRunPath(userId), receipt);
}

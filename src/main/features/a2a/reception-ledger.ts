/** Durable A2A inbox and answer outbox, in the existing reception ledger.
 * Admission journals before the chat index commit; generation fences make
 * reconciliation safe. Receipts are retained so old message IDs cannot replay.
 * Dispatch/transport uncertainty is retained for inspection, never replayed.
 */
import { createHash } from 'node:crypto';
import { nowIso, readJson, safeId, writeJson } from '../../storage';
import { userA2AReceptionLedgerFile } from '../../paths';
import { fileEditLock } from '../../util/locks';
import { normalizeA2AQuestionText } from './outbound-intent';

export interface ReceptionIdentity {
  messageId: string;
  conversationId: string;
  peerUserId: string;
  text: string;
  generation?: string;
}
export interface ReceptionLedgerEntry extends ReceptionIdentity {
  payloadHash: string;
  generation: string;
  requiresConfirmation?: boolean;
  peerName?: string;
  status: 'pending' | 'running' | 'uncertain' | 'answered' | 'failed';
  stage: 'admitted' | 'reserved' | 'dispatching' | 'enqueued' | 'answer' | 'sending' | 'sent';
  admission: 'prepared' | 'committed';
  at: string;
  error?: string;
  answer?: { text: string; requestId: string; payloadHash: string; ok: boolean; relayMessageId?: string };
}

export function receptionPayloadHash(input: ReceptionIdentity): string {
  return createHash('sha256').update(JSON.stringify([
    input.messageId, input.conversationId, input.peerUserId, normalizeA2AQuestionText(input.text), input.generation,
  ]), 'utf8').digest('hex');
}

export function validReceptionPayload(entry: ReceptionLedgerEntry): boolean {
  return typeof entry.messageId === 'string' && !!entry.messageId.trim()
    && safeId(entry.conversationId) && typeof entry.peerUserId === 'string' && !!entry.peerUserId.trim()
    && safeId(entry.generation) && !!entry.text && normalizeA2AQuestionText(entry.text) === entry.text
    && typeof entry.payloadHash === 'string' && entry.payloadHash === receptionPayloadHash(entry);
}

export function matchesReception(entry: ReceptionLedgerEntry, input: ReceptionIdentity): boolean {
  return validReceptionPayload(entry) && entry.messageId === input.messageId
    && entry.conversationId === input.conversationId && entry.peerUserId === input.peerUserId
    && entry.payloadHash === receptionPayloadHash({ ...input, generation: input.generation ?? entry.generation });
}

function ledgerFile(userId: string): string {
  if (!safeId(userId)) throw new Error('invalid user id');
  return userA2AReceptionLedgerFile(userId);
}

export async function readReceptionLedger(userId: string): Promise<ReceptionLedgerEntry[]> {
  const raw = await readJson<{ version?: number; entries?: ReceptionLedgerEntry[] }>(ledgerFile(userId), { strict: true });
  if (raw && !Object.keys(raw).length) return [];
  if (raw?.version !== 1 || !Array.isArray(raw.entries)
    || raw.entries.some((row) => !row || typeof row.messageId !== 'string')) {
    throw new Error('invalid reception ledger');
  }
  return raw.entries;
}

async function writeLedger(userId: string, entries: ReceptionLedgerEntry[]): Promise<void> {
  await writeJson(ledgerFile(userId), { version: 1, entries });
}

/** Called inside chat admission authority, before its index write. */
export async function journalReception(userId: string, input: ReceptionIdentity & {
  generation: string; peerName?: string; requiresConfirmation?: boolean;
}): Promise<boolean> {
  const text = normalizeA2AQuestionText(input.text);
  if (!text || !input.messageId.trim() || !safeId(input.conversationId)
    || !input.peerUserId.trim() || !safeId(input.generation)) return false;
  input = { ...input, text };
  return fileEditLock(ledgerFile(userId)).runExclusive(async () => {
    const entries = await readReceptionLedger(userId);
    const existing = entries.filter((row) => row.messageId === input.messageId);
    if (existing.length) return existing.length === 1 && matchesReception(existing[0], input)
      && existing[0].generation === input.generation;
    entries.push({
      ...input, payloadHash: receptionPayloadHash(input), status: 'pending',
      stage: 'admitted', admission: 'prepared', at: nowIso(),
    });
    await writeLedger(userId, entries);
    return true;
  });
}

/** Replace exactly one matching identity; a collision never replaces its owner. */
export async function updateReceptionEntry(
  userId: string,
  input: ReceptionIdentity & { generation: string },
  mutate: (entry: ReceptionLedgerEntry) => ReceptionLedgerEntry | null,
): Promise<ReceptionLedgerEntry | null> {
  return fileEditLock(ledgerFile(userId)).runExclusive(async () => {
    const entries = await readReceptionLedger(userId);
    const matching = entries.filter((row) => row.messageId === input.messageId);
    if (matching.length !== 1 || !matchesReception(matching[0], input)) return null;
    const current = matching[0];
    const next = mutate(current);
    if (!next || !matchesReception(next, current) || next.requiresConfirmation !== current.requiresConfirmation) return null;
    const updated = { ...next, at: nowIso() };
    entries[entries.indexOf(current)] = updated;
    await writeLedger(userId, entries);
    return updated;
  });
}

/** Invalid/legacy payloads cannot be inferred from a mutable conversation slot. */
export async function quarantineReception(userId: string, messageId: string, error: string): Promise<void> {
  await fileEditLock(ledgerFile(userId)).runExclusive(async () => {
    const entries = await readReceptionLedger(userId);
    for (const entry of entries) {
      if (entry.messageId === messageId) Object.assign(entry, { status: 'uncertain', error, at: nowIso() });
    }
    await writeLedger(userId, entries);
  });
}

export function receptionAnswerHash(entry: ReceptionIdentity, text: string): string {
  return createHash('sha256').update(JSON.stringify([
    receptionPayloadHash(entry), 'answer', text,
  ]), 'utf8').digest('hex');
}

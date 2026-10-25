import { userContactDeletionFencesFile } from '../../paths';
import { nowIso, readJson, safeId, writeJson } from '../../storage';
import { fileEditLock } from '../../util/locks';

export interface ContactDeletionFence {
  peerUserId: string;
  generation: number;
  fenced: boolean;
  cleanup: 'pending' | 'complete';
  updatedAt: string;
}

interface ContactDeletionFenceFile {
  version: 1;
  entries: Record<string, ContactDeletionFence>;
}

function assertUserId(userId: string): string {
  if (!safeId(userId)) throw new Error('invalid user id');
  return userId;
}

function normalize(raw: Partial<ContactDeletionFenceFile>): ContactDeletionFenceFile {
  const entries: Record<string, ContactDeletionFence> = {};
  if (raw?.version !== 1 || !raw.entries || typeof raw.entries !== 'object') {
    return { version: 1, entries };
  }
  for (const [peerUserId, value] of Object.entries(raw.entries)) {
    if (!safeId(peerUserId) || !value || typeof value !== 'object') continue;
    const candidate = value as ContactDeletionFence;
    entries[peerUserId] = {
      peerUserId,
      generation: Number.isInteger(candidate.generation) && candidate.generation > 0
        ? candidate.generation
        : 1,
      fenced: candidate.fenced === true,
      cleanup: candidate.cleanup === 'pending' ? 'pending' : 'complete',
      updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : nowIso(),
    };
  }
  return { version: 1, entries };
}

async function readFile(userId: string): Promise<ContactDeletionFenceFile> {
  return normalize(await readJson<Partial<ContactDeletionFenceFile>>(
    userContactDeletionFencesFile(assertUserId(userId)),
  ));
}

async function mutateFence(
  userId: string,
  peerUserId: string,
  mutate: (current: ContactDeletionFence | undefined) => ContactDeletionFence,
): Promise<ContactDeletionFence> {
  const peer = String(peerUserId || '').trim();
  if (!safeId(peer)) throw new Error('invalid contact user id');
  const file = userContactDeletionFencesFile(assertUserId(userId));
  return fileEditLock(file).runExclusive(async () => {
    const data = await readFile(userId);
    const next = mutate(data.entries[peer]);
    data.entries[peer] = next;
    await writeJson(file, data);
    return next;
  });
}

export async function readContactDeletionFence(
  userId: string,
  peerUserId: string,
): Promise<ContactDeletionFence | null> {
  const peer = String(peerUserId || '').trim();
  if (!safeId(peer)) return null;
  return (await readFile(userId)).entries[peer] || null;
}

export async function listPendingContactDeletionFences(userId: string): Promise<ContactDeletionFence[]> {
  return Object.values((await readFile(userId)).entries)
    .filter((entry) => entry.fenced && entry.cleanup === 'pending');
}

export async function beginContactDeletionFence(
  userId: string,
  peerUserId: string,
): Promise<ContactDeletionFence> {
  return mutateFence(userId, peerUserId, (current) => ({
    peerUserId: String(peerUserId).trim(),
    generation: current?.generation || 1,
    fenced: true,
    cleanup: current?.fenced && current.cleanup === 'complete' ? 'complete' : 'pending',
    updatedAt: nowIso(),
  }));
}

export async function completeContactDeletionCleanup(
  userId: string,
  peerUserId: string,
): Promise<ContactDeletionFence> {
  return mutateFence(userId, peerUserId, (current) => ({
    peerUserId: String(peerUserId).trim(),
    generation: current?.generation || 1,
    fenced: true,
    cleanup: 'complete',
    updatedAt: nowIso(),
  }));
}

export async function clearContactDeletionFenceForNewRelationship(
  userId: string,
  peerUserId: string,
): Promise<ContactDeletionFence | null> {
  const current = await readContactDeletionFence(userId, peerUserId);
  if (!current?.fenced || current.cleanup !== 'complete') return current;
  return mutateFence(userId, peerUserId, (latest) => {
    if (!latest?.fenced || latest.cleanup !== 'complete') return latest || current;
    return {
      peerUserId: latest.peerUserId,
      generation: latest.generation + 1,
      fenced: false,
      cleanup: 'complete',
      updatedAt: nowIso(),
    };
  });
}

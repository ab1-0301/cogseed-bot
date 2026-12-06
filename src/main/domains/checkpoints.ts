import { createHash, randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { Mutex } from 'async-mutex';
import { z } from 'zod';
import { checkpoint } from '../../shared/ipc-models';
import { AppError } from '../infra/errors';
import { nowIso, required } from '../infra/records';
import { ShadowGit } from '../infra/shadow-git';
import { canonicalTarget, within } from '../infra/sandbox';
import { utf8Prefix } from '../infra/text';

const fields = 'id checkpointId,conversation_id cid,run_id runId,workspace,tree_hash treeHash,label,changed_files changedFiles,created_at createdAt';
type Metadata = { cid: string; runId?: string; label: string };
type Checkpoint = z.infer<typeof checkpoint>;
const patchLimit = 256 * 1024;

export class WorkspaceCheckpoints {
  private readonly workspaces = new Map<string, Mutex>();
  constructor(private readonly db: Database, private readonly localDir: string, private readonly protectedRoot = dirname(dirname(localDir))) {}
  async workspace(path: string) {
    const [workspace, data] = await Promise.all([realpath(path), canonicalTarget(this.protectedRoot)]);
    if (!(await stat(workspace)).isDirectory() || within(workspace, data) || within(data, workspace))
      throw new AppError('E_CHECKPOINT_WORKSPACE', 'Invalid checkpoint workspace');
    return workspace;
  }
  private async locked<T>(path: string, work: (git: ShadowGit) => Promise<T>, signal?: AbortSignal) {
    const workspace = await this.workspace(path);
    const dir = join(await realpath(this.localDir), 'checkpoints', createHash('sha256').update(workspace).digest('hex').slice(0, 16) + '.git');
    if (await canonicalTarget(dir) !== dir) throw new AppError('E_CHECKPOINT_WORKSPACE', 'Shadow Git path must remain in local storage');
    const lock = this.workspaces.get(workspace) ?? new Mutex();
    this.workspaces.set(workspace, lock);
    try { return await lock.runExclusive(() => {
      signal?.throwIfAborted();
      return work(new ShadowGit(dir, workspace, signal));
    }); }
    finally { if (!lock.isLocked()) this.workspaces.delete(workspace); }
  }
  async list(workspace: string, cid: string) {
    const path = await this.workspace(workspace);
    await new ShadowGit(join(this.localDir, 'checkpoints'), path).exec(['--version']);
    return z.array(checkpoint).parse(this.db.prepare(`SELECT ${fields} FROM checkpoints
      WHERE conversation_id=? AND workspace=? ORDER BY created_at DESC,rowid DESC`).all(cid, path));
  }
  private get(workspace: string, id: string, cid?: string) {
    return checkpoint.parse(required(this.db.prepare(`SELECT ${fields} FROM checkpoints
      WHERE workspace=? AND id=? AND (? IS NULL OR conversation_id=?)`).get(workspace, id, cid ?? null, cid ?? null), 'Workspace checkpoint'));
  }
  private async fileChanges(git: ShadowGit, from: string, to: string) {
    const [stats, statuses] = await Promise.all([
      git.exec(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--numstat', '-z', from, to]),
      git.exec(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--name-status', '-z', from, to])
    ]);
    const status = statuses.stdout.toString('utf8').split('\0').slice(0, -1);
    const lookup = new Map<string, string>();
    for (let i = 0; i < status.length; i += 2) lookup.set(status[i + 1]!, status[i]!);
    return stats.stdout.toString('utf8').split('\0').slice(0, -1).map(line => {
      const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(line);
      if (!match) throw new AppError('E_CHECKPOINT_DIFF', 'Invalid Git change record');
      const [, added, deleted, path] = match;
      const code = required(lookup.get(path!), 'Git change status');
      return { path: path!, status: code === 'A' ? 'added' as const : code === 'D' ? 'deleted' as const : 'modified' as const,
        additions: added === '-' ? null : Number(added), deletions: deleted === '-' ? null : Number(deleted) };
    });
  }
  private async snapshot(git: ShadowGit, meta: Metadata) {
    await git.init();
    const treeHash = await git.stage();
    const latest = this.db.prepare<{ treeHash: string }>(`SELECT tree_hash treeHash FROM checkpoints
      WHERE conversation_id=? AND workspace=? ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(meta.cid, git.workspace);
    if (meta.label === 'post-turn' && latest?.treeHash === treeHash) return;
    const changedFiles = latest ? (await this.fileChanges(git, latest.treeHash, treeHash)).length
      : (await git.exec(['ls-tree', '-r', '--name-only', '-z', treeHash])).stdout.toString().split('\0').length - 1;
    const result: Checkpoint = { checkpointId: randomUUID(), cid: meta.cid, runId: meta.runId ?? null, workspace: git.workspace,
      treeHash, label: meta.label, changedFiles, createdAt: nowIso() };
    await git.pin(result.checkpointId, treeHash);
    this.db.prepare('INSERT INTO checkpoints VALUES (?,?,?,?,?,?,?,?)')
      .run(result.checkpointId, result.cid, result.runId, result.workspace, treeHash, result.label, changedFiles, result.createdAt);
    return result;
  }
  capture(workspace: string, meta: Metadata, signal?: AbortSignal) { return this.locked(workspace, git => this.snapshot(git, meta), signal); }
  diff(workspace: string, fromId: string, toId?: string, cid?: string) {
    return this.locked(workspace, async git => {
      const from = this.get(git.workspace, fromId, cid), to = toId ? this.get(git.workspace, toId, from.cid).treeHash : await git.stage();
      const [files, { bytes, truncated }] = await Promise.all([this.fileChanges(git, from.treeHash, to), git.patch(from.treeHash, to, patchLimit)]);
      const decoded = new TextDecoder().decode(bytes.subarray(0, patchLimit), { stream: truncated });
      const patch = utf8Prefix(decoded, patchLimit);
      return { files, patch, truncated: truncated || patch.length !== decoded.length };
    });
  }
  revert(workspace: string, checkpointId: string, cid?: string) {
    return this.locked(workspace, async git => {
      const target = this.get(git.workspace, checkpointId, cid);
      const safety = (await this.snapshot(git, { cid: target.cid, label: 'pre-revert' }))!;
      await git.restore(target.treeHash, safety.treeHash);
      return { checkpoint: target, safety };
    });
  }
}

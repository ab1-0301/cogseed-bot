import { execFile } from 'node:child_process';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { Knowledge } from '../../src/main/domains/knowledge';
import { Library } from '../../src/main/domains/library';
import { openIndexDb } from '../../src/main/infra/db';
import { hasErrno } from '../../src/main/infra/errors';
import { Ripgrep, type GrepOptions } from '../../src/main/infra/ripgrep';
import { cliSearchPath } from '../../src/main/infra/sandbox';
import { RunStore } from '../../src/main/runtime/run-store';
import { fileTools } from '../../src/main/tools/fs';
import { fixture, scope } from './fixtures';

function vector(x: number, y = 0) { return [x, y, ...Array<number>(510).fill(0)]; }
const quiet = () => undefined;

it('retains lexical search when a previously vector-enabled index reopens without its extension', async () => {
  const f = await fixture();
  openIndexDb(f.paths.indexDb).close();
  const index = new Database(f.paths.indexDb);
  const embed = { available: async () => true, vectors: vi.fn(async () => [vector(1)]), dispose: quiet };
  const knowledge = new Knowledge(f.db, quiet, index, embed), library = new Library(index, f.paths.contexts, embed);
  try {
    await knowledge.upsert({ id: 'memo', kind: 'fact', title: 'Cycling', body: 'Velodrome' });
    expect(await knowledge.searchHybrid('velodrome', null)).toMatchObject([{ id: 'memo' }]);
    await writeFile(join(f.paths.contexts, 'track.txt'), 'Velodrome');
    expect(await library.search('velodrome')).toMatchObject([{ name: 'track.txt' }]);
    expect(embed.vectors).not.toHaveBeenCalled();
  } finally { await knowledge.dispose(); await library.dispose(); index.close(); await f.close(); }
});

it('fuses lexical and cosine ranks across local and global items and falls back when embeddings are offline', async () => {
  const f = await fixture(), index = openIndexDb(f.paths.indexDb);
  const space = (await f.spaces.create({ name: 'Team' })).space_id, other = (await f.spaces.create({ name: 'Other' })).space_id;
  const embed = { available: vi.fn(async () => true), vectors: vi.fn(async (texts: string[]) =>
    texts.map(text => text.includes('lexical only') ? vector(0, 4) : vector(8))) };
  const k = new Knowledge(f.db, quiet, index, embed);
  try {
    const item = { id: 'semantic', kind: 'fact' as const, title: 'Automobile', body: 'Electric sedan', spaceId: space };
    // Data already present at the v5 upgrade is indexed on demand.
    await f.knowledge.upsert(item);
    await k.upsert({ ...item, id: 'global', title: 'Transport', body: 'A shared category', spaceId: null });
    await k.upsert({ ...item, id: 'private', spaceId: other });
    await k.upsert({ ...item, id: 'both', title: 'Vehicle', body: 'Road transport' });
    await k.upsert({ ...item, id: 'word', title: 'Vehicle', body: 'lexical only' });
    const ids = (await k.searchHybrid('vehicle', space)).map(v => v.id);
    expect(ids[0]).toBe('both');
    expect(ids).toEqual(expect.arrayContaining(['semantic', 'word', 'global']));
    expect(ids).not.toContain('private');
    expect((await k.contextAsync('vehicle', space)).map(v => v.id)).toContain('semantic');
    expect(await k.searchHybrid('vehicle', null)).toMatchObject([{ id: 'global' }]);
    const calls = embed.vectors.mock.calls.length;
    await k.upsert(item);
    expect(embed.vectors).toHaveBeenCalledTimes(calls);
    await k.upsert({ ...item, spaceId: other });
    expect((await k.searchHybrid('vehicle', space)).map(v => v.id)).not.toContain(item.id);
    const { rowid } = index.prepare<{ rowid: number }>('SELECT rowid FROM knowledge_embeddings WHERE item_id=?').get(item.id)!;
    embed.available.mockResolvedValue(false);
    expect(await k.searchHybrid('vehicle', space)).toEqual(k.search('vehicle', space));
    await k.remove(item.id);
    expect(index.prepare('SELECT 1 FROM knowledge_embeddings WHERE rowid=?').get(rowid)).toBeUndefined();
    expect(index.prepare('SELECT 1 FROM knowledge_vec WHERE rowid=?').get(BigInt(rowid))).toBeUndefined();
    expect(await f.knowledge.searchHybrid('vehicle', space)).toEqual(k.search('vehicle', space));
  } finally { await k.dispose(); index.close(); await f.close(); }
});

it('consolidates only within the same kind and space, preserves prior revisions and tracks the accepted source', async () => {
  const f = await fixture(), index = openIndexDb(f.paths.indexDb);
  const spaceId = (await f.spaces.create({ name: 'Team' })).space_id;
  const embed = { available: async () => true, vectors: async (texts: string[]) =>
    texts.map(text => /switch/i.test(text) ? vector(0.8, 0.6) : /calendar/i.test(text) ? vector(0, 1) : vector(1)) };
  const k = new Knowledge(f.db, quiet, index, embed), run = 'review', cid = f.threads.create('personal-assistant', spaceId, 'Decisions');
  new RunStore(f.db).reserve(run, cid, 'personal-assistant');
  try {
    const original = { id: 'manager', spaceId, kind: 'rule' as const, title: 'Package manager', body: 'Use yarn for installation.' };
    await k.upsert(original);
    await k.upsert({ ...original, id: 'private', spaceId: null });
    await k.upsert({ ...original, id: 'profile', kind: 'profile' });
    expect(await k.capture('rule', 'Install dependencies with Yarn.', run, spaceId)).toEqual({ id: original.id, status: 'accepted' });
    expect(k.candidates()).toEqual([]);
    const proposal = 'Switch the project to pnpm.';
    const change = await k.capture('rule', proposal, run, spaceId);
    expect(k.candidates('pending')).toMatchObject([{ id: change.id, supersedesId: original.id }]);
    await Promise.all([k.resolve(change.id, 'accept'), k.resolve(change.id, 'accept')]);
    expect(k.list(spaceId).filter(i => i.kind === 'rule')).toEqual([{ ...original, body: proposal }]);
    expect(k.versions(original.id).map(v => [v.revision, v.item.body])).toEqual([[2, proposal], [1, original.body]]);
    expect(f.db.prepare('SELECT supersedes_id,supersedes_revision FROM learning_candidates WHERE id=?').get(change.id)).toEqual({ supersedes_id: 'manager', supersedes_revision: 1 });
    expect(f.db.prepare('SELECT version FROM run_assets WHERE run_id=? AND asset_id=? ORDER BY version').all(run, original.id))
      .toEqual([{ version: '1' }, { version: '2' }]);
    await k.rollback(original.id, 1);
    expect(k.versions(original.id)[0]).toMatchObject({ revision: 3, item: original });
    const novel = await k.capture('rule', 'Calendar invites include an agenda.', run, spaceId);
    expect(k.candidates('pending')[0]).not.toHaveProperty('supersedesId');
    await k.resolve(novel.id, 'accept');
    expect(k.list(spaceId).filter(i => i.kind === 'rule')).toHaveLength(2);
  } finally { await k.dispose(); index.close(); await f.close(); }
});

it('enforces scope, search options, per-file approvals and result limits on ripgrep and the JS fallback', async () => {
  const f = await fixture(), root = await realpath(f.paths.workspace), secret = join(root, 'restricted');
  const fast = new Ripgrep(), fallback = new Ripgrep(async () => join(root, 'missing-rg')), errorExit = new Ripgrep(async () => process.execPath);
  const ctx = { ...scope(root), protectedRoots: [secret], ask: vi.fn(async () => 'policy' as const) };
  try {
    const dirs = ['src', 'src/.git', 'src/node_modules', 'restricted'];
    for (const dir of dirs) await mkdir(join(root, dir), { recursive: true });
    const file = join(root, 'src', 'notes.ts');
    await writeFile(file, 'before\n-Needle.1\nafter\nneedleX1');
    for (const dir of dirs.slice(1)) await writeFile(join(root, dir, 'hidden.ts'), '-needle.1');
    await writeFile(join(root, 'src/no.txt'), '-needle.1');
    await symlink(secret, join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
    const literal = { query: '-needle.1', glob: '*.ts', ignoreCase: true, contextLines: 1 };
    const expected = { matches: [{ path: file, line: 2, text: 'before\n-Needle.1\nafter' }], truncated: false };
    const native = await fast.search(root, literal, [secret], ctx.signal, async () => true);
    const installed = await promisify(execFile)('rg', ['--version'], { env: { ...process.env, PATH: await cliSearchPath() } })
      .then(() => true, err => { if (!hasErrno(err, 'ENOENT')) throw err; return false; });
    expect(native).toEqual(installed ? expected : undefined);
    for (const engine of [fast, fallback, errorExit]) {
      const grep = fileTools(engine).find(t => t.model.name === 'grep_files')!;
      const search = (options: GrepOptions) => grep.run({ path: root, ...options }, ctx);
      ctx.ask.mockClear();
      expect(await search(literal)).toEqual(expected);
      expect(ctx.ask.mock.calls).toContainEqual([expect.objectContaining({ target: { kind: 'file', action: 'read', path: file } }), ctx.signal, 'allow']);
      expect(await search({ query: '^needleX[0-9]$', glob: 'src/*.ts', regex: true })).toEqual({ matches: [{ path: file, line: 4, text: 'needleX1' }], truncated: false });
      expect(await search({ query: '-needle.1', glob: '*.ts' })).toEqual({ matches: [], truncated: false });
      const denied = { ...ctx, ask: async () => { throw new Error('read denied'); } };
      await expect(grep.run({ path: root, ...literal }, denied)).rejects.toThrow('read denied');
    }
    for (let i = 0; i < 4; i++) await writeFile(join(root, 'src', i + '.ts'), 'match\n'.repeat(60));
    for (const engine of [fast, fallback]) {
      const grep = fileTools(engine).find(t => t.model.name === 'grep_files')!;
      const result = await grep.run({ path: root, query: 'match', glob: '*.ts' }, ctx) as { matches: unknown[]; truncated: boolean };
      expect(result.truncated).toBe(true);
      expect(result.matches).toHaveLength(150);
    }
  } finally { await f.close(); }
});

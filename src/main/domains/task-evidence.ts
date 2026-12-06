import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { InvokeOutput } from '../../shared/ipc-contract';
import { allowedPath } from '../infra/files';
import { hasErrno } from '../infra/errors';
import { required } from '../infra/records';

type Evidence = InvokeOutput<'cogseed.task.evidence'>;
const pageSchema = z.object({ url: z.string().url(), at: z.string().datetime({ offset: true }) });
const snapshotSchema = z.object({ kind: z.enum(['screenshot', 'snapshot']), at: z.string().datetime({ offset: true }), path: z.string().optional() });
const entries = <T>(value: unknown, schema: z.ZodType<T>) => (Array.isArray(value) ? value.slice(0, 100) : []).flatMap(entry => {
  const parsed = schema.safeParse(entry);
  return parsed.success ? [parsed.data] : [];
});
export class TaskEvidence {
  constructor(private readonly db: Database) { }
  async connector(run: string, result: unknown, workspace: string) {
    const envelope = z.object({ structuredContent: z.record(z.unknown()).optional() }).passthrough().safeParse(result);
    const structured = envelope.success ? envelope.data.structuredContent : undefined;
    if (structured?.evidence === undefined) return;
    const evidence = z.record(z.unknown()).safeParse(structured.evidence);
    if (!evidence.success) return;
    const data = evidence.data;
    const snapshots = await Promise.allSettled(entries(data.snapshots, snapshotSchema).map(async s => {
      if (!s.path) return s;
      const path = await allowedPath(resolve(workspace, s.path), [workspace]);
      return { ...s, path };
    }));
    this.db.transaction(() => {
      const put = this.db.prepare('INSERT OR IGNORE INTO task_evidence VALUES (?,?,?)');
      for (const page of entries(data.pages, pageSchema)) put.run(run, 'page', JSON.stringify(page));
      for (const snapshot of snapshots) if (snapshot.status === 'fulfilled') put.run(run, 'snapshot', JSON.stringify(snapshot.value));
    })();
  }
  async get(id: string): Promise<Evidence> {
    required(this.db.prepare('SELECT 1 FROM runs WHERE id=?').get(id), 'Task');
    const assets = this.db.prepare<{ assetId: string; assetVersion: string }>('SELECT asset_id assetId,version assetVersion FROM run_assets WHERE run_id=?').all(id);
    const publishes = this.db.prepare<{ path: string; status: string }>('SELECT path,status FROM published_files WHERE run_id=? ORDER BY rowid').all(id);
    const rows = this.db.prepare<{ kind: string; document: string }>('SELECT kind,document FROM task_evidence WHERE run_id=? ORDER BY rowid').all(id);
    const pages = rows.filter(row => row.kind === 'page').map(row => JSON.parse(row.document));
    const snapshots = await Promise.all(rows.filter(row => row.kind === 'snapshot').map(async row => {
      const item: Evidence['snapshots'][number] = JSON.parse(row.document);
      if (!item.path) return item;
      const info = await stat(item.path).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; });
      return { ...item, exists: info?.isFile() ?? false };
    }));
    return { pages, snapshots, publishes, assets };
  }
}

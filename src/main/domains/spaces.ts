import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { Mutex } from 'async-mutex';
import type Database from 'better-sqlite3';
import type { InvokeInput, InvokeOutput } from '../../shared/ipc-contract';
import { AppError } from '../infra/errors';
import { required } from '../infra/records';
import { isPathAllowed } from '../infra/sandbox';

type Fields = InvokeInput<'spaces.create'>;
type Row = { id: string; name: string; description: string | null; project_dir: string | null; metadata: string | null };
const space = (r: Row): InvokeOutput<'spaces.create'>['space'] => ({
  space_id: r.id, name: r.name, description: r.description ?? undefined,
  path: r.project_dir ?? undefined, color: JSON.parse(r.metadata ?? '{}').color
});
export class Spaces {
  private readonly edits = new Mutex();
  constructor(private readonly db: Database, private readonly defaultWorkspace: string, private readonly protectedRoot: string) { }
  list() { return this.db.prepare<Row>('SELECT * FROM spaces ORDER BY name,id').all().map(space); }
  get(id: string) { return space(required(this.db.prepare<Row>('SELECT * FROM spaces WHERE id=?').get(id), 'Space')); }
  workspace(id: string | null) { return id ? this.get(id).path ?? this.defaultWorkspace : this.defaultWorkspace; }
  private async save(id: string, fields: Fields) {
    let dir: string | null = null;
    if (fields.path) {
      if (!isAbsolute(fields.path)) throw new AppError('E_WORKSPACE', 'Workspace path must be absolute');
      dir = await realpath(fields.path);
      if (!(await stat(dir)).isDirectory() || await isPathAllowed(dir, [this.protectedRoot]) || await isPathAllowed(this.protectedRoot, [dir]))
        throw new AppError('E_WORKSPACE', 'Invalid workspace directory');
    }
    this.db.prepare(`INSERT INTO spaces VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,
      description=excluded.description,project_dir=excluded.project_dir,metadata=excluded.metadata`)
      .run(id, fields.name, fields.description ?? null, dir, JSON.stringify({ color: fields.color }));
    return this.get(id);
  }
  create(f: Fields) { return this.save(randomUUID(), f); }
  update(id: string, f: Omit<InvokeInput<'spaces.update'>, 'spaceId'>) {
    return this.edits.runExclusive(() => {
      const previous = this.get(id);
      return this.save(id, { ...previous, ...f, name: f.name ?? previous.name });
    });
  }
  remove(id: string) {
    return this.edits.runExclusive(this.db.transaction(() => {
      this.db.prepare("DELETE FROM permission_rules WHERE scope='space' AND scope_id=?").run(id);
      return this.db.prepare('DELETE FROM spaces WHERE id=?').run(id);
    }));
  }
}

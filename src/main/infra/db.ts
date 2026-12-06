import Database from 'better-sqlite3';
import { getLoadablePath } from 'sqlite-vec';
import { createLogger } from './logger';
import { AppError, hasErrno } from './errors';
import { indexMigrations, stateMigrations } from './schema';

function open(path: string, migrations: readonly string[], configure?: (db: Database) => void): Database {
  const db = new Database(path);
  try {
    db.pragma('busy_timeout = 5000');
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('foreign_keys = ON');
    db.transaction(() => {
      db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT');
      const rows = db.prepare<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version').all();
      if (rows.length > migrations.length || rows.some(({ version }, index) => version !== index + 1)) {
        throw new AppError('E_DB_VERSION', 'Unsupported schema migration history');
      }
      const record = db.prepare("INSERT INTO schema_migrations VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))");
      migrations.slice(rows.length).forEach((sql, index) => {
        db.exec(sql);
        record.run(rows.length + index + 1);
      });
      configure?.(db);
    }).immediate();
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

export function openStateDb(dbPath: string): Database {
  return open(dbPath, stateMigrations);
}

export function hasVectorTable(db: Database, table: 'knowledge_vec' | 'kb_vec') {
  // An existing virtual table stays in sqlite_schema when the extension is unavailable on this connection.
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND EXISTS (SELECT 1 FROM pragma_module_list WHERE name='vec0')").get(table);
}

export function openIndexDb(dbPath: string): Database {
  return open(dbPath, indexMigrations, db => {
    let extension: string;
    try { extension = getLoadablePath(); }
    catch (err) {
      if (hasErrno(err, 'MODULE_NOT_FOUND') || (err instanceof Error && err.message.startsWith('Unsupported platform for sqlite-vec'))) return;
      throw err;
    }
    try { db.loadExtension(extension.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2')); }
    catch { createLogger('index-db').warn('Vector extension unavailable'); return; }
    db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS kb_vec USING vec0(embedding FLOAT[512])');
    db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_vec USING vec0(embedding FLOAT[512])');
  });
}

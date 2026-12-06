import { servicesMigration } from './wave2-schema';

function fullText(table: string, columns: string, fts = `${table}_fts`, tokenizer = ''): string {
  const names = columns.split(', ');
  const values = (row: string) => names.map(name => `${row}.${name}`).join(', ');
  return `
    CREATE VIRTUAL TABLE ${fts} USING fts5(${columns}, content='${table}', content_rowid='rowid'${tokenizer});
    CREATE TRIGGER ${fts}_insert AFTER INSERT ON ${table} BEGIN
      INSERT INTO ${fts}(rowid, ${columns}) VALUES(new.rowid, ${values('new')});
    END;
    CREATE TRIGGER ${fts}_delete AFTER DELETE ON ${table} BEGIN
      INSERT INTO ${fts}(${fts}, rowid, ${columns}) VALUES('delete', old.rowid, ${values('old')});
    END;
    CREATE TRIGGER ${fts}_update AFTER UPDATE OF ${columns} ON ${table} BEGIN
      INSERT INTO ${fts}(${fts}, rowid, ${columns}) VALUES('delete', old.rowid, ${values('old')});
      INSERT INTO ${fts}(rowid, ${columns}) VALUES(new.rowid, ${values('new')});
    END;`;
}

function trigram(table: string, columns: string, fts = table + '_fts') {
  return `DROP TRIGGER ${fts}_insert; DROP TRIGGER ${fts}_delete; DROP TRIGGER ${fts}_update;
    DROP TABLE ${fts}; ${fullText(table, columns, fts, ", tokenize='trigram'")}
    INSERT INTO ${fts}(${fts}) VALUES('rebuild');`;
}

export const stateMigrations = [`
  CREATE TABLE spaces (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, project_dir TEXT, metadata TEXT
  ) STRICT;
  CREATE TABLE bots (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description_zh TEXT, description_en TEXT, system_prompt TEXT,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), metadata TEXT
  ) STRICT;
  CREATE TABLE bot_shelf (bot_id TEXT PRIMARY KEY, position INTEGER UNIQUE, hidden INTEGER NOT NULL CHECK(hidden IN (0,1))) STRICT;
  CREATE TABLE conversations (
    id TEXT PRIMARY KEY, space_id TEXT REFERENCES spaces ON DELETE SET NULL, assistant_id TEXT,
    project_id TEXT, title TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT, metadata TEXT
  ) STRICT;
  CREATE INDEX conversations_scope ON conversations(assistant_id, space_id, updated_at);
  CREATE TABLE messages (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE,
    seq INTEGER NOT NULL, role TEXT NOT NULL, sender TEXT, text TEXT NOT NULL, created_at TEXT, metadata TEXT,
    UNIQUE(conversation_id, seq)
  ) STRICT;
  ${fullText('messages', 'text')}
  CREATE TABLE runs (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE,
    parent_id TEXT REFERENCES runs, trace_id TEXT NOT NULL, actor_id TEXT, status TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX runs_conversation ON runs(conversation_id, updated_at);
  CREATE TABLE run_events (
    run_id TEXT NOT NULL REFERENCES runs ON DELETE CASCADE, seq INTEGER NOT NULL,
    type TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(run_id, seq)
  ) STRICT;
  CREATE TABLE delegations (
    id TEXT PRIMARY KEY, parent_task_id TEXT NOT NULL, peer_id TEXT NOT NULL,
    state TEXT NOT NULL, metadata TEXT
  ) STRICT;
  CREATE TABLE routines (
    id TEXT PRIMARY KEY, bot_id TEXT, title TEXT NOT NULL, content TEXT NOT NULL,
    schedule TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1))
  ) STRICT;
  CREATE TABLE routine_runs (
    id TEXT PRIMARY KEY, routine_id TEXT NOT NULL REFERENCES routines ON DELETE CASCADE,
    planned_at_utc TEXT NOT NULL, run_id TEXT REFERENCES runs, status TEXT NOT NULL, UNIQUE(routine_id, planned_at_utc)
  ) STRICT;
  CREATE TABLE rules (
    bot_id TEXT NOT NULL, id TEXT NOT NULL, asset_id TEXT NOT NULL, asset_version TEXT NOT NULL,
    purpose TEXT NOT NULL, source_task_id TEXT, confirmed_at TEXT NOT NULL, revoked_at TEXT,
    PRIMARY KEY(bot_id, id)
  ) STRICT;
  CREATE TABLE knowledge_items (
    id TEXT PRIMARY KEY, space_id TEXT REFERENCES spaces ON DELETE SET NULL, kind TEXT NOT NULL,
    title TEXT NOT NULL, body TEXT NOT NULL, provenance TEXT, revision INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  ${fullText('knowledge_items', 'title, body', 'knowledge_fts')}
  CREATE TABLE knowledge_relations (
    source_id TEXT REFERENCES knowledge_items ON DELETE CASCADE, target_id TEXT REFERENCES knowledge_items ON DELETE CASCADE,
    kind TEXT NOT NULL, PRIMARY KEY(source_id, target_id, kind)
  ) STRICT;
  CREATE TABLE learning_candidates (
    id TEXT PRIMARY KEY, run_id TEXT REFERENCES runs ON DELETE SET NULL, kind TEXT NOT NULL,
    proposal TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE skills_meta (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, current_version TEXT) STRICT;
  CREATE TABLE skill_versions (
    skill_id TEXT NOT NULL REFERENCES skills_meta ON DELETE CASCADE, digest TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(skill_id, digest)
  ) STRICT;
  CREATE TABLE connectors (
    id TEXT PRIMARY KEY, display_name TEXT NOT NULL, kind TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), metadata TEXT, secrets_enc TEXT
  ) STRICT;
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL CHECK(json_valid(value))) STRICT;
  CREATE TABLE thread_submissions (
    request_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE,
    fingerprint TEXT NOT NULL, state TEXT NOT NULL, metadata TEXT
  ) STRICT;
`, servicesMigration, `
  ALTER TABLE runs ADD COLUMN duration_ms INTEGER;
  ALTER TABLE runs ADD COLUMN step_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN tool_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN input_tokens INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN output_tokens INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN cache_read_tokens INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN cache_write_1h_tokens INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN cost_total REAL NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN model TEXT;
  ALTER TABLE runs ADD COLUMN error_code TEXT;
  ALTER TABLE runs ADD COLUMN parent_depth INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN cli_session_id TEXT;
  ALTER TABLE runs ADD COLUMN execution_kind TEXT;
  ALTER TABLE routines ADD COLUMN space_id TEXT REFERENCES spaces ON DELETE SET NULL;
  ALTER TABLE routines ADD COLUMN missed_policy TEXT NOT NULL DEFAULT 'pause' CHECK(missed_policy IN ('pause','skip','catch_up'));
  ALTER TABLE routines ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX delegation_parent ON delegations(parent_task_id);
  CREATE INDEX run_parent ON runs(parent_id);
  CREATE INDEX routine_active ON routine_runs(routine_id,status);
  WITH RECURSIVE tree(id,depth) AS (SELECT id,0 FROM runs WHERE parent_id IS NULL UNION ALL
    SELECT r.id,t.depth+1 FROM runs r JOIN tree t ON r.parent_id=t.id)
    UPDATE runs SET parent_depth=tree.depth FROM tree WHERE tree.id=runs.id;
  ${trigram('messages', 'text')}
  ${trigram('knowledge_items', 'title, body', 'knowledge_fts')}
`, `
  ALTER TABLE messages ADD COLUMN parent_id TEXT REFERENCES messages(id) ON DELETE SET NULL;
  ALTER TABLE conversations ADD COLUMN active_leaf_id TEXT;
  WITH lineage AS (
    SELECT id,LAG(id) OVER (PARTITION BY conversation_id ORDER BY seq) parent_id FROM messages
  )
  UPDATE messages SET parent_id=lineage.parent_id FROM lineage WHERE messages.id=lineage.id;
  UPDATE conversations SET active_leaf_id=(
    SELECT id FROM messages WHERE conversation_id=conversations.id ORDER BY seq DESC LIMIT 1
  );
  CREATE TABLE compactions (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE,
    anchor_message_id TEXT NOT NULL, summary TEXT NOT NULL, token_estimate INTEGER NOT NULL, created_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX compactions_conv ON compactions(conversation_id, created_at DESC);
  CREATE TABLE checkpoints (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE,
    run_id TEXT REFERENCES runs ON DELETE SET NULL, workspace TEXT NOT NULL, tree_hash TEXT NOT NULL,
    label TEXT NOT NULL, changed_files INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX checkpoints_conv ON checkpoints(conversation_id, created_at DESC);
  CREATE TABLE permission_rules (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK(scope IN ('global','space','session')), scope_id TEXT,
    tool TEXT NOT NULL, pattern TEXT NOT NULL, effect TEXT NOT NULL CHECK(effect IN ('allow','ask','deny')),
    priority INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX permission_rules_lookup ON permission_rules(scope, scope_id, tool);
`, `
  ALTER TABLE learning_candidates ADD COLUMN supersedes_id TEXT REFERENCES knowledge_items(id) ON DELETE SET NULL;
  ALTER TABLE learning_candidates ADD COLUMN supersedes_revision INTEGER;
  -- v4 appended steers before acknowledgement. Preserve each returned row and reconnect both sides of the branch.
  CREATE TABLE returned_steering_v4 (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE,
    seq INTEGER NOT NULL, role TEXT NOT NULL, sender TEXT, text TEXT NOT NULL, created_at TEXT, metadata TEXT, parent_id TEXT
  ) STRICT;
  INSERT INTO returned_steering_v4
    SELECT DISTINCT m.* FROM run_events e JOIN runs r ON r.id=e.run_id
    JOIN json_each(e.payload,'$.steering') s JOIN messages m ON m.id=json_extract(s.value,'$.id') AND m.conversation_id=r.conversation_id
    WHERE e.type='turn.unconsumed' AND m.role='user' AND m.text=json_extract(s.value,'$.content')
      AND json_extract(m.metadata,'$.steering')=1 AND json_extract(m.metadata,'$.runId')=r.id;
  CREATE TEMP TABLE steer_parents (id TEXT PRIMARY KEY, parent TEXT) STRICT;
  INSERT INTO steer_parents WITH RECURSIVE kept(id,parent) AS (
    SELECT s.id,s.parent_id FROM returned_steering_v4 s WHERE NOT EXISTS (SELECT 1 FROM returned_steering_v4 p WHERE p.id=s.parent_id)
    UNION ALL SELECT s.id,k.parent FROM returned_steering_v4 s JOIN kept k ON s.parent_id=k.id
  ) SELECT * FROM kept;
  UPDATE messages SET parent_id=p.parent FROM steer_parents p WHERE messages.parent_id=p.id;
  UPDATE conversations SET active_leaf_id=p.parent FROM steer_parents p WHERE conversations.active_leaf_id=p.id;
  UPDATE compactions SET anchor_message_id=p.parent FROM steer_parents p WHERE anchor_message_id=p.id AND p.parent IS NOT NULL;
  DELETE FROM messages WHERE id IN (SELECT id FROM steer_parents);
  DROP TABLE steer_parents;
  DELETE FROM permission_rules WHERE
    (scope='space' AND NOT EXISTS (SELECT 1 FROM spaces WHERE id=permission_rules.scope_id)) OR
    (scope='session' AND NOT EXISTS (SELECT 1 FROM conversations WHERE id=permission_rules.scope_id AND deleted_at IS NULL));
  CREATE TRIGGER session_permissions_delete AFTER DELETE ON conversations BEGIN
    DELETE FROM permission_rules WHERE scope='session' AND scope_id=old.id;
  END;
  CREATE TRIGGER session_permissions_archive AFTER UPDATE OF deleted_at ON conversations WHEN new.deleted_at IS NOT NULL BEGIN
    DELETE FROM permission_rules WHERE scope='session' AND scope_id=new.id;
  END;
`] as const;

export const indexMigrations = [`
  CREATE TABLE kb_files (
    id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, digest TEXT NOT NULL, size INTEGER NOT NULL, indexed_at TEXT
  ) STRICT;
  CREATE TABLE kb_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, file_id INTEGER NOT NULL REFERENCES kb_files ON DELETE CASCADE,
    seq INTEGER NOT NULL, text TEXT NOT NULL, UNIQUE(file_id, seq)
  ) STRICT;
  ${fullText('kb_chunks', 'text')}
`,
  `CREATE TABLE settings (key TEXT PRIMARY KEY,value TEXT NOT NULL CHECK(json_valid(value))) STRICT;
   ALTER TABLE kb_files ADD COLUMN modified_ms REAL;
   ALTER TABLE kb_files ADD COLUMN embedded INTEGER NOT NULL DEFAULT 0;`,
  trigram('kb_chunks', 'text'),
  `ALTER TABLE kb_files ADD COLUMN content_kind TEXT NOT NULL DEFAULT 'text';
   UPDATE kb_files SET modified_ms=NULL WHERE EXISTS (SELECT 1 FROM kb_chunks c WHERE c.file_id=kb_files.id AND c.seq=0
     AND (path=c.text OR substr(path,-(length(c.text)+1))='/'||c.text));`,
  `CREATE TABLE knowledge_embeddings (rowid INTEGER PRIMARY KEY AUTOINCREMENT, item_id TEXT NOT NULL UNIQUE,
     space_id TEXT, kind TEXT NOT NULL, content_hash TEXT NOT NULL) STRICT;
   CREATE INDEX knowledge_embeddings_scope ON knowledge_embeddings(space_id, kind);`
] as const;

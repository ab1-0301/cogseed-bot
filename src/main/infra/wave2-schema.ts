export const servicesMigration = `
  CREATE TABLE model_providers (id TEXT PRIMARY KEY, label TEXT NOT NULL, url TEXT NOT NULL, models TEXT NOT NULL) STRICT;
  CREATE TABLE model_keys (
    id TEXT PRIMARY KEY, provider_id TEXT NOT NULL REFERENCES model_providers ON DELETE CASCADE,
    digest TEXT NOT NULL, secret TEXT NOT NULL, expires INTEGER, failures INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0, used_at INTEGER NOT NULL DEFAULT 0, UNIQUE(provider_id,digest)
  ) STRICT;
  CREATE TABLE model_steps (run_id TEXT REFERENCES runs ON DELETE CASCADE,seq INTEGER NOT NULL,message TEXT NOT NULL,PRIMARY KEY(run_id,seq)) STRICT;
  CREATE TABLE published_files (run_id TEXT REFERENCES runs ON DELETE CASCADE,path TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(run_id,path)) STRICT;
  CREATE TABLE task_evidence (run_id TEXT REFERENCES runs ON DELETE CASCADE,kind TEXT NOT NULL,document TEXT NOT NULL,PRIMARY KEY(run_id,kind,document)) STRICT;
  CREATE TABLE run_assets (run_id TEXT REFERENCES runs ON DELETE CASCADE, asset_id TEXT NOT NULL, version TEXT NOT NULL, PRIMARY KEY(run_id,asset_id,version)) STRICT;
  CREATE TABLE drafts (id TEXT PRIMARY KEY, token TEXT NOT NULL, bot_id TEXT NOT NULL, space_id TEXT, claimed_by TEXT UNIQUE) STRICT;
  CREATE TABLE attachments (id TEXT PRIMARY KEY, pool TEXT NOT NULL, name TEXT NOT NULL, revision TEXT NOT NULL,
    file TEXT NOT NULL UNIQUE, size INTEGER NOT NULL) STRICT;
  CREATE INDEX attachments_pool ON attachments(pool);
  CREATE TABLE attached_files (cid TEXT REFERENCES conversations ON DELETE CASCADE, attachment_id TEXT REFERENCES attachments ON DELETE CASCADE, PRIMARY KEY(cid,attachment_id)) STRICT;
  CREATE TABLE artifacts (id TEXT PRIMARY KEY, cid TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES runs, entry TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
  CREATE TABLE knowledge_versions (id TEXT NOT NULL, revision INTEGER NOT NULL, document TEXT NOT NULL,
    created_at TEXT NOT NULL, PRIMARY KEY(id,revision)) STRICT;
  INSERT INTO knowledge_versions SELECT id,revision,json_object('id',id,'kind',kind,'title',title,'body',body,'spaceId',space_id),
    strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM knowledge_items;
  ALTER TABLE learning_candidates ADD COLUMN space_id TEXT;
  ALTER TABLE routines ADD COLUMN next_at TEXT;
  ALTER TABLE routines ADD COLUMN device TEXT;
  ALTER TABLE routines ADD COLUMN zone TEXT;
  ALTER TABLE routines ADD COLUMN paused TEXT;
  ALTER TABLE skills_meta ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE skill_trust (skill_id TEXT PRIMARY KEY REFERENCES skills_meta ON DELETE CASCADE, digest TEXT NOT NULL) STRICT;
  CREATE TABLE peer_grants (bot_id TEXT PRIMARY KEY REFERENCES bots ON DELETE CASCADE, secret TEXT NOT NULL) STRICT;
  CREATE INDEX messages_timeline ON messages(created_at DESC,id DESC);
`;

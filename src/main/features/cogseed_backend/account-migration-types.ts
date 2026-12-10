/** Account-level file migration scope. Deliberately independent from the
 * session journal's source/target session identity: no synthetic session is
 * ever minted to make a whole-account import fit that schema. */
export interface AccountMigrationScope {
  userId: string;
  migrationId: string;
  sourceGeneration: string;
  targetSchemaVersion: number;
  sourceRoot: string;
  targetRoot: string;
}

export type AccountMigrationPhase = 'preview' | 'validate' | 'transform' | 'write' | 'verify';

export interface AccountMigrationEntry {
  sourceRelPath: string;
  targetRelPath: string;
  objectKind: 'conversation_file' | 'account_config' | 'agent' | 'space_meta' | 'space_marker' | 'space_conversation_file' | 'project_meta' | 'personal_bot_shelf' | 'personal_bot_shelf_visibility' | 'runtime_task' | 'runtime_session' | 'runtime_task_events' | 'runtime_request_claim' | 'pending_result_delivery' | 'kstar_episode' | 'kstar_review';
  sourceIdHint: string;
  scopeKey: string;
  sourceSha256: string;
  targetSha256?: string;
  status: 'pending' | 'written' | 'skipped' | 'conflict' | 'failed';
  reason?: string;
  retryable?: boolean;
}

export interface AccountMigrationWarning {
  code: 'incomplete-inventory' | 'hash-skipped' | 'unconfirmed-conversation' | 'same-id-across-spaces'
    | 'damaged-jsonl' | 'target-conflict' | 'unsupported-domain' | 'identity-mismatch' | 'space-marker-conflict'
    | 'unverified-shelf-reference';
  sourceRelPath?: string;
  detail: string;
}

export interface AccountMigrationJournal {
  schemaVersion: 1;
  scope: AccountMigrationScope;
  phase: AccountMigrationPhase;
  entries: AccountMigrationEntry[];
  warnings: AccountMigrationWarning[];
  pendingDomains: string[];
  /** Target conversation index managed by the original chats owner. */
  index: {
    relPath: 'cloud/chats/_index.json';
    rows: Array<Record<string, unknown>>;
    sourceSha256: string;
    targetSha256?: string;
    status: 'pending' | 'written' | 'failed';
    reason?: string;
  } | null;
  /** Per-space chat indexes. They only publish rows whose JSONL verified. */
  spaceIndexes?: Array<{
    relPath: string;
    spaceId: string;
    shape: 'array' | 'items';
    rows: Array<Record<string, unknown>>;
    sourceSha256: string;
    targetSha256?: string;
    status: 'pending' | 'written' | 'failed';
    reason?: string;
  }>;
  /** Cross-domain report for shelf ids. An unverified id is preserved in the
   * source files but is not treated as an identity or an Agent definition. */
  shelfReferences?: Array<{
    agentId: string;
    status: 'verified-user' | 'unverified-missing' | 'unverified-failed';
    hidden: boolean;
    sourceRelPath: string;
  }>;
  /** True only after every entry and the index verify against source bytes. */
  complete: boolean;
  createdAt: string;
  updatedAt: string;
}

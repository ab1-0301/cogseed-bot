/** 把 MEMORY.md 里尚未归位的独立共享事实迁入本体共享事实模块。
 *
 *  只读迁移：旧文件保留；迁移成功后写标记，提示词侧据此停读 MEMORY.md
 *  的独立条目，改读 mod-shared-memory 的 active 断言。
 *  迁移幂等：断言 id 由正文哈希决定，重复执行只补缺失项。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { userMemoryFile, userSharedMemoryMigrationMarkerFile } from '../../paths';
import { nowIso, safeId, writeTextAtomicSync } from '../../storage';
import { loadMemoryRecordsWithStatus, type MemoryRecord } from '../memory-records';
import type { OntologyAction } from './ontology/commands';
import { commitOntologyCommand, readOntologyDocument } from './ontology/service';
import type { OntologyDocument } from './ontology/model';
import {
  SHARED_MEMORY_DEFINITION_ID,
  SHARED_MEMORY_ENTITY_ID,
  SHARED_MEMORY_MODULE_ID,
  SHARED_MEMORY_TYPE_ID,
  sharedMemoryAssertionId,
} from './shared-memory-ontology';

export const USER_SHARED_MEMORY_MIGRATION_VERSION = 1;
const SOURCE_LABEL = '从 MEMORY.md 迁移';

export interface UserSharedMemoryMigrationReport {
  at: string;
  uid: string;
  dryRun: boolean;
  alreadyMigrated: boolean;
  entries: number;
  plannedRecords: string[];
  created: string[];
  errors: string[];
}

export interface UserSharedMemoryMigrationVerification {
  ok: boolean;
  checked: number;
  errors: string[];
}

function independentEntries(uid: string): MemoryRecord[] {
  const loaded = loadMemoryRecordsWithStatus(userMemoryFile(uid));
  const degraded = new Set(loaded.degradedRecordIds || []);
  return loaded.records.filter((record) => !degraded.has(record.recordId)
    && (record.independent || record.sources.length === 0)
    && Boolean(record.text.trim()));
}

function createAction(recordId: string, record: Record<string, unknown>): Extract<OntologyAction, { intent: 'create' }> {
  return { intent: 'create', recordId, record, sourceLabel: SOURCE_LABEL };
}

function plannedActions(doc: OntologyDocument, entries: MemoryRecord[]): OntologyAction[] {
  if (!entries.length) return [];
  const records = doc.records;
  const actions: OntologyAction[] = [];
  if (!records[SHARED_MEMORY_MODULE_ID]) {
    actions.push(createAction(SHARED_MEMORY_MODULE_ID, {
      kind: 'module', name: '共享事实', description: '跨会话、跨空间的长期事实与约定。',
      scope: { kind: 'personal' },
    }));
  }
  if (!records[SHARED_MEMORY_TYPE_ID]) {
    actions.push(createAction(SHARED_MEMORY_TYPE_ID, {
      kind: 'definition', moduleId: SHARED_MEMORY_MODULE_ID, name: '共享事实库',
      description: '共享事实记录的类型。', definitionKind: 'type',
      subjectTypes: [], objectTypes: [], valueType: 'text', cardinality: 'one', cardinalityAnchor: 'subject',
    }));
  }
  if (!records[SHARED_MEMORY_ENTITY_ID]) {
    actions.push(createAction(SHARED_MEMORY_ENTITY_ID, {
      kind: 'entity', moduleId: SHARED_MEMORY_MODULE_ID, typeId: SHARED_MEMORY_TYPE_ID,
      name: '共享事实库', description: '用户跨会话共享事实的承载实体。', aliases: [], identityStatus: 'confirmed',
    }));
  }
  if (!records[SHARED_MEMORY_DEFINITION_ID]) {
    actions.push(createAction(SHARED_MEMORY_DEFINITION_ID, {
      kind: 'definition', moduleId: SHARED_MEMORY_MODULE_ID, name: '共享事实',
      description: '从旧 MEMORY.md 迁移的独立共享事实。', definitionKind: 'attribute',
      subjectTypes: [SHARED_MEMORY_TYPE_ID], objectTypes: [], valueType: 'text',
      cardinality: 'many', cardinalityAnchor: 'subject',
    }));
  }
  for (const entry of entries) {
    const text = entry.text.trim();
    const id = sharedMemoryAssertionId(text);
    if (records[id]) continue;
    actions.push(createAction(id, {
      kind: 'assertion', moduleId: SHARED_MEMORY_MODULE_ID, subjectId: SHARED_MEMORY_ENTITY_ID,
      definitionId: SHARED_MEMORY_DEFINITION_ID,
      object: { kind: 'literal', valueType: 'text', value: text },
      validity: { from: null, until: null, precision: 'day', timezone: 'Asia/Shanghai' },
      certainty: 'confirmed',
    }));
  }
  return actions;
}

function writeMarker(report: UserSharedMemoryMigrationReport): void {
  const file = userSharedMemoryMigrationMarkerFile(report.uid);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeTextAtomicSync(file, JSON.stringify({
    version: USER_SHARED_MEMORY_MIGRATION_VERSION,
    at: report.at,
    uid: report.uid,
    entries: report.entries,
    created: report.created,
  }, null, 2) + '\n');
}

export async function migrateUserSharedMemoryToOntology(
  uid: string,
  options: { dryRun: boolean },
): Promise<UserSharedMemoryMigrationReport> {
  if (!safeId(uid)) throw new Error('invalid uid');
  const at = nowIso();
  const marker = userSharedMemoryMigrationMarkerFile(uid);
  const entries = independentEntries(uid);
  const report: UserSharedMemoryMigrationReport = {
    at, uid, dryRun: options.dryRun, alreadyMigrated: fs.existsSync(marker),
    entries: entries.length, plannedRecords: [], created: [], errors: [],
  };
  if (report.alreadyMigrated) return report;
  const doc = readOntologyDocument(uid);
  const actions = plannedActions(doc, entries);
  report.plannedRecords = actions.map((action) => action.intent === 'create'
    ? String(action.recordId || '')
    : action.recordId);
  if (options.dryRun) return report;
  if (actions.length) {
    const commandId = 'user-shared-memory-migration-' + createHash('sha256')
      .update(JSON.stringify(actions)).digest('hex').slice(0, 32);
    try {
      const outcome = await commitOntologyCommand(uid, {
        commandId,
        expectedRevision: doc.revision,
        actions,
      });
      report.created = outcome.receipt.changedIds;
    } catch (error) {
      report.errors.push((error as Error).message);
      return report;
    }
  }
  writeMarker(report);
  return report;
}

export function verifyUserSharedMemoryMigration(uid: string): UserSharedMemoryMigrationVerification {
  if (!safeId(uid)) throw new Error('invalid uid');
  const errors: string[] = [];
  if (!fs.existsSync(userSharedMemoryMigrationMarkerFile(uid))) errors.push('migration marker missing');
  const entries = independentEntries(uid);
  const doc = readOntologyDocument(uid);
  for (const entry of entries) {
    const id = sharedMemoryAssertionId(entry.text.trim());
    const record = doc.records[id];
    if (!record || record.kind !== 'assertion' || record.status !== 'active'
      || record.object.kind !== 'literal' || String(record.object.value) !== entry.text.trim()) {
      errors.push(`missing migrated shared fact: ${id}`);
    }
  }
  return { ok: errors.length === 0, checked: entries.length, errors };
}

/** 把 USER.md 里尚未归位的独立画像条目迁入个人断言。
 *
 *  只读迁移：旧文件保留作证据；迁移成功后写标记，提示词侧据此停读 USER.md
 *  的独立条目。MEMORY.md 共享事实不在本次范围，仍走独立入口。
 *  迁移幂等：断言 id 由正文哈希决定，重复执行只补缺失项。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { userProfileFile, userProfileMemoryMigrationMarkerFile } from '../../paths';
import { nowIso, safeId, writeTextAtomicSync } from '../../storage';
import { loadMemoryRecordsWithStatus, type MemoryRecord } from '../memory-records';
import type { OntologyAction } from './ontology/commands';
import { commitOntologyCommand, readOntologyDocument } from './ontology/service';
import type { OntologyDocument } from './ontology/model';

export const USER_PROFILE_MEMORY_MIGRATION_VERSION = 1;
const SOURCE_LABEL = '从 USER.md 迁移';
const PERSONAL_MODULE = 'mod-personal';

export interface UserProfileMemoryMigrationReport {
  at: string;
  uid: string;
  dryRun: boolean;
  alreadyMigrated: boolean;
  entries: number;
  plannedRecords: string[];
  created: string[];
  errors: string[];
}

export interface UserProfileMemoryMigrationVerification {
  ok: boolean;
  checked: number;
  errors: string[];
}

function assertionId(text: string): string {
  return `assert-user-memory-${createHash('sha256').update(text.trim()).digest('hex').slice(0, 16)}`;
}

function independentEntries(uid: string): MemoryRecord[] {
  const loaded = loadMemoryRecordsWithStatus(userProfileFile(uid));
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
  if (!records[PERSONAL_MODULE]) {
    actions.push(createAction(PERSONAL_MODULE, {
      kind: 'module', name: '个人画像', description: '用户本人的画像与背景。', scope: { kind: 'personal' },
    }));
  }
  if (!records['type-person']) {
    actions.push(createAction('type-person', {
      kind: 'definition', moduleId: PERSONAL_MODULE, name: '人物', description: '人物类型。',
      definitionKind: 'type', subjectTypes: [], objectTypes: [],
      valueType: 'text', cardinality: 'one', cardinalityAnchor: 'subject',
    }));
  }
  if (!records['ent-user']) {
    actions.push(createAction('ent-user', {
      kind: 'entity', moduleId: PERSONAL_MODULE, typeId: 'type-person', name: '用户本人',
      description: '用户本人。', aliases: ['本人'], identityStatus: 'confirmed',
    }));
  }
  if (!records['def-personal-memory-note']) {
    actions.push(createAction('def-personal-memory-note', {
      kind: 'definition', moduleId: PERSONAL_MODULE, name: '个人记忆',
      description: '从旧 USER.md 迁移的独立个人背景。',
      definitionKind: 'attribute', subjectTypes: ['type-person'], objectTypes: [],
      valueType: 'text', cardinality: 'many', cardinalityAnchor: 'subject',
    }));
  }
  for (const entry of entries) {
    const text = entry.text.trim();
    const id = assertionId(text);
    if (records[id]) continue;
    actions.push(createAction(id, {
      kind: 'assertion', moduleId: PERSONAL_MODULE, subjectId: 'ent-user', definitionId: 'def-personal-memory-note',
      object: { kind: 'literal', valueType: 'text', value: text },
      validity: { from: null, until: null, precision: 'day', timezone: 'Asia/Shanghai' },
      certainty: 'confirmed',
    }));
  }
  return actions;
}

function writeMarker(report: UserProfileMemoryMigrationReport): void {
  const file = userProfileMemoryMigrationMarkerFile(report.uid);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeTextAtomicSync(file, JSON.stringify({
    version: USER_PROFILE_MEMORY_MIGRATION_VERSION,
    at: report.at,
    uid: report.uid,
    entries: report.entries,
    created: report.created,
  }, null, 2) + '\n');
}

export async function migrateUserProfileMemoryToOntology(
  uid: string,
  options: { dryRun: boolean },
): Promise<UserProfileMemoryMigrationReport> {
  if (!safeId(uid)) throw new Error('invalid uid');
  const at = nowIso();
  const marker = userProfileMemoryMigrationMarkerFile(uid);
  const entries = independentEntries(uid);
  const report: UserProfileMemoryMigrationReport = {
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
    const commandId = 'user-profile-memory-migration-' + createHash('sha256')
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

export function verifyUserProfileMemoryMigration(uid: string): UserProfileMemoryMigrationVerification {
  if (!safeId(uid)) throw new Error('invalid uid');
  const errors: string[] = [];
  if (!fs.existsSync(userProfileMemoryMigrationMarkerFile(uid))) errors.push('migration marker missing');
  const entries = independentEntries(uid);
  const doc = readOntologyDocument(uid);
  for (const entry of entries) {
    const id = assertionId(entry.text.trim());
    const record = doc.records[id];
    if (!record || record.kind !== 'assertion' || record.status !== 'active'
      || record.object.kind !== 'literal' || String(record.object.value) !== entry.text.trim()) {
      errors.push(`missing migrated assertion: ${id}`);
    }
  }
  return { ok: errors.length === 0, checked: entries.length, errors };
}

/**
 * 本体写入总量边界：与 cognition 单店同口径（8MB）。
 * 限额内大批量写入照常；把文档推过上限的写被拒绝并给可操作错误；
 * 存量超限文档不追溯——不使总量变大的编辑（清理/删减）照常可写。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../src/main/features/kb_indexer', () => ({
  enqueue: () => {},
  kbEvents: { on: () => {}, emit: () => {}, off: () => {} },
}));
vi.mock('../../src/main/features/search', () => ({
  upsertContext: () => {},
  dropContext: () => {},
}));

let tmpDir: string;
let prevWs: string | undefined;
const UID = 'probe-user-r3b';

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-probe-r3b-'));
  prevWs = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
  vi.resetModules();
});

afterEach(() => {
  process.env.COGSEED_WORKSPACE_ROOT = prevWs;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function poDocFile(): string {
  return path.join(tmpDir, UID, 'cloud', 'cognition', 'personal-ontology.json');
}

/** 直接在盘上构造一份带 N 条长值的文档（快速种入，不走逐条写路径）。 */
function seedBigDoc(valueCount: number, at: string): { groupId: string; fieldId: string; valueIds: string[] } {
  const groupId = 'g-big';
  const fieldId = 'f-big';
  const longText = '限'.repeat(1900);
  const valueIds: string[] = [];
  const values = [];
  for (let i = 0; i < valueCount; i += 1) {
    const id = `vb${i}`;
    valueIds.push(id);
    values.push({
      id, fieldId, text: `${longText}#${i}`, source: '手动',
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
    });
  }
  const doc = {
    schemaVersion: 2,
    groups: [{
      id: groupId, title: at, kind: 'user',
      fields: [{ id: fieldId, name: '长文本', origin: 'user', createdAt: '2026-09-01T00:00:00Z' }],
      values,
      entries: [],
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
    }],
    trash: [],
  };
  fs.mkdirSync(path.dirname(poDocFile()), { recursive: true });
  fs.writeFileSync(poDocFile(), JSON.stringify(doc), 'utf8');
  return { groupId, fieldId, valueIds };
}

describe('个人本体写入总量门（8MB，与 cognition 同口径）', () => {
  it('限额内大批量写入照常：150 条 1900 字符值全部成功', async () => {
    const groups = await import('../../src/main/features/personal_ontology_groups');
    const api = await import('../../src/main/features/po/api');

    const created = await groups.createGroup(UID, '限额探针');
    const groupId = created.group!.group_id;
    const field = await api.poCreateField(UID, groupId, '长文本');
    expect(field.ok).toBe(true);
    const fieldId = field.field!.id;

    const longText = '限'.repeat(1900);
    let accepted = 0;
    for (let i = 0; i < 150; i += 1) {
      const r = await api.poAddValue(UID, groupId, fieldId, { text: `${longText}#${i}` });
      if (r.ok) accepted += 1;
    }
    expect(accepted).toBe(150);

    const bytes = fs.statSync(poDocFile()).size;
    expect(bytes).toBeGreaterThan(300_000); // 30 万字节量级照写，无误伤
    const doc = JSON.parse(fs.readFileSync(poDocFile(), 'utf8'));
    expect(doc.groups[0].values).toHaveLength(150);
  });

  it('把文档推过 8MB 的写被拒绝并给可操作错误，盘上字节不变', async () => {
    // 盘上种入一份略低于 8MB（紧凑口径）的存量档。
    const { groupId, fieldId } = seedBigDoc(4_300, '临界档');
    const bytesBefore = fs.readFileSync(poDocFile(), 'utf8');
    expect(Buffer.byteLength(bytesBefore, 'utf8')).toBeLessThan(8 * 1024 * 1024);

    const api = await import('../../src/main/features/po/api');
    const refused = await api.poAddValue(UID, groupId, fieldId, { text: '推过上限的新值' });
    expect(refused.ok).toBe(false);
    expect(String(refused.error)).toContain('exceeds');
    expect(String(refused.error)).toContain('remove or trim');
    // 盘上字节原样（拒绝发生在落盘前）。
    expect(fs.readFileSync(poDocFile(), 'utf8')).toBe(bytesBefore);
  });

  it('存量超限不追溯：删减照常可写，增量仍被拒', async () => {
    // 盘上种入一份已超 8MB（紧凑口径）的存量档。
    const { groupId, fieldId, valueIds } = seedBigDoc(4_500, '超限档');
    expect(Buffer.byteLength(fs.readFileSync(poDocFile(), 'utf8'), 'utf8')).toBeGreaterThan(8 * 1024 * 1024);

    const api = await import('../../src/main/features/po/api');
    // 清理：删一条值（总量变小）——照常可写，不因存量超限锁死。
    const shrink = await api.poDeleteValue(UID, groupId, valueIds[0]);
    expect(shrink.ok).toBe(true);
    // 增量：再加一条（总量变大）——仍被拒。
    const grow = await api.poAddValue(UID, groupId, fieldId, { text: '还想再长' });
    expect(grow.ok).toBe(false);
    expect(String(grow.error)).toContain('exceeds');
    const doc = JSON.parse(fs.readFileSync(poDocFile(), 'utf8'));
    expect(doc.groups[0].values).toHaveLength(4_499);
  });
});

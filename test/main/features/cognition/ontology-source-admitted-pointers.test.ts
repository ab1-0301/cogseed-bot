import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ doc: null as any, statuses: new Map<string, string>(), failAdmission: false,
  assess: vi.fn(), embed: vi.fn() }));
vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../src/main/features/cognition/ontology/service', () => ({ readOntologyDocument: () => fixture.doc }));
vi.mock('../../../../src/main/features/cognition/ontology/source-admission', () => ({
  assessOntologySources: async (...args: unknown[]) => {
    fixture.assess(...args);
    if (fixture.failAdmission) throw new Error('source snapshot changed');
    return new Map(fixture.statuses);
  },
  ontologyWithAdmittedSources: (doc: any, statuses: Map<string, string>) => ({ ...doc,
    records: Object.fromEntries(Object.entries(doc.records).filter(([, value]) => {
      const record = value as any;
      return statuses.get(record.id) === 'allowed' && (record.kind === 'module' || statuses.get(record.moduleId) === 'allowed');
    })) }),
}));
// A deterministic rank dependency is supplied below. This spy proves no default
// embedding runtime is invoked and keeps this suite fully offline.
vi.mock('../../../../src/main/features/recall/similarity', () => ({ embedForDedup: fixture.embed, cosineScore: () => 0 }));
import * as pointerModule from '../../../../src/main/features/cognition/ontology/rule-pointers';

const userId = 'synthetic-pointer-owner';
const context = { agentId: 'assistant-a', workspaceId: 'space-a' };
const base = { version: 1, status: 'active', access: 'task', createdAt: null, updatedAt: null,
  source: { kind: 'user', label: 'synthetic approved' } };
function rule(id: string, extra: Record<string, unknown> = {}) {
  return { ...base, id, kind: 'rule', moduleId: 'module-a', name: '排版规范', requirement: 'BODY_MUST_NOT_BE_PROJECTED',
    applicableWhen: ['排版'], strength: 'default', condition: null, effect: { kind: 'note' }, exception: '', ...extra };
}
function seed(...rules: any[]) {
  const records = [{ ...base, id: 'module-a', kind: 'module', name: '来源空间', description: '', scope: { kind: 'workspace', id: 'space-a' } }, ...rules];
  fixture.doc = { schemaVersion: 1, ownerId: userId, revision: 1, records: Object.fromEntries(records.map(r => [r.id, r])), history: [], receipts: {} };
  fixture.statuses = new Map(records.map(r => [r.id, 'allowed']));
}
function select(text: string, rank: ReturnType<typeof vi.fn>) {
  return (pointerModule as any).selectSourceAdmittedRulePointers(userId, text, context, { rank });
}
beforeEach(() => { fixture.failAdmission = false; fixture.assess.mockReset(); fixture.embed.mockReset(); seed(); });

describe('source-admitted ontology pointer projection', () => {
  it('filters current source/assistant admission before lexical selection and never projects a body', async () => {
    seed(rule('allowed'), rule('disabled'), rule('unavailable'));
    fixture.statuses.set('disabled', 'disabled'); fixture.statuses.set('unavailable', 'unavailable');
    const rank = vi.fn();
    const result = await select('按排版规范整理', rank);
    expect(fixture.assess).toHaveBeenCalledWith(userId, fixture.doc, context);
    expect(result.pointers.map((p: any) => p.recordId)).toEqual(['allowed']);
    expect(result.semanticPointers).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('BODY_MUST_NOT_BE_PROJECTED');
    expect(rank).not.toHaveBeenCalled(); expect(fixture.embed).not.toHaveBeenCalled();
  });
  it('passes only admitted eligible rules to the original semantic candidate layer after lexical zero', async () => {
    seed(rule('semantic-good'), rule('semantic-second'), rule('semantic-low'), rule('hidden'),
      rule('forbidden', { forbiddenWhen: ['讲个故事'] }), rule('typed', { condition: { kind: 'task', field: 'purpose', equals: 'weekly_report' } }));
    fixture.statuses.set('hidden', 'disabled');
    const rank = vi.fn(async (_owner: string, _query: string, rows: any[]) => {
      expect(rows.map(r => r.id).sort()).toEqual(['semantic-good', 'semantic-low', 'semantic-second']);
      return { status: 'ok', scores: new Map([['semantic-good', 0.9], ['semantic-second', 0.8], ['semantic-low', 0.49]]), method: 'embedding' };
    });
    const result = await select('讲个故事', rank);
    expect(result.pointers).toEqual([]);
    expect(result.semanticPointers.map((p: any) => p.recordId)).toEqual(['semantic-good', 'semantic-second']);
    expect(result.semanticPointers.every((p: any) => p.match === 'semantic')).toBe(true);
    expect(result.complete).toBe(true); expect(fixture.embed).not.toHaveBeenCalled();
  });
  it('fails closed without ranking if the original source admission cannot complete', async () => {
    seed(rule('private')); fixture.failAdmission = true;
    const rank = vi.fn(); const result = await select('排版', rank);
    expect(result.pointers).toEqual([]); expect(result.semanticPointers).toEqual([]);
    expect(result.complete).toBe(false); expect(rank).not.toHaveBeenCalled();
  });
  it('rechecks source admission after async semantic ranking before exposing a pointer', async () => {
    seed(rule('private'));
    const rank = vi.fn(async () => {
      fixture.statuses.set('private', 'disabled');
      return { status: 'ok', scores: new Map([['private', 0.99]]), method: 'embedding' };
    });
    const result = await select('讲个故事', rank);
    expect(rank).toHaveBeenCalledOnce();
    expect(result.pointers).toEqual([]); expect(result.semanticPointers).toEqual([]);
  });
  it('degrades embedding failure without calling the result an applicable rule', async () => {
    seed(rule('private'));
    const result = await select('讲个故事', vi.fn(async () => { throw new Error('unavailable embedding'); }));
    expect(result.pointers).toEqual([]); expect(result.semanticPointers).toEqual([]);
    expect(result.semanticDegraded).toBe(true); expect(result.complete).toBe(true);
  });
  it('bounds the source-admitted semantic scan at the existing 500-rule cap', async () => {
    seed(...Array.from({ length: 501 }, (_, i) => rule(`rule-${i}`)));
    const rank = vi.fn(async (_owner: string, _text: string, rows: unknown[]) => {
      expect(rows).toHaveLength(500);
      return { status: 'ok', scores: new Map(), method: 'embedding' };
    });
    const result = await select('讲个故事', rank);
    expect(result.scanned).toBe(500); expect(result.truncated).toBe(true);
  });
});

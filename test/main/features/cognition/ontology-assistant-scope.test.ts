import { describe, expect, it } from 'vitest';
import { ontologyScopeViolations } from '../../../../src/main/features/cognition/ontology/cognition-scope';
import type { OntologyDocument, OntologyRecord } from '../../../../src/main/features/cognition/ontology/model';

const base = { version: 1, status: 'active', access: 'task', createdAt: null, updatedAt: null } as const;
const module = { ...base, id: 'source-space-module', kind: 'module', name: '来源空间', description: '',
  scope: { kind: 'workspace', id: 'source-space' }, source: { kind: 'user', label: 'synthetic legacy' } } as OntologyRecord;
const candidateRule = { ...base, id: 'assistant-rule', kind: 'rule', moduleId: module.id, name: '新经验',
  requirement: '仅供来源助手在来源空间使用', strength: 'default', condition: null, effect: { kind: 'note' }, exception: '',
  source: { kind: 'candidate', recordId: 'canonical-candidate', label: 'synthetic candidate' } } as OntologyRecord;
const document = { schemaVersion: 1, ownerId: 'synthetic-user', revision: 1, history: [], receipts: {},
  records: { [module.id]: module, [candidateRule.id]: candidateRule } } as OntologyDocument;
const policy = { agentIds: ['source-assistant'], workspaceIds: ['source-space'] };

describe('candidate-bound ontology assistant scope', () => {
  it('permits source-assistant ACL only with its permanent candidate link and matching workspace', () => {
    expect(ontologyScopeViolations(document, [candidateRule], policy)).toEqual([]);
  });
  it('rejects a task-visible assistant restriction without a permanent candidate link', () => {
    const record = { ...candidateRule, source: { kind: 'user', label: 'synthetic' } } as OntologyRecord;
    expect(ontologyScopeViolations(document, [record], policy)).toEqual(['ontology_scope_exceeds_cognition:assistant-rule']);
  });
  it('does not widen assistant-private scope to a personal module or another workspace', () => {
    for (const scope of [{ kind: 'personal' }, { kind: 'workspace', id: 'other-space' }]) {
      const doc = { ...document, records: { ...document.records, [module.id]: { ...module, scope } } } as OntologyDocument;
      expect(ontologyScopeViolations(doc, [candidateRule], policy)).toEqual(['ontology_scope_exceeds_cognition:assistant-rule']);
    }
  });
  it('does not accept unrelated unsupported policy dimensions through the assistant exception', () => {
    expect(ontologyScopeViolations(document, [candidateRule], { ...policy, roleIds: ['other-role'] }))
      .toEqual(['ontology_scope_exceeds_cognition:assistant-rule']);
  });
  it('keeps legacy personal approved records visible without a new assistant restriction', () => {
    const doc = { ...document, records: { ...document.records, [module.id]: { ...module, scope: { kind: 'personal' } } } } as OntologyDocument;
    expect(ontologyScopeViolations(doc, [candidateRule], undefined)).toEqual([]);
  });
});

/** Representability only. These fixtures grant no read/approval rights; the
 * original candidate/source owner must still independently verify provenance. */
describe('exact source origin representation', () => {
  const origin = { version: 1 as const, kind: 'conversation_turn' as const, conversationId: 'source-cid',
    runId: 'source-run', turnId: 'source-turn', terminalMessageId: 'source-terminal',
    assistantId: 'source-assistant', workspaceId: null };
  it('represents an explicitly verified default workspace using a candidate-bound personal module', () => {
    const doc = { ...document, records: { ...document.records, [module.id]: { ...module, scope: { kind: 'personal' } } } } as OntologyDocument;
    expect(ontologyScopeViolations(doc, [candidateRule], { agentIds: ['source-assistant'] }, origin)).toEqual([]);
  });
  it('represents simultaneous source workspace and project bounds without dropping either policy dimension', () => {
    const exact = { ...origin, workspaceId: 'source-space', projectId: 'source-project' };
    const both = { ...policy, projectIds: ['source-project'] };
    expect(ontologyScopeViolations(document, [candidateRule], both, exact)).toEqual([]);
    const doc = { ...document, records: { ...document.records, [module.id]: { ...module, scope: { kind: 'project', id: 'source-project' } } } } as OntologyDocument;
    expect(ontologyScopeViolations(doc, [candidateRule], both, exact)).toEqual([]);
  });
  it('keeps an unproved default, contradictory origin or unbound source blocked', () => {
    const doc = { ...document, records: { ...document.records, [module.id]: { ...module, scope: { kind: 'personal' } } } } as OntologyDocument;
    for (const value of [undefined, { ...origin, assistantId: 'foreign-assistant' }, { ...origin, workspaceId: 'other-space' }]) {
      expect(ontologyScopeViolations(doc, [candidateRule], { agentIds: ['source-assistant'] }, value))
        .toEqual(['ontology_scope_exceeds_cognition:assistant-rule']);
    }
    const unbound = { ...candidateRule, source: { kind: 'user', label: 'synthetic' } } as OntologyRecord;
    expect(ontologyScopeViolations(doc, [unbound], { agentIds: ['source-assistant'] }, origin))
      .toEqual(['ontology_scope_exceeds_cognition:assistant-rule']);
  });
});

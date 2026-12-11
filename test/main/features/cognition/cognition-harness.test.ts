import * as fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  userCognitionDir,
  userOntologyDir,
  userOntologyMdMigrationMarkerFile,
  userRoot,
} from '../../../../src/main/paths';
import { createOntologyMd, mutateOntologyMd } from '../../../../src/main/features/cognition/ontology-md/store';
import {
  finalizeCognitionAfterTurn,
  prepareCognitionBeforeTurn,
  resolveOntologyMdDeepLink,
} from '../../../../src/main/features/cognition/harness/cognition-harness';
import { createOntologyTools } from '../../../../src/main/model/core-agent/ontology-tools';

const createdUids: string[] = [];

function makeUid(): string {
  const uid = `u-harness-${randomBytes(4).toString('hex')}`;
  createdUids.push(uid);
  return uid;
}

afterEach(() => {
  while (createdUids.length) {
    const uid = createdUids.pop()!;
    fs.rmSync(userOntologyDir(uid), { recursive: true, force: true });
    fs.rmSync(userCognitionDir(uid), { recursive: true, force: true });
    fs.rmSync(userOntologyMdMigrationMarkerFile(uid), { force: true });
    fs.rmSync(userRoot(uid), { recursive: true, force: true });
  }
});

describe('Unified CognitionHarness end-to-end turn lifecycle', () => {
  it('runs beforeTurn -> in-loop cognition_ontology_query -> afterTurn citation & receipt reconciliation on ONTOLOGY.md', async () => {
    const uid = makeUid();
    const turnId = 'turn-harness-e2e-1';
    await createOntologyMd(uid, { id: 'personal', title: '个人本体', scope: 'personal', access: 'task' });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertRule',
      title: '中文白话回复',
      body: '默认使用白话中文解释技术细节。',
    });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertRule',
      title: '周报风险置顶',
      condition: '整理本周周报时',
      body: '写周报时先把阻塞项和未验证风险放第一段。',
    });

    // 1. Before-Turn hook: injects L1 standing rule + L1.5 on-demand rule pointer (deduplicated).
    const before = await prepareCognitionBeforeTurn({
      userId: uid,
      cid: 'conv-harness-1',
      fromUser: true,
      markdownOnly: true,
      turnText: '帮我整理本周周报',
    });
    expect(before.standingItems.map((s) => s.title)).toEqual(['中文白话回复']);
    expect(before.standingBlock).toContain('中文白话回复');
    expect(before.pointerCount).toBe(1);
    expect(before.rulePointerBlock).toContain('周报风险置顶');
    expect(before.rulePointerBlock).toContain('md-rule:personal:周报风险置顶');
    expect(before.promptAppend).toContain('中文白话回复');
    expect(before.promptAppend).toContain('周报风险置顶');

    // 2. In-Loop tool call: agent queries ONTOLOGY.md and Harness records honest L2 read receipt.
    const [queryTool] = createOntologyTools({ userId: uid, turnId, receiptRunId: turnId });
    const queryRes = JSON.parse((await queryTool.execute({ query: '周报' })).content as string);
    expect(queryRes.source).toBe('ontology-md');
    expect(queryRes.readReceipt?.status).toBe('recorded');
    expect(queryRes.readReceipt?.id).toMatch(/^ontread-/);

    // 3. After-Turn hook: reconciles BOTH L1 standing and L2 ONTOLOGY.md read citations cleanly.
    const after = await finalizeCognitionAfterTurn({
      userId: uid,
      cid: 'conv-harness-1',
      turnId,
      turnSuccess: true,
      isCommander: true,
      markdownOnly: true,
      standingItems: before.standingItems,
      existingCitationIds: [],
    });
    expect(after.l2ReadRecordIds).toContain('md-rule:personal:周报风险置顶');
    const titles = after.addedCitations.map((c) => c.title);
    expect(titles).toContain('中文白话回复');
    expect(titles).toContain('周报风险置顶');
    expect(after.addedCitations.find((c) => c.title === '周报风险置顶')?.scope).toBe('ontology_query');

    // 4. Deep-link resolution maps md-rule citations straight back to the personal ONTOLOGY.md workspace.
    const deep = resolveOntologyMdDeepLink(uid, 'md-rule:personal:周报风险置顶');
    expect(deep).toEqual({
      home: 'ontology',
      id: 'md-rule:personal:周报风险置顶',
      moduleId: 'personal',
      recordId: 'md-rule:personal:周报风险置顶',
    });
  });
});

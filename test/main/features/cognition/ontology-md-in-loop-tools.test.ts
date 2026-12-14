import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let root: string;
let priorRoot: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ontology-md-in-loop-'));
  priorRoot = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  vi.resetModules();
});

afterEach(() => {
  if (priorRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = priorRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Harness Loop in-loop pointers, status, and direct ONTOLOGY.md editing', () => {
  it('surfaces L1.5 on-demand rule pointers from ONTOLOGY.md while excluding standing and owner_only rules', async () => {
    const uid = `u-ontmd-tools-${randomBytes(4).toString('hex')}`;
    const { createOntologyMd, mutateOntologyMd } = await import('../../../../src/main/features/cognition/ontology-md/store');
    const { prepareCognitionBeforeTurn } = await import('../../../../src/main/features/cognition/harness/cognition-harness');
    const { createOntologyTools } = await import('../../../../src/main/model/core-agent/ontology-tools');
    await createOntologyMd(uid, { id: 'personal', title: '个人本体', scope: 'personal', access: 'task' });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertRule',
      title: '默认白话中文',
      body: '每次对话默认白话中文回复。',
    });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertRule',
      title: '周报风险置顶',
      condition: '整理研发周报时',
      body: '整理周报时，将阻塞和未验证风险放在第一段。关联 [[研发周报]]。',
    });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertEntity',
      name: '研发周报',
      entityType: '交付物',
      summary: '每周团队进展同步文档',
    });
    await createOntologyMd(uid, { id: 'secret', title: '私密本体', scope: 'personal', access: 'owner_only' });
    await mutateOntologyMd(uid, 'secret', {
      kind: 'upsertRule',
      title: '周报私密备忘',
      condition: '整理周报时',
      body: '私密周报规则，不得泄露。',
    });

    const before = { userId: uid, cid: 'weekly-report', fromUser: true, markdownOnly: true };
    const res = await prepareCognitionBeforeTurn({ ...before, turnText: '帮我写一份这周的研发周报' });
    const recordId = 'md-rule:personal:周报风险置顶';
    expect(res.pointerCount).toBe(1);
    expect(res.rulePointerBlock).toContain(recordId);
    // Standing rules are already injected in L1; owner_only must never leak.
    expect(res.rulePointerBlock).not.toContain('默认白话中文');
    expect(res.promptAppend).not.toContain('周报私密备忘');

    // The emitted pointer recordId is directly readable via cognition_ontology_query.
    const [queryTool] = createOntologyTools({ userId: uid });
    const ruleRead = JSON.parse((await queryTool.execute({ recordId })).content as string);
    expect(ruleRead.source).toBe('ontology-md');
    expect(ruleRead.title).toBe('周报风险置顶');
    expect(ruleRead.body).toContain('阻塞和未验证风险');

    const unrelated = await prepareCognitionBeforeTurn({ ...before, turnText: '无关寒暄' });
    expect(unrelated.pointerCount).toBe(0);
  });

  it('reports live ONTOLOGY.md inventory inside read_cognition_status', async () => {
    const uid = `u-ontmd-tools-${randomBytes(4).toString('hex')}`;
    const { createOntologyMd, mutateOntologyMd } = await import('../../../../src/main/features/cognition/ontology-md/store');
    const { createCognitionStatusTools } = await import('../../../../src/main/model/core-agent/cognition-status-tools');
    await createOntologyMd(uid, { id: 'personal', title: '个人本体', scope: 'personal', access: 'task' });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertRule',
      title: '代码提交先审范围',
      body: '提交代码前必须核对变更范围。',
    });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertConcept',
      name: ' Harness Loop',
      description: 'Agent 核心运行环',
      boundary: '区分运行环钩子与业务 CRUD',
    });

    const [statusTool] = createCognitionStatusTools({ userId: uid });
    const res = JSON.parse((await statusTool.execute({ sections: ['assets'] })).content as string);
    expect(res.sections.assets.ontology.source).toBe('ontology-md');
    expect(res.sections.assets.ontology.counts.rules).toBe(1);
    expect(res.sections.assets.ontology.counts.concepts).toBeGreaterThanOrEqual(1);
    expect(res.sections.assets.ontology.modules[0].id).toBe('md:personal');
  });

  it('previews, creates, edits, and rolls back only from an owned turn and host approval', async () => {
    const uid = `u-ontmd-tools-${randomBytes(4).toString('hex')}`;
    const cid = 'conv-inloop';
    const { activateUser } = await import('../../../../src/main/features/users');
    const { createConversation } = await import('../../../../src/main/features/chats');
    const { appendJsonlAtomic } = await import('../../../../src/main/storage');
    const { conversationMessageFile } = await import('../../../../src/main/util/project-layout');
    const { mutateOntologyMd, readOntologyMd } = await import('../../../../src/main/features/cognition/ontology-md/store');
    const { respondInteraction, setInteractionBroadcast } = await import('../../../../src/main/features/chat_events/interaction-hub');
    const { createCognitionCreateTools } = await import('../../../../src/main/model/core-agent/cognition-create-tools');
    const { createCognitionEditTools } = await import('../../../../src/main/model/core-agent/cognition-edit-tools');
    activateUser(uid);
    await createConversation(uid, { conversationId: cid, title: 'Synthetic Markdown tool conversation', kind: 'normal' });
    const messageFile = conversationMessageFile(uid, cid);
    const receipts: Array<import('../../../../src/main/model/client').CognitionSaveReceipt> = [];
    const addInstruction = async (mid: string, taskText: string) => {
      await appendJsonlAtomic(messageFile, { id: mid, from: 'user', to: ['commander'], text: taskText, ts: new Date().toISOString() });
      return { userId: uid, cid, turnId: `turn-${mid}`, sourceMessageId: mid, sourceMessageFromUser: true, taskText,
        onCognitionSaveReceipt: (receipt: import('../../../../src/main/model/client').CognitionSaveReceipt) => { receipts.push(receipt); },
      };
    };
    const detail: string[] = [];
    let decide = async () => 'allow';
    setInteractionBroadcast((owner, event) => {
      const request = event as { type: string; interactionId: string; detail: string };
      if (owner === uid && request.type === 'chat.interaction.requested') {
        detail.push(request.detail);
        void decide().then(decision => respondInteraction(request.interactionId, { decision }));
      }
    });
    const createTool = createCognitionCreateTools(await addInstruction('create-doc', '创建接口规范本体'))[0];
    const createInput = {
      target: 'ontology',
      reason: '新建本体',
      ontologyMd: { operation: 'create_ontology', ontologyId: 'interface-guide', title: '接口规范' },
    };
    const document = () => readOntologyMd(uid, 'interface-guide');
    try {
      expect(JSON.parse((await createTool.execute({ ...createInput, mode: 'propose' })).content as string).status).toBe('preview');
      expect(document()).toBeNull();
      expect(detail).toEqual([]);
      expect(receipts).toEqual([]);
      expect(JSON.parse((await createTool.execute(createInput)).content as string)).toMatchObject({
        status: 'applied', ontologyId: 'interface-guide', version: 1,
      });
      const addTool = createCognitionCreateTools(await addInstruction('remember-rule', '请在接口规范中记住接口说明先给示例'))[0];
      const add = { target: 'ontology', reason: '新增规则', ontologyMd: {
        operation: 'upsert_rule', ontologyId: 'interface-guide', expectedVersion: 1,
        title: '接口说明先给示例', body: '讲解接口设计时先给最小可运行示例。',
      } };
      expect(JSON.parse((await addTool.execute(add)).content as string)).toMatchObject({ status: 'applied', version: 2 });
      expect(detail[1]).toContain('讲解接口设计时先给最小可运行示例。');
      expect((await addTool.execute({ ...add, ontologyMd: { ...add.ontologyMd, expectedVersion: 2 } })).isError).toBe(true);

      const edit = { reason: '补充入参边界', ontologyMd: {
        operation: 'edit_markdown', ontologyId: 'interface-guide', expectedVersion: 2,
        find: '讲解接口设计时先给最小可运行示例。', replace: '讲解接口设计时先给最小可运行示例，并标明入参边界。',
      } };
      const editTool = createCognitionEditTools(await addInstruction('update-rule', '请修改接口规范，补充入参边界'))[0];
      expect(JSON.parse((await editTool.execute(edit)).content as string)).toMatchObject({ status: 'applied', version: 3 });
      expect(document()?.raw).toContain('标明入参边界');
      expect(receipts).toHaveLength(3);
      expect(receipts[2]).toMatchObject({
        target: 'ontology', id: 'md:interface-guide', outcome: 'ontology-saved', version: 3,
        mdRollback: { ontologyId: 'interface-guide', targetVersion: 2, appliedVersion: 3 },
      });
      expect(detail[2]).toContain(edit.ontologyMd.find);
      expect(detail[2]).toContain(edit.ontologyMd.replace);

      const rollback = { reason: '回退接口规范', ontologyMd: {
        operation: 'rollback', ontologyId: 'interface-guide', expectedVersion: 3, targetVersion: 2,
      } };
      const rollbackTool = createCognitionEditTools(await addInstruction('rollback-rule', '请回退接口规范到第二版'))[0];
      decide = async () => 'deny';
      expect((await rollbackTool.execute(rollback)).isError).toBe(true);
      expect(document()?.parsed.meta.version).toBe(3);
      expect(receipts).toHaveLength(3);
      decide = async () => 'allow';
      expect(JSON.parse((await rollbackTool.execute(rollback)).content as string)).toMatchObject({ status: 'applied', version: 4 });
      expect(document()?.raw).not.toContain('标明入参边界');

      // A different writer can win while the user considers the prompt.
      decide = async () => {
        await mutateOntologyMd(uid, 'interface-guide', { kind: 'upsertConcept', name: '入参', description: '输入参数' });
        return 'allow';
      };
      expect((await editTool.execute({ ...edit, ontologyMd: { ...edit.ontologyMd, expectedVersion: 4 } })).isError).toBe(true);
      expect(document()?.parsed.meta.version).toBe(5);
      expect(document()?.raw).not.toContain('标明入参边界');

      // Revoking the owned source while the dialog is open closes the write.
      decide = async () => {
        fs.rmSync(messageFile);
        return 'allow';
      };
      expect((await editTool.execute({ ...edit, ontologyMd: { ...edit.ontologyMd, expectedVersion: 5 } })).isError).toBe(true);
      expect(document()?.parsed.meta.version).toBe(5);
    } finally {
      setInteractionBroadcast(null);
    }
  });
});

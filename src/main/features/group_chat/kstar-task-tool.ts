/**
 * 组聊任务分量的模型自判工具。
 *
 * 任务分量判定属于主回复：模型在自己的思考里决定「轻量问答 / 新任务 /
 * 延续当前任务」，需要开/关任务时调用本工具，宿主经 executeKstarControl
 * 执行（代码闸全保留），结果作为工具回执进入同一回合的上下文。确定性
 * 零成本过滤（问候/结束语/确认句/显式延续）仍在回合前由宿主处理。
 */
import type { AgentTool, ToolResult } from '#core-agent';
import { executeKstarControl } from '../kstar/control-service';
import { readContextProjection } from '../recall/context-projection';
import { readConversationTaskState, recordKstarRoutingDecision } from '../kstar/requirement-store';
import { readKstarTaskLifecycle } from '../kstar/lifecycle-adapter';
import { readAbilityAsset } from '../recall/asset-service';

export interface KstarTaskToolInput {
  uid: string;
  cid: string;
  /** 本回合用户消息 id——幂等键与判定审计都按它锁定。 */
  sourceMessageId?: string;
  sourceMessageText?: string;
  runId?: string;
  workspaceId?: string;
  /** 任务开后回填本回合的任务运行溯源（bus 注入，避免反向依赖）。 */
  onOpened?: (provenance: {
    taskId?: string;
    requirementId?: string;
    projectionId?: string;
  }) => void;
  /** 测试接缝：替换控制执行器；生产默认走 executeKstarControl。 */
  executeControl?: typeof executeKstarControl;
  /** 回合开始时是否已有未结任务；由 bus 读取生命周期后传入。 */
  taskOpen?: boolean;
}

function alreadyClosedResult(): ToolResult {
  return {
    isError: false,
    workPhase: false,
    content: JSON.stringify({
      ok: true,
      action: 'finish',
      already_closed: true,
      note: 'No open tracked task remained; it may already have been closed by the host. This call did not close it.',
    }),
    finalizeWithPrompt: [
      'KSTAR finish found no open tracked task: it was already closed before this call.',
      'This call did not close it; do not claim it did. In the final reply, state that the task was already closed, then deliver the complete result the user needs.',
    ].join(' '),
  };
}

function alreadyClosedAbandonResult(): ToolResult {
  return {
    isError: false,
    workPhase: false,
    content: JSON.stringify({
      ok: true,
      action: 'abandon',
      already_closed: true,
      note: 'No open tracked task remained; it may already have been closed or abandoned. This call did not close it.',
    }),
    finalizeWithPrompt: [
      'KSTAR abandon found no open tracked task: it was already closed or abandoned before this call.',
      'This call did not close it; do not claim it did. In the final reply, state that no tracked task remained open.',
    ].join(' '),
  };
}

function finishFailedResult(message: string): ToolResult {
  return {
    isError: false,
    // The turn's loop is closed for a failure report; the task remains open
    // across turns, where the next turn's initial taskOpen re-enters work phase.
    workPhase: false,
    content: JSON.stringify({ ok: false, action: 'finish', code: 'finish_failed', message, task_state: 'open' }),
    finalizeWithPrompt: [
      'KSTAR finish failed and the tracked task is still open. Do not claim it is closed.',
      'In the final reply, state that closing failed, give the reason, tell the user the task remains open, and deliver any completed result that is already verified.',
    ].join(' '),
  };
}

function isAlreadyClosedMessage(message: string): boolean {
  return /active Task and Requirement|no open/i.test(message);
}

/** 目标本身要求一个可验证的写动作（删除/创建/修改/转 SKILL 等）。 */
const WRITE_GOAL_RE = /(删除|删掉|移除|创建|新建|建立|修改|改写|更新|写入|保存|编写|撰写|写.*(?:周报|报告|文档|文件|代码|表格|PPT|PDF|图片|数据|内容|产物)|生成.*(?:文件|文档|报告|表格|PPT|PDF|图片|代码|产物)|产出.*(?:文件|文档|报告|表格|PPT|PDF|图片|代码|产物)|导出|落盘|转换|迁移|重命名|归档|安装|卸载|改成|改为|转为|转成)/i;
/** 证据里出现正向写回执或产物文件路径。 */
const WRITE_EVIDENCE_RE = /(已写入|已删除|已创建|已修改|已更新|已生成|已落盘|已导出|已转换|已归档|已保存|File written|written to|applied|updated|deleted|created|saved)/i;
const WRITE_FILE_EVIDENCE_RE = /(?:^|\s)(?:\/|[A-Za-z]:\\)[^\s]+\.(?:md|markdown|pdf|docx|pptx|xlsx|csv|txt|json|html?)(?:\s|$)/i;
/** 证据自己承认“没有改”。 */
const NEGATIVE_WRITE_EVIDENCE_RE = /(未产生任何.*写入|未调用.*(?:create|edit)|未修改|没有改|未变更|未删除|未创建|not modified|no writes?|nothing was changed)/i;

function finishNeedsConfirmation(goal: string, evidence: readonly string[]): boolean {
  // 无证据已经走 unverified，不重复标记；只有“有证据但没有写动作”才转等待确认。
  if (!evidence.length || !WRITE_GOAL_RE.test(goal)) return false;
  const positive = evidence.some((row) => WRITE_EVIDENCE_RE.test(row) || WRITE_FILE_EVIDENCE_RE.test(row));
  const negative = evidence.some((row) => NEGATIVE_WRITE_EVIDENCE_RE.test(row));
  return !positive || negative;
}

interface OpenRequirement {
  requirementId: string;
  goalText: string;
}

async function openRequirementOf(uid: string, cid: string): Promise<OpenRequirement | undefined> {
  const lifecycle = await readKstarTaskLifecycle(uid, cid);
  return lifecycle.requirement && lifecycle.requirement.status === 'open'
    ? { requirementId: lifecycle.requirement.id, goalText: lifecycle.requirement.goalText }
    : undefined;
}

async function projectedAssetTitles(uid: string, projectionId: string | undefined): Promise<string[]> {
  if (!projectionId) return [];
  try {
    const projection = await readContextProjection(uid, projectionId);
    const titles: string[] = [];
    for (const assetId of projection.assetIds.slice(0, 8)) {
      const asset = await readAbilityAsset(uid, assetId).catch(() => null);
      if (asset) titles.push(String(asset.title || asset.id));
    }
    return titles;
  } catch {
    return [];
  }
}

export function buildKstarTaskTool(input: KstarTaskToolInput): AgentTool {
  const { uid, cid } = input;
  const runControl = input.executeControl ?? executeKstarControl;
  const messageKey = input.sourceMessageId || input.runId || 'turn';
  const hostContext = {
    userId: uid,
    conversationId: cid,
    ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
    ...(input.sourceMessageText ? { sourceMessageText: input.sourceMessageText } : {}),
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    allowedToolNames: new Set(['kstar_task']),
  };
  return {
    name: 'kstar_task',
    workPhase: input.taskOpen === true,
    description: [
      'Declare the KStar tracking decision for the current user message, as the first thing you do — the decision itself happens in your own thinking.',
      'Call action "open" (with a one-line goal) when this turn must deliver a verifiable/persistent result: research, reports, code changes, durable deliverables. Do not open for transient answers, greetings, quick questions or small talk.',
      'Call action "finish" as the LAST work action, BEFORE you write the final reply, when the open tracked task is done. Any text you stream before finish returns is working trace, not the delivered reply. While the task is open, keep assistant text to short progress notes: the host stops a long premature answer, so do not write the deliverable before finish.',
      'Call action "abandon" (with a short reason) only when the tracked task is being dropped without a new task — user changed their mind, cancelled, or the goal is no longer relevant. Abandon closes the task as abandoned; never use finish to claim completion for dropped work.',
      'For "finish", cite acceptance evidence in "evidence": produced file paths, checks that passed, or the user\'s explicit confirmation. Without evidence the task closes as UNVERIFIED (not completed) and awaits user review.',
      'If the goal requires a write (delete/create/edit/convert/SKILL) and the evidence only proves investigation or says nothing was changed, finish records waiting_confirmation, not completed; the final reply must ask the user to confirm and must not claim the change was made.',
      'After finish returns, the host opens one tool-free delivery round: write the complete final reply there, standing on its own — never refer to earlier notes as "above". The host rejects a closing-only reply when substantial working text preceded finish, so restate the deliverable itself.',
      'If finish returns a failure, the tracked task remains open (persistence failures are retried inside the tool): say closing failed and the task remains open — never claim it is closed. If finish finds no open task, it was already closed: say so; do not claim this call closed it.',
      'Do NOT call it to CONTINUE an open task (just do the work); a continuing topic is not a new result.',
      'Opening a new task automatically supersedes any older open one. The result reports the task/requirement/projection ids and the projected asset titles for this same turn.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['open', 'finish', 'abandon'],
          description: '"open" starts a new tracked task; "finish" closes the open one; "abandon" drops the open one without claiming completion.',
        },
        goal: {
          type: 'string',
          description: 'Required for "open". One-line goal taken from the user\'s words.',
        },
        reason: {
          type: 'string',
          description: 'Required for "finish" and "abandon". Why the tracked task is done, or why it is being dropped.',
        },
        evidence: {
          type: 'array',
          items: { type: 'string' },
          description: 'For "finish": acceptance evidence — produced file paths, checks that passed, or the user\'s explicit confirmation. Empty means the close is unverified.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    } as AgentTool['inputSchema'],
    async execute(raw: Record<string, unknown>) {
      const action = String(raw?.action || '');
      if (action !== 'open' && action !== 'finish' && action !== 'abandon') {
        return { content: '[E_KSTAR_TASK_INVALID] action must be "open", "finish" or "abandon".', isError: true };
      }
      try {
        const state = await readConversationTaskState(uid, cid);
        const decisionsForMessage = (state?.routingDecisions || [])
          .filter((decision) => decision.sourceMessageId === input.sourceMessageId);
        if (action === 'open') {
          const goal = String(raw?.goal || '').replace(/\s+/g, ' ').trim().slice(0, 4_000);
          if (!goal) {
            return { content: '[E_KSTAR_TASK_INVALID] "open" requires a one-line goal.', isError: true };
          }
          if (decisionsForMessage.some((decision) => decision.kind === 'closing_intent')) {
            return {
              content: '[E_KSTAR_TASK_REJECTED] The user message was a closing intent; it must not open a new tracked task.',
              isError: true,
            };
          }
          const alreadyOpened = decisionsForMessage.some((decision) => decision.kind === 'model_tool_open');
          if (!alreadyOpened) {
            const open = await openRequirementOf(uid, cid);
            if (open) {
              await runControl(hostContext, {
                operation: 'finish',
                idempotencyKey: `kstar-task-${cid}:${messageKey}:supersede`,
                result: {
                  finalStatus: 'cancelled',
                  finalText: goal,
                  producedFiles: [],
                  acceptanceEvidence: [],
                  closeReason: 'user moved to a new task',
                },
              });
            }
            await recordKstarRoutingDecision(uid, cid, {
              at: new Date().toISOString(),
              kind: 'model_tool_open',
              isTask: true,
              continuation: false,
              reason: 'kstar_task open by the model in-turn',
              ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
            });
          }
          const created = await runControl(hostContext, {
            operation: 'upsert_state',
            idempotencyKey: `kstar-task-${cid}:${messageKey}:open`,
            task: { operation: 'create', title: goal.slice(0, 200) },
            requirement: { operation: 'create', goalText: goal },
          });
          if (created.ok !== true) {
            return {
              content: `[E_KSTAR_TASK_REJECTED] ${created.message}.`,
              isError: true,
              // Supersede may have cancelled the previous task before the new
              // one failed; do not leave the runner stuck in a work phase.
              workPhase: false,
            };
          }
          const requirementId = created.requirementId;
          const projection = await runControl(hostContext, {
            operation: 'request_projection',
            idempotencyKey: `kstar-task-${cid}:${messageKey}:open-proj`,
            projection: {
              requirementId,
              purpose: 'review',
              taskText: goal,
            },
          });
          let projectionId = '';
          let projectionStatus = 'rejected';
          if (projection.ok === true && (projection.status === 'projection_confirmed' || projection.status === 'confirmation_required')) {
            projectionId = projection.projectionId;
            projectionStatus = projection.status;
          } else if (projection.ok === false) {
            projectionStatus = `rejected: ${projection.code}`;
          }
          input.onOpened?.({
            taskId: created.taskId,
            requirementId,
            ...(projectionId ? { projectionId } : {}),
          });
          const titles = await projectedAssetTitles(uid, projectionId);
          return {
            workPhase: true,
            content: JSON.stringify({
              ok: true,
              action: 'open',
              task_id: created.taskId,
              requirement_id: requirementId,
              ...(projectionId ? { projection_id: projectionId, projection_status: projectionStatus } : {}),
              ...(titles.length ? { projected_assets: titles } : {}),
              note: 'Task tracked. The projected assets apply from the next turn; titles above are for your awareness now. Before your first real action, call kstar_forecast once to freeze what you expect (actions, tools, expected result, acceptance signals) — the host compares the actual steps against it.',
            }),
          };
        }
        if (action === 'abandon') {
          const abandonReason = String(raw?.reason || '').replace(/\s+/g, ' ').trim().slice(0, 1_000);
          if (!abandonReason) {
            return { content: '[E_KSTAR_TASK_INVALID] "abandon" requires a short reason.', isError: true };
          }
          const open = await openRequirementOf(uid, cid);
          if (!open) return alreadyClosedAbandonResult();
          const abandoned = await runControl(hostContext, {
            operation: 'abandon',
            idempotencyKey: `kstar-task-${cid}:${messageKey}:abandon`,
            result: { closeReason: abandonReason },
          });
          if (abandoned.ok !== true) {
            return {
              content: `[E_KSTAR_TASK_REJECTED] ${abandoned.message}.`,
              isError: true,
              workPhase: false,
            };
          }
          await recordKstarRoutingDecision(uid, cid, {
            at: new Date().toISOString(),
            kind: 'model_tool_abandon',
            isTask: true,
            reason: `kstar_task abandon by the model: ${abandonReason.slice(0, 120)}`,
            ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
          }).catch(() => undefined);
          return {
            workPhase: false,
            content: JSON.stringify({
              ok: true,
              action: 'abandon',
              requirement_id: open.requirementId,
              close_reason: 'abandoned',
              note: 'The tracked task was abandoned. It was not completed; no acceptance claim was recorded.',
            }),
            finalizeWithPrompt: [
              'The tracked task was abandoned.',
              'Do not claim it was completed. In the final reply, state that it was abandoned and why, and include any partial result that is already verified.',
            ].join(' '),
          };
        }
        const reason = String(raw?.reason || '').trim().slice(0, 4_000);
        if (!reason) {
          return { content: '[E_KSTAR_TASK_INVALID] "finish" requires a short reason.', isError: true };
        }
        const evidence = (Array.isArray(raw?.evidence) ? raw.evidence : [])
          .map((row: unknown) => String(row ?? '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .slice(0, 24)
          .map((row: string) => row.slice(0, 1_000));
        const open = await openRequirementOf(uid, cid);
        if (!open) return alreadyClosedResult();
        const awaitingConfirmation = finishNeedsConfirmation(open.goalText, evidence);
        const finalStatus = awaitingConfirmation
          ? 'waiting_confirmation' as const
          : evidence.length ? 'completed' as const : undefined;
        const finishResult = {
          // 无验收依据不带 completed 断言：收口记 unknown，等用户评审（R04）。
          // 目标要求写动作、证据却没有写回执时同样不能记 completed。
          ...(finalStatus ? { finalStatus } : {}),
          finalText: reason,
          producedFiles: [],
          acceptanceEvidence: evidence,
          closeReason: 'model_finish',
        };
        let finished = await runControl(hostContext, {
          operation: 'finish',
          idempotencyKey: `kstar-task-${cid}:${messageKey}:finish`,
          result: finishResult,
        });
        if (finished.ok !== true) {
          if (isAlreadyClosedMessage(finished.message)) return alreadyClosedResult();
          // 持久化类失败重试一次；输入类失败重试没有意义，直接如实报告。
          if (finished.code === 'kstar_persistence_failed') {
            finished = await runControl(hostContext, {
              operation: 'finish',
              idempotencyKey: `kstar-task-${cid}:${messageKey}:finish-retry`,
              result: finishResult,
            });
            if (finished.ok !== true && isAlreadyClosedMessage(finished.message)) return alreadyClosedResult();
          }
          if (finished.ok !== true) return finishFailedResult(finished.message);
        }
        // 收尾审计不能把已成功的收口翻成失败；它只记录路由决定。
        await recordKstarRoutingDecision(uid, cid, {
          at: new Date().toISOString(),
          kind: 'model_tool_finish',
          isTask: true,
          reason: `kstar_task finish by the model: ${reason.slice(0, 120)}`,
          ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
        }).catch(() => undefined);
        return {
          workPhase: false,
          content: JSON.stringify({
            ok: true,
            action: 'finish',
            requirement_id: open.requirementId,
            close_reason: 'model_finish',
            acceptance: awaitingConfirmation
              ? 'waiting_confirmation'
              : evidence.length ? 'evidence_recorded' : 'unverified_pending_review',
            ...(awaitingConfirmation ? {
              note: 'The goal requires a write, but the evidence does not prove the write happened. The task is NOT marked completed; it waits for the user to confirm or request the change.',
            } : evidence.length ? {} : {
              note: 'No acceptance evidence was provided, so the task is NOT marked completed; it awaits user review.',
            }),
          }),
          // The loop closes before the reply: the runner drops every tool for
          // the delivery round and carries this control instruction verbatim.
          finalizeWithPrompt: [
            'KSTAR loop closed. No more tool calls are available.',
            ...(awaitingConfirmation ? [
              "The finish evidence did not prove the goal's write. In the final reply, state that the task is waiting for the user's confirmation and do not claim the change was made.",
            ] : []),
            'Write the final reply to the user now: one complete, self-contained answer that includes the deliverable itself.',
            'Reuse any working notes you already streamed as source material, but restate the full content here.',
            'Text streamed before the close was working trace and is not shown as the reply; never refer to it as "above" or ask the user to look back at it.',
          ].join(' '),
        };
      } catch (error) {
        const message = (error as Error).message || 'kstar_task failed';
        // finish 的异常不能退回“模型自由发挥”：任务状态未知时也只允许
        // 如实报告未确认收口，不允许模型自行宣称已关闭。
        if (action === 'finish') return finishFailedResult(message);
        return {
          content: `[E_KSTAR_TASK_REJECTED] ${message}; the turn continues ungoverned.`,
          isError: true,
        };
      }
    },
  };
}

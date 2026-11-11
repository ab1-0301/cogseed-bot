/**
 * 组聊任务分量的模型自判工具。
 *
 * 任务分量判定属于主回复：模型在自己的思考里决定「轻量问答 / 新任务 /
 * 延续当前任务」，需要开/关任务时调用本工具，宿主经 executeKstarControl
 * 执行（代码闸全保留），结果作为工具回执进入同一回合的上下文。确定性
 * 零成本过滤（问候/结束语/确认句/显式延续）仍在回合前由宿主处理。
 */
import type { AgentTool } from '#core-agent';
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
    description: [
      'Declare the KStar tracking decision for the current user message, as the first thing you do — the decision itself happens in your own thinking.',
      'Call action "open" (with a one-line goal) when this turn must deliver a verifiable/persistent result: research, reports, code changes, durable deliverables. Do not open for transient answers, greetings, quick questions or small talk.',
      'Call action "finish" as the LAST work action, BEFORE you write the final reply, when the open tracked task is done or abandoned. Any text you stream before finish returns is working trace, not the delivered reply.',
      'For "finish", cite acceptance evidence in "evidence": produced file paths, checks that passed, or the user\'s explicit confirmation. Without evidence the task closes as UNVERIFIED (not completed) and awaits user review.',
      'After finish returns, the host opens one tool-free delivery round: write the complete final reply there, standing on its own — never refer to earlier notes as "above".',
      'Do NOT call it to CONTINUE an open task (just do the work); a continuing topic is not a new result.',
      'Opening a new task automatically supersedes any older open one. The result reports the task/requirement/projection ids and the projected asset titles for this same turn.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['open', 'finish'],
          description: '"open" starts a new tracked task; "finish" closes the open one.',
        },
        goal: {
          type: 'string',
          description: 'Required for "open". One-line goal taken from the user\'s words.',
        },
        reason: {
          type: 'string',
          description: 'Required for "finish". Why the tracked task is done or abandoned.',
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
      if (action !== 'open' && action !== 'finish') {
        return { content: '[E_KSTAR_TASK_INVALID] action must be "open" or "finish".', isError: true };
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
              await executeKstarControl(hostContext, {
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
          const created = await executeKstarControl(hostContext, {
            operation: 'upsert_state',
            idempotencyKey: `kstar-task-${cid}:${messageKey}:open`,
            task: { operation: 'create', title: goal.slice(0, 200) },
            requirement: { operation: 'create', goalText: goal },
          });
          if (created.ok !== true) {
            return {
              content: `[E_KSTAR_TASK_REJECTED] ${created.message}.`,
              isError: true,
            };
          }
          const requirementId = created.requirementId;
          const projection = await executeKstarControl(hostContext, {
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
        if (!open) {
          return {
            content: '[E_KSTAR_TASK_NO_OPEN_TASK] No open tracked task to finish (it may already be closed from your closing message).',
            isError: true,
          };
        }
        const finished = await executeKstarControl(hostContext, {
          operation: 'finish',
          idempotencyKey: `kstar-task-${cid}:${messageKey}:finish`,
          result: {
            // 无验收依据不带 completed 断言：收口记 unknown，等用户评审（R04）。
            ...(evidence.length ? { finalStatus: 'completed' as const } : {}),
            finalText: reason,
            producedFiles: [],
            acceptanceEvidence: evidence,
            closeReason: 'model_finish',
          },
        });
        if (finished.ok !== true) {
          return {
            content: `[E_KSTAR_TASK_REJECTED] ${finished.message}.`,
            isError: true,
          };
        }
        await recordKstarRoutingDecision(uid, cid, {
          at: new Date().toISOString(),
          kind: 'model_tool_finish',
          isTask: true,
          reason: `kstar_task finish by the model: ${reason.slice(0, 120)}`,
          ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
        });
        return {
          content: JSON.stringify({
            ok: true,
            action: 'finish',
            requirement_id: open.requirementId,
            close_reason: 'model_finish',
            acceptance: evidence.length ? 'evidence_recorded' : 'unverified_pending_review',
            ...(evidence.length ? {} : {
              note: 'No acceptance evidence was provided, so the task is NOT marked completed; it awaits user review.',
            }),
          }),
          // The loop closes before the reply: the runner drops every tool for
          // the delivery round and carries this control instruction verbatim.
          finalizeWithPrompt: [
            'KSTAR loop closed. No more tool calls are available.',
            'Write the final reply to the user now: one complete, self-contained answer that includes the deliverable itself.',
            'Reuse any working notes you already streamed as source material, but restate the full content here.',
            'Text streamed before the close was working trace and is not shown as the reply; never refer to it as "above" or ask the user to look back at it.',
          ].join(' '),
        };
      } catch (error) {
        return {
          content: `[E_KSTAR_TASK_REJECTED] ${(error as Error).message || 'kstar_task failed'}; the turn continues ungoverned.`,
          isError: true,
        };
      }
    },
  };
}

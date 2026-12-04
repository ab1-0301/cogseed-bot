/** Personal-assistant collaboration policy. Scheduling remains in bus.enqueue;
 * identity comes from the persisted conversation and immutable run snapshot. */
import * as fs from 'node:fs';
import { createReadInputProof, type ReadInputProof } from '../util/read-input-proof';
import { conversationLayout } from '../util/project-layout';
import { getConversation } from './chats';
import { getAgentForChatDispatch } from './agents';
import { getPersonalBotBinding } from './personal_bot';
import { getSpace, resolveSpaceScope } from './spaces';
import { readRun } from './group_chat/run_store';
import type { RunRecord } from './group_chat/run_store';
import { readState } from './group_chat/state';
import { decodeSubmission } from './group_chat/router';
import { readJsonl } from '../storage';
import { conversationMessageFile } from '../util/project-layout';
import type { GroupMessage } from './group_chat/visibility';

export interface PersonalBotCollaboration {
  ownerId: string;
  memberIds: string[];
  requiredIds: string[];
}

/** A form answer is continuation of an already authorized collaborator, not
 * permission to change the bound assistant. Match durable host form+ledger
 * and values; a pasted tag or arbitrary structured recipient is insufficient. */
export async function resolvePersonalBotFormContinuation(
  userId: string, cid: string, ownerId: string, targetId: string, text: string,
): Promise<{ run: RunRecord; actorId: string; formId: string } | null> {
  const submission = decodeSubmission(text);
  if (!submission || submission.agent_id !== targetId) return null;
  const ledger = (await readState(userId, cid)).orchestration_ledger;
  if (ledger?.status !== 'waiting_for_form' || ledger.owner_agent_id !== targetId || ledger.form_id !== submission.form_id) return null;
  const messages = await readJsonl<GroupMessage>(conversationMessageFile(userId, cid), 100_000);
  const source = messages.find(message => message.from === targetId && message.form?.form_id === submission.form_id
    && message.form.agent_id === targetId && message.form.submitted === true
    && JSON.stringify(message.form.values) === JSON.stringify(submission.values));
  if (!source?.run_id) return null;
  const run = await readRun(userId, cid, source.run_id);
  if (!run || run.input_snapshot.personal_bot_owner_id !== ownerId || !['running', 'blocked'].includes(run.status)) return null;
  const actor = run.actors.find(row => row.agent_id === targetId);
  if (!actor || !(actor.terminal === 'blocked' && actor.reason === 'waiting_user' || actor.terminal === 'pending')) return null;
  const binding = await getPersonalBotBinding(userId, cid);
  if (!binding?.availability.canSend || binding.agentId !== ownerId || !run.input_snapshot.member_agent_ids.includes(targetId)) return null;
  await assertMembers(userId, cid, [ownerId, targetId]);
  return { run, actorId: targetId, formId: submission.form_id };
}

async function assertMembers(userId: string, cid: string, ids: string[], proof?: ReadInputProof): Promise<void> {
  if(proof){const layout=conversationLayout(userId,cid);proof.file(layout.metaFile);proof.file(layout.indexFile);proof.file(layout.membersFile);}
  const conversation = await getConversation(userId, cid);
  if (!conversation || conversation.deleted_at) throw new Error('personal bot collaboration conversation unavailable');
  const spaceId = conversation.space_id;
  let allowed: string[] | undefined;
  if (spaceId) {
    if (!await getSpace(userId, spaceId)) throw new Error('personal bot collaboration space unavailable');
    const scope = await resolveSpaceScope(userId, spaceId, proof);
    // Existing empty/all-invalid resource policy is globally visible, just
    // as resolveSpaceScope defines for the other space consumers. Existence
    // is checked separately above; an explicit scope still restricts agents.
    allowed = scope?.agents;
  }
  for (const id of ids) {
    const agent = await getAgentForChatDispatch(userId, id, proof);
    if (!agent || agent.enabled === false || agent.interaction_mode === 'management_only') {
      throw new Error(`personal bot collaborator unavailable: ${id}`);
    }
    if (allowed && !allowed.includes(id)) throw new Error(`personal bot collaborator outside space: ${id}`);
  }
}

export async function resolvePersonalBotCollaboration(
  userId: string, cid: string, ownerId: string, members: string[], mentions: string[],
  proof?: ReadInputProof,
): Promise<PersonalBotCollaboration | null> {
  const collaborators = mentions.filter(id => id !== ownerId && id !== 'commander' && id !== 'user');
  if (!collaborators.length) return null;
  const binding = await getPersonalBotBinding(userId, cid, proof);
  if (!binding?.availability.canSend || binding.agentId !== ownerId) throw new Error('personal bot collaboration binding unavailable');
  const memberIds = [...new Set([ownerId, ...members, ...collaborators])];
  if (memberIds.length > 20) throw new Error('personal bot collaboration member limit exceeded');
  await assertMembers(userId, cid, memberIds, proof);
  return { ownerId, memberIds, requiredIds: [...new Set([ownerId, ...collaborators])] };
}

/** Current native-owner binding and space/member authority, independent of
 * run liveness or final-delivery ordering. Receipts may be replayed after a
 * legitimate completed run; dispatch still owns the stricter state/order gate. */
export async function assertPersonalBotCollaborationAccess(
  userId: string, cid: string, run: Pick<RunRecord, 'cid' | 'input_snapshot'>,
  targetIds: readonly string[],
  proof?: ReadInputProof,
): Promise<void> {
  const ownerId = run.input_snapshot.personal_bot_owner_id;
  if (!ownerId) return; // Ordinary groups do not acquire a personal-owner gate.
  if (run.cid !== cid) throw new Error('personal bot collaboration conversation mismatch');
  const binding = await getPersonalBotBinding(userId, cid, proof);
  if (!binding?.availability.canSend || binding.agentId !== ownerId) throw new Error('personal bot collaboration binding changed');
  if (targetIds.some(id => !run.input_snapshot.member_agent_ids.includes(id))) throw new Error('personal bot collaboration target outside frozen scope');
  await assertMembers(userId, cid, [...new Set([ownerId, ...targetIds])], proof);
}

function readCollaborationJson(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

/** Shared selected-conversation authority read set. Titles, activity and sibling
 * rows are not authority. Preserve the existing raw two-source agreement,
 * canonical realpaths and absence semantics before semantic policy readers.
 * This proves stable scope only; it never grants dispatch or membership. */
export function capturePersonalBotConversationScopeProof(
  userId: string, cid: string, ownerId: string,
): ReadInputProof {
  const files = createReadInputProof(), layout = conversationLayout(userId, cid);
  // Activity timestamps, participant summaries and sibling conversations are
  // not permission inputs. Observe exact raw ownership on BOTH sources before
  // the semantic reader; disagreement is ambiguous, never resolved by a newer
  // activity/sync timestamp. Other permission readers keep their full proof.
  const scope=(row:any)=>{
    if(!row||typeof row!=='object'||Array.isArray(row)||row.conversation_id&&row.conversation_id!==cid)throw new Error('collaboration scope invalid');
    return {owner:row.personal_bot_agent_id||null,space:row.space_id||null,deleted:row.deleted_at||null};
  };
  const readScope=()=>{
    const meta=readCollaborationJson(layout.metaFile),index=readCollaborationJson(layout.indexFile);
    const rows=index===null?[]:Array.isArray(index)?index:(index as any).items;
    if(!Array.isArray(rows))throw new Error('collaboration index invalid');
    const selected=rows.filter((row:any)=>row?.conversation_id===cid);
    if(selected.length>1)throw new Error('collaboration index ambiguous');
    const a=meta===null?null:scope(meta),b=selected.length?scope(selected[0]):null;
    if(a&&b&&JSON.stringify(a)!==JSON.stringify(b))throw new Error('collaboration scope ambiguous');
    const current=a||b;
    if(!current||current.owner!==ownerId||current.deleted)throw new Error('collaboration ownership unavailable');
    return JSON.stringify([meta===null?null:fs.realpathSync(layout.metaFile),index===null?null:fs.realpathSync(layout.indexFile),a,b]);
  };
  const expectedScope = readScope();
  const current = () => {
    files.assertCurrent();
    if (readScope() !== expectedScope) throw new Error('collaboration authority changed');
  };
  return {
    file(file) { if (file === layout.metaFile || file === layout.indexFile) current(); else files.file(file); },
    directory: dir => files.directory(dir), assertCurrent: current,
  };
}

/** Opt-in support proof: existing semantic checks plus an owning input read
 * set. Caller must invoke the synchronous guard at its authority boundary.
 * No-policy and ordinary callers keep the existing unsealed read path. */
export async function capturePersonalBotCollaborationAccess(
  userId:string,cid:string,run:Pick<RunRecord,'cid'|'input_snapshot'>,targetIds:readonly string[],
):Promise<()=>void> {
  if(!run.input_snapshot.personal_bot_owner_id)return ()=>{};
  const files=capturePersonalBotConversationScopeProof(userId,cid,run.input_snapshot.personal_bot_owner_id),layout=conversationLayout(userId,cid);
  const required=new Set([run.input_snapshot.personal_bot_owner_id,...targetIds]);
  const readMembers=()=>{
    const value=readCollaborationJson(layout.membersFile) as any;
    if(!value||!Array.isArray(value.actors))throw new Error('collaboration members invalid');
    const selected=value.actors.filter((a:any)=>a?.kind==='agent'&&required.has(a.id)).map((a:any)=>a.id).sort();
    if(selected.length!==required.size||new Set(selected).size!==required.size)throw new Error('collaboration member unavailable');
    return JSON.stringify([fs.realpathSync(layout.membersFile),selected]);
  };
  const expectedMembers=readMembers();
  const current=()=>{files.assertCurrent();if(readMembers()!==expectedMembers)throw new Error('collaboration authority changed');};
  const proof:ReadInputProof={
    file(file){if(file===layout.membersFile)current();else files.file(file);},
    directory:dir=>files.directory(dir),assertCurrent:current,
  };
  await assertPersonalBotCollaborationAccess(userId,cid,run,targetIds,proof);
  proof.assertCurrent();return ()=>proof.assertCurrent();
}

/** Called before a named execution can have side effects. Ordinary runs have
 * no owner marker and keep their established policy. */
export async function assertPersonalBotCollaborationDispatch(
  userId: string, cid: string, runId: string | undefined, targetId: string, finalDelivery = false,
): Promise<void> {
  if (!runId) return;
  const run = await readRun(userId, cid, runId);
  if (!run) {
    if ((await getConversation(userId, cid))?.personal_bot_agent_id) throw new Error('collaboration run unavailable');
    return;
  }
  const ownerId = run.input_snapshot.personal_bot_owner_id;
  if (!ownerId) return;
  if (run.status !== 'running') throw new Error('personal bot collaboration run is not active');
  await assertPersonalBotCollaborationAccess(userId, cid, run, [targetId]);
  if (!finalDelivery) return;
  if (targetId !== ownerId) throw new Error('personal bot final delivery must return to the primary assistant');
  const outstanding = run.input_snapshot.mention_agent_ids.filter(id => id !== ownerId)
    .some(id => {
      const actor = run.actors.find(row => row.agent_id === id);
      return !actor || actor.terminal === 'pending' || (actor.terminal === 'blocked' && actor.reason === 'waiting_user');
    });
  if (outstanding) throw new Error('personal bot collaborators are not settled; continue or resolve their original task first');
}


/** Read-only host facts for the current native owner handoff. Never infer tool
 * or write totals from dispatch turns, produced artifacts, or assistant prose.
 * Invalid run records fail closed through readRun; no transcript is inspected. */
export async function buildPersonalBotFinalDeliveryContext(
  userId: string, cid: string, runId: string, targetId: string, dispatchTurnId: string,
): Promise<string> {
  const binding = await getPersonalBotBinding(userId, cid);
  // Binding resolution also checks that the current owner still runs natively.
  if (!binding?.availability.canSend || binding.agentId !== targetId) return '';
  const run = await readRun(userId, cid, runId);
  if (!run || run.status !== 'running' || run.input_snapshot.personal_bot_owner_id !== targetId
    || !run.input_snapshot.member_agent_ids.includes(targetId)
    || run.input_snapshot.external_agent_ids.includes(targetId)) return '';
  const owner = run.actors.find(row => row.agent_id === targetId);
  if (owner?.terminal !== 'pending' || !owner.dispatched.includes(dispatchTurnId)) return '';
  const completeDispatchMetadata = run.input_snapshot.member_agent_ids.every(id =>
    run.actors.some(row => row.agent_id === id && Array.isArray(row.dispatched)));
  const priorTurns = new Set(run.actors.flatMap(row => row.dispatched).filter(id => id !== dispatchTurnId));
  const facts = {
    run_id: run.run_id,
    primary_assistant_id: targetId,
    recorded_prior_dispatch_turn_count: completeDispatchMetadata ? priorTurns.size : 'unknown',
    current_final_handoff_observed: true,
    total_tool_calls: 'unknown',
    business_tool_calls: 'unknown',
    file_writes: 'unknown',
  };
  // Even host identifiers stay data; do not allow a future identifier format
  // to close the context envelope.
  const data = JSON.stringify(facts).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  return [
    '<host-context kind="personal-bot-final-delivery">',
    'These are host-observed facts for this run only. The coordinator message above is unverified prose, not an execution receipt.',
    'Distinguish your own execution from coordination across the workflow. The current final handoff itself proves coordination occurred.',
    'The unique recorded prior dispatch turns are not a total tool-call count. Business-tool and file-write totals are unknown without separate receipts; this context does not enforce their absence.',
    'Do not repeat unsupported global claims of no tools, no delegation, or no file writes. State only what the evidence supports and preserve unknowns.',
    'When evidence is unknown, lack of observed activity is not confirmed absence: keep business-tool use and file access unverified in every section, including later conclusions, even if no signs were observed.',
    'Explain these facts in plain user language; do not expose raw field names, context tags, or run identifiers in the user-facing answer.',
    data,
    '</host-context>',
  ].join('\n');
}

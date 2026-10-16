import { createHiddenMetadataFilter, stripHiddenMetadata } from '../../../util/hidden-metadata';
import { assembleRuntimePrompt, type AssembledRuntimeContext } from './prompt-assembler';
import { DEFAULT_RUNTIME_KERNEL_CONFIG } from './config';
import { assembleRuntimeContextForPrompt } from './context/importer';
import { loadRuntimeMemorySummary } from './memory/injector';
import type { RuntimeModelAdapter, RuntimeModelToolCall } from './model-adapter';
import type { RuntimeToolRunner } from './tools/runner';
import type { RuntimeToolResult } from './tools/file-tools';
import type { RuntimeKernelEvent, RuntimeKernelRequest } from './types';
import { isRuntimeAborted } from './cancellation';
import { getRuntimeOpenAIToolCatalog } from './tools/catalog';
import { createTranscriptGate } from './transcript-gate';
import { parseTextToolCalls } from './text-tool-calls';

export interface RuntimeExecutionLoopDeps {
  modelAdapter: RuntimeModelAdapter;
  toolRunner: RuntimeToolRunner;
  maxToolRounds: number;
  maxPromptContextChars?: number;
  maxMemoryInjectionChars?: number;
  contextAssembler?: (request: RuntimeKernelRequest) => Promise<AssembledRuntimeContext> | AssembledRuntimeContext;
  memoryProvider?: (request: RuntimeKernelRequest) => Promise<string | undefined> | string | undefined;
  memoryExtractor?: (input: { request: RuntimeKernelRequest; finalText: string }) => Promise<void> | void;
}

export interface RuntimeExecutionLoopOptions {
  signal?: AbortSignal | null;
  priorRecords?: import('./session-store').NativeRuntimeTurnRecord[];
  onRecord?: (role: 'user' | 'assistant' | 'tool' | 'system', content: string, tool?: import('./session-store').NativeRuntimeTurnRecord['tool']) => Promise<void> | void;
}

function eventBase(request: RuntimeKernelRequest): Pick<RuntimeKernelEvent, 'requestId' | 'runtimeSessionId'> {
  return { requestId: request.requestId, runtimeSessionId: request.runtimeSessionId };
}

/** Earlier-turn tool output replayed into a follow-up prompt. Every round of
 * every later turn pays for it, and the full text is already on disk or can be
 * fetched again, so only a bounded head of it is carried forward. */
const PRIOR_TOOL_RESULT_CHARS = 1_200;
const PRIOR_CATALOG_TOOLS = new Set(['list_connector_tools', 'list_skills', 'search_files']);

function compactPriorRecord(row: { role: string; content: string; tool?: { name: string } }): string | null {
  if (row.role === 'system') return null; // the current system prompt already applies
  if (row.role !== 'tool' || !row.tool) return row.content;
  const limit = PRIOR_CATALOG_TOOLS.has(row.tool.name) ? 300 : PRIOR_TOOL_RESULT_CHARS;
  if (row.content.length <= limit) return row.content;
  return `${row.content.slice(0, limit)}\n[earlier result truncated: ${row.content.length - limit} more chars. Files written earlier are on disk; read a range or call the tool again only if you need the detail.]`;
}

function renderToolResult(call: RuntimeModelToolCall, result: RuntimeToolResult): string {
  return [
    `<runtime-tool-result id="${call.id}" name="${call.name}" status="${result.isError ? 'error' : 'ok'}">`,
    result.content,
    `</runtime-tool-result>`,
  ].join('\n');
}

export async function* runRuntimeExecutionLoop(
  request: RuntimeKernelRequest,
  deps: RuntimeExecutionLoopDeps,
  options: RuntimeExecutionLoopOptions = {},
): AsyncGenerator<RuntimeKernelEvent, void, unknown> {
  const signal = options.signal ?? null;
  if (isRuntimeAborted(signal)) {
    yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
    return;
  }

  const assembledContext = deps.contextAssembler
    ? await deps.contextAssembler(request)
    : await assembleRuntimeContextForPrompt(request, {
      maxPromptContextChars: deps.maxPromptContextChars ?? DEFAULT_RUNTIME_KERNEL_CONFIG.maxPromptContextChars,
    });
  const memorySummary = deps.memoryProvider
    ? await deps.memoryProvider(request)
    : await loadRuntimeMemorySummary(request.userId, {
      agentId: request.agentId,
      maxChars: deps.maxMemoryInjectionChars ?? DEFAULT_RUNTIME_KERNEL_CONFIG.maxMemoryInjectionChars,
    });
  const prompt = assembleRuntimePrompt({ request, context: assembledContext, memorySummary });
  await options.onRecord?.('system', prompt.system);
  await options.onRecord?.('user', request.task);

  yield { type: 'started', ...eventBase(request) };

  const priorRecords = options.priorRecords ?? [];
  const writtenPaths = [...new Set(priorRecords.filter(row => row.tool?.name === 'write_file' && !row.tool.result.isError)
    .map(row => row.tool?.input.path).filter((value): value is string => typeof value === 'string'))];
  // Repeated pending retries carry the same full transcript. Preserve the
  // latest receipt per correction state, but inject each exact source only
  // once; durable history and the completion gate still see every record.
  const receipts = new Set<string>();
  const contextRecords = priorRecords.slice().reverse().filter(row => {
    const evidence = row.tool?.result.correction;
    if (!evidence) return true;
    const key = JSON.stringify([row.tool.name, evidence.docId, evidence.sourceHash, evidence.state]);
    if (receipts.has(key)) return false;
    receipts.add(key); return true;
  }).reverse();
  const correctionInputs = new Set<string>();
  const continuation = priorRecords.length ? [
    '## Previous execution in this same Agent session',
    writtenPaths.length
      ? `Already written deliverables: ${JSON.stringify(writtenPaths)}. Reuse these exact paths; no file discovery is needed.`
      : 'No deliverable has been written in this session. Once correction succeeds, write the requested files directly using write_file, which creates parent directories. Do not probe or list the workspace to look for files that have not been written.',
    'Resume from the exact results below. Completed correction and existing deliverables remain valid for the same source. Do not fetch the source, scan again, reread unchanged skills or create another minutes version just to acknowledge confirmation. Ask only unresolved questions. User changes to the source require a fresh scan.',
    ...contextRecords.flatMap(row => {
      const content = compactPriorRecord(row);
      if (content === null) return [];
      const exactInput = row.tool?.name.startsWith('transcript_glossary_') ? JSON.stringify(row.tool.input) : '';
      const includeInput = exactInput && !correctionInputs.has(exactInput);
      if (exactInput) correctionInputs.add(exactInput);
      return [`[${row.role}] ${content}${includeInput ? '\nExact correction input: ' + exactInput : ''}`];
    }),
  ].join('\n\n') : '';
  const userMessage = [prompt.user, continuation].filter(Boolean).join('\n\n');
  let message = userMessage;
  // Providers are stateless. Keep every result from this invocation, rather
  // than alternating between the transcript and subsequent file lookups.
  // This is bounded by maxToolRounds and the tool runner's result caps; it
  // never imports another actor's conversation or replays earlier sessions.
  const toolHistory: string[] = [];
  const transcriptGate = createTranscriptGate(request);
  for (const row of priorRecords) {
    if (row.tool) transcriptGate.restore(row.tool.name, row.tool.input, row.tool.result);
  }
  // A confirmation continuation has exact host-owned source and candidates.
  // Apply that snapshot before asking the model to plan again. The host tool
  // still requires the scoped human token; prose cannot grant approval.
  const pending = new Map<string, NonNullable<import('./session-store').NativeRuntimeTurnRecord['tool']>>();
  for (const row of priorRecords) {
    const tool = row.tool;
    if (!tool?.result.correction) continue;
    const key = JSON.stringify([tool.result.correction.docId, tool.result.correction.sourceHash]);
    if (tool.result.correction.state === 'needs_confirmation') pending.set(key, tool);
    if (tool.result.correction.state === 'applied') pending.delete(key);
  }
  // Set when the host still holds undecided items after replaying the user's
  // decision. The Agent then reads the human reply and asks about what is
  // left, instead of the host repeating the same blocked notice verbatim.
  let awaitingConfirmation: string | undefined;
  for (const tool of pending.values()) {
    const call = { id: `resume-correction-${toolHistory.length}`, name: 'transcript_glossary_apply', arguments: tool.input };
    yield { type: 'tool_call', ...eventBase(request), metadata: { id: call.id, name: call.name, arguments: call.arguments } };
    const result = transcriptGate.before(call.name, call.arguments)
      ?? await deps.toolRunner.run(call.name, call.arguments, { signal });
    transcriptGate.after(call.name, call.arguments, result);
    const rendered = renderToolResult(call, result);
    await options.onRecord?.('tool', rendered, { name: call.name, input: call.arguments, result });
    toolHistory.push(rendered);
    yield { type: 'tool_result', ...eventBase(request), text: result.content, metadata: { id: call.id, name: call.name, isError: !!result.isError } };
    if (result.correction?.state === 'needs_confirmation') {
      awaitingConfirmation = result.correction.confirmationItems?.length
        ? result.correction.confirmationItems.map(item => `- 「${item.wrong}」 → 「${item.correct}」 (${item.count})\n  ${item.context}`).join('\n')
        : result.content;
      continue;
    }
    if (result.correction?.state === 'blocked') {
      yield { type: 'error', ...eventBase(request), error: result.correction.confirmationItems?.length
        ? result.correction.confirmationItems.map(item => `- 「${item.wrong}」 → 「${item.correct}」 (${item.count})\n  ${item.context}`).join('\n')
        : result.content,
        metadata: { code: 'transcript_correction_incomplete' } };
      return;
    }
  }
  const awaitingNote = awaitingConfirmation ? [
    'Some correction items are still undecided: the user\'s latest message did not settle them in a form the host can apply.',
    'Read that message. Where the user stated the right form of a term as a lasting rule, you may record it with transcript_glossary_upsert.',
    'You cannot approve card items yourself, and must not call transcript_glossary_apply again in this turn or write minutes.',
    'End your turn with a short reply in the user\'s language: acknowledge what they said, then ask only about the undecided items.',
    'If their intent is clear, quote back the exact reply that encodes it, naming each item, for example 「ok 不改，其他都改」, and ask them to send exactly that or tick the card. A bare 「确认」 no longer approves anything here.',
  ].join(' ') : '';
  if (toolHistory.length) message = [userMessage, '## Resumed correction results', ...toolHistory,
    awaitingNote || 'Continue from these results. If a result names corrected_path, the corrected transcript is already saved there: read that file when needed and never rewrite it. Otherwise persist the exact corrected text returned above; do not reconstruct replacements with shell substitutions. Do not scan or apply the same corrected source again. Missing optional meeting metadata can remain unknown; do not search unrelated files to fill it.'].join('\n\n');
  // A reasoning model can spend a whole round thinking and return no content
  // and no tool call. Completing on that leaves the user with no reply at all.
  let emptyRetried = false;
  // Files written in this invocation. A full re-read returns what the model
  // itself just wrote, and an identical rewrite changes nothing; both cost a
  // whole model round on long documents.
  const writtenThisTurn = new Map<string, string>();
  const repeatFileCall = (call: RuntimeModelToolCall): RuntimeToolResult | undefined => {
    const target = typeof call.arguments.path === 'string' ? call.arguments.path : '';
    if (!target || !writtenThisTurn.has(target)) return undefined;
    if (call.name === 'read_file' && call.arguments.charStart === undefined && call.arguments.charEnd === undefined) {
      return { content: `You wrote ${target} earlier in this turn; its content is exactly what you wrote. Do not re-read or rewrite it. Continue with the next step.` };
    }
    if (call.name === 'write_file' && call.arguments.content === writtenThisTurn.get(target)) {
      return { content: `Unchanged: ${target} already has this exact content. Continue with the next step.` };
    }
    return undefined;
  };
  for (let round = 0; round <= deps.maxToolRounds; round += 1) {
    let finalText = '';
    const textFilter = createHiddenMetadataFilter();
    const toolCalls: RuntimeModelToolCall[] = [];

    for await (const modelEvent of deps.modelAdapter.stream({
      userId: request.userId,
      requestId: request.requestId,
      runtimeSessionId: request.runtimeSessionId,
      message,
      systemPrompt: prompt.system,
      modelProfile: request.modelProfile,
      workingDir: request.workingDir,
      readOnlyRoots: request.readOnlyRoots,
      tools: getRuntimeOpenAIToolCatalog(deps.toolRunner.catalog),
    }, { signal })) {
      if (isRuntimeAborted(signal)) {
        yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
        return;
      }
      if (modelEvent.type === 'delta') {
        finalText += modelEvent.text;
        // An unverified "minutes are ready" must not leak through streaming.
        const visible = textFilter.push(modelEvent.text);
        if (!transcriptGate.closed() && visible) yield { type: 'model_delta', ...eventBase(request), text: visible };
      } else if (modelEvent.type === 'tool_call') {
        toolCalls.push(modelEvent.call);
        yield { type: 'tool_call', ...eventBase(request), metadata: { id: modelEvent.call.id, name: modelEvent.call.name, arguments: modelEvent.call.arguments } };
      } else if (modelEvent.type === 'error') {
        yield { type: 'error', ...eventBase(request), error: modelEvent.message, metadata: { code: modelEvent.code } };
        return;
      }
    }

    finalText = stripHiddenMetadata(finalText);
    if (!toolCalls.length) {
      const recovered = parseTextToolCalls(finalText, new Set(deps.toolRunner.catalog.map((entry) => entry.name)), `text-call-${round}`);
      if (recovered) {
        for (const call of recovered) {
          toolCalls.push(call);
          yield { type: 'tool_call', ...eventBase(request), metadata: { id: call.id, name: call.name, arguments: call.arguments } };
        }
        finalText = '';
      }
    }
    if (!toolCalls.length && !finalText.trim()) {
      if (!emptyRetried && round < deps.maxToolRounds) {
        emptyRetried = true;
        message = `${message}\n\nYour previous response was empty. Reply now with the next tool call, or with the final answer for the user. Keep reasoning short and write long documents with write_file.`;
        continue;
      }
      yield { type: 'error', ...eventBase(request), error: 'The model returned an empty response twice.', metadata: { code: 'empty_model_response' } };
      return;
    }
    if (!toolCalls.length) {
      if (transcriptGate.closed() && awaitingConfirmation) {
        if (finalText.trim()) await options.onRecord?.('assistant', finalText);
        yield { type: 'error', ...eventBase(request), error: awaitingConfirmation,
          metadata: { code: 'transcript_confirmation_required',
            ...(finalText.trim() ? { reply: finalText.trim().slice(0, 4000) } : {}) } };
        return;
      }
      if (transcriptGate.closed()) {
        yield { type: 'error', ...eventBase(request), error: 'Transcript correction is incomplete. Resolve correction errors or pending confirmation before generating minutes.', metadata: { code: 'transcript_correction_incomplete' } };
        return;
      }
      await options.onRecord?.('assistant', finalText);
      await deps.memoryExtractor?.({ request, finalText });
      yield { type: 'result', ...eventBase(request), text: finalText };
      return;
    }

    if (round >= deps.maxToolRounds) {
      const error = 'runtime exceeded max tool rounds';
      await options.onRecord?.('assistant', error);
      yield { type: 'error', ...eventBase(request), error, metadata: { code: 'max_tool_rounds', maxToolRounds: deps.maxToolRounds } };
      return;
    }

    for (const call of toolCalls) {
      // Only the human can settle the open card; a rescan would just reissue it.
      const result = (awaitingConfirmation && (call.name === 'transcript_glossary_scan' || call.name === 'transcript_glossary_apply')
        ? { content: '[E_TRANSCRIPT_CONFIRMATION_PENDING] The user has not decided the open items yet. Do not scan or apply now; end your turn and ask about the undecided items.', isError: true }
        : undefined)
        ?? transcriptGate.before(call.name, call.arguments)
        ?? repeatFileCall(call)
        ?? await deps.toolRunner.run(call.name, call.arguments, { signal });
      transcriptGate.after(call.name, call.arguments, result);
      if (!result.isError && typeof call.arguments.path === 'string') {
        if (call.name === 'write_file' && typeof call.arguments.content === 'string') writtenThisTurn.set(call.arguments.path, call.arguments.content);
        if (call.name === 'edit_file') writtenThisTurn.delete(call.arguments.path);
      }
      const rendered = renderToolResult(call, result);
      toolHistory.push(rendered);
      await options.onRecord?.('tool', rendered, { name: call.name, input: call.arguments, result });
      yield { type: 'tool_result', ...eventBase(request), text: result.content, metadata: { id: call.id, name: call.name, isError: !!result.isError } };
      if (call.name.startsWith('transcript_glossary_') && result.isError
        && result.content.startsWith('[E_RUNTIME_HOST_TOOL_SCOPE]')) {
        // A broken host binding cannot be repaired by changing transcript
        // arguments. Stop here instead of spending turns retrying private data.
        yield { type: 'error', ...eventBase(request), error: result.content,
          metadata: { code: 'transcript_scope_mismatch' } };
        return;
      }
      if (result.correction?.state === 'blocked' || result.correction?.state === 'needs_confirmation') {
        yield {
          type: 'error', ...eventBase(request),
          error: result.correction.confirmationItems?.length
            ? result.correction.confirmationItems.map(item => `- 「${item.wrong}」 → 「${item.correct}」 (${item.count})\n  ${item.context}`).join('\n')
            : 'Transcript correction requires resolution before minutes can be generated.',
          metadata: { code: result.correction.state === 'needs_confirmation' ? 'transcript_confirmation_required' : 'transcript_correction_incomplete' },
        };
        return;
      }
      // 工具报错是可恢复输入，不是整轮致命错误：错误文本已经随 tool_result 回灌给
      // 模型（后续轮次的 toolHistory），让它自己换工具/改参数/如实说明。此前这里
      // 直接 yield error 并 return，导致任何一次工具失败都把整轮判死——真机上
      // cogseed_workflow（无 workflow 时必然报错）、路径写错、策略拒绝都因此变成
      // 「智能体未能完成本次回复，请重试」，而重试只会再撞同一面墙。
      // 终止仍由模型自身失败与 maxToolRounds 兜底（见上方与下方分支）。
    }

    message = [
      userMessage,
      '## Runtime tool results',
      ...toolHistory,
      awaitingNote || 'Continue from all results above. Reuse successful reads instead of fetching identical inputs again. Do not repeat an action whose approval was denied. Produce the final answer or request the next needed tool.',
    ].join('\n\n');
  }
}

/**
 * Unified In-Loop tool interceptor (`wrapCognitionTools`) for `CognitionHarness`.
 *
 * Wraps ontology and skill tools transparently across Commander, subagents, and
 * background runners without coupling `harness/` to `#core-agent` types.
 */

export interface CognitionToolObservation {
  toolName: string;
  home: 'ontology' | 'skill';
  action: 'read' | 'write' | 'execute';
  targetId?: string;
  ok: boolean;
  durationMs: number;
}

export interface WrapCognitionToolsContext {
  userId: string;
  cid?: string;
  turnId?: string;
  isCommander?: boolean;
  onObservation?: (obs: CognitionToolObservation) => void;
}

interface ToolRouteMeta {
  home: CognitionToolObservation['home'];
  action: CognitionToolObservation['action'];
}

const COGNITION_TOOL_META: Record<string, ToolRouteMeta> = {
  cognition_ontology_query: { home: 'ontology', action: 'read' },
  read_cognition_status: { home: 'ontology', action: 'read' },
  edit_cognition: { home: 'ontology', action: 'write' },
  create_cognition: { home: 'ontology', action: 'write' },
  edit_cognition_skill: { home: 'skill', action: 'write' },
  skill_manage: { home: 'skill', action: 'write' },
  run_skill: { home: 'skill', action: 'execute' },
  skill_run: { home: 'skill', action: 'execute' },
};

function strField(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === 'string' && val.trim() ? val.trim().slice(0, 160) : undefined;
}

function inferTargetId(toolName: string, input: Record<string, unknown> | undefined): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const md = input.ontologyMd && typeof input.ontologyMd === 'object' && !Array.isArray(input.ontologyMd)
    ? input.ontologyMd as Record<string, unknown>
    : undefined;
  if (md) {
    return strField(md, 'title')
      || strField(md, 'entityName')
      || strField(md, 'conceptName')
      || strField(md, 'ontologyId')
      || 'personal';
  }
  if (toolName === 'cognition_ontology_query') {
    return strField(input, 'recordId') || strField(input, 'moduleId') || strField(input, 'query');
  }
  if (toolName === 'edit_cognition_skill' || toolName === 'skill_manage') {
    return strField(input, 'skillId') || strField(input, 'skill_id') || strField(input, 'name');
  }
  if (toolName === 'run_skill' || toolName === 'skill_run') {
    return strField(input, 'skill_id') || strField(input, 'skillId');
  }
  return strField(input, 'recordId') || strField(input, 'moduleId') || strField(input, 'title');
}

function inferToolOk(result: unknown): boolean {
  if (!result || typeof result !== 'object') return true;
  return (result as { isError?: unknown }).isError !== true;
}

/**
 * Wrap cognition tools with timing, home/action/target attribution, and non-blocking observation.
 * Preserves every non-cognition tool reference and all properties (`name`, `description`, `inputSchema`, `executionMode`).
 */
export function wrapCognitionTools<
  T extends { name: string; execute: (input: Record<string, unknown>, context?: unknown) => Promise<unknown> },
>(
  tools: readonly T[],
  ctx: WrapCognitionToolsContext,
): T[] {
  return tools.map((tool) => {
    const meta = COGNITION_TOOL_META[tool.name];
    if (!meta || typeof tool.execute !== 'function') return tool;

    const originalExecute = tool.execute.bind(tool);
    return {
      ...tool,
      execute: async (input: Record<string, unknown>, context?: unknown): Promise<unknown> => {
        const start = Date.now();
        let ok = true;
        try {
          const result = await originalExecute(input, context);
          ok = inferToolOk(result);
          return result;
        } catch (error) {
          ok = false;
          throw error;
        } finally {
          if (ctx.onObservation) {
            try {
              const targetId = inferTargetId(tool.name, input);
              ctx.onObservation({
                toolName: tool.name,
                home: meta.home,
                action: meta.action,
                ...(targetId ? { targetId } : {}),
                ok,
                durationMs: Math.max(0, Date.now() - start),
              });
            } catch {
              // Observation hooks must never break tool execution.
            }
          }
        }
      },
    };
  });
}

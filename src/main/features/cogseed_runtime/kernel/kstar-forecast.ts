/**
 * KSTAR 预测封套：模型通过专用工具提交结构化预测，host 校验后再落行动前快照。
 * 不 eval 字符串、不复用任意工具参数、不把预测正文写进用户可见事件。
 */
import { z } from 'zod';

export const KSTAR_FORECAST_TOOL = 'kstar_forecast';

export interface KstarForecastAction {
  sequence: number;
  action: string;
  expectedTools: string[];
  expectedActors: string[];
  expectedResult: string;
  acceptanceSignals: string[];
}

export interface KstarForecastEnvelope {
  schemaVersion: 1;
  actions: KstarForecastAction[];
}

export type KstarForecastParseResult =
  | { ok: true; envelope: KstarForecastEnvelope }
  | { ok: false; reason: string };

const actionSchema = z.object({
  sequence: z.number().int().min(0).max(100).optional(),
  action: z.string().trim().min(1).max(500),
  expectedTools: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  expectedActors: z.array(z.string().trim().min(1).max(100)).max(10).optional(),
  expectedResult: z.string().trim().min(1).max(2_000),
  acceptanceSignals: z.array(z.string().trim().min(1).max(300)).max(10).optional(),
}).strict();

const envelopeSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  actions: z.array(actionSchema).min(1).max(8),
}).strict();

export function parseKstarForecastEnvelope(input: unknown): KstarForecastParseResult {
  const parsed = envelopeSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path?.length ? issue.path.join('.') : 'envelope';
    return { ok: false, reason: `${path}: ${issue?.message ?? 'invalid forecast'}`.slice(0, 400) };
  }
  return {
    ok: true,
    envelope: {
      schemaVersion: 1,
      actions: parsed.data.actions.map((action, index) => ({
        sequence: action.sequence ?? index,
        action: action.action,
        expectedTools: action.expectedTools ?? [],
        expectedActors: action.expectedActors ?? [],
        expectedResult: action.expectedResult,
        acceptanceSignals: action.acceptanceSignals ?? [],
      })),
    },
  };
}

/** JSON Schema for the runtime tool catalog（与 zod 校验同源字段）。 */
export const KSTAR_FORECAST_PARAMETERS = {
  type: 'object',
  properties: {
    schemaVersion: { type: 'integer', enum: [1] },
    actions: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      items: {
        type: 'object',
        properties: {
          sequence: { type: 'integer', minimum: 0, maximum: 100 },
          action: { type: 'string' },
          expectedTools: { type: 'array', items: { type: 'string' }, maxItems: 20 },
          expectedActors: { type: 'array', items: { type: 'string' }, maxItems: 10 },
          expectedResult: { type: 'string' },
          acceptanceSignals: { type: 'array', items: { type: 'string' }, maxItems: 10 },
        },
        required: ['action', 'expectedResult'],
        additionalProperties: false,
      },
    },
  },
  required: ['actions'],
  additionalProperties: false,
} as const;

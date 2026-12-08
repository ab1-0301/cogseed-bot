import { z } from 'zod';

const identifier = z.string().min(1);
const threadFilter = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('current-space'), spaceId: identifier.nullable() }).strict(),
  z.object({ kind: z.literal('all-readable-spaces') }).strict(),
]);

const sourceIdentity = z.object({
  conversationId: identifier,
  assistantId: identifier,
  spaceId: identifier.nullable(),
  spaceScope: z.enum(['explicit', 'legacy-unscoped']),
  projectId: identifier.optional(),
  sourceId: identifier,
  messageId: identifier.optional(),
  byteOffset: z.number().int().nonnegative().optional(),
});

const item = z.object({
  key: identifier,
  timestamp: z.string().nullable(),
  origin: sourceIdentity,
});
const cursor = z.string().min(1).max(2 * 1024 * 1024);

export const personalBotThreadPageContract = {
  channel: 'personal_bot.thread_page',
  request: z.object({
    assistantId: identifier,
    filter: threadFilter,
    cursor: cursor.optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  result: z.object({
    items: z.array(z.discriminatedUnion('kind', [
      item.extend({ kind: z.literal('message'), message: z.record(z.unknown()) }),
      item.extend({ kind: z.literal('unavailable') }),
    ])),
    nextCursor: cursor.nullable(),
  }),
} as const;

export type PersonalBotThreadPageInput = z.input<typeof personalBotThreadPageContract.request>;
export type PersonalBotThreadPageResult = z.output<typeof personalBotThreadPageContract.result>;

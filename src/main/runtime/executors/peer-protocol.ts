import { z } from 'zod';
const id = z.string().min(1).max(256);
const base = z.object({
  spec_version: z.literal('p3394/1.0'), message_id: id, session_id: id, task_id: id,
  sender: z.object({ agent_id: id }), recipients: z.array(z.object({ agent_id: id })).length(1), idempotency_key: id,
  created_at: z.string().datetime({ offset: true })
});
export const envelope = base.extend({
  kind: z.literal('task'), performative: z.literal('request'), role: z.literal('requester'),
  payload: z.object({ parts: z.array(z.object({ type: z.literal('text'), text: z.string().min(1) })).min(1) }),
  extensions: z.object({ working_dir: z.string().optional(), reply_endpoint: z.string().optional(), reply_token: z.string().optional() }).optional()
});
export const reply = base.extend({
  kind: z.enum(['message', 'event']), performative: z.enum(['inform', 'failure']), role: z.literal('responder'),
  reply_to: id, payload: z.object({
    parts: z.array(z.object({ type: z.string(), text: z.string().optional() })),
    metadata: z.object({ stream_event: z.string().optional(), stream_seq: z.number().int().optional() }).optional()
  })
});
export type PeerTask = z.infer<typeof envelope>;
export type PeerReply = z.infer<typeof reply>;

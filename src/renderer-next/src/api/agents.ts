import { z } from 'zod';
import { invokeContract } from './bridge';

const agent = z.object({
  agent_id: z.string(), name: z.string(),
  icon: z.string().optional(), color: z.string().optional(),
  runtime: z.object({ kind: z.string(), cli: z.string().optional(), model_args: z.string().optional() }).passthrough().optional(),
}).passthrough();
const listContract = {
  channel: 'agents.list',
  result: z.object({ agents: z.array(agent) }).passthrough(),
} as const;

export type AgentSummary = z.output<typeof agent>;

export async function listAgents() {
  return (await invokeContract(listContract, { summary: true })).agents;
}

const createPersonalAssistantContract = {
  channel: 'agents.create_personal_assistant',
  result: z.object({ agent }),
} as const;

export async function createPersonalAssistant(profile: { name: string; description: string; instructions: string }) {
  return (await invokeContract(createPersonalAssistantContract, profile)).agent;
}

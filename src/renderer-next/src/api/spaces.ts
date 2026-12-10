import { z } from 'zod';
import { invokeContract } from './bridge';
import type { WorkspaceCreation } from '../../../shared/workspace-creation-contract';

const spaceSchema = z.object({
  space_id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  space_type: z.string().optional(),
  sustained_outcome: z.string().optional(),
  instructions: z.string().optional(),
  project_dir: z.string().optional(),
  primary_template_id: z.string().optional(),
  template_id: z.string().optional(),
  extra_agents: z.array(z.string()).optional(),
  extra_skills: z.array(z.string()).optional(),
  agent_count: z.number().optional(),
  skill_count: z.number().optional(),
  usable_agents: z.array(z.string()).optional(),
  updated_at: z.string().optional(),
  created_at: z.string().optional(),
}).passthrough();

const spacesListContract = {
  channel: 'spaces.list',
  result: z.object({ spaces: z.array(spaceSchema) }).passthrough(),
} as const;

const spaceGetContract = {
  channel: 'spaces.get',
  result: z.object({
    space: spaceSchema,
    origin: z.object({
      template_id: z.string().optional(),
      template_name: z.string().optional(),
      version: z.string().optional(),
    }).passthrough().optional(),
  }).passthrough(),
} as const;

const conversationSchema = z.object({
  conversation_id: z.string(),
  title: z.string().optional(),
  updated_at: z.string().optional(),
  last_active_at: z.string().optional(),
  created_at: z.string().optional(),
  processing: z.boolean().optional(),
  agent_ids: z.array(z.string()).optional(),
}).passthrough();

const spaceConversationsContract = {
  channel: 'spaces.conversations.list',
  result: z.object({ conversations: z.array(conversationSchema) }).passthrough(),
} as const;

export type SpaceItem = z.output<typeof spaceSchema>;
export type SpaceOrigin = z.output<typeof spaceGetContract.result>['origin'];
export type SpaceConversation = z.output<typeof conversationSchema>;

export async function listSpaces(): Promise<SpaceItem[]> {
  return (await invokeContract(spacesListContract, {})).spaces;
}

export async function getSpace(spaceId: string) {
  return invokeContract(spaceGetContract, { spaceId });
}

export async function listSpaceConversations(spaceId: string) {
  return invokeContract(spaceConversationsContract, { spaceId });
}

export async function createWorkspace(input: WorkspaceCreation) {
  return (await invokeContract({
    channel: 'personal_bot.workspace_create', result: z.object({ space: spaceSchema }),
  }, input)).space;
}

export async function updateWorkspace(spaceId: string, input: Partial<WorkspaceCreation>) {
  return (await invokeContract({
    channel: 'spaces.update', result: z.object({ space: spaceSchema }),
  }, { spaceId, ...input })).space;
}

export async function listWorkspaceTemplates() {
  const template = z.object({
    templateId: z.string(), name: z.string(), nameKey: z.string().optional(),
  });
  return (await invokeContract({
    channel: 'personalOntology.templates.catalog', result: z.object({ templates: z.array(template) }),
  }, {})).templates;
}

export async function listWorkspaceResources() {
  return invokeContract({
    channel: 'spaces.resources.catalog',
    result: z.object({
      agents: z.array(z.object({
        agent_id: z.string(), name: z.string(), enabled: z.boolean().optional(), hub_disabled: z.boolean().optional(),
      })),
      skills: z.array(z.object({ id: z.string(), name: z.string(), enabled: z.boolean().optional() })),
    }),
  }, {});
}

export async function pickWorkspaceDirectory(title: string) {
  const result = await invokeContract({
    channel: 'common.pickDirectory',
    result: z.discriminatedUnion('cancelled', [
      z.object({ cancelled: z.literal(true) }),
      z.object({ cancelled: z.literal(false), path: z.string().min(1) }),
    ]),
  }, { title });
  return result.cancelled ? undefined : result.path;
}

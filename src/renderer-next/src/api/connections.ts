import { z } from 'zod';
import { invokeContract } from './bridge';

const connectorStatus = z.object({
  kind: z.string(),
}).strip();

const connectorTool = z.object({
  name: z.string(),
}).strip();

const connectorSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  origin: z.enum(['catalog', 'custom']).optional(),
  enabled: z.boolean().optional(),
  status: connectorStatus.optional(),
  enabled_subtools: z.array(z.string()).nullable().optional(),
  tools_cache: z.array(connectorTool).optional(),
}).strip();

const connectorsContract = {
  channel: 'connectors.list',
  result: z.object({ instances: z.array(connectorSchema) }).strip(),
} as const;

const skillSecurity = z.object({ status: z.string() }).strip();
const skillSchema = z.object({
  id: z.string(),
  name: z.string(),
  source: z.string(),
  description_zh: z.string().optional(),
  description_en: z.string().optional(),
  enabled: z.boolean(),
  bundled: z.boolean().optional(),
  readOnly: z.boolean().optional(),
  version: z.string().optional(),
  status: z.string().optional(),
  category: z.string().optional(),
  ownerAgent: z.string().optional(),
  cognitionOwned: z.boolean().optional(),
  security: skillSecurity.optional(),
}).strip();

const skillsContract = {
  channel: 'skills.list',
  result: z.object({ skills: z.array(skillSchema) }).strip(),
} as const;

export type Connector = z.output<typeof connectorSchema>;
export type Skill = z.output<typeof skillSchema>;

export async function listConnectors() {
  return (await invokeContract(connectorsContract, {})).instances;
}

export async function listSkills() {
  return (await invokeContract(skillsContract, {})).skills;
}

const connectorToggleContract = {
  channel: 'connectors.set_enabled',
  result: z.object({ ok: z.literal(true), enabled: z.boolean() }).passthrough(),
} as const;

const skillToggleContract = {
  channel: 'skills.setEnabled',
  result: z.object({ ok: z.literal(true), enabled: z.boolean() }).passthrough(),
} as const;

export async function setConnectorEnabled(id: string, enabled: boolean) {
  return invokeContract(connectorToggleContract, { id, enabled });
}

export async function setSkillEnabled(id: string, enabled: boolean) {
  return invokeContract(skillToggleContract, { id, enabled });
}

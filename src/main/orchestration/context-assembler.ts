import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import commander from '../data/commander.json';
import type { Bots } from '../domains/bots';
import type { Connectors } from '../domains/connectors';
import type { Knowledge } from '../domains/knowledge';
import type { Skills } from '../domains/skills';
import type { Spaces } from '../domains/spaces';
import type { HistoryMessage } from '../runtime/context';

type Catalog = { id: string; name: string; description?: string };
type CommanderData = typeof commander & { knowhow: Record<string, string[]>; standards: Record<string, string[]>; workflow: Record<string, string> };
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, 'en');
function persona(prompt: string | undefined, isCommander: boolean, language: string) {
  if (!isCommander) return prompt;
  const data = commander as CommanderData;
  const locale = Object.hasOwn(data.description, language) ? language : 'en';
  return [
    prompt && prompt !== data.workflow.en ? prompt : data.description[locale as keyof typeof data.description],
    (data.knowhow[locale] ?? data.knowhow.en).join('\n'),
    (data.standards[locale] ?? data.standards.en).join('\n'),
    data.workflow[locale] ?? data.workflow.en
  ].join('\n\n');
}

export function withTurnContext(messages: HistoryMessage[], messageId: string, context?: string) {
  if (!context) return messages;
  return messages.map(m => m.role === 'user' && m.messageId === messageId ? { ...m,
    content: typeof m.content === 'string' ? context + '\n\n' + m.content : [{ type: 'text' as const, text: context + '\n\n' }, ...m.content]
  } : m);
}

export class ContextAssembler {
  private readonly staticDocs = new Map<boolean, Promise<string>>();
  constructor(private readonly root: string, private readonly skills: Skills, private readonly bots: Bots,
    private readonly connectors: Pick<Connectors, 'list'>, private readonly knowledge: Knowledge, private readonly spaces: Spaces) {}
  private staticText(commander: boolean) {
    const cached = this.staticDocs.get(commander);
    if (cached) return cached;
    const files = ['chat_shared_rules.md', ...(commander ? ['chat_commander.md', 'chat_shared_task_context_protocol.md',
      'chat_cli_coding_protocol.md'] : ['member_scope.md'])];
    const loading = Promise.all(files.map(file => readFile(join(this.root, 'src/main/prompts', file), 'utf8')))
      .then(parts => parts.join('\n\n')).catch(err => { this.staticDocs.delete(commander); throw err; });
    this.staticDocs.set(commander, loading);
    return loading;
  }
  async build(input: { prompt: string; botId: string; spaceId: string | null; mode: string; workspace: string; locale?: string; commander: boolean }) {
    const bot = this.bots.get(input.botId), space = input.spaceId ? this.spaces.get(input.spaceId) : undefined;
    const [staticText, skills, knowledge] = await Promise.all([this.staticText(input.commander), this.skills.list(), this.knowledge.contextAsync(input.prompt, input.spaceId)]);
    const skillIndex: Catalog[] = skills.filter(s => s.enabled !== false && this.bots.permitsSkill(input.botId, s.id)).sort(byId)
      .map(s => ({ id: s.id, name: s.name, ...(s.description ? { description: s.description } : {}) }));
    const connectors = this.connectors.list().filter(c => c.enabled && c.status.kind === 'connected').sort(byId);
    const metadata = [
      'Runtime metadata',
      JSON.stringify({ os: process.platform, locale: input.locale ?? 'en', mode: input.mode, workspace: input.workspace }),
      'Active space',
      JSON.stringify(space ? { id: input.spaceId, name: space.name, description: space.description } : null),
      'Enabled skills', JSON.stringify(skillIndex),
      ...(input.commander ? ['Delegatable peers', JSON.stringify(this.bots.peers().filter(p => p.agentId !== input.botId)
        .sort((a, b) => a.agentId.localeCompare(b.agentId, 'en')))] : []),
      'Connected connectors', JSON.stringify(connectors.map(c => ({ id: c.id, display_name: c.display_name, status: c.status.kind })))
    ].join('\n');
    const system = [persona(bot.system_prompt, input.commander, input.locale?.slice(0, 2) ?? 'en'), staticText, metadata].filter(Boolean).join('\n\n');
    return { system, ...(knowledge.length && { dynamicContext: '<relevant_knowledge>\n' + JSON.stringify(knowledge) + '\n</relevant_knowledge>' }) };
  }
}

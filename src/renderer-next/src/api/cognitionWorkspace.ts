import { z } from 'zod';
import { invokeContract } from './bridge';

const inbox = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  detail: z.string().optional(),
  at: z.string().optional(),
  actions: z.array(z.string()).optional(),
});
const inboxAction = z.enum(['approve', 'reject', 'ignore']);
const skill = z.object({
  id: z.string(),
  title: z.string(),
  displayTitle: z.string().optional(),
  description: z.string(),
  version: z.string(),
  status: z.string(),
  reference: z.object({ id: z.string() }).optional(),
});
const settings = z.object({
  enabled: z.boolean(),
  nightlyStart: z.string(),
  nightlyEnd: z.string(),
});
const run = z.object({
  runId: z.string(),
  trigger: z.enum(['nightly', 'manual', 'catchup']),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  aborted: z.boolean().optional(),
  interrupted: z.boolean().optional(),
  scanned: z.number(),
  evaluated: z.number(),
  skipped: z.number(),
  failed: z.number(),
});
const runItem = z.object({
  title: z.string(),
  outcome: z.string(),
  reasons: z.array(z.string()),
  at: z.string(),
});
const ok = z.literal(true);
const nightly = z.object({
  ok,
  settings,
  window: z.object({ state: z.string(), nextRunAt: z.string().optional() }),
  runtime: z.object({
    running: z.boolean(),
    stopRequested: z.boolean(),
    total: z.number(),
    done: z.number(),
    phase: z.string().optional(),
    currentTitle: z.string().optional(),
  }),
  recentRuns: z.array(run),
});

export type InboxItem = z.output<typeof inbox>;
export type InboxAction = z.output<typeof inboxAction>;
export type CognitionSkill = z.output<typeof skill>;
export type NightlyStatus = z.output<typeof nightly>;
export type NightlySettings = z.output<typeof settings>;

export function directInboxActions(item: InboxItem): InboxAction[] {
  return (item.actions ?? []).flatMap(value => {
    const action = inboxAction.safeParse(value);
    return action.success ? [action.data] : [];
  });
}

export async function readCognitionInbox() {
  return (await invokeContract({
    channel: 'cognition.inbox.list', result: z.object({ ok, items: z.array(inbox) }),
  }, {})).items;
}

export async function resolveInboxItem(id: string, action: InboxAction) {
  return invokeContract({
    channel: 'cognition.inbox.resolve', result: z.object({ ok, status: z.string(), target: z.string() }),
  }, { id, action });
}

export async function readCognitionSkills() {
  return (await invokeContract({
    channel: 'cognition.twoHomes.read', result: z.object({ ok, result: z.object({ items: z.array(skill) }) }),
  }, { home: 'skill' })).result.items;
}

export function readNightlyStatus() {
  return invokeContract({ channel: 'kstar.nightly.status', result: nightly }, {});
}

export async function readNightlyRun(runId: string) {
  return (await invokeContract({
    channel: 'kstar.nightly.run.read',
    result: z.object({ ok, run: z.object({ runId: z.literal(runId), items: z.array(runItem) }) }),
  }, { runId })).run;
}

export function writeNightlySettings(patch: Partial<NightlySettings>) {
  return invokeContract({
    channel: 'kstar.nightly.settings.update', result: z.object({ ok, settings }),
  }, patch);
}

export function startNightlyRun() {
  return invokeContract({
    channel: 'kstar.nightly.run', result: z.object({ ok, accepted: z.boolean(), reason: z.string().optional() }),
  }, {});
}

export function stopNightlyRun() {
  return invokeContract({
    channel: 'kstar.nightly.stop', result: z.object({ ok, stopping: z.boolean() }),
  }, {});
}

const ontologyRecord = z.object({
  id: z.string(),
  kind: z.enum(['module', 'definition', 'entity', 'assertion', 'rule', 'reference']),
  version: z.number().int().positive(),
  status: z.string(),
  name: z.string().optional(),
  description: z.string().optional(),
  moduleId: z.string().optional(),
  typeId: z.string().optional(),
  subjectId: z.string().optional(),
  definitionId: z.string().optional(),
  requirement: z.string().optional(),
  targetModuleId: z.string().optional(),
  targetRecordId: z.string().optional(),
  targetVersion: z.number().optional(),
  source: z.object({ label: z.string() }),
});

export type OntologyRecord = z.output<typeof ontologyRecord>;

export async function readOntologyRecords() {
  const { ontology } = await invokeContract({
    channel: 'cognition.ontology.snapshot',
    result: z.object({ ontology: z.object({ records: z.record(ontologyRecord) }) }),
  }, {});
  return ontology.records;
}

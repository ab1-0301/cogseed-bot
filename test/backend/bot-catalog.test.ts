import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import commander from '../../src/main/data/commander.json';
import { Bots } from '../../src/main/domains/bots';
import { RoutineScheduler } from '../../src/main/orchestration/routine-scheduler';
import { fixture } from './fixtures';

it('seeds missing bots, retains edits across startup and removes a deleted bot’s schedules', async () => {
  const f = await fixture();
  const routines = new RoutineScheduler(f.db, 'device', () => { throw new Error('Unexpected run'); }, () => undefined);
  const builtin = join(f.root, 'builtin');
  const writeAgent = async (id: string, content: string) => {
    const dir = join(builtin, 'marketplace', 'agents', id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'agent.json'), content);
  };
  try {
    await f.bots.seed(builtin, commander);
    expect(f.bots.get('commander').system_prompt).toBe(commander.workflow.en);
    await writeAgent('invalid', '{');
    await writeAgent('notes', JSON.stringify({ agent_id: 'notes', name: 'Notes', workflow: 'None. None.\nTake notes.' }));
    await writeAgent('retired', JSON.stringify({ agent_id: 'c045605cb916', name: 'Retired', workflow: 'Old workflow' }));
    await f.bots.seed(builtin, commander);
    expect(f.bots.get('notes').system_prompt).toBe('Take notes.');
    expect(f.bots.list().map(bot => bot.agent_id)).not.toContain('c045605cb916');
    f.bots.update('notes', { name: 'My notes', enabled: false, system_prompt: 'My instructions' });
    const rebooted = new Bots(f.db, () => 'en');
    await rebooted.seed(builtin, commander);
    expect(rebooted.get('notes')).toMatchObject({ name: 'My notes', enabled: false, system_prompt: 'My instructions' });
    const custom = rebooted.create({ name: 'Recorder' });
    f.db.prepare("UPDATE bots SET metadata=json_set(metadata,'$.runtime',json(?)) WHERE id=?")
      .run(JSON.stringify({ kind: 'cogseed' }), custom.agent_id);
    expect(rebooted.dispatchable(custom.agent_id).runtime?.kind).toBe('native');
    routines.create({ id: 'notes-job', enabled: false, content: 'Take minutes', personal_bot: { agentId: custom.agent_id },
      schedule: { type: 'daily', hour: 9, minute: 0 } });
    rebooted.remove(custom.agent_id);
    expect(routines.list()).toEqual([]);
  } finally {
    routines.dispose();
    await f.close();
  }
});

import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { skillDigest } from '../../bin/skill-digest.cjs';
import { importLegacy } from '../../src/main/infra/legacy-import';
import { fixture, fixtureVault } from './fixtures';

it('imports intact records across domains, repairs missing FKs on retry, and re-encrypts legacy credentials', async () => {
  const f = await fixture(), vault = await fixtureVault(f.paths.local);
  const put = async (base: string, name: string, value: unknown) => {
    const path = join(base,name); await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const cloud = (file: string, value: unknown) => put(f.paths.cloud,file,value);
  const providers = { profiles: { 'openai:old': { type: 'api_key', provider: 'openai', label: 'Personal', key: 'fixture-api-key' } },
    entries: [{ profileId: 'openai:old', model: 'gpt-5' }] };
  const iv = randomBytes(12), key = pbkdf2Sync('auth.profiles\0test-user\0auth-profiles.json','cogseed/connectors/v1',200_000,32,'sha256');
  const cipher = createCipheriv('aes-256-gcm',key,iv), body = Buffer.concat([cipher.update(JSON.stringify(providers)),cipher.final()]);
  const encrypted = Buffer.concat([Buffer.from('ORKVAULT1'), iv, cipher.getAuthTag(), body]).toString('base64');
  const scope = 'research', cid = 'group-archive', id = 'at_12345678';
  const index = [{ conversation_id: cid, agent_id: 'personal-assistant', space_id: scope },
    { conversation_id: 'later', agent_id: 'personal-assistant', space_id: 'pending' }];
  try {
    await cloud('chats/_index.json', index);
    const msg = { id: 'same', from: 'user', text: 'Review', attachments: ['report.txt'] };
    await cloud('chats/'+cid+'.jsonl', [JSON.stringify(msg), '{malformed', JSON.stringify(msg)].join('\n'));
    await cloud('spaces/s.json', { space_id: scope, name: 'Research' });
    await cloud('config/preferences.json', { ui_language: 'zh-CN', language: 'ja-JP' });
    await cloud('personal_bot/thread-submissions/pin.json', { requestId: 'pin', cid: 'later', fingerprint: 'hash', status: 'pinned' });
    await cloud('auto_tasks/'+id+'/config.json', { id, enabled: true, title: 'Routine', content: 'Review notes',
      schedule: { type: 'daily',hour:9,minute:15 }, personal_bot: { agentId: 'personal-assistant', space_id: scope, missed_run_policy: 'skip' } });
    const scopedFact = { id: 'future-fact',spaceId: 'pending',title: 'Restricted to pending',kind: 'fact',body: 'detail' };
    await cloud('knowledge/items.json', { items: [null, scopedFact] });
    await cloud('cognition/cognition-store.json', { objects: { original: { kind: 'assertion', status: 'active', title: 'Units', statement: 'Metric', spaceId: scope } } });
    await cloud('skills/ref/SKILL.md', '---\nname: Ref\n---\nReference');
    await cloud('config/component-enabled.json',{ skills: { ref: false } });
    const digest = await skillDigest(join(f.paths.skills,'ref'));
    await put(f.paths.local,'skill_trust/ref.json', { digest, trusted: true });
    await cloud('config/connectors.json', { connections: {
      local: { display_name: 'Local files', transport: { kind: 'stdio',command:'node',args:['fixture.cjs'] } },
      hosted: { display_name: 'Hosted', secrets_enc: 'ORKLSEC1:fixture' }
    } });
    await put(f.paths.local, 'config/auth-profiles.json', encrypted);
    await cloud('chat_attachments/'+cid+'/report.txt', 'attachment contents');
    await cloud('chat_artifacts/'+cid+'/old/index.html','<p>Legacy bundle</p>');
    await cloud('chat_attachments/later/deferred.txt', 'pending FK');
    await cloud('chat_artifacts/later/pending/index.html', '<p>Deferred</p>');

    await importLegacy(f.db, f.paths, vault);
    expect(f.settings.language(true)).toBe('zh'); expect(f.settings.language()).toBe('ja');
    expect(f.db.prepare('SELECT bot_id,space_id,missed_policy FROM routines').all()).toEqual([{ bot_id: 'personal-assistant',space_id:scope,missed_policy:'skip' }]);
    expect(f.knowledge.list().map(item => item.id)).toEqual(['original']);
    expect(f.db.prepare('SELECT enabled FROM skills_meta WHERE id=?').get('ref')).toEqual({ enabled: 0 });
    expect(f.db.prepare('SELECT digest FROM skill_trust').get()).toEqual({ digest });
    expect(f.db.prepare('SELECT id FROM connectors').all()).toEqual([{ id:'local' }]);
    const secret = f.db.prepare<{ secret:string }>('SELECT secret FROM model_keys').get()!.secret;
    expect(secret).toMatch(/^ORKLSEC2:/);
    expect(JSON.parse(vault.decrypt(secret))).toEqual({ key: 'fixture-api-key' });
    const connection = f.db.prepare<{ secrets_enc:string }>('SELECT secrets_enc FROM connectors').get()!;
    expect(JSON.parse(vault.decrypt(connection.secrets_enc)).transport.command).toBe('node');
    const [file] = f.attachments.files(cid);
    expect(await readFile(file!.path,'utf8')).toBe('attachment contents');
    expect(f.db.prepare<{ metadata:string }>('SELECT metadata FROM messages WHERE id=?').get('same')!.metadata).toContain(file!.attachmentId);
    expect(await readdir(f.paths.artifacts)).toHaveLength(1);
    expect(f.settings.read('migration.pre-v2.domains')).toMatchObject({ pending: expect.arrayContaining([
      'connector', join('chat_attachments','later'), join('chat_artifacts','later')
    ]) });
    await cloud('spaces/available.json',{ space_id:'pending',name:'Available now' });
    await cloud('chats/'+cid+'.jsonl',JSON.stringify(msg));
    await cloud('knowledge/items.json',{ items: [scopedFact] });
    await cloud('config/connectors.json', { connections: { local:{ display_name:'Changed locally',transport:{ kind:'stdio', command:'node',args:[] } } } });
    await importLegacy(f.db,f.paths,vault); await importLegacy(f.db,f.paths,vault);
    expect(f.settings.read('migration.pre-v2')).toBe(true);
    expect(f.settings.read('migration.pre-v2.domains')).toBe(true);
    expect(f.db.prepare('SELECT conversation_id FROM thread_submissions WHERE request_id=?').get('pin')).toEqual({ conversation_id:'later' });
    expect(f.knowledge.list('pending').map(item=>item.id)).toEqual(['future-fact']);
    expect(await readFile(f.attachments.files('later')[0]!.path, 'utf8')).toBe('pending FK');
    expect(f.db.prepare('SELECT count(*) n FROM artifacts').get()).toEqual({n:2});
    expect(f.db.prepare('SELECT count(*) n FROM attachments').get()).toEqual({n:2});
    for (const table of ['messages','model_keys','connectors','routines'])
      expect(f.db.prepare('SELECT count(*) n FROM '+table).get()).toEqual({n:1});
    expect(f.db.pragma('foreign_key_check')).toEqual([]);
  } finally { vault.dispose(); await f.close(); }
});

it('distinguishes unavailable legacy host ciphertext from failed v2 authentication', async () => {
  const f = await fixture(), vault = await fixtureVault(f.paths.local);
  try {
    expect(() => vault.decrypt('ORKLSEC1:old')).toThrow(expect.objectContaining({ code:'E_SECRET_DECRYPT' }));
    const envelope = vault.encrypt('fixture'), bytes = Buffer.from(envelope.slice(9),'base64');
    bytes[12] = bytes[12]! ^ 1;
    expect(() => vault.decrypt('ORKLSEC2:'+bytes.toString('base64'))).toThrow(expect.objectContaining({ code:'E_SECRET_DECRYPT' }));
  } finally { vault.dispose(); await f.close(); }
});

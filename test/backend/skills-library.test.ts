import { mkdir, readFile, readdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import JSZip from 'jszip';
import { expect, it, vi } from 'vitest';
import { openIndexDb } from '../../src/main/infra/db';
import { indexMigrations } from '../../src/main/infra/schema';
import { Library } from '../../src/main/domains/library';
import { Skills } from '../../src/main/domains/skills';
import { fixture } from './fixtures';

it('publishes concurrent skill file edits and preserves versions, enabled flags and fallback layers', async () => {
  const f = await fixture(), market = join(f.root,'market'), id = 'notes', custom = join(f.paths.skills,id);
  const original = '---\nname: Notes\ndescription: read notes\n---\nUse the file.';
  const skills = new Skills(f.db, f.paths.skills, market);
  try {
    await mkdir(join(market,id), { recursive: true }); await writeFile(join(market,id,'SKILL.md'),original);
    await mkdir(custom); await writeFile(join(custom,'SKILL.md'),'invalid layer');
    expect(await skills.get(id)).toMatchObject({ source: 'marketplace' });
    await skills.setEnabled(id,false); expect((await skills.list())[0]?.enabled).toBe(false);
    await Promise.all([skills.saveFile(id,'scripts/one.js','first'), skills.saveFile(id,'scripts/two.js','second')]);
    expect(await skills.get(id)).toMatchObject({ source: 'custom', enabled: false });
    expect(skills.versions(id)).toHaveLength(2);
    await skills.save({ id, name:'Notes', content: original+'\nUpdated' });
    expect((await skills.get(id)).enabled).toBe(false);
    const bundle = await skills.export(id); await skills.import('copy',bundle);
    expect(await skills.readFile('copy','scripts/two.js')).toEqual({ path: 'scripts/two.js',content: 'second' });
    await expect(skills.import('bad',[{ path: 'SKILL.md', content: 'broken' }])).rejects.toMatchObject({ code: 'E_SKILL_DOCUMENT' });
    expect(await readdir(join(f.paths.cloud,'skill-versions'))).not.toContain('bad');
    await writeFile(join(custom,'binary'),Buffer.from([0,1]));
    await expect(skills.getFiles(id)).rejects.toMatchObject({ code: 'E_SKILL_DOCUMENT' }); await unlink(join(custom,'binary'));
    await expect(skills.readFile(id,'')).rejects.toMatchObject({ code: 'E_PATH_SEGMENT' });
    if (process.platform !== 'win32') {
      await symlink(join(custom,'SKILL.md'),join(custom,'link'));
      await expect(skills.getFiles(id)).rejects.toMatchObject({ code: 'E_SKILL_PATH' });
    }
    await skills.remove(id);
    expect(skills.versions(id)).toEqual([]); expect(await readdir(join(f.paths.cloud,'skill-versions'))).not.toContain(id);
    expect((await skills.list()).find(s => s.id === id)).toMatchObject({ source: 'marketplace',enabled: true });
  } finally { await f.close(); }
});

it.each([1,2])('migrates populated v%i chunks and rebuilds trigram content and update/delete triggers', async version => {
  const f = await fixture(), db = new Database(f.paths.indexDb);
  try {
    db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL) STRICT');
    for (let i=0;i<version;i++) { db.exec(indexMigrations[i]!); db.prepare('INSERT INTO schema_migrations VALUES (?,?)').run(i+1,'2026'); }
    db.exec("INSERT INTO kb_files(id,path,digest,size) VALUES(1,'note','hash',99); INSERT INTO kb_chunks(file_id,seq,text) VALUES(1,0,'公司年度报告')");
    db.close();
    const migrated = openIndexDb(f.paths.indexDb);
    try {
      const match = (s: string) => migrated.prepare('SELECT rowid FROM kb_chunks_fts WHERE kb_chunks_fts MATCH ?').all(s);
      expect(match('年度报')).toHaveLength(1);
      migrated.exec("UPDATE kb_chunks SET text='成本增长率'"); expect(match('年度报')).toHaveLength(0); expect(match('增长率')).toHaveLength(1);
      migrated.exec('DELETE FROM kb_chunks'); expect(match('增长率')).toHaveLength(0);
    } finally { migrated.close(); }
  } finally { if (db.open) db.close(); await f.close(); }
});

it('restricts nearest-neighbor candidates before k and reads cached document pages across chunk boundaries', async () => {
  const f = await fixture(), db = openIndexDb(f.paths.indexDb), changes = vi.fn();
  const embed = { available: async () => true, dispose: () => undefined, vectors: async (texts: string[]) => texts.map(t =>
    Array.from({ length: 512 }, (_,i) => i === 0 && t.includes('distant') ? 10 : 0)) };
  const library = new Library(db,f.paths.contexts,embed,changes);
  try {
    const root = f.paths.contexts, project = join(root,'projects','target');
    await mkdir(project,{ recursive: true }); await mkdir(join(project,'notes')); await mkdir(join(project,'notes-old'));
    await writeFile(join(project,'notes','hit.txt'),'distant file 成本');
    await writeFile(join(project,'notes-old','other.txt'),'distant costs');
    for (let i=0;i<14;i++) await writeFile(join(root,'global-'+i+'.txt'),'near');
    const original = '原文0123456789'.repeat(240);
    const zip = new JSZip();
    zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>'+original+'</w:t></w:r></w:p></w:body></w:document>');
    await writeFile(join(root,'report.docx'),await zip.generateAsync({ type: 'nodebuffer' }));
    await writeFile(join(root,'empty.txt'),''); await writeFile(join(root,'opaque.bin'),Buffer.from([0,1,2]));
    const hits = await library.search('unrelated-vector',1,{ scope: 'project', projectId: 'target', path: 'notes/' });
    expect(hits.map(h => h.path)).toEqual(['projects/target/notes/hit.txt']);
    expect((await library.search('成本',1,{ projectId: 'target',path: 'notes' }))[0]?.path).toBe(hits[0]?.path);
    await expect(library.search('costs',1,{ scope: 'contexts', projectId: 'target' })).rejects.toMatchObject({ code: 'E_LIBRARY_SCOPE' });
    await unlink(join(root,'report.docx'));
    expect(await library.read('report.docx',995,1110)).toMatchObject({ text: original.slice(995,2105) });
    expect(await library.read('empty.txt')).toMatchObject({ text: '', total: 0 });
    await expect(library.read('opaque.bin')).rejects.toMatchObject({ code: 'E_BINARY_FILE' });
    expect(changes).toHaveBeenCalledTimes(1);
    expect(await readFile(join(project,'notes','hit.txt'),'utf8')).toContain('成本');
  } finally { await library.dispose(); db.close(); await f.close(); }
});

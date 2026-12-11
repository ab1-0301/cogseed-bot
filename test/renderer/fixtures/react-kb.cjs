const { openBotModule } = require('./bot-workbench-nav.cjs');
// Isolated React candidate KB personal-library page. Real contexts/kb owner;
// only the filesystem and vector snapshots are local synthetic data.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const root = path.resolve(__dirname, '../../..');
const candidate = path.resolve(process.argv[2]);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-react-kb-'));
process.env.COGSEED_WORKSPACE_ROOT = path.join(temporary, 'data');
process.env.NODE_ENV = 'test';
app.setPath('userData', path.join(temporary, 'electron'));
require('tsx/cjs');
require('tsx/esm/api').register();
const load = file => require(path.join(root, 'src/main', file));
const uid = 'react-kb-fixture';
const sharedScopes = [];
const tables = Object.fromEntries(['zh', 'en'].map(lang => [lang,
  JSON.parse(fs.readFileSync(path.join(root, `src/renderer/locales/${lang}.json`), 'utf8'))]));
const calls = { tree: 0, status: 0, open: [], streams: 0, canceled: 0, forbidden: [] };
let treeFailOnce = true;
let statusFailOnce = true;
const d2Calls = { mkdir: [], rename: [], delete: [], imports: 0, folders: 0, overrides: 0 };
let importFileSequence = 0;
async function importFixtureFile(target, file) {
  const source = path.join(temporary, 'picked-library', String(++importFileSequence), path.basename(file.name));
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, file.content || file.name);
  return load('features/contexts.ts').importContextFileFromPath(target, source);
}
const importQueue = [];
const folderQueue = [];
let importFailure = false;
let importCancel = false;
let window;
let kbStreamSender = null;
let kbStreamRequest = null;
let kbStreamListener = null;
let holdPreview = false;
let releasePreview;
let importedSpacePath;
let holdSpacePreview;
let releaseSpacePreview;
async function seed() {
  const paths = load('paths.ts');
  const contexts = load('features/contexts.ts');
  const dir = paths.userContextsDir(uid);
  fs.mkdirSync(path.join(dir, 'notes'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'empty'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'notes', 'alpha.md'), '# Alpha\n\nSynthetic personal library source.\n');
  fs.writeFileSync(path.join(dir, 'notes', 'same.md'), '# Same name\n\nSecond synthetic file.\n');
  fs.writeFileSync(path.join(dir, 'beta.txt'), 'Beta synthetic file.\n');
  for (const label of ['A', 'B']) {
    const result = await load('features/spaces.ts').createSpace(uid, { name: `Space ${label} with a long knowledge library title for the narrow workspace window` });
    if (!result.ok) throw new Error('Cannot create the isolated space');
    const spaceId = result.space.space_id;
    sharedScopes.push(spaceId);
    const library = paths.spaceFilesDir(uid, spaceId);
    fs.mkdirSync(path.join(library, 'notes'), { recursive: true });
    fs.writeFileSync(path.join(library, 'notes', 'alpha.md'), `# Shared source ${spaceId}\n`);
  }
  const kb = load('features/kb_vector.ts');
  const now = Date.now();
  const chunk = (title, content) => ({ title, content, embedding: Array(512).fill(0) });
  await kb.upsertFile(uid, { relPath: 'notes/alpha.md', kind: 'text', bytes: 44, mtime: now, sha1: 'a'.repeat(40), chunks: [chunk('Alpha', 'Synthetic personal library source.')] });
  await kb.setFileStatus(uid, 'notes/alpha.md', 'ready', { kind: 'text', bytes: 44, mtime: now, sha1: 'a'.repeat(40) });
  await kb.upsertFile(uid, { relPath: 'notes/same.md', kind: 'text', bytes: 36, mtime: now, sha1: 'b'.repeat(40), chunks: [chunk('Same', 'Second synthetic file.')] });
  await kb.setFileStatus(uid, 'notes/same.md', 'processing', { kind: 'text', bytes: 36, mtime: now, sha1: 'b'.repeat(40) });
  await kb.setFileStatus(uid, 'beta.txt', 'failed', { kind: 'text', bytes: 22, mtime: now, sha1: 'c'.repeat(40), error: 'synthetic index failure' });
  return contexts;
}
ipcMain.handle('cogseed.env', () => ({ ok: true, platform: process.platform, isDev: true }));
ipcMain.handle('cogseed.ping', () => ({ ok: true }));
ipcMain.on('cogseed:bootI18n', event => { event.returnValue = { ok: true, lang: 'zh', tables }; });
ipcMain.on('cogseed.streamStart', (event, request) => {
  calls.streams += 1;
  const owner = load('features/users.ts').getActiveUserId();
  kbStreamSender = event.sender;
  kbStreamRequest = request;
  const channel = `stream:${request.requestId}`;
  if (request.channel === 'kbqa.askStream') {
    event.sender.send(channel, { type: 'delta', text: 'Fixture grounded draft' });
    event.sender.send(channel, { type: 'done' });
    return;
  }
  const spaceId = request.payload?.spaceId;
  const listener = payload => {
    if (payload?.userId !== owner || (spaceId && payload.spaceId !== spaceId)) return;
    if (!event.sender.isDestroyed()) event.sender.send(channel, { type: 'event', event: payload });
  };
  const emitter = spaceId ? load('features/project_library_indexer.ts').spaceLibraryEvents : load('features/kb_indexer.ts').kbEvents;
  emitter.on('status', listener);
  kbStreamListener = () => emitter.off('status', listener);
});
ipcMain.on('cogseed.streamCancel', () => {
  calls.canceled += 1;
  kbStreamListener?.();
  kbStreamListener = null;
});
ipcMain.handle('cogseed.invoke', async (event, { channel, payload }) => {
  if (event.sender !== window?.webContents) throw new Error('unexpected sender');
  if (channel === 'personal_bot.list_bots') return { ok: true, bots: [{ agent_id: 'fixture-assistant', name: 'Fixture assistant', description: '', enabled: true }], hidden_agent_ids: [] };
  if (channel === 'spaces.list') return { ok: true, spaces: await load('features/spaces.ts').listSpaces(uid) };
  if (channel === 'spaces.files.mkdir') {
    return load('features/project_files.ts').createSpaceDir(uid, payload.spaceId, payload.path);
  }
  if (channel === 'spaces.files.rename') {
    return load('features/project_files.ts').renameSpaceFile(uid, payload.spaceId, payload.oldName, payload.name);
  }
  if (channel === 'spaces.files.delete') {
    const assertCurrent = load('model/core-agent/session-store.ts').captureSessionAccountGuard(uid);
    return load('features/project_files.ts').deleteSpaceEntry(uid, payload.spaceId, payload.name, { recycle: true, assertCurrent });
  }
  if (channel === 'spaces.files.pickAndUpload') {
    const source = path.join(temporary, 'alpha.md');
    fs.writeFileSync(source, '# Imported into space');
    const targetName = payload.targetDir + '/alpha.md';
    const result = await load('features/project_files.ts').importSpaceFileFromPath(uid, payload.spaceId, targetName, source);
    if (result.ok) importedSpacePath = result.info.relPath;
    return { ok: true, files: [{ name: 'alpha.md', targetName, ...result }] };
  }
  if (channel === 'spaces.files.tree') {
    return { ok: true, tree: await load('features/project_files.ts').listSpaceFileTree(uid, payload.spaceId) };
  }
  if (channel === 'spaces.files.status') {
    const indexer = load('features/project_library_indexer.ts');
    return { ok: true, summary: indexer.statusSummary(uid, payload.spaceId),
      files: indexer.listFiles(uid, payload.spaceId).map(row => ({ ...row, path: row.rel_path })) };
  }
  if (channel === 'contexts.tree') {
    calls.tree += 1;
    if (treeFailOnce) { treeFailOnce = false; return { ok: false, error: 'synthetic tree read failure' }; }
    const tree = await load('features/contexts.ts').listContextsTree();
    return { ok: true, tree };
  }
  if (channel === 'kb.status') {
    calls.status += 1;
    if (statusFailOnce) { statusFailOnce = false; return { ok: false, error: 'synthetic status read failure' }; }
    const owner = load('features/users.ts').getActiveUserId();
    const summary = load('features/kb_vector.ts').statusSummary(owner);
    const files = load('features/kb_vector.ts').listFiles(owner).map(row => ({
      path: row.rel_path, kind: row.kind, status: row.status, chunks: row.chunks,
      bytes: row.bytes, mtime: row.mtime, error: row.error || undefined,
    }));
    return { ok: true, summary, files };
  }
  if (channel === 'kb.openFile') {
    calls.open.push(payload);
    if (payload.spaceId) {
      const content = await load('features/project_files.ts').readSpaceTextFile(uid, payload.spaceId, payload.path);
      if (holdSpacePreview === payload.spaceId) await new Promise(resolve => { releaseSpacePreview = resolve; });
      return { ...content, kind: 'markdown', path: payload.path, spaceId: payload.spaceId };
    }
    const result = load('features/contexts.ts').readContextFile(String(payload?.path || ''));
    if (holdPreview && payload?.path === 'notes/alpha.md') await new Promise(resolve => { releasePreview = resolve; });
    if (!result || result.ok === false) return { ok: false, error: (result && result.error) || 'file not found' };
    return { ok: true, kind: /\.md$/i.test(String(payload.path)) ? 'markdown' : 'text', name: path.basename(payload.path), path: payload.path, content: result.content };
  }
  if (channel === 'contexts.read') return load('features/contexts.ts').readContextFile(payload.path);
  if (channel === 'contexts.write') return load('features/contexts.ts').writeContextFileForUser(uid, payload.path, payload.content, { createOnly: payload.createOnly === true });
  if (channel === 'contexts.update') return load('features/contexts.ts').updateContextFileForUser(uid, payload.path, payload.content);
  if (channel === 'library.transfer') return load('features/library_transfer.ts').transferLibraryEntries(uid, payload);
  if (channel === 'contexts.mkdir') {
    d2Calls.mkdir.push(payload?.path);
    const created = await load('features/contexts.ts').createContextDir(String(payload?.path || ''));
    return { ok: true, ...created };
  }
  if (channel === 'contexts.rename') {
    d2Calls.rename.push(payload);
    return { ok: true, ...(await load('features/contexts.ts').renameContextEntry(String(payload?.src || ''), String(payload?.dst || ''))) };
  }
  if (channel === 'contexts.delete') {
    d2Calls.delete.push(payload?.path);
    return { ok: true, ...(await load('features/contexts.ts').deleteContextTargetForUser(uid, String(payload?.path || ''))) };
  }
  if (channel === 'contexts.importDuplicateAnyway') {
    d2Calls.overrides += 1;
    return load('features/contexts.ts').importContextFileAsDuplicate(payload.token);
  }
  if (channel === 'contexts.pickAndUpload') {
    d2Calls.imports += 1;
    const targetDir = String(payload?.targetDir || '');
    if (importCancel) { importCancel = false; return { files: [] }; }
    if (importFailure) return { ok: false, error: 'synthetic import failure' };
    const files = [];
    for (const file of importQueue.splice(0)) {
      const target = targetDir ? `${targetDir}/${file.name}` : file.name;
      const result = await importFixtureFile(target, file);
      files.push({ name: file.name, target, ...result });
    }
    return { files };
  }
  if (channel === 'contexts.pickAndUploadDir') {
    d2Calls.folders += 1;
    const targetDir = String(payload?.targetDir || '');
    if (importCancel) { importCancel = false; return { canceled: true, files: [] }; }
    if (importFailure) return { ok: false, error: 'synthetic folder import failure' };
    const files = [];
    for (const file of folderQueue.splice(0)) {
      const target = [targetDir, 'selected-library', file.name].filter(Boolean).join('/');
      const result = await importFixtureFile(target, file);
      files.push(result.ok ? { ok: true, name: file.name, target: result.path } : { ok: false, name: file.name, target, error: result.error, reason: 'upload_failed' });
    }
    return { files, imported: files.filter(file => file.ok).length, scanned: files.length };
  }
  if (channel === 'config.getUiLanguage') return { ok: true, uiLanguage: 'zh' };
  if (channel === 'prefs.getOnboarding') return { ok: true, completed: true };
  if (channel === 'log.record') return { ok: true };
  if (channel === 'kb.events') return { ok: false, error: 'stream required' };
  return { ok: false, error: `unsupported isolated channel: ${channel}` };
});
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
  load('features/users.ts').activateUser(uid);
  await seed();
  window = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: {
    sandbox: true, contextIsolation: true, backgroundThrottling: false, preload: path.join(root, 'src/main/preload.js'),
  } });
  const run = code => window.webContents.executeJavaScript(code, true);
  const waitFor = async (label, condition, timeout = 7000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`${label} did not settle`);
  };
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = selector => run(`${query(selector)}.click()`);
  const setInput = async (selector, value) => run(`(() => {
    const input = ${query(selector)};
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const report = { failed: [], passes: [], calls };
  const pass = (label, condition) => { if (condition) report.passes.push(label); else report.failed.push({ label }); };
  const capture = async (width, height) => {
    const target = process.env.COGSEED_KB_EVIDENCE_DIR;
    if (!target) return;
    fs.mkdirSync(target, { recursive: true });
    window.setContentSize(width, height);
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const page = await window.webContents.capturePage();
    if (page.isEmpty()) throw new Error('KB screenshot is empty');
    fs.writeFileSync(path.join(target, `kb-macos-${width}x${height}.png`), page.toPNG());
  };
  try {
    await window.loadFile(candidate);
    await waitFor('rail', () => run(`Boolean(${query('#bot-account-menu-trigger')})`));
    await openBotModule(run, 'kb');
    await waitFor('kb page', () => run(`Boolean(${query('[data-kb]')})`));
    await waitFor('tree failure is independent', () => run(`Boolean(${query('[data-kb-tree-status="error"]')})`));
    pass('tree failure has a retry', await run(`Boolean(${query('[data-kb-retry]')})`));
    await click('[data-kb-retry]');
    await waitFor('status failure is independent', () => run(`Boolean(${query('[data-kb-status="error"]')})`));
    pass('status failure has a retry', await run(`Boolean(${query('[data-kb-status-retry]')})`));
    await click('[data-kb-status-retry]');
    await waitFor('kb tree', () => run(`Boolean(${query('[data-kb-tree]')})`));
    await click('[data-kb-dir-path="notes"]');
    await waitFor('kb file rows', () => run(`Boolean(${query('[data-kb-file-path="notes/alpha.md"]')})`));
    pass('rail opens the real personal KB tree', true);
    pass('breadcrumb and current directory are visible', await run(`Boolean(${query('[data-kb-breadcrumb]')}) && ${query('[data-kb-dir-path]')} !== null`));
    pass('ready and processing statuses are real', await run(`${query('[data-kb-file-status="notes/alpha.md"]')}?.textContent.includes('已索引') && ${query('[data-kb-file-status="notes/same.md"]')}?.textContent.includes('索引中')`));
    await click('[data-kb-root]');
    pass('failed index status is distinct', await run(`${query('[data-kb-file-status="beta.txt"]')}?.textContent.includes('失败')`));
    await click('[data-kb-dir-path="notes"]');
    await waitFor('notes directory', () => run(`Boolean(${query('[data-kb-file-path="notes/alpha.md"]')})`));
    await click('[data-kb-file-path="notes/alpha.md"]');
    await waitFor('source viewer', () => run(`Boolean(${query('[data-kb-viewer-content]')})`));
    pass('opens only through kb.openFile asText', await run(`Boolean(${query('[data-kb-viewer-content]')})`) && calls.open.at(-1).asText === true);
    pass('source content is the real file text', await run(`${query('[data-kb-viewer-content]')}?.textContent.includes('Synthetic personal library source')`));
    await click('[data-kb-viewer-close]');

    holdPreview = true;
    await click('[data-kb-file-path="notes/alpha.md"]');
    await waitFor('first file response held', () => Boolean(releasePreview));
    await click('[data-kb-file-path="notes/same.md"]');
    await waitFor('second source visible', () => run(`${query('[data-kb-viewer-content]')}?.textContent.includes('Second synthetic file')`));
    releasePreview();
    await capture(1280, 800);
    await capture(760, 720);
    pass('late preview does not overwrite the selected file', await run(`${query('[data-kb-viewer-content]')}?.textContent.includes('Second synthetic file')`));
    holdPreview = false;
    await click('[data-kb-viewer-close]');
    window.setContentSize(1280, 800);

    // Original tree readback after a file is added/removed on disk.
    const contextsPath = load('paths.ts').userContextsDir(uid);
    fs.writeFileSync(path.join(contextsPath, 'notes', 'added.md'), '# Added\n\nSynthetic added file.\n');
    load('features/kb_indexer.ts').kbEvents.emit('status', { userId: uid, relPath: 'notes/added.md', status: 'pending' });
    await waitFor('added file after refresh', () => run(`Boolean(${query('[data-kb-file-path="notes/added.md"]')})`));
    fs.rmSync(path.join(contextsPath, 'notes', 'added.md'));
    const beforeRemove = calls.tree;
    load('features/kb_indexer.ts').kbEvents.emit('status', { userId: uid, relPath: 'notes/added.md', status: 'deleted' });
    await waitFor('removed file after refresh', () => run(`!${query('[data-kb-file-path="notes/added.md"]')}`));
    pass('tree refresh reads additions and removals from the original directory', calls.tree > beforeRemove);

    for (const width of [760, 520]) {
      window.setContentSize(width, 720);
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      pass(`KB toolbar controls fit and can receive focus at ${width}px`, await run(`(() => {
        const main = document.querySelector('main.workspace');
        const bounds = main.getBoundingClientRect();
        const controls = ['scope', 'mkdir', 'import-files', 'import-folder', 'refresh']
          .map(name => document.querySelector('[data-kb-' + name + ']'));
        const title = document.querySelector('[data-kb] h1');
        return title.scrollWidth <= title.clientWidth + 1 && main.scrollWidth <= main.clientWidth + 1 && controls.every(control => {
          const rect = control.getBoundingClientRect();
          control.focus();
          return rect.width && rect.left >= bounds.left && rect.right <= bounds.right && document.activeElement === control;
        });
      })()`));
    }
    window.setContentSize(760, 720);
    await waitFor('narrow KB back', () => run(`${query('[data-kb-back]')}?.getClientRects().length > 0`));
    pass('narrow KB layout exposes the directory back path', true);
    await click('[data-kb-back]');
    await waitFor('narrow KB root', () => run(`document.querySelector('.kb-current-head h3')?.dataset.kbDirPath === undefined`));
    window.setContentSize(1280, 800);
    await click('[data-kb-dir-path="notes"]');
    await waitFor('wide KB restored to notes', () => run(`Boolean(${query('[data-kb-file-path="notes/alpha.md"]')})`));

    // Live event updates only the matching existing path; no row is invented.
    if (kbStreamSender && kbStreamRequest?.channel === 'kb.events') {
      await new Promise(resolve => setTimeout(resolve, 200));
      load('features/kb_indexer.ts').kbEvents.emit('status', { userId: uid, relPath: 'notes/alpha.md', status: 'processing', chunks: 0 });
      await waitFor('matching live status', () => run(`${query('[data-kb-file-status="notes/alpha.md"]')}?.textContent.includes('索引中')`));
      pass('live event updates the matching indexed path', true);
      load('features/kb_indexer.ts').kbEvents.emit('status', { userId: uid, relPath: 'not/in/tree.md', status: 'ready', chunks: 1 });
      await new Promise(resolve => setTimeout(resolve, 100));
      pass('live event does not invent a row outside the current tree', await run(`!${query('[data-kb-file-path="not/in/tree.md"]')}`));
    } else {
      pass('kb.events stream opened', false);
    }
    await click('[data-kb-dir-path="notes"]');
    await waitFor('notes before D2', () => run(`Boolean(${query('[data-kb-file-path="notes/alpha.md"]')})`));
    await click('[data-kb-mkdir]');
    await waitFor('new folder dialog', () => run(`Boolean(${query('[data-kb-action-input]')})`));
    const actionInput = '[data-kb-action-input]';
    await setInput(actionInput, 'newdir');
    await run(`(() => { const button = ${query('[data-kb-action-confirm]')}; button.click(); button.click(); })()`);
    await waitFor('new folder read back', () => run(`Boolean(${query('[data-kb-dir-path="notes/newdir"]')})`));
    pass('new folder is written once and read back', d2Calls.mkdir.length === 1 && fs.existsSync(path.join(load('paths.ts').userContextsDir(uid), 'notes', 'newdir')));
    await click('[data-kb-dir-path="notes"]');
    await waitFor('notes after mkdir', () => run(`Boolean(${query('[data-kb-rename="notes/newdir"]')})`));
    await click('[data-kb-rename="notes/newdir"]');
    await waitFor('rename dialog', () => run(`Boolean(${query('[data-kb-action-input]')})`));
    await setInput(actionInput, 'renamed');
    await click('[data-kb-action-confirm]');
    await waitFor('renamed folder read back', () => run(`Boolean(${query('[data-kb-dir-path="notes/renamed"]')})`));
    pass('rename is read back from the directory tree', d2Calls.rename.length === 1);
    await click('[data-kb-dir-path="notes"]');
    await waitFor('notes parent after rename', () => run(`Boolean(${query('[data-kb-delete="notes/renamed"]')})`));
    const deletesBeforeCancel = d2Calls.delete.length;
    await run(`${query('[data-kb-delete="notes/renamed"]')}.focus()`);
    await click('[data-kb-delete="notes/renamed"]');
    await waitFor('delete confirmation', () => run(`Boolean(${query('[data-kb-action-dialog="delete"]')})`));
    pass('delete confirmation focuses cancel', await run(`document.activeElement === ${query('[data-kb-action-cancel]')}`));
    await click('[data-kb-action-cancel]');
    await waitFor('delete canceled', () => run(`!${query('[data-kb-action-dialog="delete"]')}`));
    pass('delete cancel performs zero write', d2Calls.delete.length === deletesBeforeCancel);
    await waitFor('delete cancel restores focus', () => run(`document.activeElement?.dataset?.kbDelete === 'notes/renamed'`));
    await click('[data-kb-delete="notes/renamed"]');
    await waitFor('delete confirmation again', () => run(`Boolean(${query('[data-kb-action-confirm]')})`));
    await click('[data-kb-action-confirm]');
    await waitFor('deleted folder leaves tree', () => run(`!${query('[data-kb-dir-path="notes/renamed"]')}`));
    pass('confirmed delete is read back from the tree', d2Calls.delete.length === deletesBeforeCancel + 1);

    importCancel = true;
    await click('[data-kb-import-files]');
    await waitFor('canceled import settles', () => run(`${query('[data-kb-import-files]')}?.disabled === false`));
    pass('picker cancellation performs no upload and leaves no error', d2Calls.imports === 1
      && await run(`!${query('[data-kb-action-status="error"]')}`));
    importQueue.push({ name: 'imported.md', content: '# Imported\n\nSynthetic imported file.\n' });
    await click('[data-kb-import-files]');
    await waitFor('imported file read back', () => run(`Boolean(${query('[data-kb-file-path="notes/imported.md"]')})`));
    pass('file import uses the original context writer and reads back', d2Calls.imports === 2);
    importFailure = true;
    await click('[data-kb-import-files]');
    await waitFor('import failure is visible', () => run(`Boolean(${query('[data-kb-action-status="error"]')})`));
    importFailure = false;
    pass('import failure keeps the current directory', await run(`Boolean(${query('[data-kb-breadcrumb]')})`));
    folderQueue.push({ name: 'folder-a.md', content: '# Folder A\n' }, { name: 'folder-b.md', content: '# Folder B\n' });
    await click('[data-kb-import-folder]');
    await waitFor('folder import read back', () => run(`Boolean(${query('[data-kb-dir-path="notes/selected-library"]')})`));
    await click('[data-kb-dir-path="notes/selected-library"]');
    await waitFor('both imported files keep their containing directory', () => run(`Boolean(${query('[data-kb-file-path="notes/selected-library/folder-a.md"]')}) && Boolean(${query('[data-kb-file-path="notes/selected-library/folder-b.md"]')})`));
    pass('folder import writes and reads back both files', d2Calls.folders === 1);
    await click('[data-kb-crumb="notes"]');
    await click('[data-kb-rename="notes/imported.md"]');
    await waitFor('duplicate rename dialog', () => run(`Boolean(${query('[data-kb-action-input]')})`));
    await setInput(actionInput, 'same.md');
    await click('[data-kb-action-confirm]');
    await waitFor('duplicate rename error', () => run(`Boolean(${query('[data-kb-action-error]')})`));
    pass('duplicate name keeps the original entry and reports the error', await run(`Boolean(${query('[data-kb-file-path="notes/imported.md"]')})`));
    await click('[data-kb-action-cancel]');
    await waitFor('duplicate dialog closed', () => run(`!${query('[data-kb-action-dialog]')}`));

    const duplicate = { name: 'imported.md', content: '# Imported\n\nSynthetic imported file.\n' };
    importQueue.push(duplicate);
    await click('[data-kb-import-files]');
    await waitFor('duplicates listed with the original path', () => run(`${query('[data-kb-duplicate-list]')}?.textContent.includes('notes/imported.md')`));
    await click('[data-kb-duplicate-cancel]');
    pass('canceling duplicate import issues no override', d2Calls.overrides === 0);
    importQueue.push(duplicate);
    await click('[data-kb-import-files]');
    await waitFor('duplicate confirmation', () => run(`Boolean(${query('[data-kb-duplicate-confirm]')})`));
    await run(`(() => { const button = ${query('[data-kb-duplicate-confirm]')}; button.click(); button.click(); })()`);
    await waitFor('duplicate copy read back', () => run(`Boolean(${query('[data-kb-file-path="notes/imported-2.md"]')}) && !${query('[data-kb-duplicate-list]')}`));
    const contextsRoot = load('paths.ts').userContextsDir(uid);
    pass('one explicit override creates a new file and preserves the original', d2Calls.overrides === 1
      && fs.readFileSync(path.join(contextsRoot, 'notes/imported.md'), 'utf8') === duplicate.content
      && fs.readFileSync(path.join(contextsRoot, 'notes/imported-2.md'), 'utf8') === duplicate.content);

    const selectLibrary = id => run(`(() => {
      const select = ${query('[data-kb-scope]')};
      select.value = ${JSON.stringify(id)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    const openSharedSource = async id => {
      await waitFor('space picker has an original space', () => run(`Boolean(${query(`[data-kb-scope] option[value="${id}"]`)})`));
      await selectLibrary(id);
      await waitFor('space file tree', () => run(`Boolean(${query(`[data-kb-space="${id}"] [data-kb-dir-path="notes"]`)})`));
      await click('[data-kb-dir-path="notes"]');
      await waitFor('space source file', () => run(`Boolean(${query('[data-kb-file-path="notes/alpha.md"]')})`));
      await click('[data-kb-file-path="notes/alpha.md"]');
    };
    holdSpacePreview = sharedScopes[0];
    await openSharedSource(sharedScopes[0]);
    await waitFor('first space preview pending', () => typeof releaseSpacePreview === 'function');
    await openSharedSource(sharedScopes[1]);
    await waitFor('second space content', () => run(`document.body.textContent.includes('Shared source ${sharedScopes[1]}')`));
    releaseSpacePreview();
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    pass('the same relative name resolves in the current space only', await run(`document.body.textContent.includes('Shared source ${sharedScopes[1]}')
      && !document.body.textContent.includes('Shared source ${sharedScopes[0]}')`));
    await click('[data-kb-import-files]');
    await waitFor('space import claimed the actual unique name', () => importedSpacePath && run(`Boolean(${query(`[data-kb-file-path="${importedSpacePath}"]`)}) && Boolean(${query('[data-kb-action-status="success"]')})`));
    const spaceFiles = load('features/project_files.ts');
    const copied = await spaceFiles.readSpaceTextFile(uid, sharedScopes[1], importedSpacePath);
    const elsewhere = await spaceFiles.readSpaceTextFile(uid, sharedScopes[0], importedSpacePath);
    const original = await spaceFiles.readSpaceTextFile(uid, sharedScopes[1], 'notes/alpha.md');
    pass('space import preserves existing bytes and writes only in the selected space',
      copied.ok && copied.content === '# Imported into space' && !elsewhere.ok && original.content.includes(sharedScopes[1]));
    await click(`[data-kb-rename="${importedSpacePath}"]`);
    await setInput(actionInput, 'renamed.md');
    await click('[data-kb-action-confirm]');
    await waitFor('nested space rename', () => run(`Boolean(${query('[data-kb-file-path="notes/renamed.md"]')})`));
    await click('[data-kb-delete="notes/renamed.md"]');
    await click('[data-kb-action-confirm]');
    await waitFor('space delete readback', () => run(`!${query('[data-kb-file-path="notes/renamed.md"]')} && Boolean(${query('[data-kb-action-status="success"]')})`));
    await click('[data-kb-mkdir]');
    await setInput(actionInput, 'space-new');
    await click('[data-kb-action-confirm]');
    await waitFor('space mkdir readback', () => run(`Boolean(${query('[data-kb-dir-path="notes/space-new"]')})`));
    pass('space create, rename and delete use native filesystem writers', true);

    const notesRoot = load('paths.ts').userContextsDir(uid);
    fs.writeFileSync(path.join(notesRoot, 'notes', 'legacy-rich.md'), '<p><strong>Legacy formatting</strong></p><script type="application/json">null</script>');
    await click('[data-kb-tab="notes"]');
    await waitFor('legacy note listed', () => run(`Boolean(${query('[data-kb-note="notes/legacy-rich.md"]')})`));
    await click('[data-kb-note="notes/legacy-rich.md"]');
    await waitFor('existing rich note opened', () => run(`${query('[data-kb-note-editor] strong')}?.textContent === 'Legacy formatting'`));
    pass('legacy note formatting survives with scripts removed', await run(`!${query('[data-kb-note-editor] script')}`));

    await click('[data-kb-note-create]');
    await setInput('[data-kb-note-title]', 'Fixture note');
    await click('[data-kb-note-confirm]');
    await waitFor('created note read back', () => run(`${query('[data-kb-note-editor]')}?.textContent.includes('Fixture note')`));
    await run(`(() => {
      const editor = ${query('[data-kb-note-editor]')};
      const paragraph = document.createElement('p');
      paragraph.textContent = 'Fixture edited note body';
      editor.append(paragraph);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('[data-kb-tab="library"]');
    await waitFor('library tab restored', () => run(`Boolean(${query('[data-kb-scope]')})`));
    await click('[data-kb-tab="notes"]');
    pass('tab switching preserves the selected note and unsaved edit', await run(
      `${query('[data-kb-note-editor]')}?.textContent.includes('Fixture edited note body')`));
    await openBotModule(run, 'contacts');
    await waitFor('contacts replaces the notebook', () => run(`Boolean(${query('[data-bot-module="contacts"]')})`));
    await openBotModule(run, 'kb');
    await waitFor('return to the notebook preserves the unsaved edit', () => run(
      `${query('[data-kb-note-editor]')}?.getClientRects().length > 0 && ${query('[data-kb-note-editor]')}?.textContent.includes('Fixture edited note body')`));
    await click('[data-kb-note-ai]');
    await waitFor('same editor receives a grounded draft', () => run(
      `${query('[data-kb-note-editor]')}?.textContent.includes('Fixture grounded draft')`));
    await waitFor('draft stream closed', () => run(`!${query('[data-kb-note-save]')}.disabled`));
    await click('[data-kb-note-save]');
    const savedPath = path.join(notesRoot, 'notes', 'Fixture note.md');
    await waitFor('note edit persisted', () => fs.readFileSync(savedPath, 'utf8').includes('Fixture edited note body'));
    await waitFor('save completed', () => run(`!${query('[data-kb-note-create]')}.disabled`));
    await click('[data-kb-note-create]');
    await setInput('[data-kb-note-title]', 'Fixture note');
    await click('[data-kb-note-confirm]');
    await waitFor('same name is rejected in the dialog', () => run(
      `Boolean(${query('[data-contacts-dialog] [role="alert"]')})`));
    pass('the duplicate name leaves existing notes intact', fs.readFileSync(savedPath, 'utf8').includes('Fixture grounded draft'));
    await click('[data-kb-note-cancel]');
    await click('[data-kb-note-archive]');
    await waitFor('archive targets read', () => run(`Boolean(${query('[data-kb-note-destination]')})`));
    await run(`(() => {
      const destination = ${query('[data-kb-note-destination]')};
      destination.value = 'personal:empty';
      destination.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await click('[data-kb-note-confirm]');
    await waitFor('note archive read back', () => run(`!${query('[data-kb-note="notes/Fixture note.md"]')}`));
    pass('archiving moves the saved rich note to the selected library', !fs.existsSync(savedPath)
      && fs.readFileSync(path.join(notesRoot, 'empty', 'Fixture note.md'), 'utf8').includes('Fixture edited note body'));
    await click('[data-kb-note="notes/legacy-rich.md"]');
    await waitFor('delete target opened', () => run(`Boolean(${query('[data-kb-note-editor] strong')})`));
    await click('[data-kb-note-delete]');
    await click('[data-kb-note-confirm]');
    await waitFor('deleted note removed from list', () => run(`!${query('[data-kb-note="notes/legacy-rich.md"]')}`));
    pass('deleting a note uses the library delete owner', !fs.existsSync(path.join(notesRoot, 'notes', 'legacy-rich.md')));
    await click('[data-kb-tab="library"]');
    await waitFor('file view restored', () => run(`Boolean(${query('[data-kb-scope]')})`));

    const streamCountBeforeLeave = calls.streams;
    await openBotModule(run, 'contacts');
    await waitFor('file browser unmounted and knowledge base is hidden', () => run(
      `!${query('[data-kb-space]')} && !${query('[data-kb]')}?.getClientRects().length`));
    pass('leaving KB cancels the original event stream', calls.canceled > 0 && calls.streams >= streamCountBeforeLeave);

    // Re-enter and switch account; the old stream must not be reused.
    await openBotModule(run, 'kb');
    await waitFor('kb reentered', () => run(`Boolean(${query('[data-kb]')})`));
    load('features/users.ts').activateUser('react-kb-other');
    window.webContents.send('hub-account:login-result', { result: 'success' });
    await waitFor('account reset', () => run(`!${query('[data-kb]')}`));
    pass('account switch clears the KB view before stale events', true);
    window.destroy();
    console.log(JSON.stringify(report));
    process.exit(report.failed.length ? 1 : 0);
  } catch (error) {
    report.failed.push({ label: 'fixture exception', detail: String(error?.stack || error) });
    console.log(JSON.stringify(report));
    window?.destroy();
    process.exit(1);
  }
}).catch(error => { console.error(error); process.exit(1); });

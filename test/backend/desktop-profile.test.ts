import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { desktopProfile } from '../../src/main/app/profile';

it('uses the installed manifest to isolate source and packaged-dev storage and preserves explicit probe roots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cogseed-profile-')), manifest = join(root, 'package.json');
  try {
    await writeFile(manifest, JSON.stringify({ cogseedSourceRuntimeVariant: 'cognition' }));
    const env = { LOCALAPPDATA: root };
    const source = await desktopProfile(root, false, root, env, ['--cogseed-runtime-variant=cognition']);
    const container = join(root, '.cogseed', 'runtime-variants', 'cognition');
    expect(source).toMatchObject({ data: join(container, 'data'), userData: join(container, 'electron-user-data'), ownsProtocol: false });
    await expect(desktopProfile(root, false, root, env, ['--cogseed-runtime-variant=cogseed'])).rejects.toMatchObject({ code: 'E_PROFILE' });
    await writeFile(manifest, JSON.stringify({ cogseedBuildChannel: 'packaged-dev' }));
    expect((await desktopProfile(root, true, root, { ...env, COGSEED_RUNTIME_VARIANT: 'cognition' }, [])).data).toBe(join(root, '.cogseed-dev', 'data'));
    await writeFile(manifest, JSON.stringify({ cogseedBuildChannel: 'release' }));
    expect(await desktopProfile(root, true, root, env, [])).toMatchObject({ data: join(root,'.cogseed','data'), ownsProtocol: true });
    const probe = join(root, 'probe', 'data');
    expect((await desktopProfile(root, true, root, { COGSEED_WORKSPACE_ROOT: probe }, [])).data).toBe(probe);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.runIf(process.platform === 'darwin')('boots the compiled desktop with its variant database, Electron profile and IPC preload', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'cogseed-desktop-'))), appRoot = join(home, 'checkout');
  try {
    await mkdir(join(appRoot, 'dist/renderer'), { recursive: true });
    for (const name of ['src', 'resources', 'node_modules']) await symlink(resolve(name), join(appRoot, name), 'dir');
    await writeFile(join(appRoot, 'package.json'), JSON.stringify({ name: 'boot-probe', version: '1.0.0', main: 'host.cjs', cogseedSourceRuntimeVariant: 'cognition' }));
    await copyFile(resolve('test/backend/fixtures/desktop-host.cjs'), join(appRoot, 'host.cjs'));
    await writeFile(join(appRoot, 'dist/renderer/index.html'), '<!doctype html><title>Desktop profile fixture</title>');
    const run = promisify(execFile);
    await run('node', [resolve('scripts/build-main.mjs')], { cwd: appRoot });
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(env)) if (key.startsWith('COGSEED_') || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
    const base = join(home, 'probe');
    env.COGSEED_WORKSPACE_ROOT = join(base, 'data');
    await run(createRequire(import.meta.url)('electron'), [appRoot, '--cogseed-runtime-variant=cognition'], { env, timeout: 20_000 });
    expect(JSON.parse(await readFile(join(appRoot, 'observed.json'), 'utf8'))).toMatchObject({
      name: 'CogSeed [Cognition]', profile: join(base, 'electron-user-data'), data: join(base, 'data'),
      proof: [{ ok: true, pong: true }, { user_id: 'local' }],
    });
    expect((await stat(join(base, 'data/local/cloud/state.db'))).size).toBeGreaterThan(0);
  } finally { await rm(home, { recursive: true, force: true }); }
}, 30_000);

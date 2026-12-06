import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import identity from '../../resources/identity.json';
import { AppError, hasErrno } from '../infra/errors';

const manifest = z.object({ cogseedBuildChannel: z.string().optional(), cogseedSourceRuntimeVariant: z.string().optional() });
const labels: Readonly<Record<string, string>> = { main: 'Main', cogseed: '', cognition: 'Cognition', expense: 'Expense', messaging: 'Messaging', optimization: 'Optimization' };

export async function desktopProfile(appRoot: string, packaged: boolean, home = homedir(), env = process.env, argv = process.argv) {
  const meta = manifest.parse(JSON.parse(await readFile(join(appRoot, 'package.json'), 'utf8')));
  const devPackage = packaged && meta.cogseedBuildChannel === 'packaged-dev';
  const variant = packaged ? 'main' : meta.cogseedSourceRuntimeVariant;
  if (!variant || !Object.hasOwn(labels, variant)) throw new AppError('E_PROFILE', 'Unknown source runtime variant');
  const requested = argv.filter(value => value.startsWith('--cogseed-runtime-variant=')).map(value => value.slice(value.indexOf('=') + 1));
  if (!packaged && [...requested, env.COGSEED_RUNTIME_VARIANT, env.COGSEED_SOURCE_RUNTIME_VARIANT].some(id => id && id !== variant))
    throw new AppError('E_PROFILE', 'Runtime variant differs from the application manifest');
  let base = join(home, devPackage ? identity.devDataRootName : identity.dataRootName);
  if (process.platform === 'win32' && !devPackage && !env.COGSEED_WORKSPACE_ROOT) {
    const pin = join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), identity.appName, 'install-pin.json');
    const raw = await readFile(pin, 'utf8').catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; });
    if (raw) {
      const { container } = z.object({ container: z.string().refine(isAbsolute) }).parse(JSON.parse(raw));
      base = container;
    }
  }
  const data = resolve(env.COGSEED_WORKSPACE_ROOT ?? join(base, ...(variant === 'main' ? [] : ['runtime-variants', variant]), 'data'));
  return { data, userData: !packaged || devPackage ? join(dirname(data), 'electron-user-data') : undefined,
    name: devPackage ? identity.appName + ' Dev' : !packaged && labels[variant] ? identity.appName + ' [' + labels[variant] + ']' : identity.appName,
    ownsProtocol: packaged ? !devPackage : variant === 'cogseed' };
}

import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import identity from '../../resources/identity.json';
import { AppError } from './errors';

const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu;

export function safePathSegment(segment: string): string {
  if (!segment || /[. ]$|[<>:"/\\|?*\p{Cc}]/u.test(segment) || reserved.test(segment)) {
    throw new AppError('E_PATH_SEGMENT', 'Invalid file name');
  }
  return segment;
}

export function safeId(id: string): string {
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(id)) throw new AppError('E_ID', 'Invalid identifier');
  return safePathSegment(id);
}

export function dataRoot(): string {
  return resolve(process.env.COGSEED_WORKSPACE_ROOT ?? join(homedir(), identity.dataRootName, 'data'));
}

export function userPaths(uid: string, root = dataRoot()) {
  const safeUid = safePathSegment(uid);
  const home = join(root, safeUid);
  const cloud = join(home, 'cloud');
  const local = join(home, 'local');
  return {
    cloud, local, stateDb: join(cloud, 'state.db'), indexDb: join(local, 'index.db'),
    toolOutputs: join(local, 'tool-outputs'),
    attachments: join(cloud, 'attachments'), artifacts: join(cloud, 'artifacts'),
    contexts: join(cloud, 'contexts'), skills: join(cloud, 'skills'),
    workspace: join(dirname(root), 'workspace', safeUid),
  };
}

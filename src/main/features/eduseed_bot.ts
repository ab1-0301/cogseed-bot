import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import {
  EDUSEED_PACKAGE, eduSeedRead, eduSeedReadResult, eduSeedRole, eduSeedWrite, eduSeedWriteResult,
  type EduSeedRead, type EduSeedStatus, type EduSeedWrite,
} from '../../shared/eduseed-bot-contract';
import { captureSessionAccountGuard } from '../model/core-agent/session-store';
import { readPackagesRegistry } from './packages';
import { getPluginAuthStatus } from './plugin_oauth_flow';
import { invokePluginRuntime, readPluginRuntimeConfig } from './plugin_ui';

const PREVIEW_LIFETIME_MS = 5 * 60 * 1000;
const MAX_PENDING_WRITES = 64;
type Action = EduSeedRead['action'] | EduSeedWrite['action'];

function eduSeedError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code: `E_EDUSEED_${code}` });
}

function readCourseContext(userId: string) {
  const pkg = readPackagesRegistry(userId).packages.find(item => item.name === EDUSEED_PACKAGE);
  const { course_id: courseId } = readPluginRuntimeConfig(userId, EDUSEED_PACKAGE);
  const auth = getPluginAuthStatus(userId, EDUSEED_PACKAGE);
  const role = eduSeedRole.safeParse(auth.role);
  const status: EduSeedStatus = {
    installed: Boolean(pkg), enabled: Boolean(pkg && pkg.enabled !== false), hubSignedIn: auth.hubSignedIn,
    state: auth.state,
    role: auth.authorized && auth.method === 'oauth' && role.success ? role.data : null,
    ...(auth.authorized && auth.method === 'oauth' && auth.personId ? { identity: auth.personId } : {}),
    ...(courseId ? { courseId } : {}),
    platformUrl: auth.serverUrl,
  };
  return { status, personId: auth.personId };
}

export function readEduSeedBot(userId: string): EduSeedStatus {
  return readCourseContext(userId).status;
}

function admitAction(userId: string, action: Action) {
  const { status, personId } = readCourseContext(userId);
  if (!status.enabled) throw eduSeedError('PLUGIN_UNAVAILABLE', 'EduSeed is missing or disabled.');
  const role = status.role;
  if (!status.hubSignedIn || !role || !personId) throw eduSeedError('AUTH_REQUIRED', 'Connect your EduSeed account first.');
  const teacherAction = ['get-dashboard', 'publish-challenge', 'submit-review'].includes(action);
  const studentAction = ['list-my-submissions', 'get-evaluation', 'submit-project'].includes(action);
  if ((teacherAction && role !== 'teacher') || (studentAction && role !== 'student'))
    throw eduSeedError('ROLE_DENIED', 'This action is unavailable for the current course role.');
  return { role, personId, serverUrl: status.platformUrl, courseId: status.courseId };
}

type Admission = ReturnType<typeof admitAction>;
type Confirmation = { userId: string; authorized: Admission; action: EduSeedWrite; until: number; account: () => void };
const confirmations = new Map<string, Confirmation>();

export function prepareEduSeedWrite(userId: string, input: unknown) {
  const account = captureSessionAccountGuard(userId);
  account();
  const action = eduSeedWrite.parse(input);
  const authorized = admitAction(userId, action.action);
  const now = Date.now();
  for (const [id, item] of confirmations) if (item.until <= now) confirmations.delete(id);
  if (confirmations.size >= MAX_PENDING_WRITES)
    throw eduSeedError('CONFIRMATION_BUSY', 'Too many pending course operations.');
  const token = randomUUID();
  confirmations.set(token, { userId, action, authorized, until: now + PREVIEW_LIFETIME_MS, account });
  const { action: name, ...parameters } = action;
  return { token, action: name, input: parameters };
}

async function invokeCourseAction(userId: string, action: EduSeedRead | EduSeedWrite, authorized: Admission, account: () => void) {
  const { action: command, ...args } = action;
  const check = () => {
    account();
    if (!isDeepStrictEqual(admitAction(userId, command), authorized))
      throw eduSeedError('AUTH_CHANGED', 'The course account or its authorization changed.');
  };
  check();
  const skill = authorized.role === 'teacher' ? 'eduseed-teacher-publish' : 'eduseed-student-submit';
  const writeArgs = action.action === 'submit-review'
    ? { evaluatorType: 'teacher', submissionId: action.submissionId, submissionRecordId: action.submissionRecordId,
        action: action.decision, score: action.score, feedback: action.feedback }
    : args;
  const reply = await invokePluginRuntime(userId, EDUSEED_PACKAGE, 'runtime', { skill, command, args: writeArgs }, {
    assertAuthority(method, role, personId, serverUrl) {
      check();
      if (method !== 'oauth' || role !== authorized.role || personId !== authorized.personId || serverUrl !== authorized.serverUrl)
        throw eduSeedError('AUTH_CHANGED', 'The course account or its authorization changed.');
    },
  });
  check();
  const value = reply.result;
  const result = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  if (!reply.ok || result?.ok !== true) {
    const detail = result?.error as { message?: unknown } | undefined;
    throw eduSeedError('PLATFORM_FAILED', String(detail?.message || reply.error || 'EduSeed did not complete the action.').slice(0, 400));
  }
  return result;
}

export async function runEduSeedBot(userId: string, input: unknown) {
  const action = eduSeedRead.parse(input);
  const account = captureSessionAccountGuard(userId);
  const authorized = admitAction(userId, action.action);
  const reply = await invokeCourseAction(userId, action, authorized, account);
  const result = { ...reply, action: action.action };
  if (action.action === 'get-evaluation' && reply.evaluation === undefined)
    Object.assign(result, { evaluation: Array.isArray(reply.evaluations) ? reply.evaluations[0] ?? null : null });
  if (Array.isArray(reply.challenges)) Object.assign(result, { challenges: reply.challenges.slice(0, 250) });
  if (Array.isArray(reply.submissions)) Object.assign(result, { submissions: reply.submissions.slice(0, 250) });
  return eduSeedReadResult.parse(result);
}

export async function confirmEduSeedWrite(userId: string, token: string) {
  const item = confirmations.get(token);
  if (!item || item.userId !== userId) throw eduSeedError('CONFIRMATION_REQUIRED', 'Prepare the operation again.');
  confirmations.delete(token);
  if (item.until <= Date.now()) throw eduSeedError('CONFIRMATION_REQUIRED', 'The confirmation expired.');
  const reply = await invokeCourseAction(userId, item.action, item.authorized, item.account);
  return eduSeedWriteResult.parse({
    ...reply, action: item.action.action,
    ...(typeof reply.submission_id === 'string' && !reply.submissionId ? { submissionId: reply.submission_id } : {}),
    ...(typeof reply.challenge_id === 'string' && !reply.challengeId ? { challengeId: reply.challenge_id } : {}),
    ...(typeof reply.task_id === 'string' && !reply.taskId ? { taskId: reply.task_id } : {}),
  });
}

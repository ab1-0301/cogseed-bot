import type { UserContext } from '../app/container';
import { ok, type Routes } from './types';
export function approvalRoutes({ approvals, settings, policy, spaces, threads }: UserContext) {
  return {
    'permissions.getLocalExec': () => ({ mode: settings.localExecMode }), 'permissions.setLocalExecMode': ({ mode }) => {
      settings.set('localExecMode', mode);
      return { mode };
    },
    'permissions.rules.list': ({ scope, scopeId }) => ({ rules: policy.list(scope, scopeId) }),
    'permissions.rules.upsert': async rule => {
      if (rule.scopeId && rule.scope === 'space') spaces.get(rule.scopeId);
      if (rule.scopeId && rule.scope === 'session') threads.get(rule.scopeId);
      return { rule: await policy.upsert(rule) };
    },
    'permissions.rules.delete': ({ id }) => {
      policy.remove(id);
      return ok;
    },
    'bash.permission_response': p => {
      approvals.respond(p.request_id, 'bash', p.decision ?? (p.allow ? p.always ? 'allow_always' : 'allow_once' : 'deny'));
      return ok;
    },
    'bridge.permission_response': p => {
      approvals.respond(p.request_id, 'bridge', p.allow ? (p.always ? 'allow_always' : 'allow_once') : 'deny');
      return ok;
    },
    'actionApproval.respond': p => {
      approvals.respond(p.request_id, 'action', p.decision ?? (p.approved ? 'allow_once' : 'deny'), p.content);
      return ok;
    },
    'delete_file.respond': p => {
      approvals.respond(p.confirm_id, 'delete_file', p.granted ? 'allow_once' : 'deny');
      return ok;
    }
  } satisfies Partial<Routes>;
}

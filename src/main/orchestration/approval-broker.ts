import { randomUUID } from 'node:crypto';
import type { ElicitRequestFormParams, ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type { JsonSchemaType } from '@modelcontextprotocol/sdk/validation';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { abortable, type Push } from '../infra/events';
import { AppError } from '../infra/errors';
import type { Approval, ApprovalScope, Effect } from '../infra/permissions';
import type { PermissionPolicy } from './permission-policy';

export type Decision = 'allow_once' | 'allow_always' | 'deny';
type Reply = { decision: Decision; content?: ElicitResult['content'] };
type Prompt = (show: () => void) => Promise<Reply>;
interface Pending { run?: string | undefined; kind: Approval['kind']; respond: (reply: Reply) => void; cancel: () => void }
type RequestOptions = { unattended?: boolean; fallback?: Exclude<Effect, 'deny'>; onPrompt?: (waiting: boolean) => void };

export class ApprovalBroker {
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly policy: PermissionPolicy, private readonly push: Push, private readonly notify: (scope: ApprovalScope, id: string) => void,
    private readonly desktopNotice?: (title: string, body: string) => void, private readonly interactive: () => boolean = () => true) { }

  private async interaction<T>(kind: Approval['kind'], run: string | undefined, signal: AbortSignal,
    work: (id: string, prompt: Prompt, lifetime: AbortSignal) => Promise<T>) {
    const id = randomUUID(), cancelled = new AbortController(), lifetime = AbortSignal.any([signal, cancelled.signal]);
    lifetime.throwIfAborted();
    let respond!: (reply: Reply) => void;
    const reply = new Promise<Reply>(resolve => { respond = resolve; });
    let shown = false;
    const timer = setTimeout(() => cancelled.abort(new AppError('E_APPROVAL_TIMEOUT', 'Approval request timed out', true)), 300_000).unref();
    this.pending.set(id, { run, kind, respond, cancel: () => cancelled.abort(new AppError('E_ABORT', 'Approval cancelled')) });
    try {
      return await abortable(work(id, show => {
        lifetime.throwIfAborted();
        shown = true;
        show();
        return abortable(reply, lifetime);
      }, lifetime), lifetime);
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
      if (shown) this.push('bash:permission-closed', { request_id: id });
    }
  }

  request(scope: ApprovalScope, request: Approval, signal: AbortSignal, opts: RequestOptions = {}): Promise<'approved' | 'policy'> {
    return this.interaction(request.kind, scope.runId, signal, async (id, prompt, lifetime) => {
      const policy = await this.policy.evaluate(scope, request, opts.fallback);
      lifetime.throwIfAborted();
      if (policy.effect === 'deny') throw new AppError('E_POLICY_DENIED', policy.reason!, false, { ruleId: policy.ruleId });
      if (policy.effect === 'allow' && !request.interactive) return 'policy';
      if ((opts.unattended || request.interactive) && !this.interactive()) throw new AppError('E_APPROVAL_UNATTENDED', 'Approval requires an interactive window');
      const base = { request_id: id, cid: scope.cid, agent_id: scope.botId, agent_name: scope.botName };
      try {
        const { decision } = await prompt(() => {
          opts.onPrompt?.(true);
          this.notify(scope, id);
          this.desktopNotice?.('Approval required', request.kind === 'bash' ? request.command : request.kind === 'bridge' ?
            request.connector_name ?? request.connector_id : request.kind === 'action' ? request.title : request.path);
          switch (request.kind) {
            case 'bash': this.push('bash:permission', { ...base, command: request.command, cwd: request.cwd, reason: request.reason,
              ...(request.interactive && { persistable: false }) }); break;
            case 'bridge': this.push('bridge:permission', { ...base, connector_id: request.connector_id, tool_name: request.tool_name, connector_name: request.connector_name, arguments: request.arguments }); break;
            case 'action': this.push('action-approval:request', { ...base, title: request.title, summary: request.summary,
              persistable: !!request.target && !request.interactive }); break;
            case 'delete_file': this.push('delete_file.confirm_required', { confirm_id: id, cid: scope.cid, path: request.path, reason: request.reason }); break;
          }
        });
        if (decision === 'deny') throw new AppError('E_APPROVAL_DENIED', 'Permission denied');
        if (decision === 'allow_always' && !request.interactive) await this.policy.grant(scope, request);
        return 'approved';
      } finally { opts.onPrompt?.(false); }
    });
  }

  async elicit(connector: string, params: ElicitRequestFormParams, signal: AbortSignal): Promise<ElicitResult> {
    if (!this.interactive()) return { action: 'decline' };
    try {
      return await this.interaction('action', undefined, signal, async (id, prompt) => {
        const { decision, content = {} } = await prompt(() => this.push('action-approval:request', {
          request_id: id, agent_name: connector, title: params.message, requestedSchema: params.requestedSchema
        }));
        if (decision === 'deny') return { action: 'decline' };
        const validate = new AjvJsonSchemaValidator().getValidator({ ...params.requestedSchema, additionalProperties: false } as JsonSchemaType);
        return validate(content).valid ? { action: 'accept', content } : { action: 'cancel' };
      });
    } catch { return { action: 'cancel' }; }
  }

  respond(id: string, kind: Approval['kind'], decision: Decision, content?: ElicitResult['content']) {
    const item = this.pending.get(id);
    if (!item || item.kind !== kind) throw new AppError('E_APPROVAL_GONE', 'Approval request is no longer active');
    item.respond({ decision, content });
  }
  cancel(runId: string) { for (const item of this.pending.values()) if (item.run === runId) item.cancel(); }
  dispose() { for (const item of this.pending.values()) item.cancel(); }
}

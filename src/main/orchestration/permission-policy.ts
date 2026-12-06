import { randomUUID } from 'node:crypto';
import { isAbsolute, matchesGlob, normalize, parse, sep } from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { permissionRule, permissionRuleFields, permissionScope } from '../../shared/ipc-models';
import { AppError } from '../infra/errors';
import type { Approval, ApprovalScope, Effect } from '../infra/permissions';
import { nowIso } from '../infra/records';
import { assessBashRisk, canonicalTarget, pathKey } from '../infra/sandbox';

type Rule = z.output<typeof permissionRule>;
type RuleInput = z.input<typeof permissionRuleFields> & { id?: string | undefined };
type Scope = z.output<typeof permissionScope>;
const columns = 'id,scope,scope_id scopeId,tool,pattern,effect,priority,created_at createdAt';
const precedence = "effect='deny' DESC,CASE scope WHEN 'session' THEN 2 WHEN 'space' THEN 1 ELSE 0 END DESC,priority DESC,rowid DESC";
type Target = { tool: Rule['tool']; value: string; prefixPattern?: string };

async function canonicalPath(path: string, pattern = false) {
  if (path === '*' && pattern) return path;
  const parts = normalize(path).split(sep);
  const wildcard = pattern ? parts.findIndex(part => /[*?[{(]/.test(part)) : -1;
  const base = wildcard < 0 ? normalize(path) : parts.slice(0, wildcard).join(sep) + sep;
  const resolved = (await canonicalTarget(normalize(base))).split(sep).join('/');
  const suffix = wildcard < 0 ? '' : '/' + parts.slice(wildcard).join('/');
  if (!suffix && normalize(path) === parse(path).root) return pathKey(resolved);
  return pathKey(resolved.replace(/\/$/, '') + suffix + (!suffix && /[\\/]$/.test(path) ? '/' : ''));
}
function target(request: Approval): Target | undefined {
  switch (request.kind) {
    case 'bash': return { tool: 'bash', value: request.command.trim() };
    case 'bridge': return { tool: 'bridge', value: request.connector_id + ':' + request.tool_name, prefixPattern: request.connector_id + ':*' };
    case 'delete_file': return { tool: 'delete_file', value: request.path };
    case 'action': {
      const t = request.target;
      if (t?.kind === 'file') return { tool: 'file', value: t.path };
      if (t?.kind === 'skill') return { tool: 'skill', value: t.skillId + ':' + t.script, prefixPattern: t.skillId + ':*' };
    }
  }
}

// A backslash quotes either a literal asterisk or a backslash in a command rule.
function bashMatch(pattern: string, command: string, exactOnly: boolean) {
  const parts = [''];
  for (const item of pattern.matchAll(/\\([*\\])|(\*)|([^*\\]+|\\)/g)) {
    if (item[2]) parts.push('');
    else parts[parts.length - 1] += item[1] ?? item[3]!;
  }
  if (parts.length === 1) return parts[0] === command;
  if (exactOnly || !command.startsWith(parts[0]!) || !command.endsWith(parts.at(-1)!)) return false;
  let next = parts[0]!.length;
  for (const part of parts.slice(1, -1)) {
    const i = command.indexOf(part, next);
    if (i < 0) return false;
    next = i + part.length;
  }
  return next <= command.length - parts.at(-1)!.length;
}
function matches(rule: Rule, item: Target, exactBash: boolean) {
  const { value } = item, { pattern } = rule;
  if (item.tool === 'bash') return bashMatch(pattern, value, exactBash && rule.effect === 'allow');
  if (item.tool === 'bridge' || item.tool === 'skill') return value === pattern || pattern === '*' || pattern === item.prefixPattern;
  return pattern === '*' || value === pattern || (pattern.endsWith('/**') && value.startsWith(pattern.slice(0, -2))) || (pattern.endsWith('/') && value.startsWith(pattern)) || matchesGlob(value, pattern);
}
export class PermissionPolicy {
  constructor(private readonly db: Database) {}
  list(scope?: Scope, scopeId?: string | null) {
    return permissionRule.array().parse(this.db.prepare(`SELECT ${columns} FROM permission_rules
      WHERE (? IS NULL OR scope=?) AND (? OR scope_id IS ?) ORDER BY ${precedence}`)
      .all(scope ?? null, scope ?? null, Number(scopeId === undefined), scopeId ?? null));
  }
  async upsert(input: RuleInput): Promise<Rule> {
    const { id = randomUUID(), scope, scopeId = null, tool, pattern, effect, priority = 0 } = input;
    if ((scope === 'global') !== (scopeId == null)) throw new AppError('E_POLICY_SCOPE', 'Space and session rules require a scope ID');
    const file = tool === 'file' || tool === 'delete_file';
    if (file && pattern !== '*' && !isAbsolute(pattern)) throw new AppError('E_POLICY_PATTERN', 'File rules require an absolute path or wildcard');
    const value = file && pattern !== '*' ? await canonicalPath(pattern, true) : pattern.trim();
    if (!value || value.includes('\0')) throw new AppError('E_POLICY_PATTERN', 'Invalid permission pattern');
    const row = this.db.prepare(`INSERT INTO permission_rules VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET scope=excluded.scope,scope_id=excluded.scope_id,tool=excluded.tool,pattern=excluded.pattern,
      effect=excluded.effect,priority=excluded.priority RETURNING ${columns}`).get(id, scope, scopeId ?? null, tool, value, effect, priority, nowIso());
    return permissionRule.parse(row);
  }
  remove(id: string) { this.db.prepare('DELETE FROM permission_rules WHERE id=?').run(id); }
  async evaluate(scope: Pick<ApprovalScope, 'cid' | 'spaceId'>, request: Approval, fallback: Effect = 'ask'): Promise<{ effect: Effect; ruleId?: string; reason?: string }> {
    const item = target(request);
    if (!item) return { effect: fallback };
    const file = item.tool === 'delete_file' || item.tool === 'file';
    if (file) item.value = await canonicalPath(item.value);
    const rules = permissionRule.array().parse(this.db.prepare(`SELECT ${columns} FROM permission_rules
      WHERE (tool=? OR (?='delete_file' AND tool='file' AND effect='deny')) AND
      (scope='global' OR (scope='space' AND scope_id=?) OR (scope='session' AND scope_id=?))
      ORDER BY tool=? DESC,${precedence}`).all(item.tool, item.tool, scope.spaceId ?? null, scope.cid, item.tool));
    const exactBash = request.kind === 'bash' && assessBashRisk(request.command).risky;
    let rule: Rule | undefined;
    for (const row of rules) {
      // Older rules may contain lexical aliases from before canonical paths were persisted.
      const pattern = file ? await canonicalPath(row.pattern, true) : row.pattern;
      if (matches({ ...row, pattern }, item, exactBash)) { rule = row; break; }
    }
    if (!rule) return { effect: (exactBash || item.tool === 'delete_file') && fallback !== 'deny' ? 'ask' : fallback };
    return { effect: rule.effect, ruleId: rule.id, ...(rule.effect === 'deny' && { reason: 'Operation denied by the configured permission rule' }) };
  }
  async grant(scope: ApprovalScope, request: Approval) {
    const item = target(request);
    if (!item || item.tool === 'delete_file') return;
    if (item.tool === 'file') item.value = await canonicalPath(item.value);
    if (item.value === item.prefixPattern) throw new AppError('E_POLICY_PATTERN', 'Cannot persist a wildcard target as an exact grant');
    const pattern = item.tool === 'file' ? item.value.replace(/[*?[{(]/g, char => '[' + char + ']') : item.tool === 'bash' ? item.value.replace(/[*\\]/g, '\\$&') : item.value;
    const kind = scope.spaceId ? 'space' : 'session', scopeId = scope.spaceId ?? scope.cid;
    // Stable identity for repeated approval of the same scoped operation.
    const previous = this.list(kind, scopeId).find(rule => rule.tool === item.tool && rule.pattern === pattern && rule.effect === 'allow');
    await this.upsert({ id: previous?.id, scope: kind, scopeId, tool: item.tool, pattern, effect: 'allow', priority: previous?.priority });
  }
}

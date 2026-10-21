/**
 * A2A reception scope — what the receiving assistant may do while answering a
 * contact (D-18/R-12).
 *
 * The hard boundary is the runtime tool policy, not a prompt instruction: a scope
 * the model was merely told about is a suggestion. This module takes the policy
 * derived from the receiving conversation (permission mode + workspace) and
 * narrows it for an A2A run.
 *
 * What is deliberately *not* here:
 * - writes and shell are off. PRD R-03 wants in-scope writes to ask the receiver
 *   per action; the runtime has no "ask" value for `fileWrite`, so the MVP takes
 *   the safe half (deny) and leaves approval routing to the follow-up slice
 *   rather than pretending a prompt enforces it;
 * - personal assets and memory stay readable (D-22). Those are not expressible in
 *   `RuntimeToolPolicy` at all today, so this module cannot grant them and does
 *   not pretend to restrict them either.
 */

import type { RuntimeToolPolicy } from '../cogseed_runtime/kernel/types';
import type { A2AConversationMarker } from './conversation-marker';

/**
 * The ceiling for a reception run: read inside the granted roots only, no write, no
 * shell, no network, no connectors, no skills.
 */
export const A2A_RECEPTION_TOOL_POLICY: RuntimeToolPolicy = {
  fileRead: 'explicit_roots',
  fileWrite: 'none',
  shell: 'none',
  skillRun: 'none',
  network: 'none',
  connectors: 'none',
};

function isPolicy(value: unknown): value is RuntimeToolPolicy {
  return !!value && typeof value === 'object';
}

/**
 * Narrow a base policy to the reception ceiling.
 *
 * The result never widens anything: each dimension keeps whichever is stricter of
 * the base value and the ceiling. A conversation whose own policy is already
 * deny-all stays deny-all.
 */
export function applyA2AReceptionScope(base: RuntimeToolPolicy | null | undefined): RuntimeToolPolicy {
  const source = isPolicy(base) ? base : A2A_RECEPTION_TOOL_POLICY;
  return {
    // Reads stay enabled only if the base allowed them at all; the roots themselves
    // are enforced by the path sandbox, which the run already carries.
    fileRead: source.fileRead === 'explicit_roots' ? 'explicit_roots' : 'none',
    fileWrite: 'none',
    shell: 'none',
    skillRun: 'none',
    network: 'none',
    connectors: 'none',
  };
}

/** Whether this conversation is a reception run at all. */
export function isReceptionRun(marker: A2AConversationMarker | null | undefined): boolean {
  return !!marker && marker.role === 'receiver' && marker.state === 'active';
}

/**
 * The policy a run in this conversation must use: reception ceiling for an active
 * receiving conversation, the base policy everywhere else.
 */
export function toolPolicyForConversation(
  base: RuntimeToolPolicy | null | undefined,
  marker: A2AConversationMarker | null | undefined,
): RuntimeToolPolicy | null | undefined {
  return isReceptionRun(marker) ? applyA2AReceptionScope(base) : base;
}

/** Read roots for a reception run: the granted workspace only (R-12). */
export function receptionReadRoots(marker: A2AConversationMarker | null | undefined, fallback?: string | null): string[] {
  if (!marker) return fallback ? [fallback] : [];
  const workspace = typeof marker.workspace === 'string' ? marker.workspace.trim() : '';
  if (workspace) return [workspace];
  return fallback ? [fallback] : [];
}

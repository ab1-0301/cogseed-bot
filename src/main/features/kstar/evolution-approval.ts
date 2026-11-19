/**
 * User-decided approval split: nightly work (scheduled, catch-up, console run)
 * stays manual; task-time evolution (requirement closed, review confirmed,
 * requirement abandoned) commits automatically.
 */
import type { KstarEvolutionTrigger } from './evolution-card';

export type KstarEvolutionApprovalMode = 'auto' | 'manual';

const MANUAL_TRIGGERS = new Set<string>(['nightly_catchup', 'manual', 'nightly']);

export function evolutionApprovalMode(trigger: KstarEvolutionTrigger | string | undefined): KstarEvolutionApprovalMode {
  return trigger && !MANUAL_TRIGGERS.has(trigger) ? 'auto' : 'manual';
}

export function isAutoEvolutionTrigger(trigger: KstarEvolutionTrigger | undefined): boolean {
  return evolutionApprovalMode(trigger) === 'auto';
}

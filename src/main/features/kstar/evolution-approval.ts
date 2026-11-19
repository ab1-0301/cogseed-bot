/**
 * User-decided approval split: nightly work (scheduled, catch-up, console run)
 * stays manual; task-time evolution (requirement closed, review confirmed,
 * requirement abandoned) commits automatically.
 */
import type { KstarEvolutionTrigger } from './evolution-card';

export type KstarEvolutionApprovalMode = 'auto' | 'manual';

/** Only task-time triggers auto-commit. Everything else — nightly, catch-up,
 *  console/manual runs, and any unrecognized persisted value — stays manual:
 *  an unknown trigger must fail safe into human confirmation, never auto. */
const AUTO_TRIGGERS = new Set<KstarEvolutionTrigger>(['requirement_closed', 'review_confirmed', 'requirement_abandoned']);

export function evolutionApprovalMode(trigger: KstarEvolutionTrigger | string | undefined): KstarEvolutionApprovalMode {
  return trigger && AUTO_TRIGGERS.has(trigger as KstarEvolutionTrigger) ? 'auto' : 'manual';
}

export function isAutoEvolutionTrigger(trigger: KstarEvolutionTrigger | undefined): boolean {
  return evolutionApprovalMode(trigger) === 'auto';
}

import type { RecallAbilityAssetRecord } from './candidate-service';

export type StandingPreferenceApplicability =
  | 'always' | 'applies' | 'not_applicable' | 'forbidden' | 'unknown';

function normalize(value: unknown): string {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase();
}

function conditionTerms(values: readonly string[] | undefined): string[] {
  const terms = new Set<string>();
  for (const value of values || []) {
    const whole = normalize(value).trim();
    if (whole.length >= 2) terms.add(whole);
    for (const part of whole.split(/[\n;；、，,]+/)) {
      const term = part.trim();
      if (term.length >= 2) terms.add(term);
    }
  }
  return [...terms];
}

function matchesAny(conditions: readonly string[] | undefined, task: string): boolean {
  return conditionTerms(conditions).some((term) => task.includes(term));
}

export function evaluateStandingPreferenceApplicability(
  asset: Pick<RecallAbilityAssetRecord, 'applicableWhen' | 'forbiddenWhen'>,
  taskText: string | undefined,
): StandingPreferenceApplicability {
  const applicable = (asset.applicableWhen || []).filter((value) => String(value || '').trim());
  const forbidden = (asset.forbiddenWhen || []).filter((value) => String(value || '').trim());
  if (!applicable.length && !forbidden.length) return 'always';
  const task = normalize(taskText).trim();
  if (!task) return 'unknown';
  if (matchesAny(forbidden, task)) return 'forbidden';
  if (!applicable.length) return 'always';
  return matchesAny(applicable, task) ? 'applies' : 'not_applicable';
}

/** 同一判定也用于 KSTAR 等其它注入面；名字保留长期偏好兼容。 */
export const evaluateGuidanceApplicability = evaluateStandingPreferenceApplicability;

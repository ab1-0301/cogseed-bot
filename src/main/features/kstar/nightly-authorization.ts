/**
 * Nightly authorization adapter: the production entry points inject the actual
 * extraction stage and a budgeted model dispatch. `backgroundModelHeldReason`
 * treats a present dispatch function as the explicit fee grant, so nothing is
 * authorized when no configured model resolves.
 */
import { createLogger } from '../../logger';
import { readRecallCaptureSettings } from '../recall/capture-settings';
import { resolveRecallCaptureModelCandidates } from '../recall/capture-model-selection';
import { runRecallCaptureModel } from '../recall/capture-model-routing';
import { runNightlyExtractionStage } from './nightly-extraction';
import type { NightlyEvolutionOptions } from './nightly-evolution';

const log = createLogger('kstar.nightly-authorization');
const EVOLUTION_BUDGET_JOB = 'kstar-evolution';

export async function createNightlyRunOptions(userId: string): Promise<NightlyEvolutionOptions> {
  const settings = await readRecallCaptureSettings(userId);
  if (!settings.enabled || !settings.modelCandidates.length) return {};
  const modelCandidates = await resolveRecallCaptureModelCandidates(userId, settings.modelCandidates)
    .catch((error) => {
      log.warn('kstar nightly model candidates unavailable', { userId, error: (error as Error).message });
      return [];
    });
  if (!modelCandidates.length) return {};
  return {
    runExtraction: runNightlyExtractionStage,
    runModel: async (input) => {
      const { result } = await runRecallCaptureModel(userId, {
        sessionId: `kstar-evolution-${Date.now()}`,
        budget: { jobId: EVOLUTION_BUDGET_JOB, stage: 'evolution' },
        systemPrompt: input.systemPrompt,
        message: input.message,
        modelCandidates,
        shouldContinue: async () => (await readRecallCaptureSettings(userId)).enabled,
      });
      if (result.meta.aborted) throw new Error('kstar evolution model cancelled');
      if (result.meta.error) throw new Error(result.meta.error.message || 'kstar evolution model failed');
      const text = String(result.text || '').trim();
      if (!text) throw new Error('kstar evolution model returned empty output');
      return text;
    },
  };
}

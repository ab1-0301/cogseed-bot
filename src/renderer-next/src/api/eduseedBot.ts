import { z } from 'zod';
import { eduSeedPreparedWrite, eduSeedReadResult, eduSeedStatus, eduSeedWriteResult, type EduSeedRead, type EduSeedWrite } from '../../../shared/eduseed-bot-contract';
import { invokeContract } from './bridge';

const status = z.object({ status: eduSeedStatus });

export async function loadEduSeedBot() {
  return (await invokeContract({ channel: 'eduseed.bot.status', result: status }, {})).status;
}

export async function prepareEduSeedClient() {
  return (await invokeContract({ channel: 'eduseed.bot.prepare-client', result: status }, {})).status;
}

export async function readEduSeedCourse(action: EduSeedRead) {
  return (await invokeContract({
    channel: 'eduseed.bot.read', result: z.object({ result: eduSeedReadResult }),
  }, action)).result;
}

export async function previewEduSeedAction(action: EduSeedWrite) {
  return (await invokeContract({
    channel: 'eduseed.bot.preview', result: z.object({ preview: eduSeedPreparedWrite }),
  }, action)).preview;
}

export async function confirmEduSeedAction(token: string) {
  return (await invokeContract({
    channel: 'eduseed.bot.confirm', result: z.object({ result: eduSeedWriteResult }),
  }, { token })).result;
}

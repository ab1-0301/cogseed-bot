import { z } from 'zod';
import { confirmEduSeedWrite, prepareEduSeedWrite, readEduSeedBot, runEduSeedBot } from '../features/eduseed_bot';
import { seedBuiltinPackagesForActiveUser } from '../features/builtin_packages_startup';
import { captureSessionAccountGuard } from '../model/core-agent/session-store';

interface Context { userId: string }

export const eduSeedBotHandlers = {
  'eduseed.bot.status': async (_payload: unknown, { userId }: Context) => ({ status: readEduSeedBot(userId) }),
  'eduseed.bot.prepare-client': async (_payload: unknown, { userId }: Context) => {
    const current = captureSessionAccountGuard(userId);
    current();
    await seedBuiltinPackagesForActiveUser({
      reason: 'eduseed-bot',
      shouldContinue: () => { try { current(); return true; } catch { return false; } },
    });
    current();
    return { status: readEduSeedBot(userId) };
  },
  'eduseed.bot.read': async (payload: unknown, { userId }: Context) => ({ result: await runEduSeedBot(userId, payload) }),
  'eduseed.bot.preview': async (payload: unknown, { userId }: Context) => ({ preview: prepareEduSeedWrite(userId, payload) }),
  'eduseed.bot.confirm': async (payload: unknown, { userId }: Context) => {
    const { token } = z.object({ token: z.string().uuid() }).strict().parse(payload);
    return { result: await confirmEduSeedWrite(userId, token) };
  },
};

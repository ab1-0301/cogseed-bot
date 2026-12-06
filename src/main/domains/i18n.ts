import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { language } from '../../shared/ipc-models';

export type Language = z.infer<typeof language>;

export async function loadLocales(appRoot: string): Promise<Record<string, Record<string, string>>> {
  const table = z.record(z.string());
  return Object.fromEntries(await Promise.all(language.options.map(async code => {
    const raw = await readFile(join(appRoot, 'src/main/locales', code + '.json'), 'utf8');
    return [code, table.parse(JSON.parse(raw))];
  })));
}

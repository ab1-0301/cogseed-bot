import type Database from 'better-sqlite3';
import { z } from 'zod';
import { allowedDomains, peerBridge, language, mode } from '../../shared/ipc-models';
import type { InvokeInput } from '../../shared/ipc-contract';
import { AppError } from '../infra/errors';

export type LocalExecMode = z.infer<typeof mode>['mode'];
type Value = InvokeInput<'settings.set'>['value'];
const keys = {
  language: 'pref.language', uiLanguage: 'pref.ui_language', localExecMode: 'pref.localExecMode',
  closeToTray: 'pref.closeToTray', 'peers.bridge': 'peers.bridge', 'sandbox.allowedDomains': 'sandbox.allowedDomains'
} as const;

export class Settings {
  constructor(private readonly db: Database) { }

  read<T>(key: string): T | undefined {
    const row = this.db.prepare<{ value: string }>('SELECT value FROM settings WHERE key=?').get(key);
    return row && JSON.parse(row.value);
  }
  write(key: string, value: unknown) {
    this.db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
  }
  private pref(key: string) { return Object.hasOwn(keys, key) ? keys[key as keyof typeof keys] : 'pref.' + key; }
  get(key: string) { return this.read<Value>(this.pref(key)); }
  set(key: string, value: Value) {
    if (['ui_language', 'uiLanguage', 'language'].includes(key)) language.parse(value);
    if (key === 'localExecMode') mode.shape.mode.parse(value);
    if (key === 'closeToTray' && typeof value !== 'boolean') throw new AppError('E_SETTING', 'Expected a boolean');
    if (key === 'sandbox.allowedDomains') {
      this.write(key, allowedDomains.parse(value));
      return;
    }
    if (key === 'peers.bridge' && value !== null) peerBridge.parse(value);
    else if (value && typeof value === 'object') throw new AppError('E_SETTING', 'Expected a scalar preference');
    this.write(this.pref(key), value);
  }
  language(ui = false) { return language.parse(this.get(ui ? 'uiLanguage' : 'language') ?? (ui ? 'zh' : 'en')); }
  get localExecMode(): LocalExecMode { return mode.shape.mode.parse(this.get('localExecMode') ?? 'workspace_approval'); }
  get closeToTray() { return this.get('closeToTray') === true; }
  get allowedDomains() {
    const value = allowedDomains.safeParse(this.read<unknown>('sandbox.allowedDomains') ?? []);
    if (!value.success) throw new AppError('E_SETTING', 'Invalid sandbox domain allowlist');
    return value.data;
  }
}

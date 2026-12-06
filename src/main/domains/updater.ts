import { mkdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { z } from 'zod';
import type { InvokeOutput } from '../../shared/ipc-contract';
import type { Push } from '../infra/events';
import { AppError } from '../infra/errors';
import { downloadVerified, fileBytes, sha256File } from '../infra/download';
import { assertSafeExternalHttpUrl } from '../infra/http';
import { compareVersions } from '../infra/semver';
import { required } from '../infra/records';
import type { Settings } from './settings';

const release = z.object({
  latest_version: z.string(), url: z.string().url(), sha256: z.string().regex(/^[a-f\d]{64}$/i),
  size: z.number().int().positive().optional(), notes: z.string().optional()
});
type Release = z.infer<typeof release>;
type State = InvokeOutput<'updates.getState'>;
export class Updater {
  private latest: Release | undefined;
  private ready = false;
  private download: State['download'] = { phase: 'idle', received: 0, total: 0, percent: 0 };
  private auto: InvokeOutput<'updates.autoStatus'>['status'] = { state: 'idle' };
  private active: Promise<void> | undefined;
  private checking: Promise<void> | undefined;
  private controller: AbortController | undefined;
  private readonly shutdown = new AbortController();
  private readonly unstable: boolean;
  private readonly stableTimer: NodeJS.Timeout;
  constructor(private readonly local: Settings, private readonly dir: string, private readonly version: string, private readonly endpoint: string | undefined,
    private readonly http: typeof fetch, private readonly push: Push, private readonly openPath: (file: string) => Promise<string>) {
    this.latest = local.read<Release>('updater.release');
    const boot = local.read<{ version: string; count: number; at: number }>('updater.boot');
    const count = boot?.version === version && Date.now() - boot.at < 180_000 ? boot.count + 1 : 1;
    this.unstable = count >= 3;
    local.write('updater.boot', { version, count, at: Date.now() });
    this.stableTimer = setTimeout(() => this.healthy(), 60_000).unref();
    if (!endpoint) this.auto = { state: 'disabled' };
  }
  private healthy() { this.local.write('updater.boot', { version: this.version, count: 0, at: Date.now() }); }
  private path(info: Release) {
    const extension = extname(assertSafeExternalHttpUrl(info.url).pathname).toLowerCase();
    if (!['.dmg', '.exe', '.zip', '.appimage'].includes(extension)) throw new AppError('E_UPDATE_FORMAT', 'Unsupported installer format');
    return join(this.dir, info.sha256.toLowerCase() + extension);
  }
  async restore() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    if (!this.latest || compareVersions(this.latest.latest_version, this.version) <= 0) {
      this.latest = undefined;
      return;
    }
    const file = this.path(this.latest);
    this.ready = await fileBytes(file) > 0 && await sha256File(file, this.shutdown.signal) === this.latest.sha256.toLowerCase();
    if (this.ready) this.setAuto({ state: 'downloaded', version: this.latest.latest_version });
    else {
      const received = await fileBytes(file + '.part');
      if (received) this.progress('paused', received, this.latest.size ?? 0);
    }
  }
  state(): State {
    return {
      current_version: this.version, has_update: !!this.latest, install_ready: this.ready, download: this.download,
      boot_guard: { unstable: this.unstable }, state: {
        last_check_at: this.local.read<number>('updater.check'),
        ...(this.latest && { latest_info: { latest_version: this.latest.latest_version, notes: this.latest.notes } })
      }
    };
  }
  status() { return this.auto; }
  private setAuto(status: typeof this.auto) {
    this.auto = status;
    this.push('updates:auto', status);
  }
  private progress(phase: State['download']['phase'], received: number, total: number, error?: string) {
    const percent = total ? Math.min(100, Math.floor(100 * received / total)) : 0;
    this.download = { phase, received, total, percent, error };
    this.push('updates:download', this.download);
    this.push('updates:progress', { received, total, percent });
  }
  check(manual = false) {
    this.checking ??= this.fetchRelease(manual).finally(() => { this.checking = undefined; });
    return this.checking;
  }
  private async fetchRelease(manual: boolean) {
    if (this.active) throw new AppError('E_UPDATE_BUSY', 'Update download in progress');
    const url = required(this.endpoint, 'Update feed');
    this.setAuto({ state: 'checking' });
    try {
      const res = await this.http(url, {
        signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(60_000)]),
        headers: {
          'CogSeed-App-Version': this.version, 'CogSeed-Platform': process.platform,
          'CogSeed-Arch': process.arch, 'CogSeed-Manual': String(manual), 'CogSeed-Channel': process.env.COGSEED_BUILD_CHANNEL ?? 'release',
        },
      });
      if (!res.ok) throw new AppError('E_UPDATE_HTTP', 'Update feed returned HTTP ' + res.status);
      const { data } = z.object({ code: z.literal(0), data: release.nullable() }).parse(await res.json());
      this.latest = data && compareVersions(data.latest_version, this.version) > 0 ? data : undefined;
      this.local.write('updater.release', this.latest ?? null);
      this.local.write('updater.check', Date.now());
      this.ready = false;
      this.progress('idle', 0, 0);
      await this.restore();
      if (this.latest) this.push('updates:available', { latest_version: this.latest.latest_version, notes: this.latest.notes });
      if (!this.ready) this.setAuto({ state: 'idle' });
    } catch (err) {
      this.setAuto({ state: 'error', message: (err as Error).message });
      throw err;
    }
  }
  async startDownload(resume = false) {
    if (this.checking) await this.checking;
    if (this.active) return this.active;
    if (this.ready) return;
    const info = required(this.latest, 'Available update');
    const controller = new AbortController();
    this.controller = controller;
    const signal = AbortSignal.any([controller.signal, this.shutdown.signal]);
    this.setAuto({ state: 'downloading' });
    this.active = downloadVerified(info, this.path(info), resume, this.http, signal,
      (phase, received, total) => this.progress(phase, received, total)
    ).then(({ received, total }) => {
      this.ready = true;
      this.progress('idle', received, total);
      this.setAuto({ state: 'downloaded', version: info.latest_version });
    }).catch(err => {
      this.progress(signal.aborted ? 'paused' : 'failed', this.download.received, this.download.total, signal.aborted ? undefined : (err as Error).message);
      this.setAuto(signal.aborted ? { state: 'idle' } : { state: 'error', message: (err as Error).message });
      if (!signal.aborted) throw err;
    }).finally(() => {
      this.active = undefined;
      this.controller = undefined;
    });
    return this.active;
  }
  async pause() {
    this.controller?.abort();
    await this.active;
  }
  async reveal(showItem: (file: string) => void) {
    const file = this.path(required(this.latest, 'Update'));
    if (!this.ready || !await fileBytes(file)) throw new AppError('E_UPDATE_MISSING', 'Installer has not been downloaded');
    showItem(file);
  }
  async install(auto = false) {
    if (auto && this.unstable) throw new AppError('E_BOOT_GUARD', 'Automatic installation paused after repeated exits');
    const info = required(this.latest, 'Update');
    const file = this.path(info);
    if (!this.ready || await sha256File(file, this.shutdown.signal) !== info.sha256.toLowerCase()) throw new AppError('E_UPDATE_DIGEST', 'Installer has not been verified');
    const error = await this.openPath(file);
    if (error) throw new AppError('E_INSTALL', error);
  }
  async dispose() {
    clearTimeout(this.stableTimer);
    this.shutdown.abort();
    await Promise.allSettled([this.checking, this.pause()]);
  }
}

import { AppError } from './errors';
import { createLogger } from './logger';
import { startSandboxProxy } from './sandbox-proxy';

export async function withSandboxNetwork<T>(domains: readonly string[], signal: AbortSignal,
  run: (proxyPort?: number, env?: Record<string, string>) => Promise<T>) {
  if (!domains.length || process.platform === 'linux') return run();
  // A private Linux network namespace cannot reach the host's loopback. Keep it isolated until there is a restricted bridge.
  if (process.platform !== 'darwin')
    throw new AppError('E_SANDBOX_NETWORK_UNAVAILABLE', 'The sandbox network proxy requires macOS Seatbelt');
  const proxy = await startSandboxProxy(domains, createLogger('sandbox-proxy'));
  try {
    signal.throwIfAborted();
    return await run(proxy.port, proxy.env);
  } finally { await proxy.close(); }
}

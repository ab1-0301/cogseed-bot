/**
 * Read-only OfficeCLI render helpers for preview surfaces. The engine module
 * remains the only spawn point; callers must close the resident file.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { closeOfficeFile, officeCliAvailable, runOfficeCli } from './office_engine';

export async function renderOfficePagePng(input: {
  absPath: string;
  page: number;
  outDir?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{ path: string; bytes: number } | { error: string }> {
  if (!officeCliAvailable()) return { error: 'engine_missing' };
  const dir = input.outDir || fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-office-render-'));
  const out = path.join(dir, `page-${input.page}.png`);
  const cwd = path.dirname(input.absPath);
  try {
    const result = await runOfficeCli(
      ['view', input.absPath, 'screenshot', '-o', out, '--page', String(input.page)],
      { cwd, timeoutMs: input.timeoutMs || 20_000, ...(input.signal ? { signal: input.signal } : {}) },
    );
    if (result.code !== 0 || !fs.existsSync(out)) {
      return { error: result.code === 0 ? 'render_empty' : `render_${result.code}` };
    }
    return { path: out, bytes: fs.statSync(out).size };
  } catch (error) {
    return { error: (error as Error).message || 'render_failed' };
  } finally {
    await closeOfficeFile(input.absPath, cwd).catch(() => undefined);
  }
}

export async function renderOfficeToPdf(input: {
  absPath: string;
  outPath: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  if (!officeCliAvailable()) return { ok: false, error: 'engine_missing' };
  const cwd = path.dirname(input.absPath);
  try {
    fs.mkdirSync(path.dirname(input.outPath), { recursive: true });
    const result = await runOfficeCli(
      ['view', input.absPath, 'pdf', '-o', input.outPath],
      { cwd, timeoutMs: input.timeoutMs || 60_000, ...(input.signal ? { signal: input.signal } : {}) },
    );
    if (result.code !== 0 || !fs.existsSync(input.outPath)) return { ok: false, error: `pdf_${result.code}` };
    return { ok: true, path: input.outPath };
  } catch (error) {
    return { ok: false, error: (error as Error).message || 'pdf_failed' };
  } finally {
    await closeOfficeFile(input.absPath, cwd).catch(() => undefined);
  }
}

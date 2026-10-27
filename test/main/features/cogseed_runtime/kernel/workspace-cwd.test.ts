import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { runRuntimeBashTool } from '../../../../../src/main/features/cogseed_runtime/kernel/tools/shell-tools';
import type { RuntimeToolCallContext } from '../../../../../src/main/features/cogseed_runtime/kernel/tools/file-tools';

let tmp: string;
let workspace: string;
let attachments: string;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-cwd-')));
  workspace = path.join(tmp, 'workspace');
  attachments = path.join(tmp, 'attachments');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(attachments, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function context(): RuntimeToolCallContext {
  return {
    userId: 'u1',
    runtimeSessionId: 'mruntime-cwd',
    allowedRoots: [attachments, workspace],
    writableRoots: [workspace],
    workspaceRoot: workspace,
    pcDir: process.cwd(),
    // Host preflight is mandatory for runtime bash; ordinary runs allow it.
    beforeAction: async () => undefined,
    toolPolicy: {
      fileRead: 'explicit_roots',
      fileWrite: 'explicit_writable_roots',
      shell: 'allow_with_confirmation',
      skillRun: 'none',
      network: 'none',
      connectors: 'enabled',
    },
  };
}

describe('runtime shell workspace cwd', () => {
  it('defaults to the workspace, not the first read-only attachment root', async () => {
    const result = await runRuntimeBashTool({ command: 'pwd' }, context(), {
      userId: 'u1',
      runtimeSessionId: 'mruntime-cwd',
    });
    expect(result.isError).toBeFalsy();
    expect(result.content.trim()).toBe(workspace);
  });

  it('exposes COGSEED_WORKSPACE_DIR as the workspace root', async () => {
    const result = await runRuntimeBashTool({ command: 'printf "%s" "$COGSEED_WORKSPACE_DIR"' }, context(), {
      userId: 'u1',
      runtimeSessionId: 'mruntime-cwd',
    });
    expect(result.isError).toBeFalsy();
    expect(result.content.trim()).toBe(workspace);
  });
});

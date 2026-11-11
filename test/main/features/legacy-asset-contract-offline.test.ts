import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { RETIRED_ASSET_WRITE_CHANNELS } from '../../../src/main/features/recall/legacy-asset-contract';

const ROOT = path.resolve(__dirname, '../../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(rel, out);
    else if (entry.name.endsWith('.ts')) out.push(rel);
  }
  return out;
};

const MUTATORS = [
  'createAbilityAsset', 'updateAbilityAsset', 'mergeAbilityAssetEvidence',
  'pauseAbilityAsset', 'resumeAbilityAsset', 'revokeAbilityAsset',
  'archiveAbilityAsset', 'deleteAbilityAsset', 'purgeAbilityAsset',
  'restoreAbilityAsset', 'rollbackAbilityAsset', 'selectAbilityAssetVersion',
  'deleteAbilityAssetVersion', 'mergeAbilityAssets', 'mergeAbilityAssetGroup',
  'setAbilityAssetMaturity', 'recordAbilityAssetValidation',
  'setAbilityAssetCrossScopeConfirmation', 'recommendAbilityAssetAction',
];

// Internal legacy services remain for history/tests but are no longer a
// production entrypoint. New callers must be reviewed here.
const MUTATOR_ALLOWLIST = new Set([
  'src/main/ipc/index.ts',
  'src/main/features/recall/asset-service.ts',
  'src/main/features/recall/asset-approval-service.ts',
  'src/main/features/recall/asset-retention-service.ts',
  'src/main/features/recall/cross-session-memory-assets.ts',
  'src/main/features/recall/automatic-formation-undo.ts',
  'src/main/features/recall/ability-tag-service.ts',
  'src/main/features/recall/family.ts',
  'src/main/features/recall/cleanup-report-service.ts',
  'src/main/features/recall/proof-service.ts',
  'src/main/features/recall/related-overflow-service.ts',
  'src/main/features/recall/effectiveness-feedback.ts',
  'src/main/features/recall/usage-feedback-service.ts',
  'src/main/features/recall/candidate-service.ts',
  'src/main/features/recall/content-organization.ts',
  'src/main/features/recall/stock-organization.ts',
  'src/main/features/cognition/edit-service.ts',
  'src/main/features/cognition/inbox-adapter.ts',
  'src/main/model/core-agent/asset-steward-tools.ts',
]);

describe('旧资产生产契约离线守卫', () => {
  it('所有旧写入 IPC 通道都由统一只读循环覆盖', () => {
    const ipc = read('src/main/ipc/index.ts');
    expect(ipc).toContain('for (const channel of RETIRED_ASSET_WRITE_CHANNELS)');
    expect(ipc).toContain('invokeHandlers[channel] = async () => retiredLegacyAssetWrite();');
    for (const channel of RETIRED_ASSET_WRITE_CHANNELS) {
      expect(ipc, `missing registered channel ${channel}`).toContain(`'${channel}'`);
    }
  });

  it('生产代码没有新增旧资产写调用', () => {
    for (const file of walk('src/main')) {
      const text = read(file);
      for (const marker of MUTATORS) {
        if (!new RegExp(`\\b${marker}\\s*\\(`).test(text)) continue;
        expect(MUTATOR_ALLOWLIST.has(file), `${marker} in ${file}; register the new caller`).toBe(true);
      }
    }
  });

  it('启动任务不再写旧资产', () => {
    const index = read('src/main/index.ts');
    for (const marker of ['startAbilityAssetRetentionLoop', 'migrateLegacyUserFacingTitles', 'migrateLegacyFreeTextScopes']) {
      expect(index).not.toContain(marker);
    }
  });

  it('候选生产者不再声明旧 target', () => {
    for (const file of walk('src/main')) {
      const text = read(file);
      expect(text, `${file} still assigns cognition proposalTarget`).not.toMatch(/proposalTarget:\s*'(cognition|joint)'/);
    }
  });
});

/** 旧资产生产写入已全局下线。历史读取（list/read/versions/audit/citation）
 *  保留；任何创建、修改、删除、合并、回滚、打标、晋升都从这里统一拒绝。 */
export const LEGACY_ASSET_WRITE_RETIRED_CODE = 'ABILITY_ASSETS_RETIRED_READ_ONLY';

export function retiredLegacyAssetWrite(): never {
  throw Object.assign(new Error(
    '旧资产库已退役：历史内容只读，不再接受创建、修改、删除或确认；请使用本体或 SKILL。',
  ), { code: LEGACY_ASSET_WRITE_RETIRED_CODE });
}

export const RETIRED_ASSET_WRITE_CHANNELS = [
  'recall.assets.update',
  'recall.assets.pause',
  'recall.assets.resume',
  'recall.assets.revoke',
  'recall.assets.recommend',
  'recall.assets.archive',
  'recall.assets.delete',
  'recall.assets.purge',
  'recall.assets.restore',
  'recall.assets.rollback',
  'recall.assets.tags.set',
  'recall.assets.tags.batch',
  'recall.assets.versions.select',
  'recall.assets.versions.delete',
  'recall.assets.merge',
  'recall.assets.deleted.purgeNow',
  'recall.assets.approval.decide',
  'recall.assets.crossScope',
  'recall.tags.create',
  'recall.tags.rename',
  'recall.tags.merge',
  'recall.tags.delete',
  'recall.families.rename',
  'recall.cleanup.run',
  'recall.captures.relatedOverflow.resolve',
  'recall.candidates.promoteBatch',
  'recall.candidates.finalize',
  'recall.candidates.oldContent.confirm',
  'recall.candidates.resolveRelated',
  'recall.candidates.undoAutomatic',
  'recall.proofs.transfer.prepare',
  'recall.proofs.transfer.complete',
  'recall.proofs.effectiveness.evaluate',
  'recall.proofs.effectiveness.feedback',
  'recall.proofs.effectiveness.feedbackForTask',
] as const;

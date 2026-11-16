/** 正式资产 canonical layer 的对外出口。四个读口之外不再暴露别的读法。 */
export {
  describePromotionBlock,
  validatePromotionByAssetType,
  type PromotionBlockReason,
  type PromotionCandidateInput,
  type PromotionValidation,
} from './promotion';
export {
  buildCognitionInbox,
  type CognitionInboxCandidate,
  type CognitionInboxInput,
  type CognitionInboxItem,
  type CognitionInboxKind,
  type CognitionInboxUrgency,
} from './inbox';
export {
  FORMAL_ASSET_TYPES,
  isFormalAssetType,
  type FormalAbilityAsset,
  type FormalAssetEnvelope,
  type FormalAssetMaturity,
  type FormalAssetPayload,
  type FormalAssetStatus,
  type FormalAssetType,
  type ListFormalAssetsFilter,
} from './types';

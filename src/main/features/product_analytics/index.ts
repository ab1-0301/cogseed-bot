/**
 * S6 product analytics 科目入口。
 *
 * 口径与字段：specs/011-s6-north-star-metrics/client-tracking-list.md（v6.0）。
 * 阶段一只采两个事件、只加两个字段；采集在人工 Gate 通过前保持关闭。
 */
export { serializeEvent, PHASE_TWO_FIELDS, FORBIDDEN_FIELDS, FAILURE_CODES } from './types';
export type {
  AnalyticsEvent, AnalyticsEventKind, AdoptionSummary, AvailabilityState,
  Outcome, FailureCode, EntryKind, RejectCode,
} from './types';
export { summarizeAdoption } from './adoption-summary';
export type { AdoptionClosure, AdoptionInput, AdoptionCounts } from './adoption-summary';
export { readAssetAvailability } from './asset-availability';
export type { AssetAvailability } from './asset-availability';
export { readConsent, setAnalyticsConsentReader, ANALYTICS_SCOPE } from './consent';
export type { ConsentState, ConsentReader } from './consent';
export { enqueueEvent, listPending, recordDelivery, accountBinding } from './outbox';
export type { OutboxEntry, DeliveryRecord, DeliveryStatus } from './outbox';
export { ensureRunStarted, noteRunStarted, noteRunTerminal, COLLECTION_POLICY_VERSION } from './tracker';
export { wireProductAnalyticsTerminals } from './boot';

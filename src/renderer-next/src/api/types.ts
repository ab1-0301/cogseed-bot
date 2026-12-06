import type { DraftHandle, DraftImportResult } from './thread-types';

export type ThreadFilter =
  | { kind: 'all-readable-spaces' }
  | { kind: 'current-space'; spaceId: string | null };

export interface PersonalBotSummary {
  agent_id: string;
  name: string;
  description: string;
  icon?: string;
  color?: string;
  enabled: boolean;
  is_default?: boolean;
}

export interface SpaceItem {
  space_id: string;
  name: string;
  description?: string;
  path?: string;
  color?: string;
}

export interface ProviderConfig {
  providerId: string;
  label: string;
  baseUrl: string;
  models: string[];
}

export type KnowledgeKind = 'fact' | 'rule' | 'entity' | 'profile' | 'note';

export interface KnowledgeItem {
  id: string;
  kind: KnowledgeKind;
  title: string;
  body: string;
  spaceId?: string | null;
}

export interface KnowledgeCandidate {
  id: string;
  kind: string;
  proposal: string;
  status: string;
}

export interface LibraryFile {
  id: string;
  path: string;
  name: string;
  size: number;
  excerpt?: string;
}

export interface SkillDoc extends SkillItem {
  content: string;
}

export interface SkillVersion {
  digest: string;
  createdAt: string;
}

export type BotRuntimeKind = 'native' | 'claude' | 'codex' | 'opencode' | 'hermes' | 'peer';

export interface BotUpdateInput {
  name?: string;
  description?: string;
  description_zh?: string;
  description_en?: string;
  system_prompt?: string;
  runtime?: { kind: BotRuntimeKind };
  skill_list?: string[];
  color?: string;
  icon?: string;
  enabled?: boolean;
}

interface ThreadMessageRecord {
  id?: string;
  ts?: string;
  from?: string;
  to?: string;
  role?: 'user' | 'assistant' | 'system';
  text?: string;
  content?: string;
  thinking?: string;
  attachments?: Array<string | { name: string; path?: string; size?: number }>;
  usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
}

interface PersonalBotThreadOrigin {
  conversationId: string;
  assistantId: string;
  spaceId: string | null;
  spaceScope: 'explicit' | 'legacy-unscoped';
  projectId?: string;
  sourceId: string;
  messageId?: string;
}

export interface PersonalBotThreadItem {
  key: string;
  kind: 'message' | 'unavailable';
  timestamp: string | null;
  origin: PersonalBotThreadOrigin;
  message?: ThreadMessageRecord;
}

export interface PersonalBotThreadPage {
  items: PersonalBotThreadItem[];
  nextCursor: string | null;
}

interface PersonalBotThreadTaskStep {
  id: string;
  title: string;
  status: string;
  actorId?: string;
}

interface PersonalBotThreadTaskCollaborator {
  agentId: string;
  status: string;
  artifacts: number;
}

interface PersonalBotThreadTaskDelegation {
  peerId: string;
  protocolTaskId: string;
  state: 'bound' | 'sent' | 'delivered' | 'failed' | 'cancelled' | string;
  errorCode?: string;
}

export interface PersonalBotThreadTaskItem {
  id: string;
  title: string;
  status: string;
  presentedState: string;
  executionKind?: string;
  blockedBy?: 'gate' | 'step' | 'conflict';
  cid: string;
  runId?: string;
  parentTaskId?: string;
  routineRun?: { routineId: string; runKey: string };
  spaceId: string | null;
  projectId?: string;
  updatedAt: string;
  waitingFor?: { who?: string; summary?: string; taskId?: string };
  resultDeliveryState?: string;
  collaborators?: PersonalBotThreadTaskCollaborator[];
  steps?: PersonalBotThreadTaskStep[];
  artifacts?: string[];
  published_files?: { path: string; status: string }[];
  delegation?: PersonalBotThreadTaskDelegation;
}

export interface PersonalBotRule {
  ruleId: string;
  assetId: string;
  assetVersion: string;
  purpose: string;
  sourceTaskId?: string;
  confirmedAt: string;
  revokedAt?: string;
}

export interface PersonalBotRoutine {
  id: string;
  title: string;
  schedule?: string;
  cron?: string;
  enabled: boolean;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
  status?: string;
  pausedReason?: string | null;
  missedTriggerAt?: string | null;
  agentId?: string;
}

export interface BackgroundCapability {
  trayAvailable: boolean;
  closeToTrayEnabled: boolean;
  scheduling?: boolean;
  code?: string;
}

export interface DelegationPeer {
  agentId: string;
  displayName: string;
  locality?: string;
  capabilities: string[];
}

export interface AgentDirectoryItem {
  agent_id: string;
  name: string;
  description?: string;
  description_zh?: string;
  description_en?: string;
  source?: 'custom' | 'marketplace' | 'builtin' | string;
  icon?: string;
  color?: string;
  enabled?: boolean;
  interaction_mode?: string;
  runtime?: { kind?: string };
}

export interface SkillItem {
  id: string;
  name: string;
  description?: string;
  source?: string;
  enabled?: boolean;
}

export interface ModelAuthItem {
  authorizationId: string;
  providerId: string;
  label: string;
  models: Array<{ entryId: string; model: string }>;
  enabledModels: string[];
  oauthExpired?: boolean;
}

export interface UserProfile {
  user_id?: string;
  uid?: string;
  name?: string;
  email?: string;
  avatar?: string;
}

export interface ThreadPinReceipt {
  requestId: string;
  cid: string;
  fingerprint: string;
  created: boolean;
  attachments: string[];
  claim?: { state: string; runId?: string; messageId?: string } | null;
  error?: string;
}

export interface StreamHandle {
  promise: Promise<void>;
  cancel: () => void;
}

export interface CogseedPreloadApi {
  ping: () => Promise<{ ok: boolean; pong?: boolean; ts?: number }>;
  env: () => Promise<{ isDev?: boolean; mainSourceStale?: boolean; version?: string; platform?: string }>;
  relaunch: () => Promise<void>;
  reportUserActivity: () => void;
  getLanguage?: () => Promise<{ language: string }>;
  setLanguage?: (language: string) => Promise<{ language: string }>;
  importLocalFiles?: (scope: 'contexts' | 'project', files: File[], opts?: { projectId?: string; targetDir?: string }) =>
    Promise<{ items: { id: string; path: string; name: string; size: number }[] }>;
  getUiLanguage: () => Promise<{ ok?: boolean; language?: string }>;
  setUiLanguage: (lang: string) => Promise<{ ok?: boolean }>;
  getLocales: () => Promise<{ ok?: boolean; tables?: Record<string, Record<string, string>> }>;
  invoke: <T = unknown>(channel: string, payload?: Record<string, unknown>) => Promise<T>;
  stream: (channel: string, payload: Record<string, unknown>, onEvent: (ev: Record<string, unknown>) => void) => StreamHandle;
  onPushEvent: (channel: string, handler: (payload: Record<string, unknown>) => void) => () => void;
  importDroppedAttachments?: (cid: string, files: File[], binding?: DraftHandle) =>
    Promise<DraftImportResult | { ok: false; error: string }>;
  log?: (record: Record<string, unknown>) => void;
}

declare global {
  interface Window {
    cogseed?: CogseedPreloadApi;
  }
}

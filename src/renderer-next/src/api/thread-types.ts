export interface ThreadScope {
  assistantId: string;
  spaceId: string | null;
}

export interface DraftBinding {
  draftCid: string;
  bindingToken: string;
}

export type DraftHandle = ThreadScope & DraftBinding;
export interface DraftFile {
  name: string;
  attachmentId: string;
  revision: string;
}

export interface DraftImportResult {
  items: DraftFile[];
  errors: Array<{ name: string; error: string }>;
}

export interface DraftSelection extends DraftBinding {
  selected: DraftFile[];
}

export type Effort = 'off' | 'low' | 'high';
export interface ExecutionConfig {
  provider?: string;
  model?: string;
  effort?: Effort;
}

export interface ThreadSubmission {
  botId: string;
  spaceId: string | null;
  content: string;
  draftAttachments?: DraftSelection;
  executionConfig?: ExecutionConfig;
}

export interface ThreadSearchHit {
  cid: string;
  msg_index: number;
  conv_title: string;
  snippet: string;
  time?: string;
  space_name?: string;
}

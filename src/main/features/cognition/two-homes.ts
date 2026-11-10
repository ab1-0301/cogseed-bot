/**
 * 两家知识读 + 候选写的对外联调接口。
 *
 * 两个永久家：ontology（陈述性知识：结构化本体记录 + 扁平 assertion/rule）
 * 与 skill（程序性知识：SKILL 正文留磁盘目录，本体只存 reference 描述+指针）。
 * 认知资产是盖在两家的管理+呈现层，不拥有第三套存储。
 *
 * 本文件先定签名供并行实现方用 fixture 联调；实现随 P1 收尾补齐。
 */
import type { CandidatePool } from '../cognition_kernel/types';
import type { RecallCandidateStatus, SaveRecallCandidateInput } from '../recall/candidate-service';

export type KnowledgeHomeId = 'ontology' | 'skill';

export interface TwoHomesReadQuery {
  home?: KnowledgeHomeId;
  /** 本体记录 kind（assertion/rule/reference/...）或 skill。 */
  kinds?: string[];
  query?: string;
  limit?: number;
  context?: { taskText?: string; workspaceId?: string; projectId?: string };
}

export interface TwoHomesReadItem {
  id: string;
  home: KnowledgeHomeId;
  kind: string;
  title: string;
  description: string;
  version: string;
  status: string;
  pointer?: { kind: 'ontology_record' | 'skill'; id: string; version?: string };
  updatedAt: string;
}

export interface TwoHomesReadResult {
  items: TwoHomesReadItem[];
  counts: { ontology: number; skill: number };
  issues?: string[];
}

export interface TwoHomesCandidateInput {
  home: KnowledgeHomeId;
  /** 能力域（技能 id / 本体模块 id）；缺省由内容判定，不猜。 */
  capabilityDomain?: string;
  candidate: SaveRecallCandidateInput;
  pool?: CandidatePool;
}

export interface TwoHomesCandidateResult {
  candidateId: string;
  home: KnowledgeHomeId;
  pool: CandidatePool;
  status: RecallCandidateStatus;
}

export async function readTwoHomes(
  userId: string,
  query: TwoHomesReadQuery = {},
): Promise<TwoHomesReadResult> {
  void userId;
  void query;
  throw new Error('two_homes_not_implemented');
}

export async function submitTwoHomesCandidate(
  userId: string,
  input: TwoHomesCandidateInput,
): Promise<TwoHomesCandidateResult> {
  void userId;
  void input;
  throw new Error('two_homes_not_implemented');
}

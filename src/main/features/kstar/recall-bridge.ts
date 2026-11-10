/**
 * KSTAR 提案 → 候选池：任务收尾/复盘确认时的桥。
 *
 * 这只是入口转发：真正的提交在 `direct-experience-assets.ts` 的唯一实现里，
 * 走统一候选入口并带受控准入（episode/预测或证据/复盘状态三项核验）。
 * 本文件不再持有自己的写路径。
 */
import type { RecallCandidateRecord } from '../recall/candidate-service';
import { readRecallCandidate } from '../recall/candidate-service';
import { safeId } from '../../storage';
import { precipitateDirectExperienceAssets } from './direct-experience-assets';
import { readKstarEpisode } from './episode-store';
import type { KstarCandidateProposal } from './types';

export async function saveKstarCandidateProposals(
  userId: string,
  proposals: KstarCandidateProposal[],
  options: { spaceId?: string } = {},
): Promise<RecallCandidateRecord[]> {
  void options;
  if (!safeId(userId) || !proposals.length) return [];
  const episodeId = proposals
    .map(proposal => proposal.learningProvenance?.episodeId)
    .find(id => typeof id === 'string' && safeId(id));
  if (!episodeId) return [];
  const episode = await readKstarEpisode(userId, episodeId);
  if (!episode) return [];
  const result = await precipitateDirectExperienceAssets(userId, episode, proposals);
  const out: RecallCandidateRecord[] = [];
  for (const id of result.candidateIds) {
    try { out.push(await readRecallCandidate(userId, id)); } catch { /* 读取失败不影响已落盘候选 */ }
  }
  return out;
}

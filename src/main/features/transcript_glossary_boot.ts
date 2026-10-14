/**
 * transcript_glossary_boot — 开机自动补齐转写纠错词表
 *
 * 为什么需要这个模块（2026-10-14 修复）：
 *   词表种子此前**只有一条入册路径** —— 词表面板里那个「补全初始词表（方案附 A）」
 *   按钮（`transcript.glossary.seedInitial`）。而 `main/index.ts` 启动流程里
 *   没有任何词表相关调用：
 *
 *     $ grep -i glossary src/main/index.ts   →  无结果
 *
 *   后果：新装用户、或换机器/清数据后重建的用户，词表面板点开就是空的，且面板
 *   空态提示（"在转写纠错面板里新增词条，或从本体分组同步"）**没有指向那个按钮**，
 *   用户无从知道要点它。这违反方案自身的前提——"不能假设外部用户有和我们一样的
 *   初始数据"（见 2026-10-13 会议转写 16:26 一段）。
 *
 * 本模块把入册挪到开机：出厂术语（附 A）+ 个人名册一起补齐，用户零操作。
 *
 * 幂等与容错：
 *   - 走 `upsertEntry` 同一条路径，重复入册只更新不新增；且 upsert 对已存在词条
 *     保持其原有作用域，不会把用户改窄/改宽的范围悄悄重置。
 *   - **任何失败都不向外抛** —— 词表补不齐不得影响应用启动（与会话主链路同纪律）。
 *   - 与 `builtin_marketplace_startup` 同构：进程内按 uid 去重，避免并发重复灌。
 */

import * as users from './users';
import { seedInitialEntries } from './transcript_glossary_seed';
import { seedInitialPeople, INITIAL_PEOPLE_SEED } from './transcript_glossary_people_seed';
import { createLogger } from '../logger';
import { maskId } from '../util/log-redact';

const log = createLogger('transcript-glossary-boot');

let inFlightUid = '';
let inFlight: Promise<TranscriptGlossarySeedResult | null> | null = null;

export interface TranscriptGlossarySeedResult {
  created: number;
  updated: number;
  skipped: number;
}

function _activeUidOrNull(): string | null {
  try {
    return users.getActiveUserId();
  } catch {
    return null;
  }
}

function _activeUidMatches(uid: string): boolean {
  try {
    return users.getActiveUserId() === uid;
  } catch {
    return false;
  }
}

/**
 * 给当前活跃用户补齐词表种子。幂等；永不抛异常。
 *
 * @returns 本次新增/更新的条数；无活跃用户或失败时返回 null。
 */
export async function seedTranscriptGlossaryForActiveUser(
  reason: string,
): Promise<TranscriptGlossarySeedResult | null> {
  const uid = _activeUidOrNull();
  if (!uid) {
    log.warn('skip transcript glossary seed: no active user', { reason });
    return null;
  }

  if (inFlight && inFlightUid === uid) return inFlight;

  inFlightUid = uid;
  inFlight = (async () => {
    try {
      // 用户可能在灌的过程中切换；切换了就交给下一次调度，不写错人的词表。
      if (!_activeUidMatches(uid)) return null;

      const terms = seedInitialEntries(uid);
      const people = seedInitialPeople(uid);
      const result: TranscriptGlossarySeedResult = {
        created: terms.created + people.created,
        updated: terms.updated + people.updated,
        skipped: terms.skipped.length + people.skipped.length,
      };

      // 只在真有变化时记日志，避免每次开机刷一行噪音。
      if (result.created > 0) {
        log.info('seeded transcript glossary for active user', {
          reason,
          uid: maskId(uid),
          created: result.created,
          updated: result.updated,
          skipped: result.skipped,
          terms: terms.created + terms.updated,
          people: people.created + people.updated,
          people_total: INITIAL_PEOPLE_SEED.length,
        });
      } else {
        log.info('transcript glossary already seeded; nothing to add', {
          reason,
          uid: maskId(uid),
          refreshed: result.updated,
          skipped: result.skipped,
        });
      }
      return result;
    } catch (error) {
      // 词表补不齐不是启动失败的理由。
      log.warn('transcript glossary seed failed (ignored)', {
        reason,
        uid: maskId(uid),
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    } finally {
      if (inFlightUid === uid) {
        inFlightUid = '';
        inFlight = null;
      }
    }
  })();

  return inFlight;
}

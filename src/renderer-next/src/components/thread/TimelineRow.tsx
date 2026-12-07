import React, { useMemo } from 'react';
import type { PersonalBotSummary, PersonalBotThreadItem, PersonalBotThreadTaskItem } from '@/api/types';
import type { PendingApproval } from '@/stores/approval-store';
import { useStreamStore } from '@/stores/stream-store';
import { InlineApprovalCard } from './InlineApprovalCard';
import { useI18n } from '@/lib/i18n';
import { MessageItem } from './MessageItem';
import { TaskCard } from './TaskCard';

export type HistoryRow =
  | { id: string; at: number; kind: 'message'; item: PersonalBotThreadItem }
  | { id: string; at: number; kind: 'task'; task: PersonalBotThreadTaskItem };

export type TimelineRow =
  | HistoryRow
  | { id: string; kind: 'date-divider'; label: string }
  | { id: string; kind: 'approval'; approval: PendingApproval }
  | { id: string; kind: 'live-user'; startedAt: string; text: string; files?: string[]; spaceId: string | null }
  | { id: string; kind: 'live-assistant'; requestId: string };

function LiveReply({ bot, requestId }: { bot: PersonalBotSummary; requestId: string }) {
  const turn = useStreamStore(s => s.activeByBot[bot.agent_id]);
  if (turn?.requestId !== requestId) return null;
  if (turn.error) return (
    <div role="alert" className="rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] text-[var(--status-danger)]">
      {turn.error}
    </div>
  );
  return <MessageItem botId={bot.agent_id} role="assistant" authorName={bot.name}
    authorSeed={bot.agent_id} authorColor={bot.color} authorIcon={bot.icon}
    content={turn.assistantText} thinking={turn.thinkingText} steps={turn.steps} streaming />;
}

export const TimelineContent = React.memo(function TimelineContent({ row, bot, spaceNameMap }: {
  row: TimelineRow; bot: PersonalBotSummary; spaceNameMap: Map<string, string>;
}) {
  const { t } = useI18n();
  const messageAttachments = row.kind === 'message' ? row.item.message?.attachments : undefined;
  const messageFiles = useMemo(
    () => messageAttachments?.map(file => (typeof file === 'string' ? file : file.name)),
    [messageAttachments],
  );

  if (row.kind === 'date-divider') {
    return (
      <div className="flex items-center gap-3 py-1 select-none" aria-hidden="true">
        <span className="h-px flex-1 bg-[var(--border-subtle)]" />
        <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-code)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
          {row.label}
        </span>
        <span className="h-px flex-1 bg-[var(--border-subtle)]" />
      </div>
    );
  }
  if (row.kind === 'message' && row.item.kind === 'unavailable') {
    return <p className="text-xs text-[var(--text-muted)]">{t('thread.unavailable')}</p>;
  }

  return (
    <>
      {row.kind === 'message' && (
        <MessageItem
          botId={bot.agent_id}
          role={row.item.message?.from === 'user' || row.item.message?.role === 'user' ? 'user' : 'assistant'}
          authorName={bot.name}
          authorSeed={bot.agent_id}
          authorColor={bot.color}
          authorIcon={bot.icon}
          content={row.item.message?.text ?? row.item.message?.content ?? ''}
          files={messageFiles}
          thinking={row.item.message?.thinking}
          timestamp={row.item.timestamp}
          spaceName={
            row.item.origin.spaceId ? spaceNameMap.get(row.item.origin.spaceId) ?? row.item.origin.spaceId : null
          }
        />
      )}

      {row.kind === 'task' && (
        <TaskCard
          task={row.task}
          spaceName={row.task.spaceId ? spaceNameMap.get(row.task.spaceId) ?? row.task.spaceId : undefined}
        />
      )}

      {row.kind === 'approval' && <InlineApprovalCard item={row.approval} />}

      {row.kind === 'live-user' && (
        <MessageItem
          botId={bot.agent_id}
          role="user"
          authorName={bot.name}
          authorSeed={bot.agent_id}
          content={row.text}
          files={row.files}
          timestamp={row.startedAt}
          spaceName={row.spaceId ? spaceNameMap.get(row.spaceId) ?? row.spaceId : null}
        />
      )}

      {row.kind === 'live-assistant' && <LiveReply bot={bot} requestId={row.requestId} />}
    </>
  );
});

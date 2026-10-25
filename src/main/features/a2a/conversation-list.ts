import { getMessages, listConversations } from '../chats';
import { getCachedContact } from '../contacts/store';
import { parseA2AConversationMarker } from './conversation-marker';

export interface A2AConversationSummary {
  conversationId: string;
  title: string;
  updatedAt: string;
  state: string;
  preview: string;
}

export async function listA2AConversationsForContact(
  userId: string,
  peerUserId: string,
): Promise<A2AConversationSummary[]> {
  const peer = String(peerUserId || '').trim();
  if (!peer || !(await getCachedContact(userId, peer))) return [];
  const matches = (await listConversations(userId))
    .filter((row) => {
      const marker = parseA2AConversationMarker(row.a2a);
      return marker?.peer_user_id === peer && marker.state !== 'ended';
    })
    .sort((a, b) => String(b.last_active_at || b.updated_at).localeCompare(String(a.last_active_at || a.updated_at)))
    .slice(0, 50);
  return Promise.all(matches.map(async (row) => {
    const latest = (await getMessages(userId, row.conversation_id, 1).catch(() => [])).at(-1);
    return {
      conversationId: row.conversation_id,
      title: String(row.title || ''),
      updatedAt: String(row.last_active_at || row.updated_at || ''),
      state: String(parseA2AConversationMarker(row.a2a)?.state || ''),
      preview: String(latest?.text || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    };
  }));
}

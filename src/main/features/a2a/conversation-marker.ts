/**
 * A2A marker on a local conversation.
 *
 * An A2A exchange is two conversations — one on each side — so the marker records
 * which side this conversation is, who the counterpart is, and what the exchange is
 * currently doing. It is deliberately *not* a second relationship store: the Hub
 * stays authoritative (D-1) and the local list is a cache.
 *
 * The state machine follows PRD §8 minus the retired terminal states: there is no
 * 「结束」 while the relationship holds (D-19), so `ended` only appears when a
 * contact is removed (D-19/H-13).
 */

export const A2A_CONVERSATION_ROLES = ['initiator', 'receiver'] as const;
export type A2AConversationRole = typeof A2A_CONVERSATION_ROLES[number];

export const A2A_CONVERSATION_STATES = ['waiting', 'active', 'confirming', 'refused', 'expired', 'ended'] as const;
export type A2AConversationState = typeof A2A_CONVERSATION_STATES[number];

export interface A2AConversationMarker {
  /** Which side of the exchange this conversation is. */
  role: A2AConversationRole;
  /** The other account (`cs_...`). */
  peer_user_id: string;
  /** Display name captured at accept time; renamed peers refresh from the roster. */
  peer_name?: string;
  /** The assistant that answers on the receiving side (D-01). */
  assistant_agent_id?: string;
  /** Reception scope chosen by the receiver (FR-22): workspace path. */
  workspace?: string;
  state: A2AConversationState;
  /** The shared exchange id from `a2aConversationId(a, b)`. */
  exchange_id?: string;
  /** Set when the 5-minute confirmation window passed on this exchange (D-23). */
  nudged?: boolean;
}

const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,128}$/;

function bounded(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/**
 * Normalise a stored/incoming marker. Returns null for anything that is not a
 * well-formed marker, so a corrupt field can never make a conversation look like
 * an A2A one by accident.
 */
export function parseA2AConversationMarker(raw: unknown): A2AConversationMarker | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;

  const role = bounded(value.role, 20) as A2AConversationRole;
  if (!A2A_CONVERSATION_ROLES.includes(role)) return null;

  const peer = bounded(value.peer_user_id, 128);
  if (!peer || !ACCOUNT_ID.test(peer)) return null;

  const state = bounded(value.state, 20) as A2AConversationState;
  if (!A2A_CONVERSATION_STATES.includes(state)) return null;

  const assistant = bounded(value.assistant_agent_id, 128);
  const workspace = bounded(value.workspace, 1024);
  const peerName = bounded(value.peer_name, 120);
  const exchangeId = bounded(value.exchange_id, 120);

  return {
    role,
    peer_user_id: peer,
    state,
    ...(value.nudged === true ? { nudged: true } : {}),
    ...(peerName ? { peer_name: peerName } : {}),
    ...(assistant ? { assistant_agent_id: assistant } : {}),
    ...(workspace ? { workspace } : {}),
    ...(exchangeId && exchangeId.startsWith('a2a-') ? { exchange_id: exchangeId } : {}),
  };
}

/** Whether this conversation should be labelled「A2A」in the sidebar. */
export function isA2AConversation(marker: A2AConversationMarker | null | undefined): boolean {
  return !!marker && marker.state !== 'ended';
}

/** Sidebar/A2A label key for the current state. */
export function a2aConversationLabelKey(marker: A2AConversationMarker): string {
  // 接访会话等的是**本人**确认（D-04），读成「等待对方接受」会让用户以为在等对面。
  if (marker.role === 'receiver') {
    return marker.state === 'waiting' ? 'chat.a2a.incoming_waiting' : 'chat.a2a.incoming';
  }
  // 确认中过了 5 分钟（D-23）就不再是「正在确认」，而是「需要本人确认，稍后回复」。
  if (marker.state === 'confirming') {
    return marker.nudged ? 'chat.a2a.confirming_nudged' : 'chat.a2a.confirming';
  }
  return `chat.a2a.${marker.state}`;
}

/** Allowed transitions; anything else is a routing bug rather than a UI state. */
const TRANSITIONS: Record<A2AConversationState, readonly A2AConversationState[]> = {
  waiting: ['active', 'refused', 'expired', 'ended'],
  // 「确认中」是进行中的子状态：助理在等本人拍板，拍完就回到进行中（PRD §8）。
  active: ['confirming', 'ended'],
  confirming: ['active', 'ended'],
  refused: ['ended'],
  expired: ['waiting', 'active', 'ended'],
  ended: [],
};

export function canTransitionA2AState(from: A2AConversationState, to: A2AConversationState): boolean {
  if (from === to) return true;
  return (TRANSITIONS[from] || []).includes(to);
}

export function transitionA2AConversation(
  marker: A2AConversationMarker,
  next: A2AConversationState,
): A2AConversationMarker {
  if (!canTransitionA2AState(marker.state, next)) {
    throw new Error(`invalid a2a transition ${marker.state} -> ${next}`);
  }
  return { ...marker, state: next };
}

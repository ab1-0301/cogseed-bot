import { expect, it } from 'vitest';
import { previewPage } from '@/api/preview-thread';

it('ends preview pagination cleanly for first, stale and out-of-scope cursors', () => {
  const all = { kind: 'all-readable-spaces' } as const;
  const newest = previewPage('bot-research', all, 1);
  expect(newest.nextCursor).toBe(newest.items[0]!.key);
  const oldest = previewPage('bot-research', all, 1, newest.nextCursor!);
  expect(oldest.items).toHaveLength(1);
  expect(oldest.nextCursor).toBeNull();
  const empty = { items: [], nextCursor: null };
  expect(previewPage('bot-research', all, 10, oldest.items[0]!.key)).toEqual(empty);
  expect(previewPage('bot-research', all, 10, 'missing')).toEqual(empty);
  expect(previewPage('bot-research', { kind: 'current-space', spaceId: 'elsewhere' }, 10, newest.nextCursor!)).toEqual(empty);
});

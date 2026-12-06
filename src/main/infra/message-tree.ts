// The caller supplies a fixed seed query over conversations. Each parent must belong to the same thread.
export const activeBranch = (seed: string) => `active_branch(cid,id,parent_id) AS (
  SELECT c.id,m.id,m.parent_id FROM (${seed}) c JOIN messages m
    ON m.id=c.active_leaf_id AND m.conversation_id=c.id
  UNION ALL
  SELECT b.cid,m.id,m.parent_id FROM active_branch b JOIN messages m
    ON m.id=b.parent_id AND m.conversation_id=b.cid
)`;
export const branchMembers = '(c.active_leaf_id IS NULL OR m.id IN (SELECT id FROM active_branch))';

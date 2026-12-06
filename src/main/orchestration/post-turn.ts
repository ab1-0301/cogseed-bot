import type { Knowledge } from '../domains/knowledge';
import type { RuntimeHooks } from '../runtime/hooks';

type Kind = 'profile' | 'rule' | 'fact';
export type LearningProposal = { kind: Kind; proposal: string };
const cues: [Kind, RegExp][] = [
  ['profile', /^(?:i prefer\b|prefer\b|i like\b|my preference is\b|我偏好|我喜欢|我习惯)/iu],
  ['rule', /^(?:from now on\b|always (?:use|prefer)\b|(?:please )?remember\b|以后(?:请)?|始终使用|(?:请)?记住|默认)/iu],
  ['fact', /^(?:my role is\b|i work (?:as|at)\b|我是一名|我的职业是)/iu],
];
const sensitive = /\b(?:password|passcode|secret|token|api[ _-]?key|private key)\b|密码|口令|密钥|令牌/iu;
const interrogative = /[?？]|\b(?:why|how|whether)\b|怎么|为什么|是否|什么|哪[个种些]|吗[。!！]?$/iu;
const antiMemory = /别记住|不要记住|不用记|别记|\b(?:don['’]t|do not|never)\s+(?:remember|save)\b/iu;
export function learningProposals(text: string): LearningProposal[] {
  const result: LearningProposal[] = [];
  for (const clause of text.match(/[^.!?。！？\n]+[.!?。！？]?/gu) ?? []) {
    const sentence = clause.trim().replace(/\s+/gu, ' '), normalized = sentence.normalize('NFKC');
    if (sentence.length > 500 || sensitive.test(normalized) || interrogative.test(normalized) || antiMemory.test(normalized)) continue;
    const starts = [...sentence.matchAll(/[^,，;；]+/gu)].flatMap(match => {
      const part = match[0].trimStart(), cue = cues.find(([, re]) => re.test(part.normalize('NFKC')));
      return cue ? [{ at: match.index + match[0].length - part.length, cue }] : [];
    });
    for (const [i, { at, cue }] of starts.entries()) {
      const proposal = sentence.slice(at, starts[i + 1]?.at).replace(/[,，;；]\s*$/u, '');
      if (/[\p{L}\p{N}]/u.test(proposal.normalize('NFKC').replace(cue[1], ''))) result.push({ kind: cue[0], proposal });
    }
  }
  return result;
}

export function learningHooks(knowledge: Knowledge, enabled: () => boolean): RuntimeHooks {
  return {
    async onTurnEnd({ status, content, run, spaceId }) {
      if (status !== 'completed' || !content || !enabled()) return;
      for (const item of learningProposals(content)) await knowledge.capture(item.kind, item.proposal, run.id, spaceId ?? null);
    }
  };
}

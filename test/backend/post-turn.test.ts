import { expect, it } from 'vitest';
import { learningProposals } from '../../src/main/orchestration/post-turn';

it('captures explicit preferences, workflow rules and durable facts conservatively', () => {
  expect(learningProposals('I prefer concise answers with a short example.')).toEqual([
    { kind: 'profile', proposal: 'I prefer concise answers with a short example.' }
  ]);
  expect(learningProposals('From now on, show the command before running it.')).toEqual([
    { kind: 'rule', proposal: 'From now on, show the command before running it.' }
  ]);
  expect(learningProposals('I work as a data analyst.')).toEqual([
    { kind: 'fact', proposal: 'I work as a data analyst.' }
  ]);
  expect(learningProposals('Please remember my API key is secret-value.')).toEqual([]);
  expect(learningProposals('Please help me compare these two plans.')).toEqual([]);
});

it('retains a short Chinese preference and rejects implicit questions, empty cues and quoted instructions', () => {
  expect(learningProposals('默认用中文。以后请用什么字体。默认。The brief says always use English.')).toEqual([
    { kind: 'rule', proposal: '默认用中文。' }
  ]);
});

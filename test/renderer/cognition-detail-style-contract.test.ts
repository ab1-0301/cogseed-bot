import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('uses defined design tokens and one style entry for every detail surface', () => {
  const read = (path: string) => readFileSync(resolve('src/renderer', path), 'utf8');
  const css = read('modules/cognition-assets/details.css');
  const tokens = new Set([...read('tokens.css').matchAll(/(--[\w-]+)\s*:/g), ...css.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]));
  const undefinedTokens = [...css.matchAll(/var\((--[\w-]+)/g)].map(match => match[1]).filter(name => !tokens.has(name));
  expect(undefinedTokens).toEqual([]);
  expect(read('index.html')).toContain('modules/cognition-assets/details.css');
  for (const file of ['modules/cognition-assets/library.js', 'modules/cognition-assets/review-views.js', 'modules/cognition-ontology.js']) {
    expect(read(file)).toContain('ca-detail-card');
  }
  for (const file of ['modules/cognition-assets/views.js', 'modules/cognition-assets/review-views.js', 'modules/cognition-ontology.js']) {
    for (const role of ['ca-detail-head', 'ca-detail-body', 'ca-detail-footer']) expect(read(file)).toContain(role);
  }
  expect(css).not.toMatch(/font-size:\s*\d|color:\s*#|!important/);
});

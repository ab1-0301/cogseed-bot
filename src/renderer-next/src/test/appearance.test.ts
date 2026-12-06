import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const page = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
const script = page.head.querySelector<HTMLScriptElement>('script[src]')!;
const boot = new Function('document', 'window', 'navigator', 'localStorage', 'matchMedia',
  readFileSync(`public/${script.getAttribute('src')!.slice(1)}`, 'utf8'));

it.each([
  ['MacIntel', false, null, true, false, 'dark'],
  ['MacIntel', true, 'light', true, true, 'light'],
  ['Win32', true, 'dark', false, false, 'dark'],
] as const)('sets the first-paint chrome for %s with desktop bridge %s', (platform, desktop, saved, prefersDark, inset, theme) => {
  const doc = document.implementation.createHTMLDocument();
  boot(doc, { cogseed: desktop ? {} : undefined }, { platform }, { getItem: () => saved }, () => ({ matches: prefersDark }));
  expect(script.hasAttribute('defer') || script.hasAttribute('async') || script.type === 'module').toBe(false);
  expect(doc.documentElement.classList.contains('is-macos')).toBe(inset);
  expect(doc.documentElement.dataset.theme).toBe(theme);
  expect(doc.documentElement.classList.contains('dark')).toBe(theme === 'dark');
});

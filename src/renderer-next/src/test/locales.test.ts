import { expect, it } from 'vitest';
import en from '@/locales/en.json';
import zh from '@/locales/zh.json';

it('ships the same nonempty translations and interpolation variables in both languages', () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
  for (const [key, english] of Object.entries(en)) {
    const chinese = zh[key as keyof typeof zh];
    expect(english.trim(), key).not.toBe('');
    expect(chinese.trim(), key).not.toBe('');
    const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
    expect(placeholders(english), key).toEqual(placeholders(chinese));
  }
});

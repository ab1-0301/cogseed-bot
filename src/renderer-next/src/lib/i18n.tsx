import en from '@/locales/en.json';
import zh from '@/locales/zh.json';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type SupportedLang = 'zh' | 'en';

interface I18nBootBundle {
  lang: string;
  tables: Record<string, Record<string, string>>;
}

declare global {
  interface Window {
    __cogseedI18nBoot?: I18nBootBundle | null;
  }
}

const builtins: Record<SupportedLang, Record<string, string>> = { en, zh };

interface I18nContextValue {
  lang: SupportedLang;
  setLang: (next: SupportedLang) => Promise<void>;
  t: (key: string, vars?: Record<string, string | number>) => string;
  term: (group: 'status' | 'source' | 'schedule', value: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function normalizeLang(raw?: string | null): SupportedLang {
  return raw && raw.toLowerCase().startsWith('en') ? 'en' : 'zh';
}

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
  );
}

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const boot = window.__cogseedI18nBoot;
  const [lang, setLangState] = useState<SupportedLang>(() => normalizeLang(boot?.lang ?? 'zh'));
  const [tables, setTables] = useState<Record<string, Record<string, string>>>(() => boot?.tables ?? {});

  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  }, [lang]);

  useEffect(() => {
    if (!boot?.tables) {
      let mounted = true;
      void window.cogseed?.getLocales().then(res => {
        if (mounted && res.tables) setTables(res.tables);
      });
      return () => { mounted = false; };
    }
  }, [boot]);

  const setLang = useCallback(async (next: SupportedLang) => {
    setLangState(next);
    await window.cogseed?.setUiLanguage(next);
  }, []);

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      const raw = builtins[lang][key] ?? tables[lang]?.[key] ?? key;
      return interpolate(raw, vars);
    },
    [lang, tables],
  );

  const value = useMemo<I18nContextValue>(() => ({
    lang, setLang, t,
    term: (group, value) => builtins[lang][`${group}.${value}`] ?? value,
  }), [lang, setLang, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within I18nProvider');
  return ctx;
}

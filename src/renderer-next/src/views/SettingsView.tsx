import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Cpu, Globe, Keyboard, Palette, Settings, Shield, Sparkles, Terminal } from 'lucide-react';
import { queryKeys, useAppEnv, useBackgroundCapability } from '@/api/queries';
import { ViewHeader } from '@/components/layout/ViewHeader';
import { cn } from '@/lib/cn';
import { useI18n, type SupportedLang } from '@/lib/i18n';
import { shortcut } from '@/lib/shortcut';
import type { ThemeMode } from '@/lib/theme';
import { useShellStore, type InterfaceDensity, type ReadingFontSize } from '@/stores/shell-store';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ProvidersSection } from './ProvidersSection';
import { SandboxDomainsSection } from './SandboxDomainsSection';
import {
  LocalExecutionControl,
  PermissionRulesSection,
  ProfileControl,
  UpdateControls,
} from './SettingsControls';

type SettingsSection = 'models' | 'appearance' | 'security' | 'system';

export default function SettingsView() {
  const { t, lang, setLang } = useI18n();
  const client = useQueryClient();
  const [section, setSection] = useState<SettingsSection>('models');
  const theme = useShellStore((s) => s.theme);
  const setTheme = useShellStore((s) => s.setTheme);
  const fontSize = useShellStore((s) => s.fontSize);
  const setFontSize = useShellStore((s) => s.setFontSize);
  const density = useShellStore((s) => s.density);
  const setDensity = useShellStore((s) => s.setDensity);
  const sendWithModEnter = useShellStore((s) => s.sendWithModEnter);
  const setSendWithModEnter = useShellStore((s) => s.setSendWithModEnter);
  const setShortcutsOpen = useShellStore((s) => s.setShortcutsOpen);
  const { data: bg } = useBackgroundCapability();
  const { data: env } = useAppEnv();

  const navItems: Array<{ id: SettingsSection; label: string; icon: React.ReactNode }> = [
    { id: 'models', label: t('settings.models'), icon: <Cpu size={13.5} /> },
    { id: 'appearance', label: t('settings.appearance'), icon: <Palette size={13.5} /> },
    { id: 'security', label: t('settings.security'), icon: <Shield size={13.5} /> },
    { id: 'system', label: t('settings.general'), icon: <Terminal size={13.5} /> },
  ];

  const themeCards: Array<{ id: ThemeMode; label: string }> = [
    { id: 'light', label: t('settings.theme_light') },
    { id: 'dark', label: t('settings.theme_dark') },
    { id: 'system', label: t('settings.theme_system') },
  ];

  const fontSizeOptions: Array<{ id: ReadingFontSize; label: string }> = [
    { id: 'sm', label: t('settings.size_sm') },
    { id: 'md', label: t('settings.size_md') },
    { id: 'lg', label: t('settings.size_lg') },
  ];

  const densityOptions: Array<{ id: InterfaceDensity; label: string }> = [
    { id: 'comfortable', label: t('settings.density_comfortable') },
    { id: 'compact', label: t('settings.density_compact') },
  ];

  const langOptions: Array<{ id: SupportedLang; label: string }> = [
    { id: 'zh', label: t('settings.language_zh') },
    { id: 'en', label: t('settings.language_en') },
  ];

  return (
    <main className="flex flex-1 min-w-0 p-2 pl-1.5">
      <section className="floating-canvas flex flex-1 min-w-0 flex-col overflow-hidden">
        <ViewHeader>
          <Settings className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <h1 className="truncate text-[14px] font-semibold tracking-[-0.015em]">{t('settings.title')}</h1>
        </ViewHeader>

        {/* Centered Swiss-Grid Tab Bar aligned strictly to the content column */}
        <div className="border-b border-[var(--border-subtle)] px-6 py-2.5 sm:px-10">
          <nav aria-label={t('settings.title')} className="mx-auto flex max-w-[780px] flex-wrap items-center gap-1.5">
            {navItems.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSection(item.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors',
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <span className={cn(active ? 'text-[var(--accent)]' : 'opacity-70')}>{item.icon}</span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-8 sm:px-10">
          <div className="mx-auto max-w-[780px] space-y-6">
            {section === 'models' && <ProvidersSection />}

            {section === 'appearance' && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-[15.5px] font-semibold tracking-tight text-[var(--text-primary)]">{t('settings.appearance')}</h2>
                  <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">{t('settings.appearance_desc')}</p>
                </div>

                {/* Visual Miniature Window Theme Cards */}
                <div className="grid grid-cols-3 gap-3.5">
                  {themeCards.map((opt) => {
                    const active = theme === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setTheme(opt.id)}
                        aria-pressed={active}
                        className={cn(
                          'group flex flex-col gap-2.5 rounded-[15px] border p-3.5 text-left transition-colors',
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50 ring-1 ring-[var(--accent-ring)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-code)]/55 hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)]',
                        )}
                      >
                        <ThemePreviewWindow mode={opt.id} />
                        <div className="flex items-center justify-between gap-1">
                          <span className={cn('text-[12.5px] font-medium', active ? 'text-[var(--accent-text)]' : 'text-[var(--text-primary)]')}>
                            {opt.label}
                          </span>
                          {active && (
                            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent)] text-white">
                              <Check size={10} strokeWidth={2.5} />
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Live WYSIWYG Typography & Density Preview Card */}
                <div className="rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-code)]/55 p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--accent-text)]">
                      <Sparkles size={12} />
                      <span>{t('settings.live_preview')}</span>
                    </span>
                    <span className="font-mono text-[11px] text-[var(--text-faint)]">
                      {t(`settings.size_${fontSize}`)} · {t(`settings.density_${density}`)}
                    </span>
                  </div>
                  <div className="flex justify-end">
                    <div className="rounded-2xl rounded-tr-sm border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3.5 py-2 text-[13px] text-[var(--text-primary)]">
                      {t('settings.preview_user')}
                    </div>
                  </div>
                  <div className="cogseed-prose rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                    <p>{t('settings.preview_assistant')}</p>
                    <p>
                      <code>parseMarkdownBlocks()</code> · <code>60fps</code>
                    </p>
                  </div>
                </div>

                {/* Reading Size, Density, Send Shortcut & Language */}
                <div className="settings-card divide-y divide-[var(--border-subtle)]">
                  <div className="flex flex-col justify-between gap-3 p-5 sm:flex-row sm:items-center">
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--text-primary)]">{t('settings.font_size')}</div>
                      <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">{t('settings.font_size_desc')}</div>
                    </div>
                    <div className="inline-flex rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-0.5">
                      {fontSizeOptions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setFontSize(opt.id)}
                          aria-pressed={fontSize === opt.id}
                          className={cn(
                            'rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors',
                            fontSize === opt.id
                              ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-col justify-between gap-3 p-5 sm:flex-row sm:items-center">
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--text-primary)]">{t('settings.density')}</div>
                      <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">{t('settings.density_desc')}</div>
                    </div>
                    <div className="inline-flex rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-0.5">
                      {densityOptions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDensity(opt.id)}
                          aria-pressed={density === opt.id}
                          className={cn(
                            'rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors',
                            density === opt.id
                              ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-col justify-between gap-3 p-5 sm:flex-row sm:items-center">
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--text-primary)]">{t('settings.send_key')}</div>
                      <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">{t('settings.send_key_desc')}</div>
                    </div>
                    <div className="inline-flex rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-0.5">
                      <button
                        type="button"
                        onClick={() => setSendWithModEnter(false)}
                        aria-pressed={!sendWithModEnter}
                        className={cn(
                          'rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors',
                          !sendWithModEnter
                            ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        Enter
                      </button>
                      <button
                        type="button"
                        onClick={() => setSendWithModEnter(true)}
                        aria-pressed={sendWithModEnter}
                        className={cn(
                          'rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors',
                          sendWithModEnter
                            ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {shortcut('↵')}
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col justify-between gap-3 p-5 sm:flex-row sm:items-center">
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--text-primary)]">{t('settings.language')}</div>
                      <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">{t('settings.language_desc')}</div>
                    </div>
                    <div className="inline-flex rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-0.5">
                      {langOptions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={async () => {
                            await setLang(opt.id);
                            await client.invalidateQueries({ queryKey: queryKeys.bots });
                          }}
                          aria-pressed={lang === opt.id}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors',
                            lang === opt.id
                              ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          <Globe className="h-3.5 w-3.5" />
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {section === 'security' && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-[15.5px] font-semibold tracking-tight text-[var(--text-primary)]">{t('settings.security')}</h2>
                  <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">{t('settings.security_desc')}</p>
                </div>
                <LocalExecutionControl />
                <PermissionRulesSection />
                <SandboxDomainsSection />
              </div>
            )}

            {section === 'system' && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-[15.5px] font-semibold tracking-tight text-[var(--text-primary)]">{t('settings.general')}</h2>
                  <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">{t('settings.system_desc')}</p>
                </div>

                <ProfileControl />

                <div className="settings-card flex items-center justify-between gap-4 p-5">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Keyboard size={16} />
                    </span>
                    <div>
                      <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">{t('shortcuts.title')}</div>
                      <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">{t('shortcuts.subtitle')}</div>
                    </div>
                  </div>
                  <Button variant="secondary" size="sm" onClick={() => setShortcutsOpen(true)}>
                    <span>{t('settings.view_shortcuts')}</span>
                    <kbd className="rounded bg-[var(--bg-inset)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                      {shortcut('/')}
                    </kbd>
                  </Button>
                </div>

                <UpdateControls />

                <div className="settings-card divide-y divide-[var(--border-subtle)]">
                  <div className="flex items-center justify-between px-5 py-3.5">
                    <span className="text-[var(--text-secondary)]">{t('settings.tray_scheduling')}</span>
                    <Badge tone={bg?.scheduling || bg?.closeToTrayEnabled ? 'success' : 'warn'}>
                      {t(bg?.scheduling || bg?.closeToTrayEnabled ? 'common.enabled' : 'common.disabled')}
                    </Badge>
                  </div>
                  <div className="flex items-center justify-between px-5 py-3.5">
                    <span className="text-[var(--text-secondary)]">{t('settings.renderer_engine')}</span>
                    <span className="font-mono text-[11.5px] text-[var(--text-muted)]">{t('settings.engine_name')}</span>
                  </div>
                  {env?.version && (
                    <div className="flex items-center justify-between px-5 py-3.5">
                      <span className="text-[var(--text-secondary)]">{t('settings.version')}</span>
                      <span className="font-mono text-[12px] text-[var(--text-muted)]">{env.version}</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}

function ThemePreviewWindow({ mode }: { mode: ThemeMode }) {
  if (mode === 'system') {
    return (
      <div className="relative flex h-16 w-full overflow-hidden rounded-[9px] border border-[var(--border-default)]">
        <div className="flex w-1/2 gap-1 bg-slate-100 p-1.5">
          <div className="flex w-2.5 flex-col items-center gap-1 pt-0.5">
            <span className="h-2 w-2 rounded-[3px] bg-emerald-600" />
            <span className="h-1.5 w-1.5 rounded-full bg-slate-300" />
          </div>
          <div className="flex-1 rounded-[5px] border border-slate-200 bg-white p-1.5 space-y-1">
            <span className="block h-1.5 w-8 rounded-full bg-slate-800/80" />
            <span className="block h-1 w-full rounded-full bg-slate-200" />
            <span className="block h-1 w-4/5 rounded-full bg-slate-200" />
          </div>
        </div>
        <div className="flex w-1/2 bg-zinc-950 p-1.5">
          <div className="flex-1 rounded-[5px] border border-white/10 bg-zinc-900 p-1.5 space-y-1">
            <span className="block h-1.5 w-8 rounded-full bg-emerald-400/90" />
            <span className="block h-1 w-full rounded-full bg-white/15" />
            <span className="block h-1 w-3/4 rounded-full bg-white/10" />
          </div>
        </div>
      </div>
    );
  }

  const isDark = mode === 'dark';
  return (
    <div
      className={cn(
        'flex h-16 w-full gap-1.5 overflow-hidden rounded-[9px] border p-1.5',
        isDark ? 'border-white/10 bg-zinc-950' : 'border-slate-200/90 bg-slate-100',
      )}
    >
      <div className="flex w-3 flex-col items-center gap-1 pt-0.5">
        <span className={cn('h-2.5 w-2.5 rounded-[3px]', isDark ? 'bg-emerald-400' : 'bg-emerald-600')} />
        <span className={cn('h-1.5 w-1.5 rounded-full', isDark ? 'bg-white/25' : 'bg-slate-300')} />
        <span className={cn('h-1.5 w-1.5 rounded-full', isDark ? 'bg-white/15' : 'bg-slate-300/70')} />
      </div>
      <div className="flex w-7 flex-col gap-1 pt-1">
        <span className={cn('h-2.5 w-full rounded-[4px]', isDark ? 'bg-white/12' : 'bg-white shadow-2xs')} />
        <span className={cn('h-1.5 w-5/6 rounded-full', isDark ? 'bg-white/10' : 'bg-slate-300/70')} />
        <span className={cn('h-1.5 w-4/6 rounded-full', isDark ? 'bg-white/10' : 'bg-slate-300/60')} />
      </div>
      <div
        className={cn(
          'flex-1 rounded-[6px] border p-2 space-y-1.5',
          isDark ? 'border-white/10 bg-zinc-900' : 'border-slate-200/80 bg-white shadow-2xs',
        )}
      >
        <div className="flex items-center gap-1">
          <span className={cn('h-1.5 w-10 rounded-full', isDark ? 'bg-white/80' : 'bg-slate-800/80')} />
          <span className={cn('h-1.5 w-4 rounded-full', isDark ? 'bg-emerald-400/50' : 'bg-emerald-500/35')} />
        </div>
        <span className={cn('block h-1 w-full rounded-full', isDark ? 'bg-white/15' : 'bg-slate-200')} />
        <span className={cn('block h-1 w-4/5 rounded-full', isDark ? 'bg-white/10' : 'bg-slate-200')} />
      </div>
    </div>
  );
}

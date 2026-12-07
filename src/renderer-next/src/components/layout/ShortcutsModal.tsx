import { Modal } from '@/components/ui/Modal';
import { useI18n } from '@/lib/i18n';
import { shortcut } from '@/lib/shortcut';
import { useShellStore } from '@/stores/shell-store';

export function ShortcutsModal() {
  const open = useShellStore((s) => s.shortcutsOpen);
  const setOpen = useShellStore((s) => s.setShortcutsOpen);
  if (!open) return null;
  return <ShortcutsDialog onClose={() => setOpen(false)} />;
}

function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const sendWithModEnter = useShellStore(s => s.sendWithModEnter);

  const navShortcuts = [
    { label: t('shortcuts.cmdk'), keys: [shortcut('K')] },
    { label: t('shortcuts.sidebar'), keys: [shortcut('B')] },
    { label: t('shortcuts.inspector'), keys: [shortcut('I')] },
    { label: t('shortcuts.zen'), keys: [shortcut('⇧F')] },
    { label: t('shortcuts.switch_bot'), keys: [shortcut('1–9')] },
    { label: t('shortcuts.new_bot'), keys: [shortcut('⇧N')] },
    { label: t('shortcuts.theme'), keys: [shortcut('⇧L')] },
    { label: t('shortcuts.help'), keys: [shortcut('/')] },
  ];

  const threadShortcuts = [
    { label: t('thread.send'), keys: [sendWithModEnter ? shortcut('Enter') : 'Enter'] },
    { label: t('composer.skills'), keys: ['/'] },
    { label: t('composer.mentions'), keys: ['@'] },
    { label: t('shortcuts.recall'), keys: ['↑'] },
    { label: t('shortcuts.stop'), keys: [shortcut('.')] },
  ];

  return (
    <Modal
      open
      onClose={onClose}
      title={t('shortcuts.title')}
      description={t('shortcuts.subtitle')}
      size="lg"
    >
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        <ShortcutGroup title={t('shortcuts.group_nav')} items={navShortcuts} />
        <ShortcutGroup title={t('shortcuts.group_thread')} items={threadShortcuts} />
      </div>
    </Modal>
  );
}

function ShortcutGroup({ title, items }: { title: string; items: Array<{ label: string; keys: string[] }> }) {
  return (
    <div className="space-y-2">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
        {title}
      </div>
      <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)]/70">
        {items.map((item) => (
          <div key={item.label} className="flex items-center justify-between gap-3 px-3 py-2 text-[12.5px]">
            <span className="text-[var(--text-secondary)]">{item.label}</span>
            <span className="flex shrink-0 items-center gap-1">
              {item.keys.map((k) => (
                <kbd
                  key={k}
                  className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                >
                  {k}
                </kbd>
              ))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

import {
  Compass,
  Cpu,
  Feather,
  Languages,
  Layers,
  Orbit,
  Sparkles,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import type { BotRuntimeKind } from '@/api/types';
import { cn } from '@/lib/cn';

export const BOT_ICON_NAMES = ['compass', 'terminal', 'feather', 'languages', 'orbit', 'cpu', 'layers', 'sparkles'] as const;
export const BOT_COLOR_NAMES = ['jade', 'sky', 'violet', 'amber', 'rose', 'slate'] as const;
export const BOT_RUNTIMES: BotRuntimeKind[] = ['native', 'claude', 'codex', 'opencode', 'hermes', 'peer'];
export const SPACE_DOTS = [
  'bg-emerald-500',
  'bg-sky-500',
  'bg-violet-500',
  'bg-amber-500',
  'bg-rose-500',
] as const;

const BOT_COLOR_DOT: Record<(typeof BOT_COLOR_NAMES)[number], string> = {
  jade: 'bg-emerald-500',
  sky: 'bg-sky-500',
  violet: 'bg-violet-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  slate: 'bg-slate-500',
};

const ICON_MAP: Record<string, LucideIcon> = {
  compass: Compass,
  terminal: Terminal,
  feather: Feather,
  languages: Languages,
  orbit: Orbit,
  cpu: Cpu,
  layers: Layers,
  sparkles: Sparkles,
};

const PALETTES: Record<string, string> = {
  jade: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 ring-emerald-500/18',
  sky: 'bg-sky-500/12 text-sky-700 dark:text-sky-300 ring-sky-500/18',
  violet: 'bg-violet-500/12 text-violet-700 dark:text-violet-300 ring-violet-500/18',
  amber: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 ring-amber-500/20',
  rose: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 ring-rose-500/18',
  slate: 'bg-slate-500/10 text-slate-700 dark:text-slate-300 ring-slate-500/18',
};

const COLOR_ALIAS: Record<string, string> = {
  emerald: 'jade',
  mint: 'jade',
  sage: 'jade',
  indigo: 'sky',
  blue: 'sky',
  purple: 'violet',
  terracotta: 'amber',
  orange: 'amber',
  stone: 'slate',
  red: 'rose',
};

export function resolveBotTint(color?: string): string {
  if (!color) return 'jade';
  return PALETTES[color] ? color : (COLOR_ALIAS[color] ?? 'jade');
}

function hashSeed(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return h;
}

function pickIcon(seed: string, name: string, icon?: string, isDefault?: boolean): LucideIcon {
  if (isDefault) return Sparkles;
  if (icon && ICON_MAP[icon]) return ICON_MAP[icon];
  const hint = `${seed} ${name}`.toLowerCase();
  if (/ops|infra|terminal|shell|运维|巡检/.test(hint)) return Terminal;
  if (/research|brief|report|研报|调研/.test(hint)) return Compass;
  if (/write|writing|arch|prd|方案|架构|写作/.test(hint)) return Feather;
  if (/translat|lang|翻译/.test(hint)) return Languages;
  return ICON_MAP[BOT_ICON_NAMES[hashSeed(seed) % BOT_ICON_NAMES.length]!]!;
}

export function BotAvatar({
  name,
  seed,
  color,
  icon,
  size = 'md',
  status,
  isDefault = false,
}: {
  name: string;
  seed: string;
  color?: string;
  icon?: string;
  size?: 'sm' | 'md' | 'lg';
  status?: 'online' | 'running' | 'approval' | 'off';
  isDefault?: boolean;
}) {
  const paletteKey = (color && (PALETTES[color] ? color : COLOR_ALIAS[color]))
    ?? BOT_COLOR_NAMES[hashSeed(seed) % BOT_COLOR_NAMES.length]!;
  const Icon = pickIcon(seed, name, icon, isDefault);

  const boxClass =
    size === 'sm'
      ? 'h-7 w-7 rounded-[9px]'
      : size === 'lg'
        ? 'h-12 w-12 rounded-[15px]'
        : 'h-8 w-8 rounded-[10px]';

  const iconSize = size === 'sm' ? 14 : size === 'lg' ? 21 : 15;
  const showDot = status === 'running' || status === 'approval';

  return (
    <span className="relative inline-flex shrink-0" aria-hidden="true">
      <span
        className={cn(
          'inline-flex items-center justify-center ring-1 ring-inset select-none transition-colors',
          boxClass,
          PALETTES[paletteKey],
          status === 'off' && 'opacity-45 grayscale',
        )}
      >
        <Icon size={iconSize} strokeWidth={1.85} />
      </span>
      {showDot && (
        <span
          className={cn(
            'absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--bg-canvas)]',
            status === 'running' ? 'bg-[var(--accent)] animate-pulse' : 'bg-[var(--status-warn)]',
          )}
        />
      )}
    </span>
  );
}

export function BotIdentityPicker({
  name,
  seed,
  color,
  icon,
  onColorChange,
  onIconChange,
}: {
  name: string;
  seed: string;
  color: string;
  icon: string;
  onColorChange: (color: string) => void;
  onIconChange: (icon: string) => void;
}) {
  return (
    <div className="flex items-center gap-3.5 rounded-xl bg-[var(--bg-inset)]/60 p-3">
      <BotAvatar name={name || 'Bot'} seed={seed} color={color} icon={icon} size="lg" />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap gap-1.5">
          {BOT_ICON_NAMES.map(ic => (
            <button
              key={ic}
              type="button"
              onClick={() => onIconChange(ic)}
              className={cn(
                'rounded-lg p-0.5 transition-opacity',
                icon === ic ? 'ring-2 ring-[var(--accent)]' : 'opacity-65 hover:opacity-100',
              )}
            >
              <BotAvatar name="b" seed={ic} color={color} icon={ic} size="sm" />
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          {BOT_COLOR_NAMES.map(c => (
            <button
              key={c}
              type="button"
              aria-label={c}
              onClick={() => onColorChange(c)}
              className={cn(
                'h-4 w-4 rounded-full border border-[var(--border-default)] transition-transform',
                BOT_COLOR_DOT[c],
                color === c && 'scale-125 ring-2 ring-[var(--text-primary)] ring-offset-1 ring-offset-[var(--bg-elevated)]',
              )}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

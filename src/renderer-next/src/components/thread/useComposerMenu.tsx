import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useBots, useConnectorPrompts, useConnectorResources, useDelegationPeers, useSkillsDirectory } from '@/api/queries';
import { cogseedApi } from '@/api/client';
import { connectorPromptText, type ConnectorPrompt } from '@/api/settings';
import { toast } from '@/stores/toast-store';
import type { SpaceItem } from '@/api/types';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';

type Trigger = '/' | '@';
interface Token { trigger: Trigger; start: number; end: number; query: string }
type Option = { id: string; name: string; detail?: string } & (
  { kind: 'skill' | 'bot' | 'peer' | 'space' } | { kind: 'resource'; uri: string } | { kind: 'prompt'; template: ConnectorPrompt }
);

function tokenAt(input: HTMLTextAreaElement): Token | null {
  const { value, selectionStart: caret, selectionEnd } = input;
  if (caret !== selectionEnd) return null;
  const match = /(?:^|\s)([/@])([\p{L}\p{M}\p{N}_-]*)$/u.exec(value.slice(0, caret));
  if (!match) return null;
  const query = match[2]!;
  const tail = /^[\p{L}\p{M}\p{N}_-]*/u.exec(value.slice(caret))![0];
  return { trigger: match[1] as Trigger, start: caret - query.length - 1, end: caret + tail.length, query };
}

export function useComposerMenu(inputRef: RefObject<HTMLTextAreaElement | null>, setDraft: (value: string) => void, spaces: SpaceItem[]) {
  const { t } = useI18n();
  const id = useId();
  const selectedRef = useRef<HTMLButtonElement>(null);
  const lastCaret = useRef<number | null>(null);
  const [token, setToken] = useState<Token | null>(null);
  const [index, setIndex] = useState(0);
  const mentions = token?.trigger === '@';
  const skills = useSkillsDirectory(token?.trigger === '/');
  const prompts = useConnectorPrompts(token?.trigger === '/');
  const resources = useConnectorResources(mentions);
  const bots = useBots(mentions);
  const peers = useDelegationPeers(mentions);

  let options: Option[] = [];
  if (mentions) {
    const roster = bots.data?.bots ?? [];
    const rosterIds = new Set(roster.map(bot => bot.agent_id));
    options = [
      ...roster.map<Option>(bot => ({ kind: 'bot', id: bot.agent_id, name: bot.name, detail: t('composer.bot') })),
      ...(peers.data ?? []).filter(peer => !rosterIds.has(peer.agentId)).map<Option>(peer =>
        ({ kind: 'peer', id: peer.agentId, name: peer.displayName, detail: t('composer.peer') })),
      ...spaces.map<Option>(space => ({ kind: 'space', id: space.space_id, name: space.name, detail: t('composer.space') })),
      ...(resources.data ?? []).map<Option>(r => ({ kind: 'resource', id: JSON.stringify([r.connector_id, r.uri]),
        name: r.name, uri: r.uri, detail: r.connector_name + ' · ' + r.uri })),
    ];
  } else if (token) {
    options = (skills.data ?? []).filter(skill => skill.enabled !== false)
      .map(skill => ({ kind: 'skill', id: skill.id, name: skill.name, detail: skill.description }));
    options.push(...(prompts.data ?? []).map<Option>(p => ({ kind: 'prompt', id: JSON.stringify([p.connector_id, p.name]),
      name: p.name, template: p, detail: '[MCP] ' + p.connector_name })));
  }
  const query = token?.query.toLowerCase() ?? '';
  const matches = options.filter(option => option.name.toLowerCase().includes(query) || option.id.toLowerCase().includes(query));
  const active = Math.min(index, matches.length - 1);
  const activeId = active >= 0 ? `${id}-${active}` : undefined;
  useEffect(() => { selectedRef.current?.scrollIntoView({ block: 'nearest' }); }, [activeId, query]);

  function track(input: HTMLTextAreaElement, edited = false) {
    const caret = input.selectionStart === input.selectionEnd ? input.selectionStart : null;
    // React can report the same selection after a handled Escape or arrow key.
    if (!edited && caret === lastCaret.current) return;
    lastCaret.current = caret;
    setToken(tokenAt(input));
    setIndex(0);
  }

  function toggle(trigger: Trigger) {
    const input = inputRef.current!;
    input.focus();
    if (token?.trigger === trigger) { setToken(null); return; }
    const current = tokenAt(input);
    const start = current?.start ?? input.selectionStart;
    const end = current?.end ?? input.selectionEnd;
    const prefix = start && /\S/.test(input.value[start - 1]!) ? ' ' : '';
    const suffix = /\S/.test(input.value.charAt(end)) ? ' ' : '';
    input.setRangeText(prefix + trigger + suffix, start, end, 'end');
    const caret = start + prefix.length + 1;
    input.setSelectionRange(caret, caret);
    setDraft(input.value);
    track(input, true);
  }

  function select(option: Option) {
    if (!token) return;
    const input = inputRef.current!;
    const next = input.value.charAt(token.end);
    const separator = !next || next === ' ' ? ' ' : '';
    const end = next === ' ' ? token.end + 1 : token.end;
    const insert = option.kind === 'resource' ? '@' + option.uri : option.kind === 'prompt'
      ? '/' + option.template.connector_id + ':' + option.name : token.trigger + option.name;
    input.setRangeText(insert + separator, token.start, end, 'end');
    lastCaret.current = input.selectionStart;
    setDraft(input.value);
    setToken(null);
    input.focus();
    if (option.kind !== 'prompt' || option.template.arguments?.some(arg => arg.required)) return;
    // Insert the usable invocation first. A delayed response must never overwrite later edits or a new scope.
    const prefix = input.value.slice(0, token.start) + insert;
    void cogseedApi.getConnectorPrompt(option.template.connector_id, option.name).then(result => {
      const text = connectorPromptText(result);
      if (!text || inputRef.current !== input || !input.value.startsWith(prefix + separator)) return;
      input.setRangeText(text, token.start, prefix.length, 'preserve');
      lastCaret.current = input.selectionStart;
      setDraft(input.value);
    }, (error: Error) => toast.info(t('mcp.prompt_fallback', { reason: error.message })));
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!token || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (matches.length) setIndex((active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
        break;
      case 'Enter':
        if (matches[active]) select(matches[active]);
        break;
      case 'Escape':
        setToken(null);
        break;
      default:
        return false;
    }
    event.preventDefault();
    return true;
  }

  const loading = mentions ? bots.isLoading || peers.isLoading || resources.isLoading : skills.isLoading || prompts.isLoading;
  const error = mentions ? bots.error ?? peers.error ?? resources.error : skills.error ?? prompts.error;
  const list = token && (
    <div className="popover inset-x-0 bottom-full mb-2 p-1.5" onMouseDown={event => event.preventDefault()}>
      <div id={id} role="listbox" aria-label={t(mentions ? 'composer.mentions' : 'composer.skills')}
        className="max-h-48 overflow-y-auto overscroll-contain">
        {matches.map((option, i) => <Button key={`${option.kind}:${option.id}`} id={`${id}-${i}`} ref={i === active ? selectedRef : undefined}
          variant="ghost" role="option" aria-selected={i === active} tabIndex={-1}
          onClick={() => select(option)}
          className={cn('flex w-full justify-between gap-3 text-left', i === active && 'bg-[var(--accent-soft)] text-[var(--accent-text)]')}>
          <span className="truncate">{token.trigger}{option.name}</span>
          {option.detail && <span className="max-w-[55%] truncate text-xs font-normal text-[var(--text-muted)]">{option.detail}</span>}
        </Button>)}
      </div>
      {!matches.length && <p role={error ? 'alert' : 'status'} className="px-2.5 py-2 text-xs text-[var(--text-muted)]">
        {error?.message ?? t(loading ? 'common.loading' : 'cmdk.empty')}
      </p>}
    </div>
  );
  return { list, listId: token ? id : undefined, activeId, trigger: token?.trigger, toggle, track, handleKey, close: () => setToken(null) };
}
